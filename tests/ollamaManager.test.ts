import { describe, expect, it, vi } from 'vitest';
import { OllamaManager, parseOllamaPullLine } from '../src/main/ollamaManager';
import { SetupJobManager } from '../src/main/setupJobManager';
import { createLoopbackFetch, validateLoopbackBaseUrl } from '../src/main/urlPolicy';
import { DEFAULT_SETTINGS, KeynoSettings, SetupProgressEvent } from '../src/shared/types';

function makeChunkedResponse(chunks: string[], status = 200): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) {
        controller.enqueue(encoder.encode(c));
      }
      controller.close();
    },
  });
  return new Response(stream, { status });
}

describe('parseOllamaPullLine', () => {
  it('parses byte progress into percentage', () => {
    const res = parseOllamaPullLine(
      JSON.stringify({ status: 'pulling abc123', completed: 500, total: 1000 }),
    );
    expect(res).toEqual({
      status: 'pulling abc123',
      percent: 50,
      error: null,
    });
  });

  it('handles status-only lines without total bytes', () => {
    const res = parseOllamaPullLine(JSON.stringify({ status: 'verifying sha256 digest' }));
    expect(res).toEqual({
      status: 'verifying sha256 digest',
      percent: null,
      error: null,
    });
  });

  it('surfaces error payload from Ollama API', () => {
    const res = parseOllamaPullLine(JSON.stringify({ error: 'model not found' }));
    expect(res).toEqual({
      status: 'error',
      percent: null,
      error: 'model not found',
    });
  });

  it('returns null on blank or malformed lines', () => {
    expect(parseOllamaPullLine('')).toBeNull();
    expect(parseOllamaPullLine('not-json')).toBeNull();
  });
});

describe('OllamaManager stream validation & model verification (B05)', () => {
  function createManager(fetchFn: typeof fetch): OllamaManager {
    const m = new OllamaManager({ fetchFn });
    m.findOllamaBinary = () => 'mock-ollama';
    m.ensureOllamaStarted = async () => true;
    return m;
  }

  it('fails on empty stream, malformed JSON stream, and truncated 10% progress stream', async () => {
    for (const chunks of [
      [''],
      ['{bad-json\nstill-bad'],
      [`${JSON.stringify({ status: 'pulling', completed: 10, total: 100 })}\n`],
    ]) {
      const m = createManager(async () => makeChunkedResponse(chunks));
      const stages: string[] = [];
      const res = await m.setupOllamaAndModel('test-model', (e) => stages.push(e.stage));
      expect(res.ok).toBe(false);
      expect(stages).not.toContain('done');
    }
  });

  it('fails if pull reports success but /api/tags does not contain the model', async () => {
    const m = createManager(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/pull')) {
        return makeChunkedResponse([`${JSON.stringify({ status: 'success' })}\n`]);
      }
      return new Response(JSON.stringify({ models: [{ name: 'other-model:latest' }] }), {
        status: 200,
      });
    });

    const res = await m.setupOllamaAndModel('qwen2.5:1.5b', () => {});
    expect(res.ok).toBe(false);
    expect(res.error).toContain('qwen2.5:1.5b');
  });

  it('succeeds when success line spans chunks without trailing newline and model exists in /api/tags', async () => {
    const m = createManager(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/pull')) {
        return makeChunkedResponse(['{"status":"pulling","completed":50,"total":100}\n{"stat', 'us":"success"}']);
      }
      return new Response(JSON.stringify({ models: [{ name: 'qwen2.5:1.5b' }] }), {
        status: 200,
      });
    });

    const events: SetupProgressEvent[] = [];
    const res = await m.setupOllamaAndModel('qwen2.5:1.5b', (e) => events.push(e));
    expect(res.ok).toBe(true);
    expect(events[events.length - 1]?.stage).toBe('done');
  });
});

