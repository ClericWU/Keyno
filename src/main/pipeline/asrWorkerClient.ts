import { ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import readline from 'node:readline';
import { AsrEngineStatus } from './asrEngine';

export interface AsrTranscribeResult {
  text: string;
  queueWaitMs: number;
  decodeMs: number;
}

export interface AsrWorkerClientOptions {
  workerScriptPath: string;
  modelDir: string;
  maxQueueSize?: number;
  decodeTimeoutMs?: number;
  execPath?: string;
}

interface QueuedRequest {
  id: string;
  samplesBase64: string;
  sampleRate: number;
  enqueuedAt: number;
  startedAt?: number;
  timeoutMs: number;
  signal?: AbortSignal;
  onAbort?: () => void;
  timer?: ReturnType<typeof setTimeout>;
  resolve: (res: AsrTranscribeResult) => void;
  reject: (err: Error) => void;
}

export class AsrWorkerClient {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private ready = false;
  private lastError: string | null = null;
  private stopping = false;
  private active: QueuedRequest | null = null;
  private queue: QueuedRequest[] = [];
  private readonly maxQueueSize: number;
  private readonly decodeTimeoutMs: number;
  private readonly execPath: string;

  constructor(private readonly options: AsrWorkerClientOptions) {
    this.maxQueueSize = options.maxQueueSize ?? 4;
    this.decodeTimeoutMs = options.decodeTimeoutMs ?? 30000;
    this.execPath = options.execPath ?? process.execPath;
  }

  public getStatus(): AsrEngineStatus {
    return {
      ready: this.ready,
      error: this.lastError,
      modelDir: this.options.modelDir,
    };
  }

  public start(): void {
    if (this.proc) return;
    if (!fs.existsSync(this.options.workerScriptPath)) {
      this.ready = false;
      this.lastError = `ASR worker not found at ${this.options.workerScriptPath}`;
      return;
    }

    this.stopping = false;
    const child = spawn(this.execPath, [this.options.workerScriptPath, this.options.modelDir], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
      },
    });
    this.proc = child;

    const rl = readline.createInterface({ input: child.stdout });
    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const msg = JSON.parse(trimmed) as Record<string, unknown>;
        this.handleMessage(msg);
      } catch {
        // ignore non-JSON output
      }
    });

    child.on('error', (err) => {
      this.ready = false;
      this.lastError = err.message;
      this.rejectActive(new Error(`ASR worker error: ${err.message}`));
    });

    child.on('exit', (code) => {
      if (this.proc === child) {
        this.proc = null;
      }
      this.ready = false;
      if (this.active) {
        this.rejectActive(new Error(`ASR worker exited unexpectedly (code=${code ?? 'null'})`));
      }
      if (!this.stopping) {
        // Restart immediately so queued requests can proceed
        this.start();
      }
    });
  }

  public stop(): void {
    this.stopping = true;
    this.rejectActive(new Error('ASR worker stopped'));
    while (this.queue.length > 0) {
      const req = this.queue.shift()!;
      this.cleanupRequestListeners(req);
      req.reject(new Error('ASR worker stopped'));
    }
    if (this.proc) {
      const p = this.proc;
      this.proc = null;
      this.ready = false;
      try {
        p.stdin.write(`${JSON.stringify({ cmd: 'exit' })}\n`);
      } catch {
        // ignore
      }
      setTimeout(() => {
        if (!p.killed) p.kill();
      }, 200);
    }
  }

  public transcribe(
    samples: Float32Array,
    sampleRate = 16000,
    opts?: { signal?: AbortSignal; timeoutMs?: number },
  ): Promise<AsrTranscribeResult> {
    if (!samples || samples.length === 0) {
      return Promise.resolve({ text: '', queueWaitMs: 0, decodeMs: 0 });
    }
    if (opts?.signal?.aborted) {
      return Promise.reject(new Error('ASR request aborted'));
    }
    if (this.queue.length >= this.maxQueueSize) {
      return Promise.reject(new Error('ASR 转写队列已满，请稍后再试'));
    }

    if (!this.proc && !this.stopping) {
      this.start();
    }

    const id = crypto.randomUUID();
    const buf = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
    const samplesBase64 = buf.toString('base64');

    return new Promise<AsrTranscribeResult>((resolve, reject) => {
      const req: QueuedRequest = {
        id,
        samplesBase64,
        sampleRate,
        enqueuedAt: Date.now(),
        timeoutMs: opts?.timeoutMs ?? this.decodeTimeoutMs,
        signal: opts?.signal,
        resolve,
        reject,
      };

      if (opts?.signal) {
        const onAbort = () => {
          if (this.active?.id === req.id) {
            // Kill stuck/sync-decoding worker so next session B is not blocked
            this.rejectActive(new Error('ASR request aborted'));
            this.restartWorkerNow();
          } else {
            const idx = this.queue.indexOf(req);
            if (idx >= 0) {
              this.queue.splice(idx, 1);
              this.cleanupRequestListeners(req);
              req.reject(new Error('ASR request aborted'));
            }
          }
        };
        req.onAbort = onAbort;
        opts.signal.addEventListener('abort', onAbort, { once: true });
      }

      this.queue.push(req);
      this.pumpQueue();
    });
  }

  private pumpQueue(): void {
    if (this.active || !this.proc || !this.ready || this.queue.length === 0) {
      return;
    }

    const next = this.queue.shift()!;
    if (next.signal?.aborted) {
      this.cleanupRequestListeners(next);
      next.reject(new Error('ASR request aborted'));
      this.pumpQueue();
      return;
    }

    this.active = next;
    next.startedAt = Date.now();
    next.timer = setTimeout(() => {
      if (this.active?.id !== next.id) return;
      this.rejectActive(new Error('ASR 解码超时，已重置语音识别进程'));
      this.restartWorkerNow();
    }, next.timeoutMs);

    try {
      this.proc.stdin.write(
        `${JSON.stringify({
          cmd: 'transcribe',
          id: next.id,
          samplesBase64: next.samplesBase64,
          sampleRate: next.sampleRate,
        })}\n`,
      );
    } catch (err) {
      this.rejectActive(err instanceof Error ? err : new Error(String(err)));
      this.restartWorkerNow();
    }
  }

  private restartWorkerNow(): void {
    if (this.stopping) return;
    if (this.proc) {
      const old = this.proc;
      this.proc = null;
      this.ready = false;
      try {
        old.kill();
      } catch {
        // ignore
      }
    }
    this.start();
  }

  private handleMessage(msg: Record<string, unknown>): void {
    if (msg.type === 'status') {
      this.ready = Boolean(msg.ready);
      this.lastError = typeof msg.error === 'string' ? msg.error : null;
      if (this.ready) {
        this.pumpQueue();
      }
      return;
    }

    if (msg.type === 'result') {
      const id = String(msg.id ?? '');
      if (!this.active || this.active.id !== id) return;
      const req = this.active;
      this.active = null;
      this.cleanupRequestListeners(req);
      const queueWaitMs = Math.max(0, (req.startedAt ?? Date.now()) - req.enqueuedAt);
      const decodeMs =
        typeof msg.decodeMs === 'number'
          ? msg.decodeMs
          : Math.max(1, Date.now() - (req.startedAt ?? Date.now()));
      req.resolve({
        text: String(msg.text ?? ''),
        queueWaitMs,
        decodeMs,
      });
      this.pumpQueue();
      return;
    }

    if (msg.type === 'error') {
      const id = String(msg.id ?? '');
      if (this.active && this.active.id === id) {
        this.rejectActive(new Error(String(msg.message ?? 'ASR worker error')));
        this.pumpQueue();
      }
    }
  }

  private rejectActive(err: Error): void {
    if (!this.active) return;
    const req = this.active;
    this.active = null;
    this.cleanupRequestListeners(req);
    req.reject(err);
  }

  private cleanupRequestListeners(req: QueuedRequest): void {
    if (req.timer) {
      clearTimeout(req.timer);
      req.timer = undefined;
    }
    if (req.signal && req.onAbort) {
      req.signal.removeEventListener('abort', req.onAbort);
      req.onAbort = undefined;
    }
  }
}
