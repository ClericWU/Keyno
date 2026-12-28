import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalStore, MAX_HISTORY_ITEMS } from '../src/main/store';
import { DEFAULT_SETTINGS } from '../src/shared/types';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keyno-store-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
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
        styleProfile: 'document',
        rawTranscript: `raw ${i}`,
        polishedText: `polished ${i}`,
        durationMs: 400,
        injectionOutcome: 'sent',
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

  it('adds and removes personal lexicon terms case-insensitively without duplicates and migrates legacy string[]', () => {
    const dir = createTempDir();
    fs.writeFileSync(
      path.join(dir, 'settings.json'),
      JSON.stringify({ personalLexicon: ['LegacyTerm', 'useEffect'] }),
      'utf8',
    );
    const store = new LocalStore(dir);
    expect(store.getSettings().personalLexicon).toEqual([
      { term: 'LegacyTerm', aliases: [] },
      { term: 'useEffect', aliases: [] },
    ]);

    store.addLexiconTerm('MyCustomSDK');
    store.addLexiconTerm('mycustomsdk');
    expect(
      store
        .getSettings()
        .personalLexicon.filter((t) => t.term.toLowerCase() === 'mycustomsdk'),
    ).toHaveLength(1);

    const aliasRes = store.addLexiconAlias('useEffect', 'use effect');
    expect(aliasRes.ok).toBe(true);
    expect(
      store.getSettings().personalLexicon.find((e) => e.term === 'useEffect')?.aliases,
    ).toContain('use effect');

    store.removeLexiconAlias('useEffect', 'use effect');
    expect(
      store.getSettings().personalLexicon.find((e) => e.term === 'useEffect')?.aliases,
    ).toEqual([]);

    store.removeLexiconTerm('MyCustomSDK');
    expect(store.getSettings().personalLexicon.map((e) => e.term)).not.toContain('MyCustomSDK');
  });

  it('validates per-field schema on load and rejects non-loopback ollamaBaseUrl (B06)', () => {
    const dir = createTempDir();
    fs.writeFileSync(
      path.join(dir, 'settings.json'),
      JSON.stringify({
        polishingMode: 'invalid_mode',
        vramPolicy: 'always', // valid -> must be preserved
        holdThresholdMs: 99999, // clamped to 1500
        triggerVk: 'not-a-number', // invalid -> default
        ollamaBaseUrl: 'https://remote.attacker.example/v1', // non-loopback -> default
        saveHistory: false, // valid -> preserved
      }),
      'utf8',
    );

    const store = new LocalStore(dir);
    const s = store.getSettings();
    expect(s.polishingMode).toBe(DEFAULT_SETTINGS.polishingMode);
    expect(s.vramPolicy).toBe('always');
    expect(s.holdThresholdMs).toBe(1500);
    expect(s.triggerVk).toBe(DEFAULT_SETTINGS.triggerVk);
    expect(s.ollamaBaseUrl).toBe(DEFAULT_SETTINGS.ollamaBaseUrl);
    expect(s.saveHistory).toBe(false);
  });

  it('preserves previous valid in-memory and on-disk settings if atomic write fails (B06)', () => {
    const dir = createTempDir();
    const store = new LocalStore(dir);
    store.updateSettings({ polishingMode: 'offline_only' });

    const spy = vi.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw new Error('EACCES: read-only filesystem');
    });

    expect(() => store.updateSettings({ polishingMode: 'ollama' })).toThrow(/EACCES/);
    spy.mockRestore();

    // In-memory and disk state remain 'offline_only'
    expect(store.getSettings().polishingMode).toBe('offline_only');
    const reloaded = new LocalStore(dir);
    expect(reloaded.getSettings().polishingMode).toBe('offline_only');
  });

  it('supports deleting a single history record (F1)', () => {
    const dir = createTempDir();
    const store = new LocalStore(dir);
    store.addHistoryRecord({
      id: 'h1',
      createdAt: new Date().toISOString(),
      appName: 'notepad.exe',
      styleProfile: 'document',
      rawTranscript: 'raw 1',
      polishedText: 'pol 1',
      durationMs: 200,
    });
    store.addHistoryRecord({
      id: 'h2',
      createdAt: new Date().toISOString(),
      appName: 'notepad.exe',
      styleProfile: 'document',
      rawTranscript: 'raw 2',
      polishedText: 'pol 2',
      durationMs: 200,
    });

    store.deleteHistoryRecord('h1');
    expect(store.getHistory().map((r) => r.id)).toEqual(['h2']);
  });
});
