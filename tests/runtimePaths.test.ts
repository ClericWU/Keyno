import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveRuntimePaths, resolveUnpackedPath } from '../src/main/runtimePaths';

describe('runtimePaths', () => {
  it('rewrites app.asar path to app.asar.unpacked on Windows and POSIX', () => {
    expect(
      resolveUnpackedPath('C:\\Users\\Alice\\AppData\\Local\\Programs\\Keyno\\resources\\app.asar\\dist\\main\\win32BridgeWorker.js'),
    ).toBe(
      'C:\\Users\\Alice\\AppData\\Local\\Programs\\Keyno\\resources\\app.asar.unpacked\\dist\\main\\win32BridgeWorker.js',
    );

    expect(
      resolveUnpackedPath('/Applications/Keyno.app/Contents/Resources/app.asar/dist/main/index.js'),
    ).toBe('/Applications/Keyno.app/Contents/Resources/app.asar.unpacked/dist/main/index.js');
  });

  it('resolves packaged resources outside app.asar', () => {
    const resolved = resolveRuntimePaths({
      isPackaged: true,
      resourcesPath: 'C:\\Keyno\\resources',
      mainDir: 'C:\\Keyno\\resources\\app.asar\\dist\\main',
      platform: 'win32',
    });

    expect(resolved.senseVoiceDir).toBe(path.join('C:\\Keyno\\resources', 'models', 'sense-voice'));
    expect(resolved.win32BridgeWorkerJs).toContain('app.asar.unpacked');
    expect(resolved.macBridgeBinary).toBe(path.join('C:\\Keyno\\resources', 'native', 'mac-bridge'));
  });

  it('resolves development paths relative to project root', () => {
    const fakeRoot = path.resolve(os.tmpdir(), 'keyno-dev-root');
    const resolved = resolveRuntimePaths({
      isPackaged: false,
      resourcesPath: 'ignored',
      mainDir: path.join(fakeRoot, 'dist', 'main'),
      platform: 'win32',
    });

    expect(resolved.senseVoiceDir).toBe(path.join(fakeRoot, 'models', 'sense-voice'));
    expect(resolved.win32BridgeWorkerJs).toBe(
      path.join(fakeRoot, 'dist', 'main', 'win32BridgeWorker.js'),
    );
  });
});
