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
    const prompt = buildPolishSystemPrompt('document', ['Keyno', 'Antigravity', 'useEffect']);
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
