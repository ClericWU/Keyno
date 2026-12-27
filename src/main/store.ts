import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_SETTINGS,
  DictationRecord,
  KeynoSettings,
} from '../shared/types';

export const MAX_HISTORY_ITEMS = 20;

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
      personalLexicon: [...this.settings.personalLexicon],
    };
  }

  public updateSettings(partial: Partial<KeynoSettings>): KeynoSettings {
    this.settings = {
      ...this.settings,
      ...partial,
      personalLexicon: partial.personalLexicon
        ? this.normalizeLexicon(partial.personalLexicon)
        : this.settings.personalLexicon,
    };
    this.saveJson(this.settingsPath, this.settings);
    return this.getSettings();
  }

  public addLexiconTerm(term: string): KeynoSettings {
    const clean = term.trim();
    if (!clean) return this.getSettings();
    const exists = this.settings.personalLexicon.some(
      (t) => t.toLowerCase() === clean.toLowerCase(),
    );
    if (!exists) {
      this.settings.personalLexicon = [...this.settings.personalLexicon, clean];
      this.saveJson(this.settingsPath, this.settings);
    }
    return this.getSettings();
  }

  public removeLexiconTerm(term: string): KeynoSettings {
    this.settings.personalLexicon = this.settings.personalLexicon.filter(
      (t) => t !== term,
    );
    this.saveJson(this.settingsPath, this.settings);
    return this.getSettings();
  }

  public getHistory(): DictationRecord[] {
    return [...this.history];
  }

  public addHistoryRecord(record: DictationRecord): DictationRecord[] {
    this.history = [record, ...this.history].slice(0, MAX_HISTORY_ITEMS);
    this.saveJson(this.historyPath, this.history);
    return this.getHistory();
  }

  public clearHistory(): void {
    this.history = [];
    this.saveJson(this.historyPath, this.history);
  }

  private loadSettings(): KeynoSettings {
    try {
      if (fs.existsSync(this.settingsPath)) {
        const raw = JSON.parse(fs.readFileSync(this.settingsPath, 'utf8'));
        return {
          ...DEFAULT_SETTINGS,
          ...raw,
          personalLexicon: Array.isArray(raw.personalLexicon)
            ? this.normalizeLexicon(raw.personalLexicon)
            : [...DEFAULT_SETTINGS.personalLexicon],
        };
      }
    } catch {
      // Fall back to defaults on corrupted file
    }
    return {
      ...DEFAULT_SETTINGS,
      personalLexicon: [...DEFAULT_SETTINGS.personalLexicon],
    };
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

  private normalizeLexicon(list: string[]): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of list) {
      const clean = String(item ?? '').trim();
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        out.push(clean);
      }
    }
    return out;
  }

  private saveJson(filePath: string, data: unknown): void {
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
  }
}
