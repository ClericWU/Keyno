import { DictationPhase, ForegroundAppInfo } from '../shared/types';

export interface TriggerStateMachineCallbacks {
  onPhaseChange: (phase: DictationPhase) => void;
  onStartDictation: (app: ForegroundAppInfo) => void;
  onFinishDictation: () => void;
  onCancelDictation: () => void;
}

export interface TriggerStateMachineOptions {
  holdThresholdMs?: number;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (handle: ReturnType<typeof setTimeout>) => void;
}

/**
 * RightAlt dual-mode trigger state machine:
 * - Short tap (< holdThresholdMs): enters Hands-Free Dictation; next RightAlt press ends it.
 * - Long press (>= holdThresholdMs): enters Hold-to-Dictate; releasing RightAlt ends it.
 * - Escape during any recording phase cancels and discards audio.
 */
export class TriggerStateMachine {
  private phase: DictationPhase = 'idle';
  private holdTimer: ReturnType<typeof setTimeout> | null = null;
  private holdThresholdMs: number;
  private readonly setTimerFn: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  private readonly clearTimerFn: (handle: ReturnType<typeof setTimeout>) => void;

  constructor(
    private readonly callbacks: TriggerStateMachineCallbacks,
    options: TriggerStateMachineOptions = {},
  ) {
    this.holdThresholdMs = options.holdThresholdMs ?? 350;
    this.setTimerFn = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimerFn = options.clearTimer ?? ((h) => clearTimeout(h));
  }

  public getPhase(): DictationPhase {
    return this.phase;
  }

  public isRecording(): boolean {
    return this.phase === 'pressing' || this.phase === 'hold' || this.phase === 'hands_free';
  }

  public isCancellable(): boolean {
    return this.phase !== 'idle' && this.phase !== 'injecting';
  }

  public setHoldThresholdMs(ms: number): void {
    this.holdThresholdMs = Math.max(100, Math.min(1500, ms));
  }

  public handleTriggerDown(app: ForegroundAppInfo = { processName: '', windowTitle: '' }): void {
    if (this.phase === 'idle') {
      this.transition('pressing');
      this.callbacks.onStartDictation(app);
      this.clearHoldTimer();
      this.holdTimer = this.setTimerFn(() => {
        this.holdTimer = null;
        if (this.phase === 'pressing') {
          this.transition('hold');
        }
      }, this.holdThresholdMs);
      return;
    }

    if (this.phase === 'hands_free') {
      this.clearHoldTimer();
      this.transition('transcribing');
      this.callbacks.onFinishDictation();
    }
  }

  public handleTriggerUp(): void {
    if (this.phase === 'pressing') {
      this.clearHoldTimer();
      this.transition('hands_free');
      return;
    }

    if (this.phase === 'hold') {
      this.clearHoldTimer();
      this.transition('transcribing');
      this.callbacks.onFinishDictation();
    }
  }

  public handleEscape(): void {
    if (this.isCancellable()) {
      this.clearHoldTimer();
      this.transition('idle');
      this.callbacks.onCancelDictation();
    }
  }

  public handleMaxDurationReached(): void {
    if (this.isRecording()) {
      this.clearHoldTimer();
      this.transition('transcribing');
      this.callbacks.onFinishDictation();
    }
  }

  public setPipelinePhase(next: 'transcribing' | 'polishing' | 'injecting' | 'idle'): void {
    if (next === 'idle') {
      this.clearHoldTimer();
    }
    this.transition(next);
  }

  public reset(): void {
    this.clearHoldTimer();
    this.transition('idle');
  }

  private transition(next: DictationPhase): void {
    if (this.phase !== next) {
      this.phase = next;
      this.callbacks.onPhaseChange(next);
    }
  }

  private clearHoldTimer(): void {
    if (this.holdTimer !== null) {
      this.clearTimerFn(this.holdTimer);
      this.holdTimer = null;
    }
  }
}
