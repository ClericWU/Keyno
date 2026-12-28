import readline from 'node:readline';
import { AsrEngine } from './asrEngine';

const modelDir = process.argv[2] || '';
const engine = new AsrEngine(modelDir);

function emit(payload: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

const ok = engine.init();
const status = engine.getStatus();
emit({ type: 'status', ready: ok && status.ready, error: status.error });

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const msg = JSON.parse(trimmed) as Record<string, unknown>;
    if (msg.cmd === 'transcribe') {
      const id = String(msg.id ?? '');
      const sampleRate = Number(msg.sampleRate ?? 16000) || 16000;
      const b64 = String(msg.samplesBase64 ?? '');
      const t0 = Date.now();
      try {
        const rawBuf = Buffer.from(b64, 'base64');
        const aligned = new Uint8Array(rawBuf.byteLength);
        aligned.set(rawBuf);
        const samples = new Float32Array(aligned.buffer);
        const text = engine.transcribe(samples, sampleRate);
        emit({ type: 'result', id, text, decodeMs: Math.max(1, Date.now() - t0) });
      } catch (err) {
        emit({
          type: 'error',
          id,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    } else if (msg.cmd === 'init') {
      const initOk = engine.init();
      const st = engine.getStatus();
      emit({ type: 'status', ready: initOk && st.ready, error: st.error });
    } else if (msg.cmd === 'exit') {
      process.exit(0);
    }
  } catch {
    // Ignore malformed JSON
  }
});

rl.on('close', () => process.exit(0));
