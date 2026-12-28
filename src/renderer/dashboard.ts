import type {
  DashboardBridgeApi,
  DashboardSnapshot,
  MacTriggerKey,
  PolishingMode,
  SetupProgressEvent,
} from '../shared/types';

declare global {
  interface Window {
    keynoDashboard: DashboardBridgeApi;
  }
}

const appVersionBadge = document.getElementById('app-version-badge') as HTMLSpanElement;
const footerVersionText = document.getElementById('footer-version-text') as HTMLSpanElement;
const btnOpenReleases = document.getElementById('btn-open-releases') as HTMLButtonElement;
const headerSubtitle = document.getElementById('header-subtitle') as HTMLParagraphElement;
const conflictBanner = document.getElementById('conflict-banner') as HTMLDivElement;

const btnOpenWizard = document.getElementById('btn-open-wizard') as HTMLButtonElement;
const btnCloseWizard = document.getElementById('btn-close-wizard') as HTMLButtonElement;
const btnRefresh = document.getElementById('btn-refresh') as HTMLButtonElement;
const btnReleaseVram = document.getElementById('btn-release-vram') as HTMLButtonElement;
const btnTogglePause = document.getElementById('btn-toggle-pause') as HTMLButtonElement;
const btnClearHistory = document.getElementById('btn-clear-history') as HTMLButtonElement;

const onboardingCard = document.getElementById('onboarding-card') as HTMLDivElement;
const stepMacPerms = document.getElementById('step-mac-perms') as HTMLDivElement;
const macPermDesc = document.getElementById('mac-perm-desc') as HTMLParagraphElement;
const btnOpenMacAx = document.getElementById('btn-open-mac-ax') as HTMLButtonElement;
const btnOpenMacMic = document.getElementById('btn-open-mac-mic') as HTMLButtonElement;
const btnRecheckMac = document.getElementById('btn-recheck-mac') as HTMLButtonElement;
const wizardAsrDesc = document.getElementById('wizard-asr-desc') as HTMLParagraphElement;
const wizardHotkeyDesc = document.getElementById('wizard-hotkey-desc') as HTMLParagraphElement;

const btnSetupOllama = document.getElementById('btn-setup-ollama') as HTMLButtonElement;
const btnCancelSetup = document.getElementById('btn-cancel-setup') as HTMLButtonElement;
const setupProgressWrap = document.getElementById('setup-progress-wrap') as HTMLDivElement;
const setupProgressFill = document.getElementById('setup-progress-fill') as HTMLDivElement;
const setupProgressText = document.getElementById('setup-progress-text') as HTMLDivElement;
const btnSkipOffline = document.getElementById('btn-skip-offline') as HTMLButtonElement;
const btnFinishWizard = document.getElementById('btn-finish-wizard') as HTMLButtonElement;

const dotAsr = document.getElementById('dot-asr') as HTMLSpanElement;
const txtAsr = document.getElementById('txt-asr') as HTMLSpanElement;
const subAsr = document.getElementById('sub-asr') as HTMLDivElement;

const dotOllama = document.getElementById('dot-ollama') as HTMLSpanElement;
const txtOllama = document.getElementById('txt-ollama') as HTMLSpanElement;
const subOllama = document.getElementById('sub-ollama') as HTMLDivElement;

const labelBridge = document.getElementById('label-bridge') as HTMLDivElement;
const dotBridge = document.getElementById('dot-bridge') as HTMLSpanElement;
const txtBridge = document.getElementById('txt-bridge') as HTMLSpanElement;
const subBridge = document.getElementById('sub-bridge') as HTMLDivElement;

