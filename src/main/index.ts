import crypto from 'node:crypto';
import path from 'node:path';
import {
  app,
  BrowserWindow,
  clipboard,
  ipcMain,
  screen,
  session,
  shell,
} from 'electron';
import {
  DashboardSnapshot,
  DictationPhase,
  ForegroundAppInfo,
  HudStatePayload,
  KeynoSettings,
  PlatformId,
  PolishingMode,
  RuntimeStatus,
  SetupProgressEvent,
} from '../shared/types';
import { createPlatformBridge } from './bridge/createPlatformBridge';
import { BridgeKeyEvent, PlatformBridge } from './bridge/platformBridge';
import { OllamaManager } from './ollamaManager';
import { AsrEngine } from './pipeline/asrEngine';
import { ClipboardInjector } from './pipeline/clipboardInjector';
import {
  formatShortUtterance,
  OllamaPolisher,
  stripBasicFillers,
} from './pipeline/ollamaPolisher';
import { resolveStyleProfile } from './pipeline/styleMatcher';
import { ResolvedRuntimePaths, resolveRuntimePaths } from './runtimePaths';
import { LocalStore } from './store';
import { TrayController } from './tray';
import { TriggerStateMachine } from './triggerStateMachine';

let runtimePaths: ResolvedRuntimePaths;
let store: LocalStore;
let bridge: PlatformBridge;
let asrEngine: AsrEngine;
let polisher: OllamaPolisher;
let ollamaManager: OllamaManager;
let injector: ClipboardInjector;
let stateMachine: TriggerStateMachine;
let trayController: TrayController;

let hudWindow: BrowserWindow | null = null;
let dashboardWindow: BrowserWindow | null = null;

let paused = false;
let typelessConflict = false;
let ollamaInstalled = false;
let ollamaReady = false;
let ollamaModelPresent = false;
let ollamaError: string | null = null;
let macAccessibilityGranted = process.platform !== 'darwin';
let setupProgress: SetupProgressEvent | null = null;

let activeApp: ForegroundAppInfo = { processName: '', windowTitle: '' };
let dictationStartTime = 0;
let hudToastTimer: ReturnType<typeof setTimeout> | null = null;
let isQuitting = false;

function getPlatformId(): PlatformId {
  if (process.platform === 'win32') return 'win32';
  if (process.platform === 'darwin') return 'darwin';
  return 'other';
}

function applyLaunchAtStartup(enabled: boolean): void {
  if (!app.isPackaged) return;
  try {
    app.setLoginItemSettings({
      openAtLogin: enabled,
      openAsHidden: true,
    });
  } catch (err) {
    console.error('[Keyno] Failed to update login item settings:', err);
  }
}

function getRuntimeStatus(): RuntimeStatus {
  const asrStatus = asrEngine.getStatus();
  return {
    platform: getPlatformId(),
    phase: stateMachine.getPhase(),
    paused,
    typelessConflict,
    asrReady: asrStatus.ready,
    asrError: asrStatus.error,
    ollamaInstalled,
    ollamaReady,
    ollamaModelPresent,
    ollamaError,
    bridgeReady: bridge.isReady(),
    macAccessibilityGranted,
    setupProgress,
  };
}

function getDashboardSnapshot(): DashboardSnapshot {
  return {
    settings: store.getSettings(),
    history: store.getHistory(),
    status: getRuntimeStatus(),
  };
}

function broadcastSnapshot(): void {
  const snapshot = getDashboardSnapshot();
  trayController.update(snapshot.status, snapshot.settings);
  if (dashboardWindow && !dashboardWindow.isDestroyed()) {
    dashboardWindow.webContents.send('dashboard:snapshot', snapshot);
  }
}

function broadcastSetupProgress(progress: SetupProgressEvent): void {
  setupProgress = progress;
  if (dashboardWindow && !dashboardWindow.isDestroyed()) {
    dashboardWindow.webContents.send('dashboard:setup-progress', progress);
  }
}

