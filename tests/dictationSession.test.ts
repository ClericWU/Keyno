import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { DictationSessionCoordinator } from '../src/main/dictationSession';
import { TriggerStateMachine } from '../src/main/triggerStateMachine';
import { HudStartCapturePayload, TargetContext } from '../src/shared/types';

function makeTarget(pid = 100, windowId = '0x1000'): TargetContext {
  return { pid, windowId, processName: 'notepad.exe' };
}

function createHarness() {
  vi.useFakeTimers();
  const started: HudStartCapturePayload[] = [];
  const stopped: string[] = [];
  const cancelled: string[] = [];
  const audioReady: Array<{ sessionId: string; len: number }> = [];
  const errors: Array<{ sessionId: string | null; reason: string; message: string }> = [];
  const bridgeExitDuringInjecting: string[] = [];

  let coordinator!: DictationSessionCoordinator;

  const sm = new TriggerStateMachine(
    {
      onPhaseChange: () => {},
      onStartDictation: (app) => {
        coordinator.beginSession({
          pid: app.pid ?? 100,
          windowId: app.windowId ?? '0x1000',
          processName: app.processName,
        });
      },
      onFinishDictation: () => {
        coordinator.requestStop();
      },
      onCancelDictation: () => {
        coordinator.cancelActiveSession('user_cancelled');
      },
    },
    { holdThresholdMs: 350 },
  );

  coordinator = new DictationSessionCoordinator(sm, {
    sendStartCapture: (p) => started.push(p),
    sendStopCapture: (id) => stopped.push(id),
    sendCancelCapture: (id) => cancelled.push(id),
    onAudioReady: (session, samples) => {
      audioReady.push({ sessionId: session.id, len: samples.length });
    },
    onSessionError: (sessionId, reason, message) => {
      errors.push({ sessionId, reason, message });
    },
    onBridgeExitDuringInjecting: (session) => {
      bridgeExitDuringInjecting.push(session.id);
    },
  });

  return {
    sm,
    coordinator,
    started,
    stopped,
    cancelled,
    audioReady,
    errors,
    bridgeExitDuringInjecting,
  };
}

