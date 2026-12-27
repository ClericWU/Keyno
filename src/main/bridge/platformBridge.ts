import { EventEmitter } from 'node:events';
import { ForegroundAppInfo, MacTriggerKey } from '../../shared/types';
import { PastePerformer } from '../pipeline/clipboardInjector';

export interface BridgeKeyEvent {
  key: 'Trigger' | 'Escape';
  state: 'down' | 'up';
  app: ForegroundAppInfo;
}

export interface BridgePermissionStatus {
  accessibilityGranted: boolean;
}

export interface PlatformBridge extends EventEmitter, PastePerformer {
  isReady(): boolean;
  start(): void;
  stop(): void;
  setPaused(paused: boolean): void;
  setRecording(recording: boolean): void;
  setTriggerVk(vk: number): void;
  setMacTriggerKey(key: MacTriggerKey): void;
  checkProcess(name: string): Promise<boolean>;
  checkPermissions(): Promise<BridgePermissionStatus>;
  paste(): Promise<void>;
}
