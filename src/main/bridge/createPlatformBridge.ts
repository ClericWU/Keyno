import { ResolvedRuntimePaths } from '../runtimePaths';
import { Win32BridgeClient } from '../win32BridgeClient';
import { MacBridgeClient } from './macBridgeClient';
import { PlatformBridge } from './platformBridge';

export function createPlatformBridge(
  paths: ResolvedRuntimePaths,
  platform: NodeJS.Platform = process.platform,
): PlatformBridge {
  if (platform === 'darwin') {
    return new MacBridgeClient(paths.macBridgeBinary);
  }
  return new Win32BridgeClient(paths.win32BridgeWorkerJs);
}
