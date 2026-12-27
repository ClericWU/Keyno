import type { HudBridgeApi, HudStatePayload } from '../shared/types';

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
let isCapturing = false;
let captureSampleRate = TARGET_SAMPLE_RATE;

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
  isCapturing = false;
  if (processorNode) {
    processorNode.onaudioprocess = null;
    try { processorNode.disconnect(); } catch { /* ignore */ }
    processorNode = null;
  }
  if (sourceNode) {
    try { sourceNode.disconnect(); } catch { /* ignore */ }
    sourceNode = null;
  }
  if (mediaStream) {
    for (const track of mediaStream.getTracks()) {
      track.stop();
    }
    mediaStream = null;
  }
  if (audioContext) {
    void audioContext.close().catch(() => {});
    audioContext = null;
  }
  resetWaveform();
}

async function startCapture(): Promise<void> {
  teardownAudio();
  capturedChunks = [];
  totalSamples = 0;

  try {
    mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        sampleRate: TARGET_SAMPLE_RATE,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    });

    const Ctx = window.AudioContext;
    audioContext = new Ctx({ sampleRate: TARGET_SAMPLE_RATE });
    captureSampleRate = audioContext.sampleRate || TARGET_SAMPLE_RATE;

    sourceNode = audioContext.createMediaStreamSource(mediaStream);
    processorNode = audioContext.createScriptProcessor(2048, 1, 1);

    processorNode.onaudioprocess = (event: AudioProcessingEvent) => {
      if (!isCapturing) return;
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
    isCapturing = true;
  } catch (err) {
    teardownAudio();
    const message = err instanceof Error ? err.message : String(err);
    window.keynoHud.sendAudioError(message);
  }
}

function stopCaptureAndSend(): void {
  const chunks = capturedChunks;
  const count = totalSamples;
  const rate = captureSampleRate;

  // Immediately wipe in-memory buffers
  capturedChunks = [];
  totalSamples = 0;
  teardownAudio();

  if (count === 0) {
    window.keynoHud.sendAudioResult(new Float32Array(0), TARGET_SAMPLE_RATE);
    return;
  }

  const merged = new Float32Array(count);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }

  const pcm16k = downsampleTo16k(merged, rate);
  window.keynoHud.sendAudioResult(pcm16k, TARGET_SAMPLE_RATE);
}

function cancelCapture(): void {
  capturedChunks = [];
  totalSamples = 0;
  teardownAudio();
}

function renderState(payload: HudStatePayload): void {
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

  switch (payload.phase) {
    case 'pressing':
    case 'hold':
      capsuleEl.classList.add('recording');
      labelEl.textContent = '聆听中';
      hintEl.textContent = '松手即发 · Esc 取消';
      break;
    case 'hands_free':
      capsuleEl.classList.add('recording');
      labelEl.textContent = '免提长录';
      hintEl.textContent = '再按 RightAlt 结束 · Esc 取消';
      break;
    case 'transcribing':
      capsuleEl.classList.add('processing');
      labelEl.textContent = '转写中…';
      hintEl.textContent = 'SenseVoice';
      break;
    case 'polishing':
      capsuleEl.classList.add('processing');
      labelEl.textContent = '精修中…';
      hintEl.textContent = 'Qwen3';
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
window.keynoHud.onStartCapture(() => void startCapture());
window.keynoHud.onStopCapture(() => stopCaptureAndSend());
window.keynoHud.onCancelCapture(() => cancelCapture());
