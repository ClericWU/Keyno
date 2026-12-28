import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AsrWorkerClient } from '../src/main/pipeline/asrWorkerClient';

const tempDirs: string[] = [];

function createFakeWorkerScript(body: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keyno-asr-worker-'));
  tempDirs.push(dir);
  const scriptPath = path.join(dir, 'fakeWorker.js');
  fs.writeFileSync(scriptPath, body, 'utf8');
  return scriptPath;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('AsrWorkerClient (B07)', () => {
  it('transcribes off-main-thread, recovers from blocked decode timeout by restarting worker, and serves next request B', async () => {
    const workerScript = createFakeWorkerScript(`
      const readline = require('node:readline');
      process.stdout.write(JSON.stringify({ type: 'status', ready: true, error: null }) + '\\n');
      const rl = readline.createInterface({ input: process.stdin });
      rl.on('line', (line) => {
        const msg = JSON.parse(line);
        if (msg.cmd === 'transcribe') {
          const buf = Buffer.from(msg.samplesBase64, 'base64');
          const arr = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
          if (arr[0] === 999) {
            // Simulate hung synchronous decode (never replies)
            return;
          }
          process.stdout.write(JSON.stringify({
            type: 'result',
            id: msg.id,
            text: 'decoded-' + arr.length,
            decodeMs: 5,
          }) + '\\n');
        } else if (msg.cmd === 'exit') {
          process.exit(0);
        }
      });
    `);

    const client = new AsrWorkerClient({
      workerScriptPath: workerScript,
      modelDir: 'mock',
      decodeTimeoutMs: 120,
      maxQueueSize: 2,
    });

    try {
      client.start();

      // Request A hangs -> times out and forces worker restart
      const hungSamples = new Float32Array([999, 0, 0, 0]);
      const normalSamples = new Float32Array([1, 2, 3, 4]);

      const pA = client.transcribe(hungSamples, 16000, { timeoutMs: 120 });
      const pB = client.transcribe(normalSamples, 16000, { timeoutMs: 2000 });

      await expect(pA).rejects.toThrow(/超时/);
      const resB = await pB;
      expect(resB.text).toBe('decoded-4');
      expect(resB.decodeMs).toBeGreaterThanOrEqual(1);
      expect(resB.queueWaitMs).toBeGreaterThanOrEqual(0);
    } finally {
      client.stop();
    }
  });

  it('rejects when queue is full and supports aborting queued requests', async () => {
    const workerScript = createFakeWorkerScript(`
      const readline = require('node:readline');
      process.stdout.write(JSON.stringify({ type: 'status', ready: true, error: null }) + '\\n');
      const rl = readline.createInterface({ input: process.stdin });
      rl.on('line', (line) => {
        const msg = JSON.parse(line);
        if (msg.cmd === 'exit') process.exit(0);
      });
    `);

    const client = new AsrWorkerClient({
      workerScriptPath: workerScript,
      modelDir: 'mock',
      maxQueueSize: 1,
    });

    try {
      client.start();
      const ac = new AbortController();
      const p1 = client.transcribe(new Float32Array([1, 2]), 16000, { signal: ac.signal });
      const p2 = client.transcribe(new Float32Array([3, 4]), 16000);
      await expect(p2).rejects.toThrow(/队列已满/);

      ac.abort();
      await expect(p1).rejects.toThrow(/aborted/i);
    } finally {
      client.stop();
    }
  });
});
