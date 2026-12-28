import { ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import readline from 'node:readline';
import { InjectionOutcome, MacTriggerKey, TargetContext, WindowBounds } from '../shared/types';
import {
  BridgeKeyEvent,
  BridgePermissionStatus,
  PasteAttemptResult,
  PasteRequest,
  PlatformBridge,
} from './bridge/platformBridge';

export type { BridgeKeyEvent };

interface PendingPaste {
  resolve: (result: PasteAttemptResult) => void;
  timer: ReturnType<typeof setTimeout>;
}

function parseWindowBounds(raw: unknown): WindowBounds | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  if (
    typeof r.x === 'number' &&
    typeof r.y === 'number' &&
    typeof r.width === 'number' &&
    typeof r.height === 'number' &&
    r.width > 0 &&
    r.height > 0
  ) {
    return {
      x: r.x,
      y: r.y,
      width: r.width,
      height: r.height,
      coordinateSpace: r.coordinateSpace === 'physical' ? 'physical' : 'dip',
    };
  }
  return undefined;
}

export class Win32BridgeClient extends EventEmitter implements PlatformBridge {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private ready = false;
  private stopping = false;
  private pendingProcessChecks = new Map<string, Array<(running: boolean) => void>>();
  private pendingPastes = new Map<string, PendingPaste>();
  private pendingForeground = new Map<
    string,
    { resolve: (target: TargetContext | null) => void; timer: ReturnType<typeof setTimeout> }
  >();
  private pendingClipboardSeq = new Map<
    string,
    { resolve: (seq: number | null) => void; timer: ReturnType<typeof setTimeout> }
  >();

  constructor(private readonly workerScriptPath: string) {
    super();
  }

  public isReady(): boolean {
    return this.ready;
  }

