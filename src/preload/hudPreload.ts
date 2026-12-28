import { contextBridge, ipcRenderer } from 'electron';
import type {
  HudBridgeApi,
  HudStartCapturePayload,
  HudStatePayload,
} from '../shared/types';

const api: HudBridgeApi = {
  onState(cb) {
    ipcRenderer.on('hud:state', (_event, payload: HudStatePayload) => cb(payload));
  },
  onStartCapture(cb) {
    ipcRenderer.on('hud:capture-start', (_event, payload?: HudStartCapturePayload) => cb(payload));
  },
  onStopCapture(cb) {
    ipcRenderer.on('hud:capture-stop', (_event, sessionId?: string) => cb(sessionId));
  },
  onCancelCapture(cb) {
    ipcRenderer.on('hud:capture-cancel', (_event, sessionId?: string) => cb(sessionId));
  },
  sendHudReady() {
    ipcRenderer.send('hud:ready');
  },
  sendCaptureReady(sessionId) {
    ipcRenderer.send('hud:capture-ready', sessionId);
  },
  sendMaxDurationReached(sessionId) {
    ipcRenderer.send('hud:max-duration-reached', sessionId);
  },
  sendAudioResult(samples, sampleRate, sessionId) {
    // Pass Uint8Array view over the Float32Array buffer for zero-overhead IPC structured clone
    const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
    ipcRenderer.send('hud:audio-result', { bytes, sampleRate, sessionId });
  },
  sendAudioError(message, sessionId) {
    ipcRenderer.send('hud:audio-error', { message, sessionId });
  },
};

contextBridge.exposeInMainWorld('keynoHud', api);
