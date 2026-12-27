import { contextBridge, ipcRenderer } from 'electron';
import type { HudBridgeApi, HudStatePayload } from '../shared/types';

const api: HudBridgeApi = {
  onState(cb) {
    ipcRenderer.on('hud:state', (_event, payload: HudStatePayload) => cb(payload));
  },
  onStartCapture(cb) {
    ipcRenderer.on('hud:capture-start', () => cb());
  },
  onStopCapture(cb) {
    ipcRenderer.on('hud:capture-stop', () => cb());
  },
  onCancelCapture(cb) {
    ipcRenderer.on('hud:capture-cancel', () => cb());
  },
  sendAudioResult(samples, sampleRate) {
    // Pass Uint8Array view over the Float32Array buffer for zero-overhead IPC structured clone
    const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
    ipcRenderer.send('hud:audio-result', { bytes, sampleRate });
  },
  sendAudioError(message) {
    ipcRenderer.send('hud:audio-error', message);
  },
};

contextBridge.exposeInMainWorld('keynoHud', api);