describe('DictationSessionCoordinator (B01)', () => {
  it('rejects dictation before hud:ready and accepts after hud:ready', () => {
    const h = createHarness();
    h.sm.handleTriggerDown({ processName: 'notepad.exe', windowTitle: '' });
    expect(h.started).toHaveLength(0);
    expect(h.sm.getPhase()).toBe('idle');
    expect(h.errors[0]?.reason).toBe('hud_not_ready');

    h.coordinator.markHudReady();
    h.sm.handleTriggerDown({ processName: 'notepad.exe', windowTitle: '' });
    expect(h.started).toHaveLength(1);
    expect(h.sm.getPhase()).toBe('pressing');
    vi.useRealTimers();
  });

  it('settles immediately without waiting 5s when long-press stops before mic ready, and ignores stale session A errors', () => {
    const h = createHarness();
    h.coordinator.markHudReady();

    // Session A: long press (>350ms), mic still not ready, user releases key
    h.sm.handleTriggerDown({ processName: 'notepad.exe', windowTitle: '' });
    const sessionA = h.started[0].sessionId;
    vi.advanceTimersByTime(400);
    expect(h.sm.getPhase()).toBe('hold');

    h.sm.handleTriggerUp();
    expect(h.sm.getPhase()).toBe('transcribing');
    expect(h.stopped).toEqual([sessionA]);

    // HUD immediately sends empty result for session A since it was still in 'starting'
    h.coordinator.handleAudioResult(sessionA, new Float32Array(0), 16000);
    expect(h.sm.getPhase()).toBe('idle');
    expect(h.audioReady).toHaveLength(0);

    // Start session B right away
    h.sm.handleTriggerDown({ processName: 'notepad.exe', windowTitle: '' });
    const sessionB = h.started[1].sessionId;
    expect(sessionB).not.toBe(sessionA);

    // Stale error from session A must NOT clobber session B
    h.coordinator.handleAudioError(sessionA, 'NotAllowedError');
    expect(h.coordinator.getActiveSession()?.id).toBe(sessionB);
    expect(h.sm.getPhase()).toBe('pressing');

    // Advancing 6s after A stopped must NOT trigger A's old timers
    h.coordinator.handleCaptureReady(sessionB);
    vi.advanceTimersByTime(6000);
    expect(h.errors).toHaveLength(0);
    expect(h.coordinator.getActiveSession()?.id).toBe(sessionB);
    vi.useRealTimers();
  });

  it('supports Esc cancellation during transcribing and polishing, discarding late audio', () => {
    const h = createHarness();
    h.coordinator.markHudReady();

    // Enter hands_free then stop -> transcribing
    h.sm.handleTriggerDown({ processName: 'notepad.exe', windowTitle: '' });
    const sessionA = h.started[0].sessionId;
    h.coordinator.handleCaptureReady(sessionA);
    h.sm.handleTriggerUp(); // hands_free
    expect(h.sm.getPhase()).toBe('hands_free');

    h.sm.handleTriggerDown({ processName: 'notepad.exe', windowTitle: '' }); // transcribing
    expect(h.sm.getPhase()).toBe('transcribing');

    // Esc during transcribing cancels and discards late audio
    h.sm.handleEscape();
    expect(h.sm.getPhase()).toBe('idle');
    expect(h.cancelled).toContain(sessionA);

    h.coordinator.handleAudioResult(sessionA, new Float32Array(16000), 16000);
    expect(h.audioReady).toHaveLength(0);
    vi.useRealTimers();
  });

  it('clears recording on bridge exit, but preserves injecting session for uncertain settlement', () => {
    const h = createHarness();
    h.coordinator.markHudReady();

    // 1. Bridge exit during hands_free -> aborts cleanly
    h.sm.handleTriggerDown({ processName: 'notepad.exe', windowTitle: '' });
    const s1 = h.started[0].sessionId;
    h.coordinator.handleCaptureReady(s1);
    h.sm.handleTriggerUp();
    expect(h.sm.getPhase()).toBe('hands_free');

    h.coordinator.handleBridgeExit();
    expect(h.sm.getPhase()).toBe('idle');
    expect(h.cancelled).toContain(s1);

    // 2. Bridge exit during injecting -> notifies onBridgeExitDuringInjecting instead of cancelling
    h.sm.handleTriggerDown({ processName: 'notepad.exe', windowTitle: '' });
    const s2 = h.started[1].sessionId;
    h.coordinator.handleCaptureReady(s2);
    h.sm.handleTriggerUp();
    h.sm.handleTriggerDown({ processName: 'notepad.exe', windowTitle: '' });
    h.coordinator.handleAudioResult(s2, new Float32Array(16000), 16000);
    h.sm.setPipelinePhase('injecting');

    h.coordinator.handleBridgeExit();
    expect(h.bridgeExitDuringInjecting).toEqual([s2]);
    vi.useRealTimers();
  });

  it('handles HUD crash, blocks until HUD reloads and re-handshakes, then allows next dictation', () => {
    const h = createHarness();
    h.coordinator.markHudReady();

    h.sm.handleTriggerDown({ processName: 'notepad.exe', windowTitle: '' });
    const s1 = h.started[0].sessionId;
    h.coordinator.handleHudCrashed();

    expect(h.sm.getPhase()).toBe('idle');
    expect(h.coordinator.isHudReady()).toBe(false);
    expect(h.cancelled).toContain(s1);

    // Trigger while HUD not yet reloaded -> rejected
    h.sm.handleTriggerDown({ processName: 'notepad.exe', windowTitle: '' });
    expect(h.sm.getPhase()).toBe('idle');

    // HUD reloads and sends hud:ready -> next dictation succeeds
    h.coordinator.markHudReady();
    h.sm.handleTriggerDown({ processName: 'notepad.exe', windowTitle: '' });
    expect(h.sm.getPhase()).toBe('pressing');
    expect(h.started).toHaveLength(2);
    vi.useRealTimers();
  });

  it('handles max duration cap by transitioning to transcribing before audio arrives', () => {
    const h = createHarness();
    h.coordinator.markHudReady();

    h.sm.handleTriggerDown({ processName: 'notepad.exe', windowTitle: '' });
    const s1 = h.started[0].sessionId;
    h.coordinator.handleCaptureReady(s1);
    h.sm.handleTriggerUp(); // hands_free

    h.coordinator.handleMaxDurationReached(s1);
    expect(h.sm.getPhase()).toBe('transcribing');
    expect(h.stopped).toEqual([s1]);

    h.coordinator.handleAudioResult(s1, new Float32Array(3200), 16000);
    expect(h.audioReady).toEqual([{ sessionId: s1, len: 3200 }]);
    vi.useRealTimers();
  });
});

