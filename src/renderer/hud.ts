import type {
  HudBridgeApi,
  HudStartCapturePayload,
  HudStatePayload,
} from '../shared/types';

declare global {
  interface Window {
    keynoHud: HudBridgeApi;
  }
}

const TARGET_SAMPLE_RATE = 16000;

const capsuleEl = document.getElementById('capsule') as HTMLDivElement;
const labelEl = document.getElementById('label') as HTMLSpanElement;
const hintEl = document.getElementById('hint') as HTMLSpanElement;
const barEls = Array.from(document.querySelectorAll('#bars .bar')) as HTMLDivElement[];

let audioContext: AudioContext | null = null;
let mediaStream: MediaStream | null = null;
let sourceNode: MediaStreamAudioSourceNode | null = null;
let processorNode: ScriptProcessorNode | null = null;
let capturedChunks: Float32Array[] = [];
let totalSamples = 0;
let captureSampleRate = TARGET_SAMPLE_RATE;

let activeSessionId: string | null = null;
let captureState: 'idle' | 'starting' | 'capturing' = 'idle';
let maxDurationTimer: ReturnType<typeof setTimeout> | null = null;
let countdownTimer: ReturnType<typeof setInterval> | null = null;
let lastStatePayload: HudStatePayload | null = null;

function stopTracks(stream: MediaStream | null): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // ignore
    }
  }
}

function clearDurationTimers(): void {
  if (maxDurationTimer !== null) {
    clearTimeout(maxDurationTimer);
    maxDurationTimer = null;
  }
  if (countdownTimer !== null) {
    clearInterval(countdownTimer);
    countdownTimer = null;
  }
}

function updateWaveform(rms: number): void {
  const scaled = Math.min(1, rms * 10);
  const weights = [0.45, 0.72, 0.92, 1.0, 0.88, 0.68, 0.42];
  for (let i = 0; i < barEls.length; i++) {
    const jitter = 0.8 + Math.random() * 0.4;
    const h = Math.max(4, Math.min(20, Math.round(4 + scaled * 16 * weights[i] * jitter)));
    barEls[i].style.height = `${h}px`;
  }
}

function resetWaveform(): void {
  for (const bar of barEls) {
    bar.style.height = '4px';
  }
}

function downsampleTo16k(input: Float32Array, fromRate: number): Float32Array {
  if (fromRate === TARGET_SAMPLE_RATE) {
    return input;
  }
  const ratio = fromRate / TARGET_SAMPLE_RATE;
  const outLength = Math.max(1, Math.floor(input.length / ratio));
  const out = new Float32Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const srcIdx = i * ratio;
    const idx0 = Math.floor(srcIdx);
    const idx1 = Math.min(idx0 + 1, input.length - 1);
    const frac = srcIdx - idx0;
    out[i] = input[idx0] * (1 - frac) + input[idx1] * frac;
  }
  return out;
}

function teardownAudio(): void {
  clearDurationTimers();
  if (processorNode) {
    processorNode.onaudioprocess = null;
    try {
      processorNode.disconnect();
    } catch {
      // ignore
    }
    processorNode = null;
  }
  if (sourceNode) {
    try {
      sourceNode.disconnect();
    } catch {
      // ignore
    }
    sourceNode = null;
  }
  stopTracks(mediaStream);
  mediaStream = null;
  if (audioContext) {
    void audioContext.close().catch(() => {});
    audioContext = null;
  }
  resetWaveform();
}

async function acquireMicrophoneStream(deviceId?: string | null): Promise<MediaStream> {
  const baseAudio: MediaTrackConstraints = {
    channelCount: 1,
    sampleRate: TARGET_SAMPLE_RATE,
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  };

  if (deviceId) {
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: { ...baseAudio, deviceId: { exact: deviceId } },
        video: false,
      });
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      if (name === 'OverconstrainedError' || name === 'NotFoundError') {
        // Fallback to system default device if saved device was unplugged
        return await navigator.mediaDevices.getUserMedia({
          audio: baseAudio,
          video: false,
        });
      }
      throw err;
    }
  }

  return await navigator.mediaDevices.getUserMedia({
    audio: baseAudio,
    video: false,
  });
}