const selectPolishingMode = document.getElementById('select-polishing-mode') as HTMLSelectElement;
const selectOllamaModel = document.getElementById('select-ollama-model') as HTMLSelectElement;
const prefModelWrap = document.getElementById('pref-model-wrap') as HTMLLabelElement;
const prefVramWrap = document.getElementById('pref-vram-wrap') as HTMLLabelElement;
const prefMacKeyWrap = document.getElementById('pref-mac-key-wrap') as HTMLLabelElement;
const selectMacKey = document.getElementById('select-mac-key') as HTMLSelectElement;
const selectAudioDevice = document.getElementById('select-audio-device') as HTMLSelectElement;
const selectWizardMic = document.getElementById('select-wizard-mic') as HTMLSelectElement;
const btnRefreshMics = document.getElementById('btn-refresh-mics') as HTMLButtonElement;
const btnRefreshMicsSettings = document.getElementById('btn-refresh-mics-settings') as HTMLButtonElement | null;
const btnMicTest = document.getElementById('btn-mic-test') as HTMLButtonElement;
const micLevelFill = document.getElementById('mic-level-fill') as HTMLDivElement;
const micTestPreview = document.getElementById('mic-test-preview') as HTMLDivElement;
const wizardMicStatus = document.getElementById('wizard-mic-status') as HTMLParagraphElement;
const selectVram = document.getElementById('select-vram') as HTMLSelectElement;
const chkAutoStyle = document.getElementById('chk-auto-style') as HTMLInputElement;
const chkStartup = document.getElementById('chk-startup') as HTMLInputElement;
const chkSaveHistory = document.getElementById('chk-save-history') as HTMLInputElement;

const recoverableSection = document.getElementById('recoverable-section') as HTMLDivElement;
const recoverableTitle = document.getElementById('recoverable-title') as HTMLHeadingElement;
const recoverableDesc = document.getElementById('recoverable-desc') as HTMLParagraphElement;
const recoverablePolishedText = document.getElementById('recoverable-polished-text') as HTMLDivElement;
const recoverableRawText = document.getElementById('recoverable-raw-text') as HTMLDivElement;
const btnRecoverPolished = document.getElementById('btn-recover-polished') as HTMLButtonElement;
const btnRecoverRaw = document.getElementById('btn-recover-raw') as HTMLButtonElement;

const lexiconForm = document.getElementById('lexicon-form') as HTMLFormElement;
const lexiconInput = document.getElementById('lexicon-input') as HTMLInputElement;
const lexiconError = document.getElementById('lexicon-error') as HTMLDivElement;
const lexiconTags = document.getElementById('lexicon-tags') as HTMLDivElement;
const historyList = document.getElementById('history-list') as HTMLDivElement;

let micTestStream: MediaStream | null = null;
let micTestCtx: AudioContext | null = null;
let micTestProc: ScriptProcessorNode | null = null;
let micTestChunks: Float32Array[] = [];
let micTestSamples = 0;
let micTestRate = 16000;
let micTestRunning = false;
let micTestToken = 0;

let forceWizardOpen = false;
let lastSnapshot: DashboardSnapshot | null = null;
let wizardDraftModel: string | null = null;

function formatMacKey(key: MacTriggerKey): string {
  if (key === 'rightOption') return '右 Option (⌥)';
  if (key === 'rightCommand') return '右 Command (⌘)';
  return 'Fn (🌐)';
}

function getSelectedWizardModel(): string {
  const checked = document.querySelector<HTMLInputElement>('input[name="wizard-model"]:checked');
  return checked?.value || 'qwen3:4b-instruct-2507-q4_K_M';
}

function formatTime(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleTimeString('zh-CN', { hour12: false });
  } catch {
    return iso;
  }
}

function renderSetupProgress(progress: SetupProgressEvent | null): void {
  if (!progress || progress.stage === 'idle') {
    setupProgressWrap.classList.add('hidden');
    btnSetupOllama.disabled = false;
    btnCancelSetup.classList.add('hidden');
    return;
  }

  setupProgressWrap.classList.remove('hidden');
  setupProgressText.textContent = progress.message;
  const pct = progress.percent !== null ? Math.max(4, Math.min(100, progress.percent)) : 35;
  setupProgressFill.style.width = `${pct}%`;

  btnSetupOllama.disabled = progress.running;
  btnCancelSetup.classList.toggle('hidden', !progress.running);
}

