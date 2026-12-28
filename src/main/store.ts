import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_SETTINGS,
  DictationRecord,
  KeynoSettings,
  LexiconEntry,
  MacTriggerKey,
  PolishingMode,
  StyleProfile,
  VramPolicy,
} from '../shared/types';
import {
  normalizeLexiconEntries,
  validateLexiconAliasRule,
} from './pipeline/lexiconApplier';
import { validateLoopbackBaseUrl } from './urlPolicy';

export const MAX_HISTORY_ITEMS = 20;

const VALID_MAC_KEYS = new Set<MacTriggerKey>(['fn', 'rightOption', 'rightCommand']);
const VALID_VRAM_POLICIES = new Set<VramPolicy>(['15m', 'always']);
const VALID_POLISHING_MODES = new Set<PolishingMode>(['ollama', 'offline_only']);
const VALID_STYLE_PROFILES = new Set<StyleProfile>(['chat', 'document']);

function cloneLexicon(entries: LexiconEntry[]): LexiconEntry[] {
  return entries.map((e) => ({ term: e.term, aliases: [...e.aliases] }));
}

export function sanitizeSettings(
  raw: unknown,
  base: KeynoSettings = DEFAULT_SETTINGS,
): KeynoSettings {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};

  const triggerVk =
    typeof src.triggerVk === 'number' &&
    Number.isInteger(src.triggerVk) &&
    src.triggerVk >= 1 &&
    src.triggerVk <= 255
      ? src.triggerVk
      : base.triggerVk;

  const macTriggerKey =
    typeof src.macTriggerKey === 'string' &&
    VALID_MAC_KEYS.has(src.macTriggerKey as MacTriggerKey)
      ? (src.macTriggerKey as MacTriggerKey)
      : base.macTriggerKey;

  const holdThresholdMs =
    typeof src.holdThresholdMs === 'number' && Number.isFinite(src.holdThresholdMs)
      ? Math.max(100, Math.min(1500, Math.round(src.holdThresholdMs)))
      : base.holdThresholdMs;

  const vramPolicy =
    typeof src.vramPolicy === 'string' &&
    VALID_VRAM_POLICIES.has(src.vramPolicy as VramPolicy)
      ? (src.vramPolicy as VramPolicy)
      : base.vramPolicy;

  const polishingMode =
    typeof src.polishingMode === 'string' &&
    VALID_POLISHING_MODES.has(src.polishingMode as PolishingMode)
      ? (src.polishingMode as PolishingMode)
      : base.polishingMode;

  const autoStyleProfile =
    typeof src.autoStyleProfile === 'boolean'
      ? src.autoStyleProfile
      : base.autoStyleProfile;

  const defaultStyleProfile =
    typeof src.defaultStyleProfile === 'string' &&
    VALID_STYLE_PROFILES.has(src.defaultStyleProfile as StyleProfile)
      ? (src.defaultStyleProfile as StyleProfile)
      : base.defaultStyleProfile;

  const urlCheck =
    src.ollamaBaseUrl !== undefined ? validateLoopbackBaseUrl(src.ollamaBaseUrl) : null;
  const ollamaBaseUrl = urlCheck && urlCheck.ok ? urlCheck.url : base.ollamaBaseUrl;

  const ollamaModel =
    typeof src.ollamaModel === 'string' && src.ollamaModel.trim().length > 0
      ? src.ollamaModel.trim()
      : base.ollamaModel;

  const launchAtStartup =
    typeof src.launchAtStartup === 'boolean'
      ? src.launchAtStartup
      : base.launchAtStartup;

  const onboardingCompleted =
    typeof src.onboardingCompleted === 'boolean'
      ? src.onboardingCompleted
      : base.onboardingCompleted;

  const saveHistory =
    typeof src.saveHistory === 'boolean'
      ? src.saveHistory
      : base.saveHistory ?? true;

  const audioInputDeviceId =
    src.audioInputDeviceId === null
      ? null
      : typeof src.audioInputDeviceId === 'string'
        ? src.audioInputDeviceId.trim() || null
        : base.audioInputDeviceId ?? null;

  const maxDictationSeconds =
    typeof src.maxDictationSeconds === 'number' && Number.isFinite(src.maxDictationSeconds)
      ? Math.max(10, Math.min(300, Math.round(src.maxDictationSeconds)))
      : base.maxDictationSeconds ?? 120;

  const personalLexicon =
    src.personalLexicon !== undefined
      ? normalizeLexiconEntries(src.personalLexicon, base.personalLexicon)
      : cloneLexicon(base.personalLexicon);

  return {
    triggerVk,
    macTriggerKey,
    holdThresholdMs,
    vramPolicy,
    polishingMode,
    autoStyleProfile,
    defaultStyleProfile,
    ollamaBaseUrl,
    ollamaModel,
    launchAtStartup,
    onboardingCompleted,
    saveHistory,
    audioInputDeviceId,
    maxDictationSeconds,
    personalLexicon,
  };
}

export class LocalStore {
  private readonly settingsPath: string;
  private readonly historyPath: string;
  private settings: KeynoSettings;
  private history: DictationRecord[];

