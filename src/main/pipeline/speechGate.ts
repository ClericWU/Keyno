export interface SpeechGateResult {
  hasSpeech: boolean;
  reason:
    | 'ok'
    | 'empty'
    | 'invalid_waveform'
    | 'too_short'
    | 'silence'
    | 'stationary_noise'
    | 'insufficient_speech_frames';
  activeFrames: number;
  totalFrames: number;
  peak: number;
  medianRms: number;
  noiseFloor: number;
}

export const MIN_SPEECH_SAMPLES = 800; // 50 ms at 16 kHz
export const MIN_ACTIVE_FRAMES = 3; // 60 ms of 20 ms frames

const PEAK_SILENCE_THRESHOLD = 0.004;
const MAX_RMS_SILENCE_THRESHOLD = 0.0015;
const MIN_FRAME_RMS = 0.003;
const NOISE_MULTIPLIER = 2.2;

// Voiced human speech at 16 kHz has strong positive lag-1 autocorrelation and moderate ZCR.
// White/broadband stationary noise has r1 ~ 0 and ZCR ~ 0.50.
// Pure 50/60/120 Hz hum has ZCR < 0.015 and near-zero RMS modulation (CV ~ 0).
const MIN_SPEECH_ZCR = 0.012;
const MAX_SPEECH_ZCR = 0.38;
const MIN_VOICED_LAG1_CORR = 0.25;
const MIN_ENVELOPE_CV_FOR_FULL_UTTERANCE = 0.08;

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.floor((sorted.length - 1) * p)),
  );
  return sorted[idx];
}

export function evaluateSpeechGate(
  samples: Float32Array | null | undefined,
  sampleRate = 16000,
): SpeechGateResult {
  if (!samples || samples.length === 0) {
    return {
      hasSpeech: false,
      reason: 'empty',
      activeFrames: 0,
      totalFrames: 0,
      peak: 0,
      medianRms: 0,
      noiseFloor: 0,
    };
  }

  if (samples.length < MIN_SPEECH_SAMPLES) {
    return {
      hasSpeech: false,
      reason: 'too_short',
      activeFrames: 0,
      totalFrames: 0,
      peak: 0,
      medianRms: 0,
      noiseFloor: 0,
    };
  }

  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i];
    if (!Number.isFinite(v)) {
      return {
        hasSpeech: false,
        reason: 'invalid_waveform',
        activeFrames: 0,
        totalFrames: 0,
        peak: 0,
        medianRms: 0,
        noiseFloor: 0,
      };
    }
    sum += v;
  }

  // Remove DC offset globally before framing
  const mean = sum / samples.length;
  const frameSize = Math.max(160, Math.floor(sampleRate * 0.02)); // 20 ms
  const totalFrames = Math.floor(samples.length / frameSize);
  if (totalFrames === 0) {
    return {
      hasSpeech: false,
      reason: 'too_short',
      activeFrames: 0,
      totalFrames: 0,
      peak: 0,
      medianRms: 0,
      noiseFloor: 0,
    };
  }

  let peak = 0;
  const frameRms: number[] = new Array(totalFrames);
  const frameZcr: number[] = new Array(totalFrames);
  const frameLag1: number[] = new Array(totalFrames);

  let maxFrameRms = 0;

  for (let f = 0; f < totalFrames; f++) {
    const start = f * frameSize;
    let sumSq = 0;
    let sumCross = 0;
    let zeroCrossings = 0;
    let prev = samples[start] - mean;
    const absFirst = Math.abs(prev);
    if (absFirst > peak) peak = absFirst;
    sumSq += prev * prev;

    for (let i = 1; i < frameSize; i++) {
      const cur = samples[start + i] - mean;
      const absCur = Math.abs(cur);
      if (absCur > peak) peak = absCur;
      sumSq += cur * cur;
      sumCross += cur * prev;
      if ((cur >= 0 && prev < 0) || (cur < 0 && prev >= 0)) {
        zeroCrossings++;
      }
      prev = cur;
    }

    const rms = Math.sqrt(sumSq / frameSize);
    frameRms[f] = rms;
    if (rms > maxFrameRms) maxFrameRms = rms;
    frameZcr[f] = zeroCrossings / (frameSize - 1);
    frameLag1[f] = sumSq > 1e-12 ? sumCross / sumSq : 0;
  }

  if (peak < PEAK_SILENCE_THRESHOLD && maxFrameRms < MAX_RMS_SILENCE_THRESHOLD) {
    return {
      hasSpeech: false,
      reason: 'silence',
      activeFrames: 0,
      totalFrames,
      peak,
      medianRms: 0,
      noiseFloor: 0,
    };
  }

  const sortedRms = [...frameRms].sort((a, b) => a - b);
  const medianRms = percentile(sortedRms, 0.5);
  const noiseFloor = percentile(sortedRms, 0.2);

  // Compute envelope coefficient of variation (CV = std / mean) across frames
  let meanRms = 0;
  for (let f = 0; f < totalFrames; f++) meanRms += frameRms[f];
  meanRms /= totalFrames;
  let variance = 0;
  for (let f = 0; f < totalFrames; f++) {
    const d = frameRms[f] - meanRms;
    variance += d * d;
  }
  const rmsCv = meanRms > 1e-9 ? Math.sqrt(variance / totalFrames) / meanRms : 0;

  const adaptiveThreshold = Math.max(MIN_FRAME_RMS, noiseFloor * NOISE_MULTIPLIER);

  let speechLikeAboveNoise = 0;
  let speechLikeVoiced = 0;

  for (let f = 0; f < totalFrames; f++) {
    const rms = frameRms[f];
    const zcr = frameZcr[f];
    const r1 = frameLag1[f];
    const isSpeechSpectral =
      zcr >= MIN_SPEECH_ZCR && zcr <= MAX_SPEECH_ZCR && r1 >= MIN_VOICED_LAG1_CORR;

    if (!isSpeechSpectral) continue;

    if (rms >= MIN_FRAME_RMS) {
      speechLikeVoiced++;
    }
    if (rms >= adaptiveThreshold) {
      speechLikeAboveNoise++;
    }
  }

  // Case 1: Normal utterance with leading/trailing silence or background noise floor
  if (speechLikeAboveNoise >= MIN_ACTIVE_FRAMES) {
    return {
      hasSpeech: true,
      reason: 'ok',
      activeFrames: speechLikeAboveNoise,
      totalFrames,
      peak,
      medianRms,
      noiseFloor,
    };
  }

  // Case 2: Full-utterance short clip (speech fills the entire buffer so noiseFloor is elevated).
  // Still requires voiced speech spectral features AND syllable-level envelope modulation
  // so stationary broadband noise and steady single-frequency hum are always rejected.
  if (
    speechLikeVoiced >= MIN_ACTIVE_FRAMES &&
    rmsCv >= MIN_ENVELOPE_CV_FOR_FULL_UTTERANCE
  ) {
    return {
      hasSpeech: true,
      reason: 'ok',
      activeFrames: speechLikeVoiced,
      totalFrames,
      peak,
      medianRms,
      noiseFloor,
    };
  }

  // Classify why it was rejected
  const reason =
    speechLikeVoiced === 0 || rmsCv < MIN_ENVELOPE_CV_FOR_FULL_UTTERANCE
      ? 'stationary_noise'
      : 'insufficient_speech_frames';

  return {
    hasSpeech: false,
    reason,
    activeFrames: Math.max(speechLikeAboveNoise, speechLikeVoiced),
    totalFrames,
    peak,
    medianRms,
    noiseFloor,
  };
}
