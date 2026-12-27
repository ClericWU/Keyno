import { describe, expect, it, vi } from 'vitest';
import { TriggerStateMachine } from '../src/main/triggerStateMachine';

describe('TriggerStateMachine', () => {
  it('enters hands-free mode on short tap (< 350ms) and finishes on second press', () => {
    vi.useFakeTimers();
    const events: string[] = [];
    const phases: string[] = [];

    const sm = new TriggerStateMachine(
      {
        onPhaseChange: (p) => phases.push(p),
        onStartDictation: (app) => events.push(`start:${app.processName}`),
        onFinishDictation: () => events.push('finish'),
        onCancelDictation: () => events.push('cancel'),
      },
      { holdThresholdMs: 350 },
    );

    sm.handleTriggerDown({ processName: 'WeChat.exe', windowTitle: 'WeChat' });
    expect(sm.getPhase()).toBe('pressing');
    expect(events).toEqual(['start:WeChat.exe']);

    vi.advanceTimersByTime(150);
    sm.handleTriggerUp();
    expect(sm.getPhase()).toBe('hands_free');
    expect(sm.isRecording()).toBe(true);

    // Even after a long pause, stays in hands_free until next trigger down
    vi.advanceTimersByTime(5000);
    expect(sm.getPhase()).toBe('hands_free');

    sm.handleTriggerDown();
    expect(sm.getPhase()).toBe('transcribing');
    expect(events).toEqual(['start:WeChat.exe', 'finish']);
    expect(phases).toEqual(['pressing', 'hands_free', 'transcribing']);

    vi.useRealTimers();
  });

  it('enters hold-to-dictate mode when held >= 350ms and finishes on key up', () => {
    vi.useFakeTimers();
    const events: string[] = [];

    const sm = new TriggerStateMachine(
      {
        onPhaseChange: () => {},
        onStartDictation: () => events.push('start'),
        onFinishDictation: () => events.push('finish'),
        onCancelDictation: () => events.push('cancel'),
      },
      { holdThresholdMs: 350 },
    );

    sm.handleTriggerDown({ processName: 'Code.exe', windowTitle: 'VS Code' });
    expect(sm.getPhase()).toBe('pressing');

    vi.advanceTimersByTime(350);
    expect(sm.getPhase()).toBe('hold');

    sm.handleTriggerUp();
    expect(sm.getPhase()).toBe('transcribing');
    expect(events).toEqual(['start', 'finish']);

    vi.useRealTimers();
  });

  it('cancels and returns to idle when Escape is pressed in any recording state', () => {
    vi.useFakeTimers();
    const cancels: number[] = [];

    const sm = new TriggerStateMachine(
      {
        onPhaseChange: () => {},
        onStartDictation: () => {},
        onFinishDictation: () => {},
        onCancelDictation: () => cancels.push(1),
      },
      { holdThresholdMs: 350 },
    );

    // Cancel during pressing
    sm.handleTriggerDown();
    sm.handleEscape();
    expect(sm.getPhase()).toBe('idle');
    expect(cancels).toHaveLength(1);

    // Cancel during hands_free
    sm.handleTriggerDown();
    vi.advanceTimersByTime(100);
    sm.handleTriggerUp();
    expect(sm.getPhase()).toBe('hands_free');
    sm.handleEscape();
    expect(sm.getPhase()).toBe('idle');
    expect(cancels).toHaveLength(2);

    // Cancel during hold
    sm.handleTriggerDown();
    vi.advanceTimersByTime(400);
    expect(sm.getPhase()).toBe('hold');
    sm.handleEscape();
    expect(sm.getPhase()).toBe('idle');
    expect(cancels).toHaveLength(3);

    vi.useRealTimers();
  });
});
