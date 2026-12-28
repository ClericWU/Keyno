import { EventEmitter } from 'node:events';
import {
  ForegroundAppInfo,
  InjectionOutcome,
  MacTriggerKey,
  TargetContext,
} from '../../shared/types';

export interface BridgeKeyEvent {
  key: 'Trigger' | 'Escape';
  state: 'down' | 'up';
  app: ForegroundAppInfo;
}

export interface BridgePermissionStatus {
  accessibilityGranted: boolean;
}

export interface PasteRequest {
  requestId: string;
  expectedTarget?: TargetContext;
  expectedSeq?: number | null;
  ownershipToken?: string;
}

export interface PasteAttemptResult {
  requestId: string;
  status: InjectionOutcome;
  reason?: string;
}

export interface PastePerformer {
  paste(request?: PasteRequest): Promise<PasteAttemptResult>;
  getForegroundTarget?(): Promise<TargetContext | null>;
  getClipboardSequenceNumber?(): Promise<number | null>;
}

export interface PlatformBridge extends EventEmitter, PastePerformer {
  isReady(): boolean;
  start(): void;
  stop(): void;
  setPaused(paused: boolean): void;
  setRecording(recording: boolean): void;
  setCancellable(cancellable: boolean): void;
  setTriggerVk(vk: number): void;
  setMacTriggerKey(key: MacTriggerKey): void;
  checkProcess(name: string): Promise<boolean>;
  checkPermissions(): Promise<BridgePermissionStatus>;
  getForegroundTarget(): Promise<TargetContext | null>;
  getClipboardSequenceNumber(): Promise<number | null>;
  paste(request?: PasteRequest): Promise<PasteAttemptResult>;
}
