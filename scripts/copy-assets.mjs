import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const srcRendererDir = path.join(rootDir, 'src', 'renderer');
const distRendererDir = path.join(rootDir, 'dist', 'renderer');

fs.mkdirSync(distRendererDir, { recursive: true });

if (fs.existsSync(srcRendererDir)) {
  for (const entry of fs.readdirSync(srcRendererDir)) {
    if (entry.endsWith('.html') || entry.endsWith('.css')) {
      fs.copyFileSync(
        path.join(srcRendererDir, entry),
        path.join(distRendererDir, entry),
      );
    }
  }
}

// Wrap compiled renderer JS files as classic IIFEs (removing trailing `export {};`)
// so they run reliably via <script defer> under file:// in Electron without CORS issues.
if (fs.existsSync(distRendererDir)) {
  for (const entry of fs.readdirSync(distRendererDir)) {
    if (!entry.endsWith('.js')) continue;
    const filePath = path.join(distRendererDir, entry);
    let code = fs.readFileSync(filePath, 'utf8');
    if (code.startsWith('(function () {')) continue;
    code = code.replace(/^\s*export\s*\{\s*\}\s*;\s*$/gm, '');
    fs.writeFileSync(filePath, `(function () {\n${code}\n})();\n`, 'utf8');
  }
}

console.log('[copy-assets] Renderer assets copied and scripts wrapped for file://');
