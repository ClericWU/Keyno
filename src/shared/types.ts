export type PlatformId = 'win32' | 'darwin' | 'other';

export type StyleProfile = 'chat' | 'document';

export type VramPolicy = '15m' | 'always';

export type PolishingMode = 'ollama' | 'offline_only';

export type MacTriggerKey = 'fn' | 'rightOption' | 'rightCommand';

export type DictationPhase =
  | 'idle'
  | 'pressing'
  | 'hold'
  | 'hands_free'
  | 'transcribing'
  | 'polishing'
  | 'injecting';

export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  coordinateSpace?: 'physical' | 'dip';
}

export interface TargetContext {
  pid: number;
  windowId: string;
  focusControlId?: string;
  processName: string;
  bundleId?: string;
  windowTitle?: string;
  windowBounds?: WindowBounds;
}

export interface ForegroundAppInfo {
  processName: string;
  windowTitle: string;
  pid?: number;
  windowId?: string;
  focusControlId?: string;
  bundleId?: string;
  windowBounds?: WindowBounds;
}

export type InjectionOutcome = 'sent' | 'not_sent' | 'uncertain';

export type HistoryDisplayOutcome = InjectionOutcome | 'legacy';

export interface InjectionResult {
  outcome: InjectionOutcome;
  reason?: string;
  pasteRequestId?: string;
  cleanupError?: string;
}

export type FallbackReason =
  | 'timeout'
  | 'model_missing'
  | 'ollama_unreachable'
  | 'validation_failed'
  | 'context_budget_exceeded'
  | 'http_error'
  | 'unknown';

export interface LexiconEntry {
  term: string;
  aliases: string[];
}

export interface RecoverableResult {
  id: string;
  createdAt: string;
  expiresAt: string;
  appName: string;
  styleProfile: StyleProfile;
  rawTranscript: string;
  polishedText: string;
  outcome: InjectionOutcome;
  reason?: string;
  usedFallback?: boolean;
  fallbackReason?: FallbackReason;
}

export interface DictationRecord {
  id: string;
  createdAt: string;
  appName: string;
  windowTitle?: string;
  styleProfile: StyleProfile;
  rawTranscript: string;
  polishedText: string;
  durationMs: number;
  speakingDurationMs?: number;
  processingDurationMs?: number;
  usedFallback?: boolean;
  fallbackReason?: FallbackReason;
  injectionOutcome?: InjectionOutcome;
  injectionReason?: string;
}

export interface OllamaModelPreset {
  id: string;
  label: string;
  sizeHint: string;
  description: string;
}

export const OLLAMA_MODEL_PRESETS: OllamaModelPreset[] = [
  {
    id: 'qwen3:4b-instruct-2507-q4_K_M',
    label: 'Qwen3-4B 标准版（推荐）',
    sizeHint: '约 2.5 GB',
    description: '口语精修质量最佳，推荐配备独立显卡或 Apple Silicon (≥16GB) 使用',
  },
  {
    id: 'qwen2.5:1.5b',
    label: 'Qwen2.5-1.5B 轻量版',
    sizeHint: '约 1.0 GB',
    description: '体积极小、响应更快，适合无独显轻薄本或 8GB 内存设备',
  },
];

export interface SetupProgressEvent {
  stage:
    | 'idle'
    | 'installing_ollama'
    | 'starting_ollama'
    | 'pulling_model'
    | 'done'
    | 'error'
    | 'cancelled';
  message: string;
  percent: number | null;
  running: boolean;
  error?: string | null;
}

export interface KeynoSettings {
  triggerVk: number; // Windows default 0xA5 (VK_RMENU / RightAlt)
  macTriggerKey: MacTriggerKey; // macOS default 'fn' (aligned with Typeless Mac)
  holdThresholdMs: number; // default 350
  vramPolicy: VramPolicy; // default '15m'
  polishingMode: PolishingMode; // default 'ollama'
  autoStyleProfile: boolean; // default true
  defaultStyleProfile: StyleProfile; // default 'document'
  ollamaBaseUrl: string; // default 'http://127.0.0.1:11434'
  ollamaModel: string; // default 'qwen3:4b-instruct-2507-q4_K_M'
  launchAtStartup: boolean; // default false
  onboardingCompleted: boolean; // default false
  saveHistory?: boolean; // default true (Phase 2)
  audioInputDeviceId?: string | null; // default null (Phase 4)
  maxDictationSeconds?: number; // default 120 (Phase 4)
  personalLexicon: LexiconEntry[];
}

