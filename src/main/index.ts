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
import { getModelShortLabel, getTriggerLabel } from '../shared/labels';
import { createPlatformBridge } from './bridge/createPlatformBridge';
import { BridgeKeyEvent, PlatformBridge } from './bridge/platformBridge';
import {
  ActiveDictationSession,
  DictationSessionCoordinator,
} from './dictationSession';
import { computeHudBounds } from './hudPosition';
import {
  isAudioOnlyMediaPermissionCheck,
  isAudioOnlyMediaPermissionRequest,
} from './mediaPermissions';
import { OllamaManager } from './ollamaManager';
import { AsrWorkerClient } from './pipeline/asrWorkerClient';
import { ClipboardInjector } from './pipeline/clipboardInjector';
import { applyLexiconAliases } from './pipeline/lexiconApplier';
import {
  formatShortUtterance,
  OllamaPolisher,
  stripBasicFillers,
} from './pipeline/ollamaPolisher';
import { evaluateSpeechGate } from './pipeline/speechGate';
import { resolveStyleProfile } from './pipeline/styleMatcher';
import { RecoverableResultStore } from './recoverableResultStore';
import { ResolvedRuntimePaths, resolveRuntimePaths } from './runtimePaths';
import { SetupJobManager } from './setupJobManager';
import { LocalStore } from './store';
import { TrayController } from './tray';
import { TriggerStateMachine } from './triggerStateMachine';

let runtimePaths: ResolvedRuntimePaths;
let store: LocalStore;
let bridge: PlatformBridge;
let asrEngine: AsrWorkerClient;
let polisher: OllamaPolisher;
let ollamaManager: OllamaManager;
let setupJobManager: SetupJobManager;
let injector: ClipboardInjector;
let stateMachine: TriggerStateMachine;
let sessionCoordinator: DictationSessionCoordinator;
let recoverableStore: RecoverableResultStore;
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
let activeTargetBounds: import('../shared/types').WindowBounds | null = null;
let dictationStartTime = 0;
let hudToastTimer: ReturnType<typeof setTimeout> | null = null;
let isQuitting = false;
let micSelfTestActive = false;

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
    appVersion: app.getVersion(),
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
  const settings = store.getSettings();
  const status = getRuntimeStatus();
  return {
    settings,
    history: store.getHistory(),
    status,
    triggerLabel: getTriggerLabel(status.platform, settings),
    modelLabel: getModelShortLabel(settings.ollamaModel),
    recoverableResult: recoverableStore ? recoverableStore.get() : null,
  };
}