function render(snapshot: DashboardSnapshot): void {
  lastSnapshot = snapshot;
  const { status, settings, history } = snapshot;
  const isMac = status.platform === 'darwin';
  const triggerName = snapshot.triggerLabel || (isMac ? formatMacKey(settings.macTriggerKey) : 'RightAlt');

  if (status.appVersion) {
    appVersionBadge.textContent = `v${status.appVersion}`;
    appVersionBadge.classList.remove('hidden');
    footerVersionText.textContent = `Keyno v${status.appVersion} · 100% 本地离线运行，零后台联网`;
  }

  headerSubtitle.textContent = `100% 本地离线语音精修输入 · 主口述键 ${triggerName}（短按免提 / 长按松手即发 / Esc 取消）`;
  wizardHotkeyDesc.textContent = `按住 ${triggerName} 说话、松手自动上屏（按住口述）；轻按一下锁定持续录音，再按一下结束（免提长录）；录音中按 Esc 随时取消。`;

  // Onboarding card visibility
  const showWizard = forceWizardOpen || !settings.onboardingCompleted;
  onboardingCard.classList.toggle('hidden', !showWizard);

  // macOS permissions step inside onboarding
  stepMacPerms.classList.toggle('hidden', !isMac);
  if (isMac) {
    macPermDesc.textContent = status.macAccessibilityGranted
      ? '✓ 已获得 macOS 辅助功能权限！若使用 Fn（🌐）键弹出表情或切输入法，可在「系统设置 → 键盘」关闭 🌐 键默认动作，或在下方改用右 Option 键。'
      : '⚠ 尚未授予 macOS「辅助功能」权限，请点击下方按钮前往系统设置勾选 Keyno，然后点击“重新检测权限”。';
  }

  wizardAsrDesc.textContent = status.asrReady
    ? '✓ SenseVoiceSmall INT8 已就绪（已内置，100% 离线可用）。'
    : `⚠ 语音识别引擎暂未就绪：${status.asrError ?? '请检查模型文件'}`;

  // Keep user's wizard draft selection intact across 15s snapshot refreshes (B05)
  if (!wizardDraftModel) {
    wizardDraftModel = settings.ollamaModel;
  }
  const desiredWizardModel = wizardDraftModel;
  const radio = document.querySelector<HTMLInputElement>(
    `input[name="wizard-model"][value="${desiredWizardModel}"]`,
  );
  if (radio) radio.checked = true;
  renderSetupProgress(status.setupProgress);

  // Conflict banner
  conflictBanner.classList.toggle('visible', status.typelessConflict);

  // Pause button
  btnTogglePause.textContent = status.paused ? '恢复热键接管' : '暂停热键接管';
  btnTogglePause.classList.toggle('primary', !status.paused);

  // ASR status
  dotAsr.className = `dot ${status.asrReady ? '' : 'err'}`;
  txtAsr.textContent = status.asrReady ? '就绪（CPU 本地推理）' : '未就绪';
  subAsr.textContent = status.asrError ?? 'SenseVoiceSmall INT8 ONNX';

  // Ollama / Polishing status
  const isOfflineOnly = settings.polishingMode === 'offline_only';
  btnReleaseVram.classList.toggle('hidden', isOfflineOnly);
  prefModelWrap.classList.toggle('hidden', isOfflineOnly);
  prefVramWrap.classList.toggle('hidden', isOfflineOnly);

  if (isOfflineOnly) {
    dotOllama.className = 'dot';
    txtOllama.textContent = '仅离线转写模式';
    subOllama.textContent = '已跳过大模型，直接做基础去口水词清洗（可随时切回 Ollama）';
  } else if (status.ollamaReady && status.ollamaModelPresent) {
    dotOllama.className = 'dot';
    txtOllama.textContent = '就绪（本地模型精修）';
    subOllama.textContent = `Ollama · ${settings.ollamaModel}`;
  } else if (status.ollamaReady) {
    dotOllama.className = 'dot warn';
    txtOllama.textContent = '缺少精修模型';
    subOllama.textContent = status.ollamaError ?? `请点击“环境向导”一键拉取 ${settings.ollamaModel}`;
  } else {
    dotOllama.className = 'dot err';
    txtOllama.textContent = status.ollamaInstalled ? 'Ollama 未运行' : '未安装 Ollama';
    subOllama.textContent = '可点击右上角“环境向导”一键安装，或切换为仅离线转写模式';
  }

  // Bridge status
  labelBridge.textContent = isMac ? '全局热键钩子（macOS）' : '全局热键钩子（Win32）';
  if (status.paused) {
    dotBridge.className = 'dot warn';
    txtBridge.textContent = '已暂停接管';
    subBridge.textContent = `${triggerName} 已放行给系统或其他应用`;
  } else if (isMac && !status.macAccessibilityGranted) {
    dotBridge.className = 'dot warn';
    txtBridge.textContent = '等待系统授权';
    subBridge.textContent = '请先在环境向导中授予 macOS 辅助功能权限';
  } else if (status.bridgeReady) {
    dotBridge.className = 'dot';
    txtBridge.textContent = `监听中（${triggerName}）`;
    subBridge.textContent = '低层钩子运行正常 · 零抢焦点';
  } else {
    dotBridge.className = 'dot err';
    txtBridge.textContent = '未连接';
    subBridge.textContent = '请检查系统热键桥接进程是否正常启动';
  }

  // Preferences
  selectPolishingMode.value = settings.polishingMode;
  if ([...selectOllamaModel.options].some((o) => o.value === settings.ollamaModel)) {
    selectOllamaModel.value = settings.ollamaModel;
  }
  selectVram.value = settings.vramPolicy;
  prefMacKeyWrap.classList.toggle('hidden', !isMac);
  selectMacKey.value = settings.macTriggerKey;
  syncAudioDeviceSelectValue(settings.audioInputDeviceId ?? '');
  chkAutoStyle.checked = settings.autoStyleProfile;
  chkStartup.checked = settings.launchAtStartup;
  chkSaveHistory.checked = settings.saveHistory !== false;

  // F1 Recoverable result panel (shown when not_sent / uncertain, or when history saving is disabled)
  const rec = snapshot.recoverableResult ?? null;
  const shouldShowRecoverable = Boolean(
    rec && (rec.outcome !== 'sent' || settings.saveHistory === false),
  );
  recoverableSection.classList.toggle('hidden', !shouldShowRecoverable);
  if (rec && shouldShowRecoverable) {
    if (rec.outcome === 'not_sent') {
      recoverableTitle.textContent = '⚠ 未自动粘贴 — 可在此取回最近结果';
      recoverableDesc.textContent =
        '因目标窗口切换或剪贴板受保护未自动粘贴，不会占用当前剪贴板。点击下方按钮手动复制。';
    } else if (rec.outcome === 'uncertain') {
      recoverableTitle.textContent = '⚠ 粘贴状态未知 — 请先检查目标窗口再复制';
      recoverableDesc.textContent =
        '系统未收到明确的发键确认，请先确认目标输入框内是否已有文字，避免重复粘贴。';
    } else {
      recoverableTitle.textContent = '最近一次口述结果（无历史模式 · 仅内存临时保留 5 分钟）';
      recoverableDesc.textContent =
        '当前已关闭历史落盘，本结果仅驻留内存并在 5 分钟后或清空/退出时自动销毁。';
    }
    recoverablePolishedText.textContent = rec.polishedText;
    recoverableRawText.textContent = rec.rawTranscript;
  }

  // Personal Lexicon (Option B: LexiconEntry[] with per-term offline aliases)
  lexiconTags.innerHTML = '';
  for (const entry of settings.personalLexicon) {
    const tag = document.createElement('div');
    tag.className = 'tag';
    tag.style.borderRadius = '10px';
    tag.style.padding = '6px 10px';
    tag.style.flexWrap = 'wrap';

    const span = document.createElement('strong');
    span.textContent = entry.term;
    tag.appendChild(span);

    for (const alias of entry.aliases) {
      const aliasPill = document.createElement('span');
      aliasPill.className = 'badge';
      aliasPill.style.fontSize = '11px';
      aliasPill.textContent = `${alias} → `;
      const rmAliasBtn = document.createElement('button');
      rmAliasBtn.type = 'button';
      rmAliasBtn.title = `移除别名 ${alias}`;
      rmAliasBtn.textContent = '×';
      rmAliasBtn.addEventListener('click', () => {
        lexiconError.textContent = '';
        void window.keynoDashboard.removeLexiconAlias?.(entry.term, alias).then(render);
      });
      aliasPill.appendChild(rmAliasBtn);
      tag.appendChild(aliasPill);
    }

    const addAliasBtn = document.createElement('button');
    addAliasBtn.type = 'button';
    addAliasBtn.title = `为 ${entry.term} 添加离线别名`;
    addAliasBtn.textContent = '+别名';
    addAliasBtn.style.fontSize = '11px';
    addAliasBtn.addEventListener('click', () => {
      const alias = window.prompt(`为「${entry.term}」添加离线替换别名（如 use effect）：`);
      if (!alias || !alias.trim()) return;
      lexiconError.textContent = '';
      void window.keynoDashboard.addLexiconAlias?.(entry.term, alias.trim()).then((res) => {
        if (!res.ok && res.error) {
          lexiconError.textContent = res.error;
        }
        render(res.snapshot);
      });
    });
    tag.appendChild(addAliasBtn);

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.title = `移除 ${entry.term}`;
    delBtn.textContent = '×';
    delBtn.addEventListener('click', () => {
      lexiconError.textContent = '';
      void window.keynoDashboard.removeLexiconTerm(entry.term).then(render);
    });
    tag.appendChild(delBtn);

    lexiconTags.appendChild(tag);
  }

  // History list
  historyList.innerHTML = '';
  if (history.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'history-empty';
    empty.textContent = `暂无口述记录。按下 ${triggerName} 说一句话试试吧！`;
    historyList.appendChild(empty);
    return;
  }

  for (const item of history) {
    const card = document.createElement('div');
    card.className = 'history-item';

    const meta = document.createElement('div');
    meta.className = 'history-meta';

    const badges = document.createElement('div');
    badges.className = 'meta-badges';

    const appBadge = document.createElement('span');
    appBadge.className = 'badge';
    appBadge.textContent = item.appName || 'Unknown';
    badges.appendChild(appBadge);

    const styleBadge = document.createElement('span');
    styleBadge.className = 'badge';
    styleBadge.textContent = item.styleProfile === 'chat' ? '聊天档位' : '文档档位';
    badges.appendChild(styleBadge);

    if (item.usedFallback) {
      const fbBadge = document.createElement('span');
      fbBadge.className = 'badge';
      fbBadge.textContent = '原稿兜底';
      badges.appendChild(fbBadge);
    }

    const outcomeBadge = document.createElement('span');
    outcomeBadge.className = 'badge';
    if (item.injectionOutcome === 'sent') {
      outcomeBadge.textContent = '已发送粘贴快捷键';
    } else if (item.injectionOutcome === 'not_sent') {
      outcomeBadge.textContent = '未自动粘贴';
    } else if (item.injectionOutcome === 'uncertain') {
      outcomeBadge.textContent = '粘贴状态未知';
    } else {
      outcomeBadge.textContent = '旧记录';
    }
    badges.appendChild(outcomeBadge);

    const rightMeta = document.createElement('div');
    rightMeta.className = 'meta-badges';
    const timing = document.createElement('span');
    const ms = item.processingDurationMs ?? item.durationMs;
    timing.textContent = `${formatTime(item.createdAt)} · ${ms}ms`;
    rightMeta.appendChild(timing);

    const delItemBtn = document.createElement('button');
    delItemBtn.type = 'button';
    delItemBtn.textContent = '删除';
    delItemBtn.style.fontSize = '11px';
    delItemBtn.style.padding = '2px 6px';
    delItemBtn.addEventListener('click', () => {
      void window.keynoDashboard.deleteHistoryRecord?.(item.id).then(render);
    });
    rightMeta.appendChild(delItemBtn);

    meta.appendChild(badges);
    meta.appendChild(rightMeta);
    card.appendChild(meta);

    const cols = document.createElement('div');
    cols.className = 'history-cols';

    cols.appendChild(buildTextColumn('精修文本（Polished Text）', item.polishedText, '复制精修'));
    cols.appendChild(buildTextColumn('原始转写（Raw Transcript）', item.rawTranscript, '复制原稿'));

    card.appendChild(cols);
    historyList.appendChild(card);
  }
}

