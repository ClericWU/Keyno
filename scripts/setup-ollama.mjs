import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const OLLAMA_MODEL = process.env.KEYNO_OLLAMA_MODEL || 'qwen3:4b-instruct-2507-q4_K_M';

function findOllamaBinary() {
  if (process.platform === 'win32') {
    const probe = spawnSync('where', ['ollama'], { encoding: 'utf8', windowsHide: true });
    if (probe.status === 0 && probe.stdout.trim()) {
      return probe.stdout.trim().split(/\r?\n/)[0].trim();
    }
    const candidate = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Ollama', 'ollama.exe');
    return fs.existsSync(candidate) ? candidate : null;
  }

  const probe = spawnSync('which', ['ollama'], { encoding: 'utf8' });
  if (probe.status === 0 && probe.stdout.trim()) {
    return probe.stdout.trim().split(/\r?\n/)[0].trim();
  }
  for (const c of [
    '/usr/local/bin/ollama',
    '/opt/homebrew/bin/ollama',
    '/Applications/Ollama.app/Contents/Resources/ollama',
    path.join(os.homedir(), 'Applications', 'Ollama.app', 'Contents', 'Resources', 'ollama'),
  ]) {
    if (fs.existsSync(c)) return c;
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

async function main() {
  console.log(`=== Keyno Optional Ollama Setup (${OLLAMA_MODEL}) ===\n`);
  const ollamaBin = findOllamaBinary();
  if (!ollamaBin) {
    console.error('[setup:ollama] Ollama not found. Please install Ollama from https://ollama.com or use Keyno in-app wizard.');
    process.exit(1);
  }

  console.log(`[setup:ollama] Using Ollama: ${ollamaBin}`);
  if (!(await isOllamaRunning())) {
    console.log('[setup:ollama] Starting Ollama server in background...');
    const child = spawn(ollamaBin, ['serve'], {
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
    console.error('[setup:ollama] Ollama server did not respond on http://127.0.0.1:11434');
    process.exit(1);
  }

  console.log(`[setup:ollama] Pulling ${OLLAMA_MODEL}...`);
  execFileSync(ollamaBin, ['pull', OLLAMA_MODEL], { stdio: 'inherit' });
  console.log('[setup:ollama] Done!');
}

main().catch((err) => {
  console.error('[setup:ollama] Fatal error:', err);
  process.exit(1);
});
