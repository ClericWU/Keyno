import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function main() {
  console.log('=== Keyno Offline Base Setup (Cross-Platform) ===\n');

  console.log('[1/2] Ensuring SenseVoiceSmall INT8 ONNX model...');
  execFileSync(process.execPath, [path.join(__dirname, 'download-asr-model.mjs')], {
    stdio: 'inherit',
  });

  if (process.platform === 'darwin') {
    console.log('\n[2/2] Compiling macOS native bridge (dist/native/mac-bridge)...');
    execFileSync(process.execPath, [path.join(__dirname, 'build-mac-bridge.mjs')], {
      stdio: 'inherit',
    });
  } else {
    console.log('\n[2/2] Windows uses koffi + win32BridgeWorker.js (built via npm run build:ts).');
  }

  console.log('\n[setup] Offline base setup complete!');
  console.log('[setup] Optional: run "npm run setup:ollama" if you want CLI setup for local Ollama polishing.');
}

main().catch((err) => {
  console.error('[setup] Fatal error:', err);
  process.exit(1);
});