function buildTextColumn(title: string, text: string, btnLabel: string): HTMLDivElement {
  const box = document.createElement('div');
  box.className = 'col-box';

  const top = document.createElement('div');
  const titleEl = document.createElement('div');
  titleEl.className = 'col-title';
  titleEl.textContent = title;
  const textEl = document.createElement('div');
  textEl.className = 'col-text';
  textEl.textContent = text;
  top.appendChild(titleEl);
  top.appendChild(textEl);

  const actions = document.createElement('div');
  actions.className = 'col-actions';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = btnLabel;
  btn.addEventListener('click', () => {
    void window.keynoDashboard.copyText(text).then(() => {
      const prev = btn.textContent;
      btn.textContent = '已复制 ✓';
      setTimeout(() => {
        btn.textContent = prev;
      }, 1200);
    });
  });
  actions.appendChild(btn);

  box.appendChild(top);
  box.appendChild(actions);
  return box;
}

for (const radioEl of Array.from(document.querySelectorAll<HTMLInputElement>('input[name="wizard-model"]'))) {
  radioEl.addEventListener('change', () => {
    if (radioEl.checked) {
      wizardDraftModel = radioEl.value;
    }
  });
}

btnOpenWizard.addEventListener('click', () => {
  forceWizardOpen = true;
  wizardDraftModel = lastSnapshot?.settings.ollamaModel ?? wizardDraftModel;
  if (lastSnapshot) render(lastSnapshot);
});

