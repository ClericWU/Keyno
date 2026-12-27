import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface AsrEngineStatus {
  ready: boolean;
  error: string | null;
  modelDir: string;
}

interface SherpaRecognizer {
  createStream(): SherpaStream;
  decode(stream: SherpaStream): void;
  getResult(stream: SherpaStream): { text?: string };
}

interface SherpaStream {
  acceptWaveform(input: { sampleRate: number; samples: Float32Array }): void;
}

interface SherpaModule {
  OfflineRecognizer: new (config: Record<string, unknown>) => SherpaRecognizer;
}

export function cleanSenseVoiceOutput(text: string): string {
  return (text || '')
    .replace(/<\|[^|]+\|>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export class AsrEngine {
  private recognizer: SherpaRecognizer | null = null;
  private lastError: string | null = null;

  constructor(private readonly modelDir: string) {}

  public getStatus(): AsrEngineStatus {
    return {
      ready: this.recognizer !== null,
      error: this.lastError,
      modelDir: this.modelDir,
    };
  }

  public init(): boolean {
    if (this.recognizer) return true;

    const modelPath = path.join(this.modelDir, 'model.int8.onnx');
    const tokensPath = path.join(this.modelDir, 'tokens.txt');

    if (!fs.existsSync(modelPath) || !fs.existsSync(tokensPath)) {
      this.lastError = `未找到 SenseVoiceSmall 模型文件（需要 ${modelPath} 与 ${tokensPath}），请先运行 npm run setup`;
      return false;
    }

    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const sherpa = require('sherpa-onnx-node') as SherpaModule;
      const cpuCount = Math.max(2, Math.min(6, Math.floor(os.cpus().length / 2)));

      this.recognizer = new sherpa.OfflineRecognizer({
        featConfig: {
          sampleRate: 16000,
          featureDim: 80,
        },
        modelConfig: {
          senseVoice: {
            model: modelPath,
            language: '',
            useItn: 1,
          },
          tokens: tokensPath,
          numThreads: cpuCount,
          provider: 'cpu',
          debug: 0,
        },
      });
      this.lastError = null;
      return true;
    } catch (err) {
      this.recognizer = null;
      this.lastError = err instanceof Error ? err.message : String(err);
      return false;
    }
  }

  public transcribe(samples: Float32Array, sampleRate = 16000): string {
    if (!this.recognizer && !this.init()) {
      throw new Error(this.lastError || 'ASR engine is not initialized');
    }
    if (!samples || samples.length === 0) {
      return '';
    }

    const stream = this.recognizer!.createStream();
    stream.acceptWaveform({ sampleRate, samples });
    this.recognizer!.decode(stream);
    const result = this.recognizer!.getResult(stream);
    return cleanSenseVoiceOutput(result?.text ?? '');
  }
}
