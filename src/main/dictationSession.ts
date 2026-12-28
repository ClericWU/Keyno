import { DictationPhase, HudStartCapturePayload, TargetContext } from '../shared/types';
import { TriggerStateMachine } from './triggerStateMachine';

export interface ActiveDictationSession {
  id: string;
  target: TargetContext;
  startedAt: number;
  stopRequestedAt?: number;
  captureReady: boolean;
  audioReceived: boolean;
  abortController: AbortController;
}

export interface DictationSessionCoordinatorCallbacks {
  sendStartCapture: (payload: HudStartCapturePayload) => void;
  sendStopCapture: (sessionId: string) => void;
  sendCancelCapture: (sessionId: string) => void;
  onSessionStarted?: (session: ActiveDictationSession) => void;
  onAudioReady: (
    session: ActiveDictationSession,
    samples: Float32Array,
    sampleRate: number,
  ) => Promise<void> | void;
  onSessionCancelled?: (sessionId: string, reason: string) => void;
  onSessionError?: (sessionId: string | null, reason: string, message: string) => void;
  onBridgeExitDuringInjecting?: (session: ActiveDictationSession) => void;
}

export interface DictationSessionCoordinatorOptions {
  captureReadyTimeoutMs?: number;
  audioResultTimeoutMs?: number;
  getCaptureOptions?: () => { deviceId?: string | null; maxDurationMs?: number };
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (handle: ReturnType<typeof setTimeout>) => void;
}

/**
 * Coordinates dictation session identity (sessionId), HUD readiness handshake,
 * capture/audio-result timeouts, cancellation as a terminal state, and crash/disconnect cleanup.
 */
export class DictationSessionCoordinator {
  private hudReady = false;
  private activeSession: ActiveDictationSession | null = null;
  private sessionSeq = 0;
  private captureReadyTimer: ReturnType<typeof setTimeout> | null = null;
  private audioResultTimer: ReturnType<typeof setTimeout> | null = null;

  private readonly captureReadyTimeoutMs: number;
  private readonly audioResultTimeoutMs: number;
  private readonly setTimerFn: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  private readonly clearTimerFn: (handle: ReturnType<typeof setTimeout>) => void;

  constructor(
    private readonly stateMachine: TriggerStateMachine,
    private readonly callbacks: DictationSessionCoordinatorCallbacks,
    private readonly options: DictationSessionCoordinatorOptions = {},
  ) {
    this.captureReadyTimeoutMs = options.captureReadyTimeoutMs ?? 5000;
    this.audioResultTimeoutMs = options.audioResultTimeoutMs ?? 5000;
    this.setTimerFn = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimerFn = options.clearTimer ?? ((h) => clearTimeout(h));
  }

  public isHudReady(): boolean {
    return this.hudReady;
  }

  public markHudReady(): void {
    this.hudReady = true;
  }

  public getActiveSession(): ActiveDictationSession | null {
    return this.activeSession;
  }

  public isSessionCurrent(sessionId: string): boolean {
    return (
      this.activeSession !== null &&
      this.activeSession.id === sessionId &&
      !this.activeSession.abortController.signal.aborted
    );
  }

  public beginSession(target: TargetContext): ActiveDictationSession | null {
    if (!this.hudReady) {
      this.stateMachine.reset();
      this.callbacks.onSessionError?.(null, 'hud_not_ready', '语音采集窗口尚未就绪，请稍候再试');
      return null;
    }

    this.clearAllTimers();
    this.sessionSeq += 1;
    const session: ActiveDictationSession = {
      id: `session-${this.sessionSeq}`,
      target,
      startedAt: Date.now(),
      captureReady: false,
      audioReceived: false,
      abortController: new AbortController(),
    };
    this.activeSession = session;

    const captureOpts = this.options.getCaptureOptions?.() ?? {};
    this.callbacks.onSessionStarted?.(session);
    this.callbacks.sendStartCapture({
      sessionId: session.id,
      deviceId: captureOpts.deviceId ?? null,
      maxDurationMs: captureOpts.maxDurationMs,
    });

    this.captureReadyTimer = this.setTimerFn(() => {
      this.captureReadyTimer = null;
      if (this.activeSession?.id !== session.id || session.captureReady || session.audioReceived) {
        return;
      }
      this.abortActiveSession('capture_ready_timeout', true, '麦克风启动超时，请检查麦克风权限或设备状态');
    }, this.captureReadyTimeoutMs);

    return session;
  }

  public handleCaptureReady(sessionId: string): void {
    if (!this.isSessionCurrent(sessionId)) return;
    if (this.activeSession) {
      this.activeSession.captureReady = true;
    }
    this.clearCaptureReadyTimer();
  }