btnCloseWizard.addEventListener('click', () => {
  stopMicSelfTest(true);
  forceWizardOpen = false;
  if (lastSnapshot && !lastSnapshot.settings.onboardingCompleted) {
    const readyForOllama =
      lastSnapshot.settings.polishingMode === 'ollama' &&
      lastSnapshot.status.ollamaReady &&
      lastSnapshot.status.ollamaModelPresent;
    const mode: PolishingMode = readyForOllama ? 'ollama' : 'offline_only';
    void window.keynoDashboard.completeOnboarding(mode).then(render);
  } else if (lastSnapshot) {
    render(lastSnapshot);
  }
});

btnOpenMacAx.addEventListener('click', () => {
  void window.keynoDashboard.openMacPermissionSettings('accessibility');
});

btnOpenMacMic.addEventListener('click', () => {
  void window.keynoDashboard.openMacPermissionSettings('microphone');
});

btnRecheckMac.addEventListener('click', () => {
  void window.keynoDashboard.refreshStatus().then(render);
});

btnSetupOllama.addEventListener('click', () => {
  const model = getSelectedWizardModel();
  btnSetupOllama.disabled = true;
  void window.keynoDashboard.setupOllamaAndModel(model).then(({ snapshot }) => {
    render(snapshot);
  });
});

