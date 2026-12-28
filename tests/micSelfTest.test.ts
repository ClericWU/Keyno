import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/types';

describe('Dashboard F2 mic self-test isolation (compiled dashboard.js)', () => {
  it('releases late MediaStream tracks on wizard close/hide and never touches clipboard or history during self-test', async () => {
    const dashJsPath = path.resolve(__dirname, '..', 'dist', 'renderer', 'dashboard.js');
    expect(fs.existsSync(dashJsPath)).toBe(true);
    const code = fs.readFileSync(dashJsPath, 'utf8');

    const elements = new Map<string, Record<string, unknown>>();
    const listeners = new Map<string, Array<(...args: unknown[]) => void>>();

    const makeEl = (id: string) => {
      const elListeners = new Map<string, Array<(...args: unknown[]) => void>>();
      const el: Record<string, unknown> = {
        id,
        className: '',
        textContent: '',
        innerHTML: '',
        value: '',
        checked: false,
        disabled: false,
        options: [],
        style: { width: '', height: '' },
        classList: { add: vi.fn(), remove: vi.fn(), toggle: vi.fn() },
        appendChild: vi.fn(),
        addEventListener: (ev: string, fn: (...args: unknown[]) => void) => {
          const list = elListeners.get(ev) ?? [];
          list.push(fn);
          elListeners.set(ev, list);
        },
        _trigger: (ev: string, arg?: unknown) => {
          for (const fn of elListeners.get(ev) ?? []) fn(arg);
        },
      };
      elements.set(id, el);
      return el;
    };

    const getEl = (id: string) => elements.get(id) ?? makeEl(id);

    let resolveGum!: (stream: unknown) => void;
    const lateTrackStop = vi.fn();
    const selfTestActiveCalls: boolean[] = [];
    const copyTextSpy = vi.fn();
    const enumerateDevicesSpy = vi.fn(async () => []);
    const mediaAddEventListenerSpy = vi.fn();

    const snapshot = {
      settings: { ...DEFAULT_SETTINGS, onboardingCompleted: false },
      history: [],
      status: {
        platform: 'win32',
        phase: 'idle',
        paused: false,
        typelessConflict: false,
        asrReady: true,
        asrError: null,
        ollamaInstalled: false,
        ollamaReady: false,
        ollamaModelPresent: false,
        ollamaError: null,
        bridgeReady: true,
        macAccessibilityGranted: true,
        setupProgress: null,
      },
      triggerLabel: 'RightAlt',
      modelLabel: 'Qwen3-4B',
      recoverableResult: null,
    };

    const sandbox: Record<string, unknown> = {
      document: {
        hidden: false,
        getElementById: (id: string) => getEl(id),
        querySelector: () => null,
        querySelectorAll: () => [],
        createElement: (tag: string) => makeEl(`created-${tag}-${Math.random()}`),
        addEventListener: (ev: string, fn: (...args: unknown[]) => void) => {
          const list = listeners.get(ev) ?? [];
          list.push(fn);
          listeners.set(ev, list);
        },
      },
      navigator: {
        mediaDevices: {
          enumerateDevices: enumerateDevicesSpy,
          addEventListener: mediaAddEventListenerSpy,
          getUserMedia: () =>
            new Promise((resolve) => {
              resolveGum = resolve;
            }),
        },
      },
      window: {},
      Float32Array,
      setTimeout,
      clearTimeout,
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

    sandbox.window = {
      confirm: () => true,
      prompt: () => null,
      keynoDashboard: {
        getSnapshot: async () => snapshot,
        onSnapshot: () => {},
        onSetupProgress: () => {},
        updateSettings: async () => snapshot,
        addLexiconTerm: async () => snapshot,
        removeLexiconTerm: async () => snapshot,
        addLexiconAlias: async () => ({ ok: true, snapshot }),
        removeLexiconAlias: async () => snapshot,
        togglePaused: async () => snapshot,
        releaseVram: async () => ({ ok: true, snapshot }),
        refreshStatus: async () => snapshot,
        copyText: copyTextSpy,
        copyLastResult: async () => false,
        deleteHistoryRecord: async () => snapshot,
        clearHistory: async () => snapshot,
        setupOllamaAndModel: async () => ({ ok: true, snapshot }),
        cancelSetup: async () => {},
        completeOnboarding: async () => snapshot,
        openMacPermissionSettings: async () => {},
        setSelfTestActive: async (active: boolean) => {
          selfTestActiveCalls.push(active);
        },
        testTranscribe: async () => ({ ok: true, text: '试说你好' }),
      },
    };

    vm.runInNewContext(code, sandbox);
    await new Promise((r) => setTimeout(r, 0));

    // Startup must NOT enumerate media devices or subscribe to devicechange
    // (avoids Windows MSIX camera permission prompt on launch)
    expect(enumerateDevicesSpy).not.toHaveBeenCalled();
    expect(mediaAddEventListenerSpy).not.toHaveBeenCalled();

    // Start mic self-test, then close wizard BEFORE getUserMedia resolves
    const btnMicTest = getEl('btn-mic-test') as { _trigger: (ev: string) => void };
    const btnCloseWizard = getEl('btn-close-wizard') as { _trigger: (ev: string) => void };
    const btnRefreshMics = getEl('btn-refresh-mics') as { _trigger: (ev: string) => void };

    btnMicTest._trigger('click');
    await new Promise((r) => setTimeout(r, 0));
    expect(selfTestActiveCalls).toContain(true);

    btnCloseWizard._trigger('click');
    expect(selfTestActiveCalls[selfTestActiveCalls.length - 1]).toBe(false);

    // Late getUserMedia resolves after wizard closed -> track MUST be stopped immediately
    resolveGum({ getTracks: () => [{ stop: lateTrackStop }] });
    await new Promise((r) => setTimeout(r, 0));

    expect(lateTrackStop).toHaveBeenCalledTimes(1);
    expect(copyTextSpy).not.toHaveBeenCalled();
    expect(enumerateDevicesSpy).not.toHaveBeenCalled();

    // Explicit user click on refresh button triggers on-demand enumeration
    btnRefreshMics._trigger('click');
    await new Promise((r) => setTimeout(r, 0));
    expect(enumerateDevicesSpy).toHaveBeenCalledTimes(1);
  });
});