function positionHudWindow(): void {
  if (!hudWindow || hudWindow.isDestroyed()) return;
  const display = screen.getPrimaryDisplay();
  const { x, y, width, height } = display.workArea;
  const hudWidth = 440;
  const hudHeight = 84;
  const posX = Math.round(x + (width - hudWidth) / 2);
  const posY = Math.round(y + height - hudHeight - 24);
  hudWindow.setBounds({ x: posX, y: posY, width: hudWidth, height: hudHeight });
}

function sendHudState(payload: HudStatePayload): void {
  if (!hudWindow || hudWindow.isDestroyed()) return;
  if (payload.visible) {
    positionHudWindow();
    if (!hudWindow.isVisible()) {
      hudWindow.showInactive();
    }
  }
  hudWindow.webContents.send('hud:state', payload);
  if (!payload.visible) {
    setTimeout(() => {
      if (
        hudWindow &&
        !hudWindow.isDestroyed() &&
        stateMachine.getPhase() === 'idle' &&
        hudToastTimer === null
      ) {
        hudWindow.hide();
      }
    }, 220);
  }
}

function showHudToast(
  message: string,
  level: 'info' | 'warn' | 'error' = 'info',
  durationMs = 2800,
): void {
  if (hudToastTimer) {
    clearTimeout(hudToastTimer);
    hudToastTimer = null;
  }
  sendHudState({
    phase: stateMachine.getPhase(),
    message,
    level,
    visible: true,
  });
  hudToastTimer = setTimeout(() => {
    hudToastTimer = null;
    if (stateMachine.getPhase() === 'idle') {
      sendHudState({ phase: 'idle', visible: false });
    }
  }, durationMs);
}