btnCancelSetup.addEventListener('click', () => {
  void window.keynoDashboard.cancelSetup();
});

btnSkipOffline.addEventListener('click', () => {
  forceWizardOpen = false;
  void window.keynoDashboard.completeOnboarding('offline_only').then(render);
});

btnFinishWizard.addEventListener('click', () => {
  const readyForOllama = Boolean(
    lastSnapshot?.status.ollamaReady && lastSnapshot?.status.ollamaModelPresent,
  );
  if (!readyForOllama && lastSnapshot?.settings.polishingMode !== 'offline_only') {
    const useOffline = window.confirm(
      '本地 Ollama 精修模型尚未就绪。点击「确定」将以「仅离线转写」模式完成向导（稍后可随时在向导中安装）；点击「取消」留在向导继续安装。',
    );
    if (!useOffline) return;
    forceWizardOpen = false;
    void window.keynoDashboard.completeOnboarding('offline_only').then(render);
    return;
  }
  forceWizardOpen = false;
  const mode: PolishingMode = readyForOllama ? 'ollama' : 'offline_only';
  void window.keynoDashboard.completeOnboarding(mode).then(render);
});

btnRefresh.addEventListener('click', () => {
  void window.keynoDashboard.refreshStatus().then(render);
});

btnReleaseVram.addEventListener('click', () => {
  btnReleaseVram.disabled = true;
  void window.keynoDashboard.releaseVram().then(({ snapshot }) => {
    render(snapshot);
    btnReleaseVram.disabled = false;
  });
});

btnTogglePause.addEventListener('click', () => {
  void window.keynoDashboard.togglePaused().then(render);
});

btnClearHistory.addEventListener('click', () => {
  void window.keynoDashboard.clearHistory().then(render);
});

selectPolishingMode.addEventListener('change', () => {
  const polishingMode: PolishingMode =
    selectPolishingMode.value === 'offline_only' ? 'offline_only' : 'ollama';
  void window.keynoDashboard.updateSettings({ polishingMode }).then(render);
});

selectOllamaModel.addEventListener('change', () => {
  void window.keynoDashboard
    .updateSettings({ ollamaModel: selectOllamaModel.value })
    .then(render);
});

selectVram.addEventListener('change', () => {
  const vramPolicy = selectVram.value === 'always' ? 'always' : '15m';
  void window.keynoDashboard.updateSettings({ vramPolicy }).then(render);
});