function broadcastSnapshot(): void {
  const snapshot = getDashboardSnapshot();
  trayController.update(snapshot.status, snapshot.settings, snapshot.recoverableResult ?? null);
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

function positionHudWindow(targetBounds?: import('../shared/types').WindowBounds | null): void {
  if (!hudWindow || hudWindow.isDestroyed()) return;
  const bounds = computeHudBounds(
    targetBounds !== undefined ? targetBounds : activeTargetBounds,
    screen,
    440,
    84,
    24,
  );
  hudWindow.setBounds(bounds);
}

function sendHudState(payload: HudStatePayload): void {
  if (!hudWindow || hudWindow.isDestroyed()) return;
  const settings = store ? store.getSettings() : null;
  const enriched: HudStatePayload = {
    ...payload,
    triggerLabel:
      payload.triggerLabel ??
      (settings ? getTriggerLabel(getPlatformId(), settings) : 'RightAlt'),
    modelLabel:
      payload.modelLabel ??
      (settings ? getModelShortLabel(settings.ollamaModel) : 'Ollama'),
  };
  if (enriched.visible) {
    positionHudWindow();
    if (!hudWindow.isVisible()) {
      hudWindow.showInactive();
    }
  }
  hudWindow.webContents.send('hud:state', enriched);
  if (!enriched.visible) {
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
      activeTargetBounds = null;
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
  hudWindow.webContents.on('console-message', (eventOrDetails: unknown, level?: number, message?: string) => {
    // Support both Electron 35+ Event<WebContentsConsoleMessageEventParams> and legacy signature
    const details = eventOrDetails as { level?: string | number; message?: string } | undefined;
    if (typeof details?.message === 'string') {
      if (details.level === 'error' || details.level === 'warning' || Number(details.level) >= 2) {
        console.error(`[Keyno HUD] ${details.message}`);
      }
    } else if (typeof level === 'number' && level >= 2 && message) {
      console.error(`[Keyno HUD] ${message}`);
    }
  });
  hudWindow.webContents.on('render-process-gone', (_e, details) => {
    console.error(`[Keyno HUD] Render process gone: ${details.reason}`);
    sessionCoordinator?.handleHudCrashed();
    if (!isQuitting && hudWindow && !hudWindow.isDestroyed()) {
      hudWindow.loadFile(path.join(runtimePaths.rendererDir, 'hud.html'));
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
  dashboardWindow.on('hide', () => {
    micSelfTestActive = false;
  });
  dashboardWindow.on('close', (e) => {
    micSelfTestActive = false;
    if (!isQuitting) {
      e.preventDefault();
      dashboardWindow?.hide();
    }
  });
}

async function refreshHealthAndConflict(): Promise<void> {
  if (!asrEngine.getStatus().ready) {
    asrEngine.start();
  }

  const currentSettings = store.getSettings();
  if (currentSettings.polishingMode === 'offline_only') {
    // B06: Zero Ollama HTTP probes in offline_only mode
    ollamaReady = false;
    ollamaModelPresent = false;
    ollamaError = null;
  } else {
    ollamaInstalled = ollamaManager.findOllamaBinary() !== null;
    const health = await polisher.checkHealth();
    ollamaReady = health.running;
    ollamaModelPresent = health.modelPresent;
    ollamaError = health.error;
  }

  if (process.platform === 'darwin') {
    const perm = await bridge.checkPermissions();
    macAccessibilityGranted = perm.accessibilityGranted;
  }

  typelessConflict = await bridge.checkProcess('Typeless');
  broadcastSnapshot();
}

async function handleSessionAudioReady(
  activeSession: ActiveDictationSession,
  samples: Float32Array,
  sampleRate: number,
): Promise<void> {
  const { id: sessionId, abortController } = activeSession;
  if (!sessionCoordinator.isSessionCurrent(sessionId)) {
    return;
  }

  const startedAt = activeSession.startedAt || dictationStartTime || Date.now();
  try {
    const gate = evaluateSpeechGate(samples, sampleRate);
    if (!gate.hasSpeech) {
      sessionCoordinator.finishSession(sessionId);
      showHudToast('未检测到有效语音', 'info', 1600);
      broadcastSnapshot();
      return;
    }

    if (!sessionCoordinator.isSessionCurrent(sessionId)) return;
    const asrRes = await asrEngine.transcribe(samples, sampleRate, {
      signal: abortController.signal,
    });
    const rawTranscript = asrRes.text;
    if (!sessionCoordinator.isSessionCurrent(sessionId) || abortController.signal.aborted) {
      return;
    }

    if (!rawTranscript) {
      sessionCoordinator.finishSession(sessionId);
      showHudToast('未识别到有效语音', 'info', 1600);
      broadcastSnapshot();
      return;
    }

    const settings = store.getSettings();
    const styleProfile = resolveStyleProfile(activeApp, settings);

    let finalText: string;
    let usedFallback = false;
    let fallbackReason: import('../shared/types').FallbackReason | undefined;

    if (settings.polishingMode === 'offline_only') {
      const cleaned = stripBasicFillers(rawTranscript);
      const aliased = applyLexiconAliases(cleaned, settings.personalLexicon);
      finalText = formatShortUtterance(aliased, styleProfile) || rawTranscript;
    } else {
      stateMachine.setPipelinePhase('polishing');
      const polishResult = await polisher.polish(
        rawTranscript,
        styleProfile,
        settings.personalLexicon,
        { signal: abortController.signal },
      );
      if (!sessionCoordinator.isSessionCurrent(sessionId) || abortController.signal.aborted) {
        return;
      }
      finalText = polishResult.polishedText || rawTranscript;
      usedFallback = polishResult.usedFallback;
      fallbackReason = polishResult.fallbackReason;
    }

    if (!sessionCoordinator.isSessionCurrent(sessionId) || abortController.signal.aborted) {
      return;
    }

    stateMachine.setPipelinePhase('injecting');
    const expectedTarget =
      activeSession.target.pid > 0 && activeSession.target.windowId
        ? activeSession.target
        : undefined;
    const injection = await injector.injectText(finalText, { expectedTarget });

    const nowMs = Date.now();
    const durationMs = Math.max(1, nowMs - startedAt);
    const processingDurationMs = activeSession.stopRequestedAt
      ? Math.max(1, nowMs - activeSession.stopRequestedAt)
      : durationMs;
    const speakingDurationMs = activeSession.stopRequestedAt
      ? Math.max(1, activeSession.stopRequestedAt - startedAt)
      : undefined;

    const recordId = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const appName = activeSession.target.processName || activeApp.processName || 'Unknown';

    // Always record in-memory recoverable result (F1) regardless of history disk write
    recoverableStore.set({
      id: recordId,
      createdAt,
      appName,
      styleProfile,
      rawTranscript,
      polishedText: finalText,
      outcome: injection.outcome,
      reason: injection.reason,
      usedFallback,
    });

    // History persistence is isolated from injection outcome (B03)
    let historySaveError: string | null = null;
    if (settings.saveHistory !== false) {
      try {
        store.addHistoryRecord({
          id: recordId,
          createdAt,
          appName,
          styleProfile,
          rawTranscript,
          polishedText: finalText,
          durationMs,
          speakingDurationMs,
          processingDurationMs,
          usedFallback,
          injectionOutcome: injection.outcome,
          injectionReason: injection.reason,
        });
      } catch (saveErr) {
        historySaveError = saveErr instanceof Error ? saveErr.message : String(saveErr);
      }
    }

    sessionCoordinator.finishSession(sessionId);

    if (injection.outcome !== 'sent') {
      console.log(
        `[Keyno] Injection outcome=${injection.outcome} reason=${injection.reason ?? 'none'}`,
      );
    }

    if (injection.outcome === 'not_sent') {
      const notSentMsg =
        injection.reason === 'target_changed'
          ? '目标窗口已切换，未自动粘贴，可从托盘复制'
          : injection.reason === 'clipboard_file_list' || injection.reason === 'clipboard_proprietary'
            ? '剪贴板含受保护内容，未自动粘贴，可从托盘复制'
            : injection.reason === 'clipboard_changed'
              ? '检测到新的复制内容，未自动粘贴，可从托盘复制'
              : injection.reason === 'bridge_not_ready'
                ? '热键桥接未就绪，未自动粘贴，可从托盘复制'
                : '未自动粘贴，可从托盘复制';
      showHudToast(notSentMsg, 'warn', 3200);
    } else if (injection.outcome === 'uncertain') {
      showHudToast('粘贴状态未知，请先检查目标窗口，避免重复粘贴', 'warn', 3800);
    } else if (injection.cleanupError) {
      showHudToast('已发送粘贴快捷键，但剪贴板还原失败，请检查剪贴板', 'warn', 3200);
    } else if (historySaveError) {
      showHudToast('已发送粘贴快捷键，但历史保存失败', 'warn', 2800);
    } else if (usedFallback) {
      const fbMsg =
        fallbackReason === 'timeout'
          ? '精修超时，已使用原稿清洗并发送粘贴快捷键'
          : fallbackReason === 'validation_failed'
            ? '精修输出未通过保真校验，已保留原稿发送'
            : fallbackReason === 'context_budget_exceeded'
              ? '文本超出精修上下文预算，已保留完整原文发送'
              : fallbackReason === 'model_missing'
                ? '缺少精修模型，已使用原稿清洗并发送'
                : '精修模型未就绪，已使用原稿清洗并发送';
      showHudToast(fbMsg, 'warn', 2600);
    } else {
      activeTargetBounds = null;
    }
    broadcastSnapshot();
  } catch (err) {
    if (
      !sessionCoordinator.isSessionCurrent(sessionId) ||
      abortController.signal.aborted ||
      (err instanceof Error && err.name === 'AbortError')
    ) {
      return;
    }
    const msg = err instanceof Error ? err.message : String(err);
    sessionCoordinator.finishSession(sessionId);
    showHudToast(`转写失败：${msg}`, 'error', 3500);
    broadcastSnapshot();
  }
}

function registerIpcHandlers(): void {
  ipcMain.on('hud:ready', () => {
    sessionCoordinator?.markHudReady();
  });

  ipcMain.on('hud:capture-ready', (_event, sessionId: string) => {
    sessionCoordinator?.handleCaptureReady(sessionId);
  });

  ipcMain.on('hud:max-duration-reached', (_event, sessionId: string) => {
    sessionCoordinator?.handleMaxDurationReached(sessionId);
  });

  ipcMain.on(
    'hud:audio-result',
    (_event, payload: { bytes: Uint8Array; sampleRate: number; sessionId?: string }) => {
      if (!payload || !payload.bytes) {
        if (payload?.sessionId) {
          sessionCoordinator.handleAudioResult(payload.sessionId, new Float32Array(0), 16000);
        } else {
          stateMachine.setPipelinePhase('idle');
        }
        return;
      }
      const { bytes, sampleRate, sessionId } = payload;
      const copied = new Uint8Array(bytes.byteLength);
      copied.set(bytes);
      const floatSamples = new Float32Array(copied.buffer);
      const targetSessionId = sessionId || sessionCoordinator.getActiveSession()?.id || '';
      if (targetSessionId) {
        sessionCoordinator.handleAudioResult(targetSessionId, floatSamples, sampleRate || 16000);
      }
    },
  );

  ipcMain.on('hud:audio-error', (_event, payload: string | { message: string; sessionId?: string }) => {
    const message = typeof payload === 'string' ? payload : payload?.message || '未知错误';
    const sessionId = typeof payload === 'string' ? undefined : payload?.sessionId;
    sessionCoordinator.handleAudioError(sessionId, message);
  });

  ipcMain.handle('dashboard:get-snapshot', () => getDashboardSnapshot());

  ipcMain.handle('dashboard:update-settings', (_event, partial: Partial<KeynoSettings>) => {
    if (
      partial.polishingMode !== undefined ||
      partial.ollamaModel !== undefined ||
      partial.ollamaBaseUrl !== undefined
    ) {
      setupJobManager.invalidateActiveJob();
      setupProgress = null;
    }

    const updated = store.updateSettings(partial);
    stateMachine.setHoldThresholdMs(updated.holdThresholdMs);
    polisher.updateConfig({
      baseUrl: updated.ollamaBaseUrl,
      model: updated.ollamaModel,
      vramPolicy: updated.vramPolicy,
    });
    ollamaManager.updateBaseUrl(updated.ollamaBaseUrl);
    if (partial.triggerVk !== undefined) {
      bridge.setTriggerVk(updated.triggerVk);
    }
    if (partial.macTriggerKey !== undefined) {
      bridge.setMacTriggerKey(updated.macTriggerKey);
    }
    if (partial.launchAtStartup !== undefined) {
      applyLaunchAtStartup(updated.launchAtStartup);
    }
    if (
      partial.polishingMode !== undefined ||
      partial.ollamaModel !== undefined ||
      partial.ollamaBaseUrl !== undefined
    ) {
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

  ipcMain.handle('dashboard:add-lexicon-alias', (_event, term: string, alias: string) => {
    const res = store.addLexiconAlias(term, alias);
    broadcastSnapshot();
    return {
      ok: res.ok,
      error: res.error,
      snapshot: getDashboardSnapshot(),
    };
  });

  ipcMain.handle('dashboard:remove-lexicon-alias', (_event, term: string, alias: string) => {
    store.removeLexiconAlias(term, alias);
    broadcastSnapshot();
    return getDashboardSnapshot();
  });

  ipcMain.handle('dashboard:set-self-test-active', (_event, active: boolean) => {
    micSelfTestActive = Boolean(active);
  });

  ipcMain.handle(
    'dashboard:test-transcribe',
    async (_event, payload: { bytes: Uint8Array; sampleRate: number }) => {
      if (!payload || !payload.bytes || payload.bytes.byteLength === 0) {
        return { ok: false, text: '', message: '未采集到音频，请重试' };
      }
      const copied = new Uint8Array(payload.bytes.byteLength);
      copied.set(payload.bytes);
      const samples = new Float32Array(copied.buffer);
      const sampleRate = payload.sampleRate || 16000;
      const gate = evaluateSpeechGate(samples, sampleRate);
      if (!gate.hasSpeech) {
        return { ok: false, text: '', message: '未检测到有效语音，请靠近麦克风后再试' };
      }
      try {
        const res = await asrEngine.transcribe(samples, sampleRate, { timeoutMs: 15000 });
        if (!res.text) {
          return { ok: false, text: '', message: '未识别到文字，请重试' };
        }
        const aliased = applyLexiconAliases(res.text, store.getSettings().personalLexicon);
        return { ok: true, text: aliased };
      } catch (err) {
        return {
          ok: false,
          text: '',
          message: err instanceof Error ? err.message : String(err),
        };
      }
    },
  );

  ipcMain.handle('dashboard:toggle-paused', () => {
    paused = !paused;
    bridge.setPaused(paused);
    if (paused && stateMachine.isCancellable()) {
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

  ipcMain.handle('dashboard:copy-last-result', (_event, kind: 'polished' | 'raw') => {
    const rec = recoverableStore.get();
    if (!rec) return false;
    clipboard.writeText(kind === 'raw' ? rec.rawTranscript : rec.polishedText);
    return true;
  });

  ipcMain.handle('dashboard:delete-history-record', (_event, id: string) => {
    store.deleteHistoryRecord(id);
    broadcastSnapshot();
    return getDashboardSnapshot();
  });

  ipcMain.handle('dashboard:clear-history', () => {
    store.clearHistory();
    recoverableStore.clear();
    broadcastSnapshot();
    return getDashboardSnapshot();
  });

  ipcMain.handle('dashboard:setup-ollama-and-model', async (_event, model: string) => {
    const result = await setupJobManager.startSetup(model);
    if (result.ok) {
      await refreshHealthAndConflict();
    } else {
      broadcastSnapshot();
    }
    return {
      ok: result.ok,
      error: result.error,
      snapshot: getDashboardSnapshot(),
    };
  });

  ipcMain.handle('dashboard:cancel-setup', () => {
    setupJobManager.invalidateActiveJob();
    broadcastSnapshot();
  });

  ipcMain.handle('dashboard:complete-onboarding', (_event, mode: PolishingMode) => {
    setupJobManager.invalidateActiveJob();
    setupProgress = null;
    store.updateSettings({
      polishingMode: mode === 'offline_only' ? 'offline_only' : 'ollama',
      onboardingCompleted: true,
    });
    void refreshHealthAndConflict();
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

  ipcMain.handle('dashboard:open-releases', async () => {
    await shell.openExternal('https://github.com/ClericWU/Keyno/releases');
  });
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

    // B06 + F2 + MSIX privacy: Deny camera/video checks at the session level,
    // and grant audio-only media permission strictly to trusted local windows.
    session.defaultSession.setPermissionCheckHandler((wc, permission, _origin, details) => {
      const isTrustedWindow = Boolean(
        wc &&
          ((hudWindow && !hudWindow.isDestroyed() && wc === hudWindow.webContents) ||
            (dashboardWindow && !dashboardWindow.isDestroyed() && wc === dashboardWindow.webContents)),
      );
      const url = wc?.getURL() || '';
      const mediaType = (details as { mediaType?: string } | undefined)?.mediaType;
      return isAudioOnlyMediaPermissionCheck({
        permission,
        mediaType,
        url,
        isTrustedWindow,
      });
    });

    session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
      const isTrustedHud = Boolean(hudWindow && !hudWindow.isDestroyed() && wc === hudWindow.webContents);
      const isTrustedSelfTest = Boolean(
        micSelfTestActive &&
          dashboardWindow &&
          !dashboardWindow.isDestroyed() &&
          wc === dashboardWindow.webContents,
      );
      const url = wc.getURL() || '';
      const mediaTypes = (details as { mediaTypes?: string[] } | undefined)?.mediaTypes;
      callback(
        isAudioOnlyMediaPermissionRequest({
          permission,
          mediaTypes,
          url,
          isTrustedWindow: isTrustedHud || isTrustedSelfTest,
        }),
      );
    });

    store = new LocalStore(app.getPath('userData'));
    const settings = store.getSettings();
    applyLaunchAtStartup(settings.launchAtStartup);

    asrEngine = new AsrWorkerClient({
      workerScriptPath: runtimePaths.asrWorkerJs,
      modelDir: runtimePaths.senseVoiceDir,
    });
    asrEngine.start();

    polisher = new OllamaPolisher({
      baseUrl: settings.ollamaBaseUrl,
      model: settings.ollamaModel,
      vramPolicy: settings.vramPolicy,
    });
    ollamaManager = new OllamaManager({ baseUrl: settings.ollamaBaseUrl });
    setupJobManager = new SetupJobManager(ollamaManager, store, {
      onProgress: (ev) => broadcastSetupProgress(ev),
      onSyncRuntime: (committed) => {
        polisher.updateConfig({
          baseUrl: committed.ollamaBaseUrl,
          model: committed.ollamaModel,
          vramPolicy: committed.vramPolicy,
        });
        ollamaManager.updateBaseUrl(committed.ollamaBaseUrl);
      },
      onCommitted: async () => {
        await refreshHealthAndConflict();
      },
    });

    bridge = createPlatformBridge(runtimePaths);
    injector = new ClipboardInjector(bridge, 150);
    recoverableStore = new RecoverableResultStore({
      onChanged: () => {
        if (trayController) {
          broadcastSnapshot();
        }
      },
    });

    stateMachine = new TriggerStateMachine(
      {
        onPhaseChange(phase: DictationPhase) {
          bridge.setRecording(
            phase === 'pressing' || phase === 'hold' || phase === 'hands_free',
          );
          bridge.setCancellable(phase !== 'idle' && phase !== 'injecting');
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
          activeTargetBounds = fgApp.windowBounds ?? null;
          dictationStartTime = Date.now();
          const session = sessionCoordinator.beginSession({
            pid: fgApp.pid ?? 0,
            windowId: fgApp.windowId ?? '',
            focusControlId: fgApp.focusControlId,
            processName: fgApp.processName,
            bundleId: fgApp.bundleId,
            windowTitle: fgApp.windowTitle,
            windowBounds: fgApp.windowBounds,
          });
          if (session && store.getSettings().polishingMode === 'ollama') {
            // Async VRAM warmup while user is speaking
            void polisher.warmup();
          }
        },
        onFinishDictation() {
          sessionCoordinator.requestStop();
        },
        onCancelDictation() {
          sessionCoordinator.cancelActiveSession('user_cancelled');
          showHudToast('已取消口述', 'info', 1200);
        },
      },
      { holdThresholdMs: settings.holdThresholdMs },
    );

    sessionCoordinator = new DictationSessionCoordinator(
      stateMachine,
      {
        sendStartCapture(payload) {
          hudWindow?.webContents.send('hud:capture-start', payload);
        },
        sendStopCapture(sessionId) {
          hudWindow?.webContents.send('hud:capture-stop', sessionId);
        },
        sendCancelCapture(sessionId) {
          hudWindow?.webContents.send('hud:capture-cancel', sessionId);
        },
        onAudioReady(session, samples, sampleRate) {
          return handleSessionAudioReady(session, samples, sampleRate);
        },
        onSessionError(_sessionId, _reason, message) {
          bridge.setRecording(false);
          bridge.setCancellable(false);
          showHudToast(message, 'error', 3500);
          broadcastSnapshot();
        },
      },
      {
        getCaptureOptions: () => {
          const current = store.getSettings();
          return {
            deviceId: current.audioInputDeviceId ?? null,
            maxDurationMs: (current.maxDictationSeconds ?? 120) * 1000,
          };
        },
      },
    );

    trayController = new TrayController({
      onOpenDashboard: () => openDashboardWindow(),
      onCopyLastResult: (kind) => {
        const rec = recoverableStore.get();
        if (!rec) return;
        clipboard.writeText(kind === 'raw' ? rec.rawTranscript : rec.polishedText);
        showHudToast(
          kind === 'raw' ? '已复制上次原始转写' : '已复制上次精修结果',
          'info',
          1600,
        );
      },
      onTogglePaused: () => {
        paused = !paused;
        bridge.setPaused(paused);
        if (paused && stateMachine.isCancellable()) {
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
        setupJobManager.invalidateActiveJob();
        setupProgress = null;
        store.updateSettings({ polishingMode: mode });
        void refreshHealthAndConflict();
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
        micSelfTestActive = false;
        recoverableStore?.clear();
        ollamaManager.cancel();
        asrEngine.stop();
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
      if (paused || micSelfTestActive) return;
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

    bridge.on('exit', () => {
      sessionCoordinator.handleBridgeExit();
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
    micSelfTestActive = false;
    recoverableStore?.clear();
    ollamaManager?.cancel();
    asrEngine?.stop();
    bridge?.stop();
  });
}

bootstrap();