export interface RuntimeStatus {
  appVersion?: string;
  platform: PlatformId;
  phase: DictationPhase;
  paused: boolean;
  typelessConflict: boolean;
  asrReady: boolean;
  asrError: string | null;
  ollamaInstalled: boolean;
  ollamaReady: boolean;
  ollamaModelPresent: boolean;
  ollamaError: string | null;
  bridgeReady: boolean;
  macAccessibilityGranted: boolean;
  setupProgress: SetupProgressEvent | null;
}

export interface HudStatePayload {
  phase: DictationPhase;
  message?: string;
  level?: 'info' | 'warn' | 'error';
  visible: boolean;
  triggerLabel?: string;
  modelLabel?: string;
  countdownSeconds?: number | null;
}

export interface DashboardSnapshot {
  settings: KeynoSettings;
  history: DictationRecord[];
  status: RuntimeStatus;
  triggerLabel?: string;
  modelLabel?: string;
  recoverableResult?: RecoverableResult | null;
}

export interface HudStartCapturePayload {
  sessionId: string;
  deviceId?: string | null;
  maxDurationMs?: number;
}

export interface HudBridgeApi {
  onState: (cb: (payload: HudStatePayload) => void) => void;
  onStartCapture: (cb: (payload?: HudStartCapturePayload) => void) => void;
  onStopCapture: (cb: (sessionId?: string) => void) => void;
  onCancelCapture: (cb: (sessionId?: string) => void) => void;
  sendHudReady?: () => void;
  sendCaptureReady?: (sessionId: string) => void;
  sendMaxDurationReached?: (sessionId: string) => void;
  sendAudioResult: (samples: Float32Array, sampleRate: number, sessionId?: string) => void;
  sendAudioError: (message: string, sessionId?: string) => void;
}

export interface DashboardBridgeApi {
  getSnapshot: () => Promise<DashboardSnapshot>;
  onSnapshot: (cb: (snapshot: DashboardSnapshot) => void) => void;
  onSetupProgress: (cb: (progress: SetupProgressEvent) => void) => void;
  updateSettings: (partial: Partial<KeynoSettings>) => Promise<DashboardSnapshot>;
  addLexiconTerm: (term: string) => Promise<DashboardSnapshot>;
  removeLexiconTerm: (term: string) => Promise<DashboardSnapshot>;
  addLexiconAlias?: (term: string, alias: string) => Promise<{ ok: boolean; error?: string; snapshot: DashboardSnapshot }>;
  removeLexiconAlias?: (term: string, alias: string) => Promise<DashboardSnapshot>;
  setSelfTestActive?: (active: boolean) => Promise<void>;
  testTranscribe?: (samples: Float32Array, sampleRate: number) => Promise<{ ok: boolean; text: string; message?: string }>;
  togglePaused: () => Promise<DashboardSnapshot>;
  releaseVram: () => Promise<{ ok: boolean; snapshot: DashboardSnapshot }>;
  refreshStatus: () => Promise<DashboardSnapshot>;
  copyText: (text: string) => Promise<void>;
  copyLastResult?: (kind: 'polished' | 'raw') => Promise<boolean>;
  deleteHistoryRecord?: (id: string) => Promise<DashboardSnapshot>;
  clearHistory: () => Promise<DashboardSnapshot>;
  setupOllamaAndModel: (model: string) => Promise<{ ok: boolean; error?: string; snapshot: DashboardSnapshot }>;
  cancelSetup: () => Promise<void>;
  completeOnboarding: (mode: PolishingMode) => Promise<DashboardSnapshot>;
  openMacPermissionSettings: (pane: 'accessibility' | 'microphone') => Promise<void>;
  openExternalReleases?: () => Promise<void>;
}

export const DEFAULT_SETTINGS: KeynoSettings = {
  triggerVk: 0xa5,
  macTriggerKey: 'fn',
  holdThresholdMs: 350,
  vramPolicy: '15m',
  polishingMode: 'ollama',
  autoStyleProfile: true,
  defaultStyleProfile: 'document',
  ollamaBaseUrl: 'http://127.0.0.1:11434',
  ollamaModel: 'qwen3:4b-instruct-2507-q4_K_M',
  launchAtStartup: false,
  onboardingCompleted: false,
  saveHistory: true,
  audioInputDeviceId: null,
  maxDictationSeconds: 120,
  personalLexicon: [
    { term: 'Keyno', aliases: [] },
    { term: 'Typeless', aliases: [] },
    { term: 'Antigravity', aliases: [] },
    { term: 'SenseVoice', aliases: [] },
    { term: 'Qwen3', aliases: [] },
    { term: 'TypeScript', aliases: [] },
    { term: 'Electron', aliases: [] },
    { term: 'useEffect', aliases: ['use effect'] },
  ],
};
