import { describe, expect, it } from 'vitest';
import { parseOllamaPullLine } from '../src/main/ollamaManager';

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
