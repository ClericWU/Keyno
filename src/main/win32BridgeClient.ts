import { ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import readline from 'node:readline';
import { MacTriggerKey } from '../shared/types';
import {
  BridgeKeyEvent,
  BridgePermissionStatus,
  PlatformBridge,
} from './bridge/platformBridge';

export type { BridgeKeyEvent };

export class Win32BridgeClient extends EventEmitter implements PlatformBridge {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private ready = false;
  private stopping = false;
  private pendingProcessChecks = new Map<string, Array<(running: boolean) => void>>();
  private pendingPasteResolvers: Array<() => void> = [];

  constructor(private readonly workerScriptPath: string) {
    super();
  }

  public isReady(): boolean {
    return this.ready;
  }

  public start(): void {
    if (this.proc) return;
    if (!fs.existsSync(this.workerScriptPath)) {
      this.emit('error', new Error(`Win32 bridge worker not found at ${this.workerScriptPath}. Run "npm run build" first.`));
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
      this.emit('error', err);
    });

    const rl = readline.createInterface({ input: child.stdout });
    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const msg = JSON.parse(trimmed);
        this.handleMessage(msg);
      } catch (err) {
        this.emit('log', `Invalid JSON from win32-bridge: ${trimmed}`);
      }
    });

    child.stderr.on('data', (chunk) => {
      this.emit('log', `[win32-bridge stderr] ${chunk.toString('utf8').trim()}`);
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
        }, 1000);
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