async function startCapture(payload?: HudStartCapturePayload): Promise<void> {
  const sessionId = payload?.sessionId || 'legacy';
  teardownAudio();
  capturedChunks = [];
  totalSamples = 0;
  activeSessionId = sessionId;
  captureState = 'starting';

  let localStream: MediaStream | null = null;
  try {
    localStream = await acquireMicrophoneStream(payload?.deviceId);

    // Re-check session validity after async getUserMedia completes
    if (activeSessionId !== sessionId || captureState !== 'starting') {
      stopTracks(localStream);
      return;
    }

    const Ctx = window.AudioContext;
    const localCtx = new Ctx({ sampleRate: TARGET_SAMPLE_RATE });
    if (activeSessionId !== sessionId || captureState !== 'starting') {
      stopTracks(localStream);
      void localCtx.close().catch(() => {});
      return;
    }

    mediaStream = localStream;
    audioContext = localCtx;
    captureSampleRate = audioContext.sampleRate || TARGET_SAMPLE_RATE;

    sourceNode = audioContext.createMediaStreamSource(mediaStream);
    processorNode = audioContext.createScriptProcessor(2048, 1, 1);

    processorNode.onaudioprocess = (event: AudioProcessingEvent) => {
      if (activeSessionId !== sessionId || captureState !== 'capturing') return;
      const channelData = event.inputBuffer.getChannelData(0);
      const copy = new Float32Array(channelData.length);
      copy.set(channelData);
      capturedChunks.push(copy);
      totalSamples += copy.length;

      let sumSq = 0;
      for (let i = 0; i < copy.length; i += 4) {
        sumSq += copy[i] * copy[i];
      }
      const rms = Math.sqrt(sumSq / Math.max(1, copy.length / 4));
      updateWaveform(rms);
    };

    sourceNode.connect(processorNode);
    processorNode.connect(audioContext.destination);
    captureState = 'capturing';

    window.keynoHud.sendCaptureReady?.(sessionId);

    const maxDurationMs = payload?.maxDurationMs;
    if (typeof maxDurationMs === 'number' && maxDurationMs > 0) {
      const deadline = Date.now() + maxDurationMs;
      countdownTimer = setInterval(() => {
        if (activeSessionId !== sessionId || captureState !== 'capturing') {
          clearDurationTimers();
          return;
        }
        const remainingSec = Math.ceil((deadline - Date.now()) / 1000);
        if (remainingSec <= 10 && remainingSec > 0 && lastStatePayload) {
          renderState({ ...lastStatePayload, countdownSeconds: remainingSec });
        }
      }, 500);

      maxDurationTimer = setTimeout(() => {
        if (activeSessionId !== sessionId || captureState !== 'capturing') return;
        window.keynoHud.sendMaxDurationReached?.(sessionId);
      }, maxDurationMs);
    }
  } catch (err) {
    stopTracks(localStream);
    // Ignore stale session errors so they never clobber a newer session
    if (activeSessionId !== sessionId) {
      return;
    }
    activeSessionId = null;
    captureState = 'idle';
    teardownAudio();
    const message = err instanceof Error ? err.message : String(err);
    window.keynoHud.sendAudioError(message, sessionId);
  }
}

function stopCaptureAndSend(sessionId?: string): void {
  if (sessionId && activeSessionId !== sessionId) {
    return;
  }
  const currentId = activeSessionId ?? sessionId ?? 'legacy';
  const prevState = captureState;

  // Immediately invalidate session and wipe in-memory buffers
  activeSessionId = null;
  captureState = 'idle';
  const chunks = capturedChunks;
  const count = totalSamples;
  const rate = captureSampleRate;
  capturedChunks = [];
  totalSamples = 0;
  teardownAudio();

  // If stopped while still awaiting getUserMedia, notify main immediately with empty result
  if (prevState !== 'capturing' || count === 0) {
    window.keynoHud.sendAudioResult(new Float32Array(0), TARGET_SAMPLE_RATE, currentId);
    return;
  }

  const merged = new Float32Array(count);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }

  const pcm16k = downsampleTo16k(merged, rate);
  window.keynoHud.sendAudioResult(pcm16k, TARGET_SAMPLE_RATE, currentId);
}

function cancelCapture(sessionId?: string): void {
  if (sessionId && activeSessionId !== sessionId) {
    return;
  }
  activeSessionId = null;
  captureState = 'idle';
  capturedChunks = [];
  totalSamples = 0;
  teardownAudio();
}

function renderState(payload: HudStatePayload): void {
  lastStatePayload = payload;
  capsuleEl.className = 'capsule';
  if (payload.visible) {
    capsuleEl.classList.add('visible');
  }

  if (payload.message) {
    if (payload.level === 'warn') capsuleEl.classList.add('warn');
    if (payload.level === 'error') capsuleEl.classList.add('error');
    labelEl.textContent = payload.message;
    hintEl.textContent = '';
    return;
  }

  const triggerLabel = payload.triggerLabel || 'RightAlt';
  const modelLabel = payload.modelLabel || 'Ollama';
  const countdownSuffix =
    typeof payload.countdownSeconds === 'number' && payload.countdownSeconds > 0
      ? ` · 剩余 ${payload.countdownSeconds}s`
      : '';

  switch (payload.phase) {
    case 'pressing':
    case 'hold':
      capsuleEl.classList.add('recording');
      labelEl.textContent = '聆听中';
      hintEl.textContent = `松手即发 · Esc 取消${countdownSuffix}`;
      break;
    case 'hands_free':
      capsuleEl.classList.add('recording');
      labelEl.textContent = '免提长录';
      hintEl.textContent = `再按 ${triggerLabel} 结束 · Esc 取消${countdownSuffix}`;
      break;
    case 'transcribing':
      capsuleEl.classList.add('processing');
      labelEl.textContent = '转写中…';
      hintEl.textContent = 'SenseVoice · Esc 取消';
      break;
    case 'polishing':
      capsuleEl.classList.add('processing');
      labelEl.textContent = '精修中…';
      hintEl.textContent = `${modelLabel} · Esc 取消`;
      break;
    case 'injecting':
      capsuleEl.classList.add('processing');
      labelEl.textContent = '上屏中…';
      hintEl.textContent = '';
      break;
    default:
      labelEl.textContent = '';
      hintEl.textContent = '';
      break;
  }
}

window.keynoHud.onState((payload) => renderState(payload));
window.keynoHud.onStartCapture((payload) => void startCapture(payload));
window.keynoHud.onStopCapture((sessionId) => stopCaptureAndSend(sessionId));
window.keynoHud.onCancelCapture((sessionId) => cancelCapture(sessionId));
window.keynoHud.sendHudReady?.();
