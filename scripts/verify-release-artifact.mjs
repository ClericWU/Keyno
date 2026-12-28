import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        args[key] = true;
      } else {
        args[key] = next;
        i++;
      }
    }
  }
  return args;
}

function fail(msg) {
  console.error(`[verify-release] FAIL: ${msg}`);
  process.exit(1);
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  const expectedVersion = String(args.version || pkg.version).replace(/^v/i, '');
  const artifactPath = args.artifact ? path.resolve(args.artifact) : null;
  const unpackedDir = args['unpacked-dir'] ? path.resolve(args['unpacked-dir']) : null;
  const requireSigned = Boolean(args['require-signed']);

  if (pkg.version !== expectedVersion) {
    fail(`package.json version (${pkg.version}) does not match expected version (${expectedVersion})`);
  }

  if (!artifactPath || !fs.existsSync(artifactPath)) {
    fail(`Artifact not found: ${artifactPath}`);
  }

  const baseName = path.basename(artifactPath);
  if (!baseName.includes(expectedVersion)) {
    fail(`Artifact filename (${baseName}) does not contain expected version (${expectedVersion})`);
  }

  const stat = fs.statSync(artifactPath);
  if (stat.size <= 0) {
    fail(`Artifact is empty: ${artifactPath}`);
  }

  const digest = sha256File(artifactPath);
  console.log(`[verify-release] Artifact: ${baseName} (${(stat.size / 1024 / 1024).toFixed(1)} MB)`);
  console.log(`[verify-release] SHA256  : ${digest}`);

  if (args['checksum-out']) {
    fs.writeFileSync(path.resolve(args['checksum-out']), `${digest}  ${baseName}\n`, 'utf8');
  }

  if (process.platform === 'win32') {
    // Strip inherited PSModulePath (e.g. from pwsh in GitHub Actions) so Windows PowerShell 5.1
    // cleanly loads its own Microsoft.PowerShell.Security module.
    const cleanEnv = { ...process.env };
    delete cleanEnv.PSModulePath;
    const sigOut = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `(Get-AuthenticodeSignature -FilePath '${artifactPath.replace(/'/g, "''")}').Status.ToString()`,
      ],
      { encoding: 'utf8', env: cleanEnv },
    ).trim();
    console.log(`[verify-release] Windows Authenticode Status: ${sigOut}`);
    if (requireSigned && sigOut !== 'Valid') {
      fail(`Signed Windows release required, but Authenticode status is "${sigOut}"`);
    }
  } else if (process.platform === 'darwin') {
    try {
      execFileSync('codesign', ['--verify', '--deep', '--strict', artifactPath], { stdio: 'pipe' });
      console.log('[verify-release] macOS codesign status: Valid');
    } catch {
      console.log('[verify-release] macOS codesign status: Unsigned / Ad-hoc (expected for v0.2, requires xattr -cr)');
      if (requireSigned) {
        fail('Signed macOS release required, but codesign verification failed');
      }
    }
  }

  if (unpackedDir && fs.existsSync(unpackedDir)) {
    const resourcesDir =
      process.platform === 'darwin'
        ? path.join(unpackedDir, 'Keyno.app', 'Contents', 'Resources')
        : path.join(unpackedDir, 'resources');
    const senseVoiceDir = path.join(resourcesDir, 'models', 'sense-voice');
    const modelPath = path.join(senseVoiceDir, 'model.int8.onnx');
    const tokensPath = path.join(senseVoiceDir, 'tokens.txt');
    if (!fs.existsSync(modelPath) || !fs.existsSync(tokensPath)) {
      fail(`Unpacked SenseVoiceSmall files missing under ${senseVoiceDir}`);
    }

    const asrWorkerPath = path.join(
      resourcesDir,
      'app.asar.unpacked',
      'dist',
      'main',
      'pipeline',
      'asrWorker.js',
    );
    if (!fs.existsSync(asrWorkerPath)) {
      fail(`Unpacked asrWorker.js missing at ${asrWorkerPath}`);
    }

    if (process.platform === 'darwin') {
      const macBridgePath = path.join(resourcesDir, 'native', 'mac-bridge');
      if (!fs.existsSync(macBridgePath)) {
        fail(`Unpacked mac-bridge missing at ${macBridgePath}`);
      }
      fs.accessSync(macBridgePath, fs.constants.X_OK);
      const fileOut = execFileSync('file', [macBridgePath], { encoding: 'utf8' });
      if (!fileOut.includes('arm64')) {
        fail(`mac-bridge is not arm64: ${fileOut.trim()}`);
      }
      console.log(`[verify-release] Verified mac-bridge arm64 executable: ${macBridgePath}`);
    } else if (process.platform === 'win32') {
      const winBridgePath = path.join(
        resourcesDir,
        'app.asar.unpacked',
        'dist',
        'main',
        'win32BridgeWorker.js',
      );
      if (!fs.existsSync(winBridgePath)) {
        fail(`Unpacked win32BridgeWorker.js missing at ${winBridgePath}`);
      }
    }

    // Verify SenseVoiceSmall model loads cleanly from unpacked resources
    const { AsrEngine } = require(path.join(rootDir, 'dist', 'main', 'pipeline', 'asrEngine.js'));
    const asr = new AsrEngine(senseVoiceDir);
    if (!asr.init()) {
      fail(`Failed to initialize SenseVoiceSmall from unpacked dir: ${asr.getStatus().error}`);
    }
    console.log(`[verify-release] Verified SenseVoiceSmall loadable from ${senseVoiceDir}`);
  }

  console.log('[verify-release] PASS');
}

main();
