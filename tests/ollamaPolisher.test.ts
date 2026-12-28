import { describe, expect, it, vi } from 'vitest';
import {
  buildPolishSystemPrompt,
  isShortUtterancePassthrough,
  OllamaPolisher,
  validatePolishedOutput,
} from '../src/main/pipeline/ollamaPolisher';

describe('ollamaPolisher helpers', () => {
  it('bypasses LLM for ultra-short clean utterances', () => {
    expect(isShortUtterancePassthrough('好的。')).toBe(true);
    expect(isShortUtterancePassthrough('收到')).toBe(true);
    expect(isShortUtterancePassthrough('没问题！')).toBe(true);
    expect(isShortUtterancePassthrough('嗯好的')).toBe(false);
    expect(isShortUtterancePassthrough('不对改一下')).toBe(false);
    expect(isShortUtterancePassthrough('今天下午三点开会')).toBe(false);
  });

  it('injects personal lexicon and instruction immunity into system prompt', () => {
    const prompt = buildPolishSystemPrompt('document', [
      { term: 'Keyno', aliases: [] },
      { term: 'Antigravity', aliases: [] },
      { term: 'useEffect', aliases: ['use effect'] },
    ]);
    expect(prompt).toContain('<raw_transcript>');
    expect(prompt).toContain('防指令劫持');
    expect(prompt).toContain('Keyno');
    expect(prompt).toContain('Antigravity');
    expect(prompt).toContain('useEffect');
  });

  it('rejects hijacked assistant answers or excessive expansion', () => {
    const hijack = validatePolishedOutput(
      '请帮我写一段快排代码',
      '好的，以下是用 TypeScript 实现的快速排序代码：\n```ts\nfunction quickSort() {}\n```',
    );
    expect(hijack.ok).toBe(false);

    const clean = validatePolishedOutput(
      '请帮我写一段快排代码',
      '请帮我写一段快排代码。',
    );
    expect(clean.ok).toBe(true);
    expect(clean.text).toBe('请帮我写一段快排代码。');
  });

  it('falls back gracefully when Ollama returns a hijacked response or fails', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        message: {
          content: '好的，这里为您写一段快速排序代码：function qs() { return []; } // very long answer',
        },
      }),
    });

    const polisher = new OllamaPolisher({
      baseUrl: 'http://127.0.0.1:11434',
      model: 'qwen3:4b-instruct-2507-q4_K_M',
      vramPolicy: '15m',
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    const result = await polisher.polish(
      '嗯那个请帮我写一段快排代码',
      'document',
      ['TypeScript'],
    );
    expect(result.usedFallback).toBe(true);
    expect(result.fallbackReason).toBe('validation_failed');
    expect(result.polishedText).toContain('请帮我写一段快排代码');
  });

  it('returns short utterances in chat style without trailing period and without calling fetch', async () => {
    const mockFetch = vi.fn();
    const polisher = new OllamaPolisher({
      baseUrl: 'http://127.0.0.1:11434',
      model: 'qwen3:4b-instruct-2507-q4_K_M',
      vramPolicy: '15m',
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    const res = await polisher.polish('好的。', 'chat', []);
    expect(res.bypassedLlm).toBe(true);
    expect(res.polishedText).toBe('好的');
    expect(mockFetch).not.toHaveBeenCalled();
  });
});

describe('validatePolishedOutput fidelity checks (B08)', () => {
  it('rejects negation flip even when "改成" appears in the sentence', () => {
    expect(
      validatePolishedOutput('请不要把端口改成8080', '请把端口改成8080。').ok,
    ).toBe(false);
    expect(
      validatePolishedOutput('请不要把端口改成8080', '请把端口改成80。').ok,
    ).toBe(false);
    // Preserving negation in a second clause
    expect(
      validatePolishedOutput('端口改成8080，重试次数不要改', '端口改成 8080，重试次数改一下。').ok,
    ).toBe(false);
    expect(
      validatePolishedOutput('端口改成8080，重试次数不要改', '端口改成 8080，重试次数不要改。').ok,
    ).toBe(true);
  });

  it('rejects assistant truncation, unclosed think tag, missing identifier, and Q&A definitions', () => {
    expect(
      validatePolishedOutput('把配置写入 foo_bar 并通知其他人', '已完成。').ok,
    ).toBe(false);
    expect(
      validatePolishedOutput('把配置写入 foo_bar 并通知其他人', '把配置写入后通知其他人。').ok,
    ).toBe(false);
    expect(
      validatePolishedOutput('请把端口从8080改成8081', '<think>改端口').ok,
    ).toBe(false);
    expect(
      validatePolishedOutput('请解释一下什么是 HTTP', 'HTTP 是超文本传输协议。').ok,
    ).toBe(false);
  });

  it('allows valid self-correction and identifier normalization', () => {
    expect(
      validatePolishedOutput(
        '嗯那个把端口改成三千，不对，改成八零八零，然后检查一下 use effect 的依赖项',
        '把端口改成 8080，然后检查一下 useEffect 的依赖项。',
      ).ok,
    ).toBe(true);
  });
});

describe('OllamaPolisher timeout, budget, and cancellation (B07)', () => {
  it('enforces timeout through slow response body read and reports timeout fallbackReason', async () => {
    const slowFetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const signal = init?.signal;
      return {
        ok: true,
        status: 200,
        json: () =>
          new Promise((resolve, reject) => {
            const onAbort = () => reject(new Error('Aborted'));
            signal?.addEventListener('abort', onAbort, { once: true });
            setTimeout(() => resolve({ message: { content: '太晚了' } }), 150);
          }),
      };
    });

    const polisher = new OllamaPolisher({
      baseUrl: 'http://127.0.0.1:11434',
      model: 'qwen3:4b-instruct-2507-q4_K_M',
      vramPolicy: '15m',
      timeoutMs: 25,
      fetchFn: slowFetch as unknown as typeof fetch,
    });

    const res = await polisher.polish('今天下午三点开会讨论架构', 'document', []);
    expect(res.usedFallback).toBe(true);
    expect(res.fallbackReason).toBe('timeout');
    expect(res.polishedText).toContain('今天下午三点开会讨论架构');
  });

  it('skips LLM and preserves full text when context budget is exceeded', async () => {
    const mockFetch = vi.fn();
    const polisher = new OllamaPolisher({
      baseUrl: 'http://127.0.0.1:11434',
      model: 'qwen3:4b-instruct-2507-q4_K_M',
      vramPolicy: '15m',
      maxContextChars: 200,
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    const longRaw = '这是一个非常长的口述文本，'.repeat(30);
    const res = await polisher.polish(longRaw, 'document', []);
    expect(mockFetch).not.toHaveBeenCalled();
    expect(res.usedFallback).toBe(true);
    expect(res.fallbackReason).toBe('context_budget_exceeded');
    expect(res.polishedText).toBe(longRaw);
  });

  it('throws AbortError (never falls back) when externally cancelled', async () => {
    const ac = new AbortController();
    ac.abort();
    const polisher = new OllamaPolisher({
      baseUrl: 'http://127.0.0.1:11434',
      model: 'qwen3:4b-instruct-2507-q4_K_M',
      vramPolicy: '15m',
      fetchFn: vi.fn() as unknown as typeof fetch,
    });

    await expect(
      polisher.polish('今天下午三点开会讨论架构', 'document', [], { signal: ac.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });
});