  public start(): void {
    if (this.proc) return;
    if (!fs.existsSync(this.workerScriptPath)) {
      this.emit(
        'error',
        new Error(
          `Win32 bridge worker not found at ${this.workerScriptPath}. Run "npm run build" first.`,
        ),
      );
      return;
    }

    this.stopping = false;
    const child = spawn(process.execPath, [this.workerScriptPath], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
      },
    });
    this.proc = child;

    child.on('error', (err) => {
      this.ready = false;
      this.settlePendingOnDisconnect('bridge_error');
      this.emit('error', err);
    });

    const rl = readline.createInterface({ input: child.stdout });
    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const msg = JSON.parse(trimmed);
        this.handleMessage(msg);
      } catch {
        this.emit('log', `Invalid JSON from win32-bridge: ${trimmed}`);
      }
    });

    child.stderr.on('data', (chunk) => {
      this.emit('log', `[win32-bridge stderr] ${chunk.toString('utf8').trim()}`);
    });

    child.on('exit', (code) => {
      this.ready = false;
      this.proc = null;
      this.settlePendingOnDisconnect('bridge_exited');
      this.emit('exit', code);
      if (!this.stopping) {
        setTimeout(() => {
          if (!this.stopping) {
            this.start();
          }
        }, 1000);
      }
    });
  }

  public stop(): void {
    this.stopping = true;
    this.settlePendingOnDisconnect('bridge_stopped');
    if (this.proc) {
      this.send({ cmd: 'exit' });
      const p = this.proc;
      setTimeout(() => {
        if (!p.killed) {
          p.kill();
        }
      }, 300);
      this.proc = null;
      this.ready = false;
    }
  }

  public setPaused(paused: boolean): void {
    this.send({ cmd: 'set_paused', paused });
  }

  public setRecording(recording: boolean): void {
    this.send({ cmd: 'set_recording', recording });
  }

  public setCancellable(cancellable: boolean): void {
    this.send({ cmd: 'set_cancellable', cancellable });
  }

  public setTriggerVk(vk: number): void {
    this.send({ cmd: 'set_trigger_vk', vk });
  }

  public setMacTriggerKey(_key: MacTriggerKey): void {
    // No-op on Windows
  }

  public checkPermissions(): Promise<BridgePermissionStatus> {
    return Promise.resolve({ accessibilityGranted: true });
  }

  public checkProcess(name: string): Promise<boolean> {
    if (!this.proc || !this.ready) {
      return Promise.resolve(false);
    }
    const cleanName = name.replace(/\.exe$/i, '');
    return new Promise<boolean>((resolve) => {
      const list = this.pendingProcessChecks.get(cleanName) ?? [];
      list.push(resolve);
      this.pendingProcessChecks.set(cleanName, list);
      this.send({ cmd: 'check_process', name: cleanName });
      setTimeout(() => {
        const current = this.pendingProcessChecks.get(cleanName);
        if (current) {
          const idx = current.indexOf(resolve);
          if (idx >= 0) {
            current.splice(idx, 1);
            resolve(false);
          }
        }
      }, 2000);
    });
  }

  public getForegroundTarget(): Promise<TargetContext | null> {
    if (!this.proc || !this.ready) {
      return Promise.resolve(null);
    }
    const requestId = crypto.randomUUID();
    return new Promise<TargetContext | null>((resolve) => {
      const timer = setTimeout(() => {
        if (this.pendingForeground.delete(requestId)) {
          resolve(null);
        }
      }, 1000);
      this.pendingForeground.set(requestId, { resolve, timer });
      this.send({ cmd: 'get_foreground', requestId });
    });
  }

  public getClipboardSequenceNumber(): Promise<number | null> {
    if (!this.proc || !this.ready) {
      return Promise.resolve(null);
    }
    const requestId = crypto.randomUUID();
    return new Promise<number | null>((resolve) => {
      const timer = setTimeout(() => {
        if (this.pendingClipboardSeq.delete(requestId)) {
          resolve(null);
        }
      }, 1000);
      this.pendingClipboardSeq.set(requestId, { resolve, timer });
      this.send({ cmd: 'get_clipboard_seq', requestId });
    });
  }

  public paste(request?: PasteRequest): Promise<PasteAttemptResult> {
    const requestId = request?.requestId || crypto.randomUUID();
    if (!this.proc || !this.ready) {
      return Promise.resolve({
        requestId,
        status: 'not_sent',
        reason: 'bridge_not_ready',
      });
    }

    return new Promise<PasteAttemptResult>((resolve) => {
      const timer = setTimeout(() => {
        if (this.pendingPastes.delete(requestId)) {
          resolve({
            requestId,
            status: 'uncertain',
            reason: 'paste_ack_timeout',
          });
        }
      }, 1000);

      this.pendingPastes.set(requestId, { resolve, timer });
      this.send({
        cmd: 'paste',
        requestId,
        expectedTarget: request?.expectedTarget,
        expectedSeq: request?.expectedSeq,
        ownershipToken: request?.ownershipToken,
      });
    });
  }

  private settlePendingOnDisconnect(reason: string): void {
    for (const [requestId, pending] of this.pendingPastes.entries()) {
      clearTimeout(pending.timer);
      pending.resolve({ requestId, status: 'uncertain', reason });
    }
    this.pendingPastes.clear();

    for (const pending of this.pendingForeground.values()) {
      clearTimeout(pending.timer);
      pending.resolve(null);
    }
    this.pendingForeground.clear();

    for (const pending of this.pendingClipboardSeq.values()) {
      clearTimeout(pending.timer);
      pending.resolve(null);
    }
    this.pendingClipboardSeq.clear();
  }

  private send(payload: Record<string, unknown>): void {
    if (!this.proc || this.proc.killed || !this.proc.stdin.writable) return;
    try {
      this.proc.stdin.write(`${JSON.stringify(payload)}\n`);
    } catch {
      // Ignore broken pipe during shutdown
    }
  }

  public handleMessage(msg: Record<string, unknown>): void {
    const type = msg.type;
    if (type === 'ready') {
      this.ready = true;
      this.emit('ready');
      return;
    }
    if (type === 'error') {
      this.emit('error', new Error(String(msg.message ?? 'Unknown win32-bridge error')));
      return;
    }
    if (type === 'key') {
      const ev: BridgeKeyEvent = {
        key: msg.key === 'Escape' ? 'Escape' : 'Trigger',
        state: msg.state === 'up' ? 'up' : 'down',
        app: {
          processName: String(msg.appName ?? ''),
          windowTitle: String(msg.windowTitle ?? ''),
          pid: typeof msg.pid === 'number' ? msg.pid : undefined,
          windowId: typeof msg.windowId === 'string' ? msg.windowId : undefined,
          focusControlId:
            typeof msg.focusControlId === 'string' ? msg.focusControlId : undefined,
          windowBounds: parseWindowBounds(msg.windowBounds),
        },
      };
      this.emit('key', ev);
      return;
    }
    if (type === 'foreground') {
      const requestId = String(msg.requestId ?? '');
      const pending = this.pendingForeground.get(requestId);
      if (pending) {
        this.pendingForeground.delete(requestId);
        clearTimeout(pending.timer);
        const t = msg.target as Record<string, unknown> | undefined;
        if (t && typeof t.pid === 'number' && typeof t.windowId === 'string') {
          pending.resolve({
            pid: t.pid,
            windowId: t.windowId,
            focusControlId:
              typeof t.focusControlId === 'string' ? t.focusControlId : undefined,
            processName: String(t.processName ?? ''),
            windowTitle: typeof t.windowTitle === 'string' ? t.windowTitle : undefined,
            windowBounds: parseWindowBounds(t.windowBounds),
          });
        } else {
          pending.resolve(null);
        }
      }
      return;
    }
    if (type === 'clipboard_seq') {
      const requestId = String(msg.requestId ?? '');
      const pending = this.pendingClipboardSeq.get(requestId);
      if (pending) {
        this.pendingClipboardSeq.delete(requestId);
        clearTimeout(pending.timer);
        pending.resolve(typeof msg.seq === 'number' ? msg.seq : null);
      }
      return;
    }
    if (type === 'process_status') {
      const name = String(msg.name ?? '');
      const running = Boolean(msg.running);
      const resolvers = this.pendingProcessChecks.get(name);
      if (resolvers && resolvers.length > 0) {
        this.pendingProcessChecks.delete(name);
        for (const r of resolvers) r(running);
      }
      return;
    }
    if (type === 'ack' && msg.cmd === 'paste') {
      const requestId = String(msg.requestId ?? '');
      const pending = this.pendingPastes.get(requestId);
      if (!pending) {
        // Ignore stale or unknown ack
        return;
      }
      this.pendingPastes.delete(requestId);
      clearTimeout(pending.timer);
      const rawStatus = msg.status;
      const status: InjectionOutcome =
        rawStatus === 'sent' || rawStatus === 'not_sent' || rawStatus === 'uncertain'
          ? rawStatus
          : 'uncertain';
      pending.resolve({
        requestId,
        status,
        reason: typeof msg.reason === 'string' ? msg.reason : undefined,
      });
    }
  }
}