selectMacKey.addEventListener('change', () => {
  const val = selectMacKey.value;
  const macTriggerKey: MacTriggerKey =
    val === 'rightOption' || val === 'rightCommand' ? val : 'fn';
  void window.keynoDashboard.updateSettings({ macTriggerKey }).then(render);
});

chkAutoStyle.addEventListener('change', () => {
  void window.keynoDashboard
    .updateSettings({ autoStyleProfile: chkAutoStyle.checked })
    .then(render);
});

chkStartup.addEventListener('change', () => {
  void window.keynoDashboard
    .updateSettings({ launchAtStartup: chkStartup.checked })
    .then(render);
});

chkSaveHistory.addEventListener('change', () => {
  void window.keynoDashboard
    .updateSettings({ saveHistory: chkSaveHistory.checked })
    .then(render);
});

btnRecoverPolished.addEventListener('click', () => {
  void window.keynoDashboard.copyLastResult?.('polished').then((ok) => {
    if (!ok) return;
    const prev = btnRecoverPolished.textContent;
    btnRecoverPolished.textContent = '已复制 ✓';
    setTimeout(() => {
      btnRecoverPolished.textContent = prev;
    }, 1200);
  });
});

btnRecoverRaw.addEventListener('click', () => {
  void window.keynoDashboard.copyLastResult?.('raw').then((ok) => {
    if (!ok) return;
    const prev = btnRecoverRaw.textContent;
    btnRecoverRaw.textContent = '已复制 ✓';
    setTimeout(() => {
      btnRecoverRaw.textContent = prev;
    }, 1200);
  });
});

lexiconForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const term = lexiconInput.value.trim();
  if (!term) return;
  lexiconInput.value = '';
  void window.keynoDashboard.addLexiconTerm(term).then(render);
});

function downsampleMicTest(input: Float32Array, fromRate: number): Float32Array {
  const target = 16000;
  if (fromRate === target) return input;
  const ratio = fromRate / target;
  const len = Math.max(1, Math.floor(input.length / ratio));
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const src = i * ratio;
    const i0 = Math.floor(src);
    const i1 = Math.min(i0 + 1, input.length - 1);
    const f = src - i0;
    out[i] = input[i0] * (1 - f) + input[i1] * f;
  }
  return out;
}

function stopMicSelfTest(discard = false): void {
  micTestToken += 1;
  micTestRunning = false;
  btnMicTest.textContent = '试说一句';
  micLevelFill.style.width = '0%';

  if (micTestProc) {
    micTestProc.onaudioprocess = null;
    try { micTestProc.disconnect(); } catch { /* ignore */ }
    micTestProc = null;
  }
  if (micTestStream) {
    for (const track of micTestStream.getTracks()) {
      try { track.stop(); } catch { /* ignore */ }
    }
    micTestStream = null;
  }
  if (micTestCtx) {
    void micTestCtx.close().catch(() => {});
    micTestCtx = null;
  }
  void window.keynoDashboard.setSelfTestActive?.(false);

  if (discard) {
    micTestChunks = [];
    micTestSamples = 0;
  }
}

function syncAudioDeviceSelectValue(selectedId: string): void {
  for (const sel of [selectWizardMic, selectAudioDevice]) {
    if (!sel) continue;
    const opts = Array.from(sel.options ?? []);
    if (selectedId && !opts.some((o) => o.value === selectedId)) {
      const opt = document.createElement('option');
      opt.value = selectedId;
      opt.textContent = `已保存的麦克风 (${selectedId.slice(0, 8)})`;
      sel.appendChild(opt);
    }
    sel.value = selectedId;
  }
}

async function refreshAudioDevices(): Promise<void> {
  if (!navigator.mediaDevices?.enumerateDevices) return;
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const inputs = devices.filter((d) => d.kind === 'audioinput');
    const selectedId = lastSnapshot?.settings.audioInputDeviceId ?? '';
    for (const sel of [selectWizardMic, selectAudioDevice]) {
      if (!sel) continue;
      sel.innerHTML = '<option value="">跟随系统默认麦克风</option>';
      for (const dev of inputs) {
        const opt = document.createElement('option');
        opt.value = dev.deviceId;
        opt.textContent = dev.label || `麦克风 (${dev.deviceId.slice(0, 8)})`;
        sel.appendChild(opt);
      }
      sel.value = inputs.some((d) => d.deviceId === selectedId) ? selectedId : '';
    }
  } catch {
    // Ignore enumerate failure when permission not yet granted
  }
}