  constructor(private readonly dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.settingsPath = path.join(dataDir, 'settings.json');
    this.historyPath = path.join(dataDir, 'history.json');
    this.settings = this.loadSettings();
    this.history = this.loadHistory();
  }

  public getSettings(): KeynoSettings {
    return {
      ...this.settings,
      personalLexicon: cloneLexicon(this.settings.personalLexicon),
    };
  }

  public updateSettings(partial: Partial<KeynoSettings>): KeynoSettings {
    const next = sanitizeSettings(partial, this.settings);
    this.saveJsonAtomic(this.settingsPath, next);
    this.settings = next;
    return this.getSettings();
  }

  public addLexiconTerm(term: string): KeynoSettings {
    const clean = term.trim();
    if (!clean) return this.getSettings();
    const exists = this.settings.personalLexicon.some(
      (t) => t.term.toLowerCase() === clean.toLowerCase(),
    );
    if (!exists) {
      const next: KeynoSettings = {
        ...this.settings,
        personalLexicon: [...cloneLexicon(this.settings.personalLexicon), { term: clean, aliases: [] }],
      };
      this.saveJsonAtomic(this.settingsPath, next);
      this.settings = next;
    }
    return this.getSettings();
  }

  public removeLexiconTerm(term: string): KeynoSettings {
    const nextList = cloneLexicon(this.settings.personalLexicon).filter(
      (t) => t.term !== term,
    );
    const next: KeynoSettings = {
      ...this.settings,
      personalLexicon: nextList,
    };
    this.saveJsonAtomic(this.settingsPath, next);
    this.settings = next;
    return this.getSettings();
  }

  public addLexiconAlias(
    term: string,
    alias: string,
  ): { ok: boolean; error?: string; settings: KeynoSettings } {
    const entries = cloneLexicon(this.settings.personalLexicon);
    const targetEntry = entries.find((e) => e.term.toLowerCase() === term.trim().toLowerCase());
    if (!targetEntry) {
      return { ok: false, error: `未找到术语 "${term}"`, settings: this.getSettings() };
    }
    const check = validateLexiconAliasRule(entries, targetEntry.term, alias);
    if (!check.ok) {
      return { ok: false, error: check.error, settings: this.getSettings() };
    }
    targetEntry.aliases.push(check.alias);
    const next: KeynoSettings = { ...this.settings, personalLexicon: entries };
    this.saveJsonAtomic(this.settingsPath, next);
    this.settings = next;
    return { ok: true, settings: this.getSettings() };
  }

  public removeLexiconAlias(term: string, alias: string): KeynoSettings {
    const entries = cloneLexicon(this.settings.personalLexicon);
    const targetEntry = entries.find((e) => e.term.toLowerCase() === term.trim().toLowerCase());
    if (targetEntry) {
      targetEntry.aliases = targetEntry.aliases.filter((a) => a !== alias);
      const next: KeynoSettings = { ...this.settings, personalLexicon: entries };
      this.saveJsonAtomic(this.settingsPath, next);
      this.settings = next;
    }
    return this.getSettings();
  }

  public getHistory(): DictationRecord[] {
    return [...this.history];
  }

  public addHistoryRecord(record: DictationRecord): DictationRecord[] {
    const next = [record, ...this.history].slice(0, MAX_HISTORY_ITEMS);
    this.saveJsonAtomic(this.historyPath, next);
    this.history = next;
    return this.getHistory();
  }

  public deleteHistoryRecord(id: string): DictationRecord[] {
    const next = this.history.filter((item) => item.id !== id);
    if (next.length !== this.history.length) {
      this.saveJsonAtomic(this.historyPath, next);
      this.history = next;
    }
    return this.getHistory();
  }

  public clearHistory(): void {
    const next: DictationRecord[] = [];
    this.saveJsonAtomic(this.historyPath, next);
    this.history = next;
  }

  private loadSettings(): KeynoSettings {
    try {
      if (fs.existsSync(this.settingsPath)) {
        const raw = JSON.parse(fs.readFileSync(this.settingsPath, 'utf8'));
        return sanitizeSettings(raw, DEFAULT_SETTINGS);
      }
    } catch {
      // Fall back to defaults on corrupted file
    }
    return sanitizeSettings({}, DEFAULT_SETTINGS);
  }

  private loadHistory(): DictationRecord[] {
    try {
      if (fs.existsSync(this.historyPath)) {
        const raw = JSON.parse(fs.readFileSync(this.historyPath, 'utf8'));
        if (Array.isArray(raw)) {
          return raw.slice(0, MAX_HISTORY_ITEMS);
        }
      }
    } catch {
      // Fall back to empty history
    }
    return [];
  }

  private saveJsonAtomic(filePath: string, data: unknown): void {
    const dir = path.dirname(filePath);
    const tmpPath = path.join(
      dir,
      `.${path.basename(filePath)}.tmp.${process.pid}.${crypto.randomUUID()}`,
    );
    const serialized = JSON.stringify(data, null, 2);
    try {
      fs.writeFileSync(tmpPath, serialized, 'utf8');
      fs.renameSync(tmpPath, filePath);
    } catch (err) {
      try {
        if (fs.existsSync(tmpPath)) {
          fs.unlinkSync(tmpPath);
        }
      } catch {
        // Ignore temp cleanup failure
      }
      throw err;
    }
  }
}
