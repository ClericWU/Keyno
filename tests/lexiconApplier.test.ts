import { describe, expect, it } from 'vitest';
import {
  applyLexiconAliases,
  normalizeLexiconEntries,
  validateLexiconAliasRule,
} from '../src/main/pipeline/lexiconApplier';
import { LexiconEntry } from '../src/shared/types';

describe('lexiconApplier (F3)', () => {
  it('applies aliases case-insensitively with ASCII word boundaries and longest-match-first', () => {
    const entries: LexiconEntry[] = [
      { term: 'useEffect', aliases: ['use effect'] },
      { term: 'useEffectEvent', aliases: ['use effect event'] },
      { term: 'Keyno', aliases: ['基诺'] },
    ];

    const raw = '用基诺检查 USE EFFECT EVENT 和 use effect，但不要改 myuse effect_x';
    const out = applyLexiconAliases(raw, entries);
    expect(out).toBe('用Keyno检查 useEffectEvent 和 useEffect，但不要改 myuse effect_x');
    // Double application is strictly idempotent
    expect(applyLexiconAliases(out, entries)).toBe(out);
  });

  it('rejects duplicate aliases, direct chains, cycles, and cross-boundary chaining (review counterexample)', () => {
    const base: LexiconEntry[] = [
      { term: 'use', aliases: ['优思'] },
      { term: 'useEffect', aliases: [] },
    ];

    // Direct duplicate
    expect(validateLexiconAliasRule(base, 'useEffect', '优思').ok).toBe(false);
    // Direct chain: alias == existing term
    expect(validateLexiconAliasRule(base, 'useEffect', 'use').ok).toBe(false);
    // Cross-boundary chain: existing "优思 -> use" + new "use effect -> useEffect"
    // would turn "优思 effect" -> "use effect" -> "useEffect" on second pass!
    expect(validateLexiconAliasRule(base, 'useEffect', 'use effect').ok).toBe(false);

    // Reverse cross-boundary chain: existing "use effect -> useEffect" + new "优思 -> use"
    const rev: LexiconEntry[] = [
      { term: 'useEffect', aliases: ['use effect'] },
      { term: 'use', aliases: [] },
    ];
    expect(validateLexiconAliasRule(rev, 'use', '优思').ok).toBe(false);
  });

  it('migrates legacy string[] and strips conflicting aliases during normalization', () => {
    const migrated = normalizeLexiconEntries(['Keyno', 'useEffect', 'keyno']);
    expect(migrated).toEqual([
      { term: 'Keyno', aliases: [] },
      { term: 'useEffect', aliases: [] },
    ]);

    const cleaned = normalizeLexiconEntries([
      { term: 'use', aliases: ['优思'] },
      { term: 'useEffect', aliases: ['use effect', '钩子效果'] },
    ]);
    // Cross-boundary "use effect" is dropped, safe "钩子效果" is preserved
    expect(cleaned[1].aliases).toEqual(['钩子效果']);
    const once = applyLexiconAliases('优思 effect 和 钩子效果', cleaned);
    const twice = applyLexiconAliases(once, cleaned);
    expect(twice).toBe(once);
  });
});
