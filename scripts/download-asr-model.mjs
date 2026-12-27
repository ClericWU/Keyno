import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const modelsDir = path.join(rootDir, 'models', 'sense-voice');

const ARCHIVE_NAME = 'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17.tar.bz2';
const EXTRACTED_DIR = 'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17';
const GITHUB_ARCHIVE_URL = `https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/${ARCHIVE_NAME}`;

async function downloadFile(url, destPath) {
  console.log(`[asr-model] Downloading ${url}`);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok || !res.body) {
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
  const out = fs.createWriteStream(destPath);
  const reader = res.body.getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    out.write(Buffer.from(value));
  }
  await new Promise((resolve, reject) => {
    out.end(() => resolve());
    out.on('error', reject);
  });
}

async function main() {
  const modelPath = path.join(modelsDir, 'model.int8.onnx');
  const tokensPath = path.join(modelsDir, 'tokens.txt');

  if (fs.existsSync(modelPath) && fs.existsSync(tokensPath)) {
    console.log(`[asr-model] SenseVoiceSmall already present in ${modelsDir}`);
    return;
  }

  fs.mkdirSync(modelsDir, { recursive: true });

  const archivePath = path.join(modelsDir, ARCHIVE_NAME);
  await downloadFile(GITHUB_ARCHIVE_URL, archivePath);
  console.log('[asr-model] Extracting archive...');
  execFileSync('tar', ['-xjf', archivePath, '-C', modelsDir], { stdio: 'inherit' });

  const extracted = path.join(modelsDir, EXTRACTED_DIR);
  fs.copyFileSync(path.join(extracted, 'model.int8.onnx'), modelPath);
  fs.copyFileSync(path.join(extracted, 'tokens.txt'), tokensPath);
  fs.rmSync(extracted, { recursive: true, force: true });
  fs.rmSync(archivePath, { force: true });
  console.log('[asr-model] SenseVoiceSmall ready.');
}

main().catch((err) => {
  console.error('[asr-model] Failed:', err);
  process.exit(1);
});