describe('SetupJobManager (B05 isolation across all entry points)', () => {
  function createMockStore(initial: Partial<KeynoSettings> = {}) {
    let settings: KeynoSettings = { ...DEFAULT_SETTINGS, ...initial };
    let throwOnWrite = false;
    return {
      getSettings: () => ({ ...settings }),
      updateSettings: (partial: Partial<KeynoSettings>) => {
        if (throwOnWrite) throw new Error('disk_full');
        settings = { ...settings, ...partial };
        return { ...settings };
      },
      setThrowOnWrite: (v: boolean) => {
        throwOnWrite = v;
      },
    };
  }

  it('preserves offline_only config when setup fails (never mutates active settings early)', async () => {
    const mockStore = createMockStore({
      polishingMode: 'offline_only',
      ollamaModel: 'qwen3:4b-instruct-2507-q4_K_M',
    });
    const manager = new OllamaManager({
      fetchFn: async () => new Response('', { status: 200 }),
    });
    manager.findOllamaBinary = () => 'mock';
    manager.ensureOllamaStarted = async () => true;

    const jobMgr = new SetupJobManager(manager, mockStore, {
      onProgress: () => {},
      onCommitted: () => {},
    });

    const res = await jobMgr.startSetup('qwen2.5:1.5b');
    expect(res.ok).toBe(false);
    expect(mockStore.getSettings().polishingMode).toBe('offline_only');
    expect(mockStore.getSettings().ollamaModel).toBe('qwen3:4b-instruct-2507-q4_K_M');
  });

  it('discards stale setup completion when user switches to offline_only mid-install', async () => {
    const mockStore = createMockStore({ polishingMode: 'offline_only' });
    let resolvePull!: (res: { ok: boolean }) => void;

    const manager = new OllamaManager();
    manager.setupOllamaAndModel = () =>
      new Promise((resolve) => {
        resolvePull = resolve;
      });
    const cancelSpy = vi.spyOn(manager, 'cancel');

    const committedSpy = vi.fn();
    const jobMgr = new SetupJobManager(manager, mockStore, {
      onProgress: () => {},
      onCommitted: committedSpy,
    });

    const p = jobMgr.startSetup('qwen2.5:1.5b');
    // User switches to offline via tray/wizard/settings while job is in-flight
    jobMgr.invalidateActiveJob();
    expect(cancelSpy).toHaveBeenCalledTimes(1);

    // Late completion arrives from old job
    resolvePull({ ok: true });
    const res = await p;
    expect(res.ok).toBe(false);
    expect(committedSpy).not.toHaveBeenCalled();
    expect(mockStore.getSettings().polishingMode).toBe('offline_only');
  });

  it('preserves previous valid config when pull succeeds but disk write fails', async () => {
    const mockStore = createMockStore({
      polishingMode: 'ollama',
      ollamaModel: 'qwen3:4b-instruct-2507-q4_K_M',
    });
    mockStore.setThrowOnWrite(true);

    const manager = new OllamaManager();
    manager.setupOllamaAndModel = async () => ({ ok: true });

    const jobMgr = new SetupJobManager(manager, mockStore, {
      onProgress: () => {},
      onCommitted: () => {},
    });

    const res = await jobMgr.startSetup('qwen2.5:1.5b');
    expect(res.ok).toBe(false);
    expect(mockStore.getSettings().ollamaModel).toBe('qwen3:4b-instruct-2507-q4_K_M');
  });
});

describe('Loopback URL policy (B06)', () => {
  it('accepts loopback endpoints and rejects remote hosts and redirects', async () => {
    expect(validateLoopbackBaseUrl('http://127.0.0.1:11434').ok).toBe(true);
    expect(validateLoopbackBaseUrl('http://localhost:11434/').ok).toBe(true);
    expect(validateLoopbackBaseUrl('http://[::1]:11434').ok).toBe(true);
    expect(validateLoopbackBaseUrl('https://evil.example.com').ok).toBe(false);
    expect(validateLoopbackBaseUrl('http://192.168.1.5:11434').ok).toBe(false);

    const safeFetch = createLoopbackFetch(async () => new Response(null, { status: 302 }));
    await expect(safeFetch('http://127.0.0.1:11434/api/tags')).rejects.toThrow(/redirect/i);
    await expect(safeFetch('http://evil.example.com/api/tags')).rejects.toThrow(/loopback/i);
  });
});
