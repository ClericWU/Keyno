import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { evaluateSpeechGate } from '../src/main/pipeline/speechGate';

function stationaryNoise(n: number): Float32Array {
  let seed = 42;
  return Float32Array.from({ length: n }, () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return 0.05 * (seed / 4294967296 - 0.5);
  });
}

function steadyHum(n: number, freqHz: number, amp = 0.03, sampleRate = 16000): Float32Array {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = amp * Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
  }
  return out;
}

/**
 * Generates a realistic synthetic voiced utterance (fundamental + harmonics with
 * syllable attack/sustain/decay envelope), optionally surrounded by background noise.
 */
function syntheticVoicedUtterance(options: {
  totalSamples: number;
  speechStart: number;
  speechEnd: number;
  amplitude: number;
  noiseAmp?: number;
  sampleRate?: number;
}): Float32Array {
  const sr = options.sampleRate ?? 16000;
  const out = new Float32Array(options.totalSamples);
  let seed = 1337;
  const noiseAmp = options.noiseAmp ?? 0;

  for (let i = 0; i < options.totalSamples; i++) {
    let val = 0;
    if (noiseAmp > 0) {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      val += noiseAmp * (seed / 4294967296 - 0.5);
    }
    if (i >= options.speechStart && i < options.speechEnd) {
      const pos = (i - options.speechStart) / Math.max(1, options.speechEnd - options.speechStart);
      // Syllable envelope (rise -> peak -> dip -> peak -> decay)
      const env = Math.sin(Math.PI * pos) * (0.65 + 0.35 * Math.sin(2 * Math.PI * 3 * pos));
      const t = i / sr;
      // Pitch contour 160 -> 210 Hz + formants
      const f0 = 160 + 50 * pos;
      const voiced =
        0.55 * Math.sin(2 * Math.PI * f0 * t) +
        0.3 * Math.sin(2 * Math.PI * f0 * 2.5 * t) +
        0.15 * Math.sin(2 * Math.PI * f0 * 5.0 * t);
      val += options.amplitude * env * voiced;
    }
    out[i] = val;
  }
  return out;
}

describe('evaluateSpeechGate (B02)', () => {
  it('blocks all-zero PCM across all required lengths', () => {
    for (const len of [0, 400, 2048, 4096, 8192, 16000, 16384, 32768, 80000, 81920]) {
      const res = evaluateSpeechGate(new Float32Array(len), 16000);
      expect(res.hasSpeech, `expected all-zero length ${len} to be blocked`).toBe(false);
    }
  });

  it('blocks invalid waveforms (NaN / Infinity) and constant DC offset', () => {
    const withNaN = new Float32Array(16000);
    withNaN[100] = Number.NaN;
    expect(evaluateSpeechGate(withNaN, 16000).hasSpeech).toBe(false);

    const dc = new Float32Array(16000).fill(0.05);
    expect(evaluateSpeechGate(dc, 16000).hasSpeech).toBe(false);
  });

  it('blocks stationary broadband noise across 16384, 32768, and 81920 samples (review counterexample)', () => {
    for (const len of [16384, 32768, 81920]) {
      const res = evaluateSpeechGate(stationaryNoise(len), 16000);
      expect(res.hasSpeech, `expected stationaryNoise(${len}) to be blocked`).toBe(false);
    }
  });

  it('blocks steady mains hum (50Hz, 60Hz, 120Hz) and steady 440Hz tone', () => {
    for (const freq of [50, 60, 120, 440]) {
      const res = evaluateSpeechGate(steadyHum(32000, freq, 0.03), 16000);
      expect(res.hasSpeech, `expected steady ${freq}Hz hum to be blocked`).toBe(false);
    }
  });

  it('passes quiet short utterances ("好" / "收到" / "OK") with background noise', () => {
    // 0.35s quiet voiced burst inside 1.0s clip with subtle background noise
    const quietShort = syntheticVoicedUtterance({
      totalSamples: 16000,
      speechStart: 4000,
      speechEnd: 9600,
      amplitude: 0.018,
      noiseAmp: 0.002,
    });
    const res = evaluateSpeechGate(quietShort, 16000);
    expect(res.hasSpeech).toBe(true);
    expect(res.activeFrames).toBeGreaterThanOrEqual(3);
  });

  it('passes full-utterance short clips where speech fills the entire buffer', () => {
    // Speech fills almost the entire 0.5s clip (no quiet silence margin)
    const fullUtterance = syntheticVoicedUtterance({
      totalSamples: 8000,
      speechStart: 0,
      speechEnd: 8000,
      amplitude: 0.04,
      noiseAmp: 0,
    });
    const res = evaluateSpeechGate(fullUtterance, 16000);
    expect(res.hasSpeech).toBe(true);
  });

  it('passes real Chinese speech sample (models/sense-voice/test-zh.wav) when present', () => {
    const wavPath = path.resolve(__dirname, '..', 'models', 'sense-voice', 'test-zh.wav');
    if (!fs.existsSync(wavPath)) return;

    const buf = fs.readFileSync(wavPath);
    const sampleRate = buf.readUInt32LE(24);
    let offset = 12;
    let samples = new Float32Array(0);
    while (offset + 8 <= buf.length) {
      const chunkId = buf.toString('ascii', offset, offset + 4);
      const chunkSize = buf.readUInt32LE(offset + 4);
      if (chunkId === 'data') {
        const start = offset + 8;
        const end = Math.min(buf.length, start + chunkSize);
        const count = Math.floor((end - start) / 2);
        samples = new Float32Array(count);
        for (let i = 0; i < count; i++) {
          samples[i] = buf.readInt16LE(start + i * 2) / 32768;
        }
        break;
      }
      offset += 8 + chunkSize;
    }

    const res = evaluateSpeechGate(samples, sampleRate);
    expect(res.hasSpeech).toBe(true);
  });
});
