import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LocalStore, MAX_HISTORY_ITEMS } from '../src/main/store';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keyno-store-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('LocalStore', () => {
  it('enforces 20-item FIFO cap on dictation history', () => {
    const dir = createTempDir();
    const store = new LocalStore(dir);

    for (let i = 1; i <= 25; i++) {
      store.addHistoryRecord({
        id: `rec-${i}`,
        createdAt: new Date(1700000000000 + i * 1000).toISOString(),
        appName: 'Code.exe',
        windowTitle: 'Keyno',
        styleProfile: 'document',
        rawTranscript: `raw ${i}`,
        polishedText: `polished ${i}`,
        durationMs: 400,
      });
    }

    const history = store.getHistory();
    expect(history).toHaveLength(MAX_HISTORY_ITEMS);
    expect(history[0].id).toBe('rec-25');
    expect(history[19].id).toBe('rec-6');

    // Persists across reload
    const reloaded = new LocalStore(dir);
    expect(reloaded.getHistory()).toHaveLength(MAX_HISTORY_ITEMS);
    expect(reloaded.getHistory()[0].id).toBe('rec-25');
  });

  it('adds and removes personal lexicon terms case-insensitively without duplicates', () => {
    const dir = createTempDir();
    const store = new LocalStore(dir);

    store.addLexiconTerm('MyCustomSDK');
    store.addLexiconTerm('mycustomsdk');
    expect(
      store.getSettings().personalLexicon.filter((t) => t.toLowerCase() === 'mycustomsdk'),
    ).toHaveLength(1);

    store.removeLexiconTerm('MyCustomSDK');
    expect(store.getSettings().personalLexicon).not.toContain('MyCustomSDK');
  });
});
