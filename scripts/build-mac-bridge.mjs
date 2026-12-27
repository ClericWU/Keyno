import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

if (process.platform !== 'darwin') {
  console.log('[build-mac-bridge] Skipping Swift compilation on non-macOS host.');
  process.exit(0);
}

const srcFile = path.join(rootDir, 'src', 'native', 'MacBridge.swift');
const outDir = path.join(rootDir, 'dist', 'native');
const outBin = path.join(outDir, 'mac-bridge');

fs.mkdirSync(outDir, { recursive: true });
console.log(`[build-mac-bridge] Compiling ${srcFile} -> ${outBin}`);

execFileSync('swiftc', ['-O', srcFile, '-o', outBin], {
  stdio: 'inherit',
});
fs.chmodSync(outBin, 0o755);

console.log('[build-mac-bridge] Done.');
