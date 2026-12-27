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
  togglePaused: () => ipcRenderer.invoke('dashboard:toggle-paused'),
  releaseVram: () => ipcRenderer.invoke('dashboard:release-vram'),
  refreshStatus: () => ipcRenderer.invoke('dashboard:refresh-status'),
  copyText: (text) => ipcRenderer.invoke('dashboard:copy-text', text),
  clearHistory: () => ipcRenderer.invoke('dashboard:clear-history'),
  setupOllamaAndModel: (model: string) =>
    ipcRenderer.invoke('dashboard:setup-ollama-and-model', model),
  cancelSetup: () => ipcRenderer.invoke('dashboard:cancel-setup'),
  completeOnboarding: (mode: PolishingMode) =>
    ipcRenderer.invoke('dashboard:complete-onboarding', mode),
  openMacPermissionSettings: (pane: 'accessibility' | 'microphone') =>
    ipcRenderer.invoke('dashboard:open-mac-permission-settings', pane),
};

contextBridge.exposeInMainWorld('keynoDashboard', api);
