import { LexiconEntry } from '../../shared/types';

const ASCII_WORD_RE = /^[A-Za-z0-9_]+(?:\s+[A-Za-z0-9_]+)*$/;

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function containsTokenOrSubstring(haystack: string, needle: string): boolean {
  const h = haystack.trim().toLowerCase();
  const n = needle.trim().toLowerCase();
  if (!h || !n) return false;
  if (ASCII_WORD_RE.test(n)) {
    const re = new RegExp(`(?<![A-Za-z0-9_])${escapeRegex(n)}(?![A-Za-z0-9_])`, 'i');
    return re.test(h);
  }
  return h.includes(n);
}

export function validateLexiconAliasRule(
  entries: LexiconEntry[],
  targetTerm: string,
  rawAlias: string,
): { ok: true; alias: string } | { ok: false; error: string } {
  const target = targetTerm.trim();
  const alias = rawAlias.trim();
  if (!target) {
    return { ok: false, error: '标准术语不能为空' };
  }
  if (!alias) {
    return { ok: false, error: '离线别名不能为空' };
  }
  if (alias.toLowerCase() === target.toLowerCase()) {
    return { ok: false, error: '别名不能与标准术语相同' };
  }

  for (const entry of entries) {
    const entryTermLower = entry.term.toLowerCase();
    // Direct cycle or chain: alias equals an existing canonical term
    if (entryTermLower === alias.toLowerCase()) {
      return { ok: false, error: `别名 "${alias}" 与已有标准术语冲突（会形成链式或环形替换）` };
    }

    // Cross-boundary chain: existing canonical term is a token/substring inside the new alias
    // (e.g. existing "优思 -> use" + new "use effect -> useEffect")
    if (
      entry.aliases.length > 0 &&
      containsTokenOrSubstring(alias, entry.term)
    ) {
      return {
        ok: false,
        error: `别名 "${alias}" 包含已有替换目标 "${entry.term}"，可能触发跨边界二次替换`,
      };
    }

    for (const existingAlias of entry.aliases) {
      if (existingAlias.toLowerCase() === alias.toLowerCase()) {
        return {
          ok: false,
          error: `别名 "${alias}" 已绑定到术语 "${entry.term}"，请勿重复绑定`,
        };
      }
      if (existingAlias.toLowerCase() === target.toLowerCase()) {
        return {
          ok: false,
          error: `标准术语 "${target}" 与已有别名 "${existingAlias}" 冲突（会形成链式或环形替换）`,
        };
      }
      // Cross-boundary chain in reverse: new target is a token/substring inside an existing alias
      if (containsTokenOrSubstring(existingAlias, target)) {
        return {
          ok: false,
          error: `标准术语 "${target}" 出现在已有别名 "${existingAlias}" 中，可能触发跨边界二次替换`,
        };
      }
    }
  }

  return { ok: true, alias };
}

export function normalizeLexiconEntries(
  raw: unknown,
  fallback: LexiconEntry[] = [],
): LexiconEntry[] {
  if (!Array.isArray(raw)) {
    return fallback.map((e) => ({ term: e.term, aliases: [...e.aliases] }));
  }

  const entries: LexiconEntry[] = [];
  const termIndex = new Map<string, number>();

  // Pass 1: collect unique canonical terms (supports legacy string[] and new LexiconEntry[])
  for (const item of raw) {
    let term = '';
    if (typeof item === 'string') {
      term = item.trim();
    } else if (item && typeof item === 'object') {
      const t = (item as Record<string, unknown>).term;
      if (typeof t === 'string') term = t.trim();
    }
    if (!term) continue;
    const key = term.toLowerCase();
    if (!termIndex.has(key)) {
      termIndex.set(key, entries.length);
      entries.push({ term, aliases: [] });
    }
  }

  // Pass 2: validate and attach aliases while enforcing conflict/chain/cycle/cross-boundary safety
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const term = typeof rec.term === 'string' ? rec.term.trim() : '';
    if (!term || !Array.isArray(rec.aliases)) continue;
    const idx = termIndex.get(term.toLowerCase());
    if (idx === undefined) continue;

    for (const rawAlias of rec.aliases) {
      if (typeof rawAlias !== 'string') continue;
      const check = validateLexiconAliasRule(entries, entries[idx].term, rawAlias);
      if (check.ok) {
        entries[idx].aliases.push(check.alias);
      }
    }
  }

  return entries;
}

export function extractCanonicalTerms(entries: Array<string | LexiconEntry>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of entries) {
    const term = typeof item === 'string' ? item.trim() : item?.term?.trim() ?? '';
    if (!term) continue;
    const key = term.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(term);
    }
  }
  return out;
}

/**
 * Deterministic single-pass alias replacer for offline mode, short-utterance passthrough,
 * and LLM fallback paths. Preserves rawTranscript untouched and matches longest alias first.
 */
export function applyLexiconAliases(text: string, entries: LexiconEntry[]): string {
  if (!text || !entries || entries.length === 0) return text;

  const rules: Array<{ alias: string; aliasLower: string; target: string; isAscii: boolean }> = [];
  for (const entry of entries) {
    const target = entry.term?.trim();
    if (!target || !Array.isArray(entry.aliases)) continue;
    for (const rawAlias of entry.aliases) {
      const alias = rawAlias.trim();
      if (!alias) continue;
      rules.push({
        alias,
        aliasLower: alias.toLowerCase(),
        target,
        isAscii: ASCII_WORD_RE.test(alias),
      });
    }
  }

  if (rules.length === 0) return text;

  // Sort longest alias first so longer phrases win over shorter overlapping aliases
  rules.sort((a, b) => b.alias.length - a.alias.length);

  const lookup = new Map<string, string>();
  const patternParts: string[] = [];
  for (const rule of rules) {
    lookup.set(rule.aliasLower, rule.target);
    const escaped = escapeRegex(rule.alias);
    if (rule.isAscii) {
      patternParts.push(`(?<![A-Za-z0-9_])${escaped}(?![A-Za-z0-9_])`);
    } else {
      patternParts.push(escaped);
    }
  }

  const combined = new RegExp(patternParts.join('|'), 'gi');
  return text.replace(combined, (match) => lookup.get(match.toLowerCase()) ?? match);
}
