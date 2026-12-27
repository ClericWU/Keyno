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
const selectVram = document.getElementById('select-vram') as HTMLSelectElement;
const chkAutoStyle = document.getElementById('chk-auto-style') as HTMLInputElement;
const chkStartup = document.getElementById('chk-startup') as HTMLInputElement;

const lexiconForm = document.getElementById('lexicon-form') as HTMLFormElement;
const lexiconInput = document.getElementById('lexicon-input') as HTMLInputElement;
const lexiconTags = document.getElementById('lexicon-tags') as HTMLDivElement;
const historyList = document.getElementById('history-list') as HTMLDivElement;

let forceWizardOpen = false;
let lastSnapshot: DashboardSnapshot | null = null;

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
  const triggerName = isMac ? formatMacKey(settings.macTriggerKey) : 'RightAlt';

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

  // Sync wizard radio with current setting when idle
  if (!status.setupProgress?.running) {
    const radio = document.querySelector<HTMLInputElement>(
      `input[name="wizard-model"][value="${settings.ollamaModel}"]`,
    );
    if (radio) radio.checked = true;
  }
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
  chkAutoStyle.checked = settings.autoStyleProfile;
  chkStartup.checked = settings.launchAtStartup;

  // Personal Lexicon
  lexiconTags.innerHTML = '';
  for (const term of settings.personalLexicon) {
    const tag = document.createElement('span');
    tag.className = 'tag';

    const span = document.createElement('span');
    span.textContent = term;
    tag.appendChild(span);

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.title = `移除 ${term}`;
    delBtn.textContent = '×';
    delBtn.addEventListener('click', () => {
      void window.keynoDashboard.removeLexiconTerm(term).then(render);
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

    const timing = document.createElement('span');
    timing.textContent = `${formatTime(item.createdAt)} · ${item.durationMs}ms`;

    meta.appendChild(badges);
    meta.appendChild(timing);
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

btnOpenWizard.addEventListener('click', () => {
  forceWizardOpen = true;
  if (lastSnapshot) render(lastSnapshot);
});

btnCloseWizard.addEventListener('click', () => {
  forceWizardOpen = false;
  if (lastSnapshot && !lastSnapshot.settings.onboardingCompleted) {
    void window.keynoDashboard
      .completeOnboarding(lastSnapshot.settings.polishingMode)
      .then(render);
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
  forceWizardOpen = false;
  const mode: PolishingMode = lastSnapshot?.settings.polishingMode ?? 'ollama';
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

lexiconForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const term = lexiconInput.value.trim();
  if (!term) return;
  lexiconInput.value = '';
  void window.keynoDashboard.addLexiconTerm(term).then(render);
});

window.keynoDashboard.onSnapshot((snapshot) => render(snapshot));
window.keynoDashboard.onSetupProgress((progress) => renderSetupProgress(progress));
void window.keynoDashboard.getSnapshot().then(render);