async function toggleMicSelfTest(): Promise<void> {
  if (micTestRunning) {
    const chunks = micTestChunks;
    const count = micTestSamples;
    const rate = micTestRate;
    stopMicSelfTest(true);
    if (count === 0) {
      micTestPreview.textContent = '未采集到音频，请重试。';
      return;
    }
    micTestPreview.textContent = '正在本地转写预览…';
    const merged = new Float32Array(count);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.length;
    }
    const pcm16k = downsampleMicTest(merged, rate);
    const res = await window.keynoDashboard.testTranscribe?.(pcm16k, 16000);
    if (res?.ok) {
      micTestPreview.textContent = `✓ 试说转写预览：${res.text}`;
    } else {
      micTestPreview.textContent = `⚠ ${res?.message || '试说失败，请检查麦克风后重试'}`;
    }
    return;
  }

  const myToken = ++micTestToken;
  micTestChunks = [];
  micTestSamples = 0;
  micTestPreview.textContent = '正在请求麦克风权限…';
  await window.keynoDashboard.setSelfTestActive?.(true);

  let localStream: MediaStream | null = null;
  try {
    const chosenId = selectWizardMic.value || lastSnapshot?.settings.audioInputDeviceId || '';
    const audioConstraint: MediaTrackConstraints = chosenId
      ? { channelCount: 1, sampleRate: 16000, deviceId: { exact: chosenId } }
      : { channelCount: 1, sampleRate: 16000 };
    localStream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraint, video: false });
    if (myToken !== micTestToken || document.hidden) {
      for (const t of localStream.getTracks()) t.stop();
      void window.keynoDashboard.setSelfTestActive?.(false);
      return;
    }

    micTestStream = localStream;
    micTestCtx = new AudioContext({ sampleRate: 16000 });
    micTestRate = micTestCtx.sampleRate || 16000;
    const src = micTestCtx.createMediaStreamSource(localStream);
    micTestProc = micTestCtx.createScriptProcessor(2048, 1, 1);
    micTestProc.onaudioprocess = (ev) => {
      if (!micTestRunning) return;
      const ch = ev.inputBuffer.getChannelData(0);
      const copy = new Float32Array(ch.length);
      copy.set(ch);
      micTestChunks.push(copy);
      micTestSamples += copy.length;
      let sumSq = 0;
      for (let i = 0; i < copy.length; i += 4) sumSq += copy[i] * copy[i];
      const rms = Math.sqrt(sumSq / Math.max(1, copy.length / 4));
      micLevelFill.style.width = `${Math.min(100, Math.round(rms * 400))}%`;
    };
    src.connect(micTestProc);
    micTestProc.connect(micTestCtx.destination);
    micTestRunning = true;
    btnMicTest.textContent = '结束试说并转写';
    micTestPreview.textContent = '正在收音，请说一句话，说完点击「结束试说并转写」…';
  } catch (err) {
    if (localStream) {
      for (const t of localStream.getTracks()) t.stop();
    }
    stopMicSelfTest(true);
    const msg = err instanceof Error ? err.message : String(err);
    wizardMicStatus.textContent = `⚠ 麦克风不可用（${msg}），请检查系统麦克风权限或切换设备后重试。`;
    micTestPreview.textContent = '试说未启动。';
  }
}

btnRefreshMics.addEventListener('click', () => {
  void refreshAudioDevices();
});

btnRefreshMicsSettings?.addEventListener('click', () => {
  void refreshAudioDevices();
});

btnMicTest.addEventListener('click', () => {
  void toggleMicSelfTest();
});

for (const sel of [selectWizardMic, selectAudioDevice]) {
  sel.addEventListener('change', () => {
    const deviceId = sel.value || null;
    void window.keynoDashboard.updateSettings({ audioInputDeviceId: deviceId }).then((snap) => {
      render(snap);
    });
  });
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden && micTestRunning) {
    stopMicSelfTest(true);
  }
});

btnOpenReleases.addEventListener('click', () => {
  void window.keynoDashboard.openExternalReleases?.();
});

window.keynoDashboard.onSnapshot((snapshot) => render(snapshot));
window.keynoDashboard.onSetupProgress((progress) => renderSetupProgress(progress));
void window.keynoDashboard.getSnapshot().then((snap) => {
  render(snap);
});
