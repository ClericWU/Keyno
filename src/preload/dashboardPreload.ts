import { contextBridge, ipcRenderer } from 'electron';
import type {
  DashboardBridgeApi,
  DashboardSnapshot,
  PolishingMode,
  SetupProgressEvent,
} from '../shared/types';

const api: DashboardBridgeApi = {
  getSnapshot: () => ipcRenderer.invoke('dashboard:get-snapshot'),
  onSnapshot(cb) {
    ipcRenderer.on('dashboard:snapshot', (_event, snapshot: DashboardSnapshot) => cb(snapshot));
  },
  onSetupProgress(cb) {
    ipcRenderer.on('dashboard:setup-progress', (_event, progress: SetupProgressEvent) =>
      cb(progress),
    );
  },
  updateSettings: (partial) => ipcRenderer.invoke('dashboard:update-settings', partial),
  addLexiconTerm: (term) => ipcRenderer.invoke('dashboard:add-lexicon', term),
  removeLexiconTerm: (term) => ipcRenderer.invoke('dashboard:remove-lexicon', term),
  addLexiconAlias: (term, alias) => ipcRenderer.invoke('dashboard:add-lexicon-alias', term, alias),
  removeLexiconAlias: (term, alias) => ipcRenderer.invoke('dashboard:remove-lexicon-alias', term, alias),
  setSelfTestActive: (active) => ipcRenderer.invoke('dashboard:set-self-test-active', active),
  testTranscribe: (samples, sampleRate) => {
    const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
    return ipcRenderer.invoke('dashboard:test-transcribe', { bytes, sampleRate });
  },
  togglePaused: () => ipcRenderer.invoke('dashboard:toggle-paused'),
  releaseVram: () => ipcRenderer.invoke('dashboard:release-vram'),
  refreshStatus: () => ipcRenderer.invoke('dashboard:refresh-status'),
  copyText: (text) => ipcRenderer.invoke('dashboard:copy-text', text),
  copyLastResult: (kind) => ipcRenderer.invoke('dashboard:copy-last-result', kind),
  deleteHistoryRecord: (id) => ipcRenderer.invoke('dashboard:delete-history-record', id),
  clearHistory: () => ipcRenderer.invoke('dashboard:clear-history'),
  setupOllamaAndModel: (model: string) =>
    ipcRenderer.invoke('dashboard:setup-ollama-and-model', model),
  cancelSetup: () => ipcRenderer.invoke('dashboard:cancel-setup'),
  completeOnboarding: (mode: PolishingMode) =>
    ipcRenderer.invoke('dashboard:complete-onboarding', mode),
  openMacPermissionSettings: (pane: 'accessibility' | 'microphone') =>
    ipcRenderer.invoke('dashboard:open-mac-permission-settings', pane),
  openExternalReleases: () => ipcRenderer.invoke('dashboard:open-releases'),
};

contextBridge.exposeInMainWorld('keynoDashboard', api);
