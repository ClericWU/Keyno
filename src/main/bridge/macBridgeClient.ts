import { ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import readline from 'node:readline';
import { MacTriggerKey } from '../../shared/types';
import {
  BridgeKeyEvent,
  BridgePermissionStatus,
  PlatformBridge,
} from './platformBridge';

export class MacBridgeClient extends EventEmitter implements PlatformBridge {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private ready = false;
  private stopping = false;
  private pendingProcessChecks = new Map<string, Array<(running: boolean) => void>>();
  private pendingPasteResolvers: Array<() => void> = [];
  private pendingPermissionResolvers: Array<(status: BridgePermissionStatus) => void> = [];

  constructor(private readonly binaryPath: string) {
    super();
  }

  public isReady(): boolean {
    return this.ready;
  }

  public start(): void {
    if (this.proc) return;
    if (!fs.existsSync(this.binaryPath)) {
      this.emit(
        'error',
        new Error(
          `macOS bridge binary not found at ${this.binaryPath}. Run "npm run build:mac-bridge" on macOS.`,
        ),
      );
      return;
    }

    this.stopping = false;
    const child = spawn(this.binaryPath, [], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.proc = child;

    child.on('error', (err) => {
      this.ready = false;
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
        this.emit('log', `Invalid JSON from mac-bridge: ${trimmed}`);
      }
    });

    child.stderr.on('data', (chunk) => {
      this.emit('log', `[mac-bridge stderr] ${chunk.toString('utf8').trim()}`);
    });

    child.on('exit', (code) => {
      this.ready = false;
      this.proc = null;
      this.emit('exit', code);
      if (!this.stopping) {
        setTimeout(() => {
          if (!this.stopping) {
            this.start();
          }
        }, 1500);
      }
    });
  }

  public stop(): void {
    this.stopping = true;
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

  public setTriggerVk(_vk: number): void {
    // No-op on macOS
  }

  public setMacTriggerKey(key: MacTriggerKey): void {
    this.send({ cmd: 'set_trigger_key', key });
  }

  public checkProcess(name: string): Promise<boolean> {
    if (!this.proc || !this.ready) {
      return Promise.resolve(false);
    }
    const cleanName = name.replace(/\.app$/i, '').replace(/\.exe$/i, '');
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

  public checkPermissions(): Promise<BridgePermissionStatus> {
    if (!this.proc) {
      return Promise.resolve({ accessibilityGranted: false });
    }
    return new Promise<BridgePermissionStatus>((resolve) => {
      this.pendingPermissionResolvers.push(resolve);
      this.send({ cmd: 'check_permissions' });
      setTimeout(() => {
        const idx = this.pendingPermissionResolvers.indexOf(resolve);
        if (idx >= 0) {
          this.pendingPermissionResolvers.splice(idx, 1);
          resolve({ accessibilityGranted: this.ready });
        }
      }, 1500);
    });
  }

  public paste(): Promise<void> {
    if (!this.proc || !this.ready) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.pendingPasteResolvers.push(resolve);
      this.send({ cmd: 'paste' });
      setTimeout(() => {
        const idx = this.pendingPasteResolvers.indexOf(resolve);
        if (idx >= 0) {
          this.pendingPasteResolvers.splice(idx, 1);
          resolve();
        }
      }, 1000);
    });
  }

  private send(payload: Record<string, unknown>): void {
    if (!this.proc || this.proc.killed || !this.proc.stdin.writable) return;
    try {
      this.proc.stdin.write(`${JSON.stringify(payload)}\n`);
    } catch {
      // Ignore broken pipe during shutdown
    }
  }

  private handleMessage(msg: Record<string, unknown>): void {
    const type = msg.type;
    if (type === 'ready') {
      this.ready = true;
      this.emit('ready');
      return;
    }
    if (type === 'permission_status') {
      const granted = Boolean(msg.accessibilityGranted);
      const resolvers = this.pendingPermissionResolvers.splice(0);
      for (const r of resolvers) {
        r({ accessibilityGranted: granted });
      }
      return;
    }
    if (type === 'error') {
      this.emit('error', new Error(String(msg.message ?? 'Unknown mac-bridge error')));
      return;
    }
    if (type === 'key') {
      const ev: BridgeKeyEvent = {
        key: msg.key === 'Escape' ? 'Escape' : 'Trigger',
        state: msg.state === 'up' ? 'up' : 'down',
        app: {
          processName: String(msg.appName ?? ''),
          windowTitle: String(msg.windowTitle ?? ''),
        },
      };
      this.emit('key', ev);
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
      const resolvers = this.pendingPasteResolvers.splice(0);
      for (const r of resolvers) r();
    }
  }
}