  /**
   * Called when state machine transitions from recording -> transcribing
   * (either manual release/tap or 120s max duration cap).
   */
  public requestStop(): void {
    const session = this.activeSession;
    if (!session || session.abortController.signal.aborted) return;
    if (session.stopRequestedAt !== undefined) return;

    session.stopRequestedAt = Date.now();
    this.callbacks.sendStopCapture(session.id);

    this.clearAudioResultTimer();
    this.audioResultTimer = this.setTimerFn(() => {
      this.audioResultTimer = null;
      if (this.activeSession?.id !== session.id || session.audioReceived) {
        return;
      }
      this.abortActiveSession('audio_result_timeout', true, '音频回传超时，本次口述已中止');
    }, this.audioResultTimeoutMs);
  }

  /**
   * Unified handler when HUD notifies max duration cap reached.
   * Transitions state machine to transcribing first so incoming audio is never ignored.
   */
  public handleMaxDurationReached(sessionId: string): void {
    if (!this.isSessionCurrent(sessionId)) return;
    if (this.stateMachine.isRecording()) {
      this.stateMachine.handleMaxDurationReached();
    }
  }

  public handleAudioResult(
    sessionId: string,
    samples: Float32Array,
    sampleRate: number,
  ): void {
    const session = this.activeSession;
    if (!session || session.id !== sessionId || session.abortController.signal.aborted) {
      return;
    }
    if (session.audioReceived) {
      // Settle at most once per session
      return;
    }
    if (this.stateMachine.getPhase() !== 'transcribing') {
      return;
    }

    session.audioReceived = true;
    // Clear BOTH timers immediately upon receiving audio (worker decode has its own timeout)
    this.clearAllTimers();

    // If stopped before mic became ready (empty samples), settle to idle immediately
    if (!samples || samples.length === 0) {
      this.finishSession(session.id);
      return;
    }

    void this.callbacks.onAudioReady(session, samples, sampleRate || 16000);
  }

  public handleAudioError(sessionId: string | undefined, message: string): void {
    if (!this.activeSession) return;
    if (sessionId && this.activeSession.id !== sessionId) {
      // Stale session error must never clobber a newer active session
      return;
    }
    const id = this.activeSession.id;
    this.clearAllTimers();
    this.activeSession.abortController.abort('audio_error');
    this.activeSession = null;
    this.stateMachine.reset();
    this.callbacks.onSessionError?.(id, 'audio_error', `麦克风不可用：${message}`);
  }

  public cancelActiveSession(reason = 'user_cancelled'): void {
    const session = this.activeSession;
    this.clearAllTimers();
    if (!session) return;

    this.activeSession = null;
    session.abortController.abort(reason);
    this.callbacks.sendCancelCapture(session.id);
    this.callbacks.onSessionCancelled?.(session.id, reason);
  }

  public finishSession(sessionId: string): void {
    if (this.activeSession?.id !== sessionId) return;
    this.clearAllTimers();
    this.activeSession = null;
    this.stateMachine.setPipelinePhase('idle');
  }

  public handleBridgeExit(): void {
    const phase: DictationPhase = this.stateMachine.getPhase();
    const session = this.activeSession;
    if (!session) {
      if (phase !== 'idle') {
        this.stateMachine.reset();
      }
      return;
    }

    // If paste was already handed to native bridge, do NOT discard recoverable result
    if (phase === 'injecting') {
      this.callbacks.onBridgeExitDuringInjecting?.(session);
      return;
    }

    this.abortActiveSession('bridge_exited', true, '热键桥接进程意外退出，已中止本次口述');
  }

  public handleHudCrashed(): void {
    this.hudReady = false;
    const phase = this.stateMachine.getPhase();
    if (phase === 'injecting') {
      // Injection does not depend on HUD
      return;
    }
    if (this.activeSession) {
      this.abortActiveSession('hud_crashed', true, '语音采集窗口异常重启，已中止本次口述');
    } else if (phase !== 'idle') {
      this.stateMachine.reset();
    }
  }

  private abortActiveSession(reason: string, notifyError: boolean, errorMessage?: string): void {
    const session = this.activeSession;
    this.clearAllTimers();
    if (session) {
      this.activeSession = null;
      session.abortController.abort(reason);
      this.callbacks.sendCancelCapture(session.id);
    }
    this.stateMachine.reset();
    if (notifyError && errorMessage) {
      this.callbacks.onSessionError?.(session?.id ?? null, reason, errorMessage);
    } else if (session) {
      this.callbacks.onSessionCancelled?.(session.id, reason);
    }
  }

  private clearCaptureReadyTimer(): void {
    if (this.captureReadyTimer !== null) {
      this.clearTimerFn(this.captureReadyTimer);
      this.captureReadyTimer = null;
    }
  }

  private clearAudioResultTimer(): void {
    if (this.audioResultTimer !== null) {
      this.clearTimerFn(this.audioResultTimer);
      this.audioResultTimer = null;
    }
  }

  private clearAllTimers(): void {
    this.clearCaptureReadyTimer();
    this.clearAudioResultTimer();
  }
}