describe('Compiled HUD renderer (B01 getUserMedia race)', () => {
  it('stops late MediaStream tracks when cancelled or stopped before getUserMedia resolves', async () => {
    const hudJsPath = path.resolve(__dirname, '..', 'dist', 'renderer', 'hud.js');
    expect(fs.existsSync(hudJsPath)).toBe(true);
    const code = fs.readFileSync(hudJsPath, 'utf8');

    let onStart!: (payload?: HudStartCapturePayload) => void;
    let onStop!: (sessionId?: string) => void;
    let onCancel!: (sessionId?: string) => void;
    const sentResults: Array<{ len: number; sessionId?: string }> = [];
    const sentErrors: Array<{ message: string; sessionId?: string }> = [];
    let hudReadyCount = 0;

    let resolveGum!: (stream: unknown) => void;
    const trackStop = vi.fn();

    const makeEl = () => ({
      className: '',
      textContent: '',
      style: { height: '' },
      classList: { add: vi.fn(), remove: vi.fn(), toggle: vi.fn() },
    });

    const sandbox = {
      document: {
        getElementById: () => makeEl(),
        querySelectorAll: () => [makeEl(), makeEl(), makeEl()],
      },
      navigator: {
        mediaDevices: {
          getUserMedia: () =>
            new Promise((resolve) => {
              resolveGum = resolve;
            }),
        },
      },
      window: {} as Record<string, unknown>,
      Float32Array,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
    };

    sandbox.window = {
      keynoHud: {
        onState: () => {},
        onStartCapture: (cb: (p?: HudStartCapturePayload) => void) => {
          onStart = cb;
        },
        onStopCapture: (cb: (id?: string) => void) => {
          onStop = cb;
        },
        onCancelCapture: (cb: (id?: string) => void) => {
          onCancel = cb;
        },
        sendHudReady: () => {
          hudReadyCount++;
        },
        sendCaptureReady: () => {},
        sendMaxDurationReached: () => {},
        sendAudioResult: (samples: Float32Array, _rate: number, sessionId?: string) => {
          sentResults.push({ len: samples.length, sessionId });
        },
        sendAudioError: (message: string, sessionId?: string) => {
          sentErrors.push({ message, sessionId });
        },
      },
      AudioContext: class {
        sampleRate = 16000;
        destination = {};
        createMediaStreamSource() {
          return { connect: vi.fn(), disconnect: vi.fn() };
        }
        createScriptProcessor() {
          return { connect: vi.fn(), disconnect: vi.fn(), onaudioprocess: null };
        }
        close() {
          return Promise.resolve();
        }
      },
    };

    vm.runInNewContext(code, sandbox);
    expect(hudReadyCount).toBe(1);

    // Case 1: Cancel while getUserMedia is pending
    onStart({ sessionId: 's1' });
    onCancel('s1');
    resolveGum({ getTracks: () => [{ stop: trackStop }] });
    await new Promise((r) => setTimeout(r, 0));

    expect(trackStop).toHaveBeenCalledTimes(1);
    expect(sentResults).toHaveLength(0);
    expect(sentErrors).toHaveLength(0);

    // Case 2: Stop while getUserMedia is pending -> sends immediate empty result and stops late tracks
    const trackStop2 = vi.fn();
    onStart({ sessionId: 's2' });
    onStop('s2');
    expect(sentResults).toEqual([{ len: 0, sessionId: 's2' }]);

    resolveGum({ getTracks: () => [{ stop: trackStop2 }] });
    await new Promise((r) => setTimeout(r, 0));
    expect(trackStop2).toHaveBeenCalledTimes(1);
  });
});
