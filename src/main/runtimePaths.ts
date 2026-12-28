import fs from 'node:fs';
import path from 'node:path';

export interface RuntimePathContext {
  isPackaged: boolean;
  resourcesPath: string;
  mainDir: string; // typically __dirname of dist/main
  platform?: NodeJS.Platform;
}

export interface ResolvedRuntimePaths {
  projectRoot: string;
  senseVoiceDir: string;
  win32BridgeWorkerJs: string;
  asrWorkerJs: string;
  macBridgeBinary: string;
  rendererDir: string;
  preloadDir: string;
  appIconPath: string | null;
}

export function resolveUnpackedPath(filePath: string): string {
  const normalized = filePath.replace(/app\.asar([\\/])/i, 'app.asar.unpacked$1');
  return normalized;
}

export function resolveRuntimePaths(ctx: RuntimePathContext): ResolvedRuntimePaths {
  const platform = ctx.platform ?? process.platform;
  const projectRoot = path.resolve(ctx.mainDir, '..', '..');

  const senseVoiceDir = ctx.isPackaged
    ? path.join(ctx.resourcesPath, 'models', 'sense-voice')
    : path.join(projectRoot, 'models', 'sense-voice');

  const rawWorkerPath = path.join(ctx.mainDir, 'win32BridgeWorker.js');
  const win32BridgeWorkerJs = ctx.isPackaged
    ? resolveUnpackedPath(rawWorkerPath)
    : rawWorkerPath;

  const rawAsrWorkerPath = path.join(ctx.mainDir, 'pipeline', 'asrWorker.js');
  const asrWorkerJs = ctx.isPackaged
    ? resolveUnpackedPath(rawAsrWorkerPath)
    : rawAsrWorkerPath;

  const macBridgeBinary = ctx.isPackaged
    ? path.join(ctx.resourcesPath, 'native', 'mac-bridge')
    : path.join(projectRoot, 'dist', 'native', 'mac-bridge');

  const rendererDir = path.resolve(ctx.mainDir, '..', 'renderer');
  const preloadDir = path.resolve(ctx.mainDir, '..', 'preload');

  const iconFileName = platform === 'win32' ? 'icon.ico' : 'icon.png';
  const candidateIcons = ctx.isPackaged
    ? [
        path.join(ctx.resourcesPath, 'assets', iconFileName),
        path.join(ctx.resourcesPath, 'assets', 'icon.png'),
      ]
    : [
        path.join(projectRoot, 'build', iconFileName),
        path.join(projectRoot, 'build', 'icon.png'),
      ];

  let appIconPath: string | null = null;
  for (const candidate of candidateIcons) {
    if (fs.existsSync(candidate)) {
      appIconPath = candidate;
      break;
    }
  }

  return {
    projectRoot,
    senseVoiceDir,
    win32BridgeWorkerJs,
    asrWorkerJs,
    macBridgeBinary,
    rendererDir,
    preloadDir,
    appIconPath,
  };
}
