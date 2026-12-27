import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const sourcePath = path.join(rootDir, 'src', 'native', 'Win32Bridge.cs');
const outDir = path.join(rootDir, 'dist', 'native');
const outExe = path.join(outDir, 'win32-bridge.exe');

const cscCandidates = [
  'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe',
  'C:\\Windows\\Microsoft.NET\\Framework\\v4.0.30319\\csc.exe',
];

const cscPath = cscCandidates.find((p) => fs.existsSync(p));
if (!cscPath) {
  console.error('[build-native] Could not find Windows csc.exe (.NET Framework 4.x).');
  process.exit(1);
}

fs.mkdirSync(outDir, { recursive: true });

console.log(`[build-native] Compiling ${sourcePath} -> ${outExe}`);
execFileSync(
  cscPath,
  [
    '/nologo',
    '/optimize+',
    '/target:exe',
    `/out:${outExe}`,
    sourcePath,
  ],
  { stdio: 'inherit' },
);
console.log('[build-native] Built win32-bridge.exe successfully.');
