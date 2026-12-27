import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const modelsDir = path.join(rootDir, 'models', 'sense-voice');
const OLLAMA_MODEL = 'qwen3:4b-instruct-2507-q4_K_M';

const ARCHIVE_NAME = 'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17.tar.bz2';
const EXTRACTED_DIR = 'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17';

const SENSE_VOICE_URLS = [
  // ModelScope mirror (fast in mainland China)
  `https://modelscope.cn/models/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17/resolve/master/model.int8.onnx`,
  // GitHub Release archive fallback
  `https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/${ARCHIVE_NAME}`,
];

function runBuildNative() {
  console.log('\n[1/3] Compiling Win32Bridge.cs...');
  execFileSync(process.execPath, [path.join(__dirname, 'build-native.mjs')], {
    stdio: 'inherit',
  });
}

async function downloadFile(url, destPath) {
  console.log(`[setup] Downloading ${url}`);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
  const totalBytes = Number(res.headers.get('content-length') || 0);
  const fileStream = fs.createWriteStream(destPath);
  const reader = res.body.getReader();
  let downloaded = 0;
  let lastLog = Date.now();

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    fileStream.write(Buffer.from(value));
    downloaded += value.byteLength;
    if (Date.now() - lastLog > 2000) {
      const mb = (downloaded / 1024 / 1024).toFixed(1);
      const pct = totalBytes > 0 ? ` (${Math.round((downloaded / totalBytes) * 100)}%)` : '';
      console.log(`  ... ${mb} MB${pct}`);
      lastLog = Date.now();
    }
  }
  await new Promise((resolve, reject) => {
    fileStream.end(() => resolve());
    fileStream.on('error', reject);
  });
  console.log(`[setup] Saved ${(downloaded / 1024 / 1024).toFixed(1)} MB -> ${destPath}`);
}

async function ensureSenseVoiceModel() {
  console.log('\n[2/3] Checking SenseVoiceSmall INT8 ONNX model...');
  const modelPath = path.join(modelsDir, 'model.int8.onnx');
  const tokensPath = path.join(modelsDir, 'tokens.txt');

  if (fs.existsSync(modelPath) && fs.existsSync(tokensPath)) {
    console.log(`[setup] SenseVoiceSmall already present in ${modelsDir}`);
    return;
  }

  fs.mkdirSync(modelsDir, { recursive: true });

  // Attempt 1: direct files from ModelScope or HF mirror
  const directPairs = [
    {
      name: 'ModelScope',
      model: 'https://modelscope.cn/models/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/master/model.int8.onnx',
      tokens: 'https://modelscope.cn/models/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/master/tokens.txt',
      wav: 'https://modelscope.cn/models/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/master/test_wavs/zh.wav',
    },
    {
      name: 'HF-Mirror',
      model: 'https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/model.int8.onnx',
      tokens: 'https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/tokens.txt',
      wav: 'https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/test_wavs/zh.wav',
    },
  ];

  for (const mirror of directPairs) {
    try {
      console.log(`[setup] Trying ${mirror.name} direct download...`);
      await downloadFile(mirror.tokens, tokensPath);
      await downloadFile(mirror.model, modelPath);
      try {
        await downloadFile(mirror.wav, path.join(modelsDir, 'test-zh.wav'));
      } catch {
        // Optional test wav
      }
      console.log(`[setup] SenseVoiceSmall ready from ${mirror.name}.`);
      return;
    } catch (err) {
      console.warn(`[setup] ${mirror.name} failed: ${err.message}`);
      if (fs.existsSync(modelPath)) fs.unlinkSync(modelPath);
    }
  }

  // Attempt 2: GitHub Release tar.bz2 archive
  const archivePath = path.join(modelsDir, ARCHIVE_NAME);
  try {
    await downloadFile(SENSE_VOICE_URLS[1], archivePath);
    console.log('[setup] Extracting tar.bz2 archive...');
    execFileSync('tar', ['-xjf', archivePath, '-C', modelsDir], { stdio: 'inherit' });
    const extracted = path.join(modelsDir, EXTRACTED_DIR);
    fs.copyFileSync(path.join(extracted, 'model.int8.onnx'), modelPath);
    fs.copyFileSync(path.join(extracted, 'tokens.txt'), tokensPath);
    const zhWav = path.join(extracted, 'test_wavs', 'zh.wav');
    if (fs.existsSync(zhWav)) {
      fs.copyFileSync(zhWav, path.join(modelsDir, 'test-zh.wav'));
    }
    fs.rmSync(extracted, { recursive: true, force: true });
    fs.rmSync(archivePath, { force: true });
    console.log('[setup] SenseVoiceSmall ready from GitHub Release.');
  } catch (err) {
    console.error(`[setup] Failed to download SenseVoiceSmall: ${err.message}`);
    process.exit(1);
  }
}

function findOllamaExe() {
  const probe = spawnSync('where', ['ollama'], { encoding: 'utf8' });
  if (probe.status === 0 && probe.stdout.trim()) {
    return probe.stdout.trim().split(/\r?\n/)[0].trim();
  }
  const localAppData = process.env.LOCALAPPDATA || '';
  const defaultPath = path.join(localAppData, 'Programs', 'Ollama', 'ollama.exe');
  if (fs.existsSync(defaultPath)) {
    return defaultPath;
  }
  return null;
}

async function isOllamaRunning() {
  try {
    const res = await fetch('http://127.0.0.1:11434/api/tags');
    return res.ok;
  } catch {
    return false;
  }
}

async function ensureOllamaAndModel() {
  console.log('\n[3/3] Checking Ollama and Qwen3-4B non-thinking model...');
  let ollamaExe = findOllamaExe();

  if (!ollamaExe) {
    console.log('[setup] Ollama not found. Installing via winget...');
    const res = spawnSync(
      'winget',
      [
        'install',
        '--id',
        'Ollama.Ollama',
        '-e',
        '--accept-source-agreements',
        '--accept-package-agreements',
      ],
      { stdio: 'inherit' },
    );
    if (res.status !== 0) {
      console.error('[setup] winget install Ollama.Ollama failed. Please install Ollama manually from https://ollama.com');
      process.exit(1);
    }
    ollamaExe = findOllamaExe();
    if (!ollamaExe) {
      console.error('[setup] Ollama installed but executable not found in PATH yet. Please restart terminal and re-run npm run setup.');
      process.exit(1);
    }
  }

  console.log(`[setup] Using Ollama: ${ollamaExe}`);

  if (!(await isOllamaRunning())) {
    console.log('[setup] Starting Ollama server in background...');
    const child = spawn(ollamaExe, ['serve'], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();

    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 500));
      if (await isOllamaRunning()) break;
    }
  }

  if (!(await isOllamaRunning())) {
    console.error('[setup] Ollama server did not respond on http://127.0.0.1:11434');
    process.exit(1);
  }

  console.log(`[setup] Pulling ${OLLAMA_MODEL} (if not already cached)...`);
  execFileSync(ollamaExe, ['pull', OLLAMA_MODEL], { stdio: 'inherit' });
  console.log('[setup] All local models are ready!');
}

async function main() {
  await ensureSenseVoiceModel();
  await ensureOllamaAndModel();
}

main().catch((err) => {
  console.error('[setup] Fatal error:', err);
  process.exit(1);
});