function createHudWindow(): void {
  hudWindow = new BrowserWindow({
    width: 440,
    height: 84,
    transparent: true,
    frame: false,
    alwaysOnTop: true,
    focusable: false,
    skipTaskbar: true,
    resizable: false,
    show: false,
    hasShadow: false,
    webPreferences: {
      preload: path.join(runtimePaths.preloadDir, 'hudPreload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  hudWindow.setAlwaysOnTop(true, 'screen-saver');
  hudWindow.setIgnoreMouseEvents(true);
  hudWindow.webContents.on('console-message', (_e, level, message) => {
    if (level >= 2) {
      console.error(`[Keyno HUD] ${message}`);
    }
  });
  positionHudWindow();
  hudWindow.loadFile(path.join(runtimePaths.rendererDir, 'hud.html'));
}

function openDashboardWindow(): void {
  if (dashboardWindow && !dashboardWindow.isDestroyed()) {
    dashboardWindow.show();
    dashboardWindow.focus();
    broadcastSnapshot();
    return;
  }

  dashboardWindow = new BrowserWindow({
    width: 900,
    height: 720,
    minWidth: 700,
    minHeight: 540,
    title: 'Keyno — 本地语音精修输入',
    autoHideMenuBar: true,
    ...(runtimePaths.appIconPath ? { icon: runtimePaths.appIconPath } : {}),
    webPreferences: {
      preload: path.join(runtimePaths.preloadDir, 'dashboardPreload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  dashboardWindow.loadFile(path.join(runtimePaths.rendererDir, 'dashboard.html'));
  dashboardWindow.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault();
      dashboardWindow?.hide();
    }
  });
}

async function refreshHealthAndConflict(): Promise<void> {
  if (!asrEngine.getStatus().ready) {
    asrEngine.init();
  }

  ollamaInstalled = ollamaManager.findOllamaBinary() !== null;
  const health = await polisher.checkHealth();
  ollamaReady = health.running;
  ollamaModelPresent = health.modelPresent;
  ollamaError = health.error;

  if (process.platform === 'darwin') {
    const perm = await bridge.checkPermissions();
    macAccessibilityGranted = perm.accessibilityGranted;
  }

  typelessConflict = await bridge.checkProcess('Typeless');
  broadcastSnapshot();
}

async function handleAudioResult(samples: Float32Array, sampleRate: number): Promise<void> {
  if (stateMachine.getPhase() !== 'transcribing') {
    return;
  }

  const startedAt = dictationStartTime || Date.now();
  try {
    if (!samples || samples.length < 800) {
      stateMachine.setPipelinePhase('idle');
      return;
    }

    const rawTranscript = asrEngine.transcribe(samples, sampleRate);
    if (!rawTranscript) {
      stateMachine.setPipelinePhase('idle');
      showHudToast('未识别到有效语音', 'info', 1600);
      return;
    }

    const settings = store.getSettings();
    const styleProfile = resolveStyleProfile(activeApp.processName, settings);

    let finalText: string;
    let usedFallback = false;

    if (settings.polishingMode === 'offline_only') {
      const cleaned = stripBasicFillers(rawTranscript);
      finalText = formatShortUtterance(cleaned, styleProfile) || rawTranscript;
    } else {
      stateMachine.setPipelinePhase('polishing');
      const polishResult = await polisher.polish(
        rawTranscript,
        styleProfile,
        settings.personalLexicon,
      );
      finalText = polishResult.polishedText || rawTranscript;
      usedFallback = polishResult.usedFallback;
    }

    stateMachine.setPipelinePhase('injecting');
    await injector.injectText(finalText);

    const durationMs = Math.max(1, Date.now() - startedAt);
    store.addHistoryRecord({
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      appName: activeApp.processName || 'Unknown',
      windowTitle: activeApp.windowTitle || '',
      styleProfile,
      rawTranscript,
      polishedText: finalText,
      durationMs,
      usedFallback,
    });

    stateMachine.setPipelinePhase('idle');
    if (usedFallback) {
      showHudToast('精修模型未就绪，已使用原稿清洗上屏', 'warn', 2400);
    }
    broadcastSnapshot();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    stateMachine.setPipelinePhase('idle');
    showHudToast(`转写失败：${msg}`, 'error', 3500);
    broadcastSnapshot();
  }
}

function registerIpcHandlers(): void {
  ipcMain.on(
    'hud:audio-result',
    (_event, payload: { bytes: Uint8Array; sampleRate: number }) => {
      if (!payload || !payload.bytes) {
        stateMachine.setPipelinePhase('idle');
        return;
      }
      const { bytes, sampleRate } = payload;
      const copied = new Uint8Array(bytes.byteLength);
      copied.set(bytes);
      const floatSamples = new Float32Array(copied.buffer);
      void handleAudioResult(floatSamples, sampleRate || 16000);
    },
  );

  ipcMain.on('hud:audio-error', (_event, message: string) => {
    stateMachine.reset();
    bridge.setRecording(false);
    showHudToast(`麦克风不可用：${message}`, 'error', 3500);
    broadcastSnapshot();
  });

  ipcMain.handle('dashboard:get-snapshot', () => getDashboardSnapshot());

  ipcMain.handle('dashboard:update-settings', (_event, partial: Partial<KeynoSettings>) => {
    const updated = store.updateSettings(partial);
    stateMachine.setHoldThresholdMs(updated.holdThresholdMs);
    polisher.updateConfig({
      baseUrl: updated.ollamaBaseUrl,
      model: updated.ollamaModel,
      vramPolicy: updated.vramPolicy,
    });
    if (partial.triggerVk !== undefined) {
      bridge.setTriggerVk(updated.triggerVk);
    }
    if (partial.macTriggerKey !== undefined) {
      bridge.setMacTriggerKey(updated.macTriggerKey);
    }
    if (partial.launchAtStartup !== undefined) {
      applyLaunchAtStartup(updated.launchAtStartup);
    }
    if (partial.ollamaModel !== undefined || partial.ollamaBaseUrl !== undefined) {
      void refreshHealthAndConflict();
    }
    broadcastSnapshot();
    return getDashboardSnapshot();
  });

  ipcMain.handle('dashboard:add-lexicon', (_event, term: string) => {
    store.addLexiconTerm(term);
    broadcastSnapshot();
    return getDashboardSnapshot();
  });

  ipcMain.handle('dashboard:remove-lexicon', (_event, term: string) => {
    store.removeLexiconTerm(term);
    broadcastSnapshot();
    return getDashboardSnapshot();
  });

  ipcMain.handle('dashboard:toggle-paused', () => {
    paused = !paused;
    bridge.setPaused(paused);
    if (paused && stateMachine.isRecording()) {
      stateMachine.handleEscape();
    }
    broadcastSnapshot();
    return getDashboardSnapshot();
  });

  ipcMain.handle('dashboard:release-vram', async () => {
    const ok = await polisher.releaseVram();
    showHudToast(ok ? '已释放 GPU 显存' : '释放显存失败（Ollama 未运行）', ok ? 'info' : 'warn', 2000);
    await refreshHealthAndConflict();
    return { ok, snapshot: getDashboardSnapshot() };
  });

  ipcMain.handle('dashboard:refresh-status', async () => {
    await refreshHealthAndConflict();
    return getDashboardSnapshot();
  });

  ipcMain.handle('dashboard:copy-text', (_event, text: string) => {
    clipboard.writeText(text || '');
  });

  ipcMain.handle('dashboard:clear-history', () => {
    store.clearHistory();
    broadcastSnapshot();
    return getDashboardSnapshot();
  });

  ipcMain.handle('dashboard:setup-ollama-and-model', async (_event, model: string) => {
    const targetModel = (model || store.getSettings().ollamaModel).trim();
    store.updateSettings({ ollamaModel: targetModel, polishingMode: 'ollama' });
    polisher.updateConfig({ model: targetModel });
    broadcastSnapshot();

    const result = await ollamaManager.setupOllamaAndModel(targetModel, (ev) => {
      broadcastSetupProgress(ev);
    });

    if (result.ok) {
      store.updateSettings({ onboardingCompleted: true, polishingMode: 'ollama' });
    }
    await refreshHealthAndConflict();
    return {
      ok: result.ok,
      error: result.error,
      snapshot: getDashboardSnapshot(),
    };
  });

  ipcMain.handle('dashboard:cancel-setup', () => {
    ollamaManager.cancel();
  });

  ipcMain.handle('dashboard:complete-onboarding', (_event, mode: PolishingMode) => {
    store.updateSettings({
      polishingMode: mode === 'offline_only' ? 'offline_only' : 'ollama',
      onboardingCompleted: true,
    });
    broadcastSnapshot();
    return getDashboardSnapshot();
  });

  ipcMain.handle(
    'dashboard:open-mac-permission-settings',
    async (_event, pane: 'accessibility' | 'microphone') => {
      if (process.platform !== 'darwin') return;
      const url =
        pane === 'microphone'
          ? 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone'
          : 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility';
      await shell.openExternal(url);
    },
  );
}

function bootstrap(): void {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
    return;
  }

  app.on('second-instance', () => {
    openDashboardWindow();
  });

  app.on('activate', () => {
    openDashboardWindow();
  });

  app.whenReady().then(async () => {
    runtimePaths = resolveRuntimePaths({
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      mainDir: __dirname,
    });

    // Allow microphone access for the local HUD renderer
    session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
      if (permission === 'media') {
        callback(true);
      } else {
        callback(false);
      }
    });

    store = new LocalStore(app.getPath('userData'));
    const settings = store.getSettings();
    applyLaunchAtStartup(settings.launchAtStartup);

    asrEngine = new AsrEngine(runtimePaths.senseVoiceDir);
    asrEngine.init();

    polisher = new OllamaPolisher({
      baseUrl: settings.ollamaBaseUrl,
      model: settings.ollamaModel,
      vramPolicy: settings.vramPolicy,
    });
    ollamaManager = new OllamaManager({ baseUrl: settings.ollamaBaseUrl });

    bridge = createPlatformBridge(runtimePaths);
    injector = new ClipboardInjector(bridge, 150);

    stateMachine = new TriggerStateMachine(
      {
        onPhaseChange(phase: DictationPhase) {
          bridge.setRecording(
            phase === 'pressing' || phase === 'hold' || phase === 'hands_free',
          );
          if (phase === 'idle') {
            if (hudToastTimer === null) {
              sendHudState({ phase, visible: false });
            }
          } else {
            if (hudToastTimer) {
              clearTimeout(hudToastTimer);
              hudToastTimer = null;
            }
            sendHudState({ phase, visible: true });
          }
          broadcastSnapshot();
        },
        onStartDictation(fgApp: ForegroundAppInfo) {
          activeApp = fgApp;
          dictationStartTime = Date.now();
          if (store.getSettings().polishingMode === 'ollama') {
            // Async VRAM warmup while user is speaking
            void polisher.warmup();
          }
          hudWindow?.webContents.send('hud:capture-start');
        },
        onFinishDictation() {
          hudWindow?.webContents.send('hud:capture-stop');
        },
        onCancelDictation() {
          hudWindow?.webContents.send('hud:capture-cancel');
          showHudToast('已取消口述', 'info', 1200);
        },
      },
      { holdThresholdMs: settings.holdThresholdMs },
    );

    trayController = new TrayController({
      onOpenDashboard: () => openDashboardWindow(),
      onTogglePaused: () => {
        paused = !paused;
        bridge.setPaused(paused);
        if (paused && stateMachine.isRecording()) {
          stateMachine.handleEscape();
        }
        broadcastSnapshot();
      },
      onSetVramPolicy: (policy) => {
        store.updateSettings({ vramPolicy: policy });
        polisher.updateConfig({ vramPolicy: policy });
        broadcastSnapshot();
      },
      onSetPolishingMode: (mode) => {
        store.updateSettings({ polishingMode: mode });
        broadcastSnapshot();
      },
      onToggleLaunchAtStartup: (enabled) => {
        store.updateSettings({ launchAtStartup: enabled });
        applyLaunchAtStartup(enabled);
        broadcastSnapshot();
      },
      onReleaseVram: () => {
        void polisher.releaseVram().then((ok) => {
          showHudToast(ok ? '已释放 GPU 显存' : '释放显存失败', ok ? 'info' : 'warn', 2000);
          void refreshHealthAndConflict();
        });
      },
      onQuit: () => {
        isQuitting = true;
        ollamaManager.cancel();
        bridge.stop();
        trayController.destroy();
        app.quit();
      },
    });

    createHudWindow();
    registerIpcHandlers();
    trayController.init(getRuntimeStatus(), settings);

    if (!settings.onboardingCompleted) {
      openDashboardWindow();
    }

    bridge.on('ready', () => {
      console.log(`[Keyno] Platform keyboard hook ready (${process.platform})`);
      const current = store.getSettings();
      bridge.setTriggerVk(current.triggerVk);
      bridge.setMacTriggerKey(current.macTriggerKey);
      bridge.setPaused(paused);
      void refreshHealthAndConflict().then(() => {
        if (typelessConflict) {
          showHudToast(
            '检测到原版 Typeless 正在运行，建议退出或从托盘暂停热键',
            'warn',
            5000,
          );
        }
      });
    });

    bridge.on('key', (ev: BridgeKeyEvent) => {
      console.log(
        `[Keyno] Key event: ${ev.key} ${ev.state} (app=${ev.app.processName || 'unknown'})`,
      );
      if (paused) return;
      if (ev.key === 'Trigger') {
        if (ev.state === 'down') {
          stateMachine.handleTriggerDown(ev.app);
        } else {
          stateMachine.handleTriggerUp();
        }
      } else if (ev.key === 'Escape' && ev.state === 'down') {
        stateMachine.handleEscape();
      }
    });

    bridge.on('error', (err: Error) => {
      console.error(`[Keyno] Bridge error: ${err.message}`);
      showHudToast(`热键桥接异常：${err.message}`, 'error', 4500);
      broadcastSnapshot();
    });

    bridge.on('log', (line: string) => {
      console.log(`[Keyno] ${line}`);
    });

    bridge.start();
    void refreshHealthAndConflict();

    // Periodic conflict & Ollama health check every 15s
    setInterval(() => {
      if (!isQuitting) {
        void refreshHealthAndConflict();
      }
    }, 15000);
  });

  app.on('window-all-closed', () => {
    // Keep running in system tray / menu bar
  });

  app.on('before-quit', () => {
    isQuitting = true;
    ollamaManager?.cancel();
    bridge?.stop();
  });
}

bootstrap();
