import crypto from 'node:crypto';
import { clipboard, NativeImage } from 'electron';
import { InjectionResult, TargetContext } from '../../shared/types';
import { PastePerformer } from '../bridge/platformBridge';
import { isSameTarget } from '../targetContext';

export const KEYNO_OWNERSHIP_FORMAT = 'application/x-keyno-ownership';

const PROTECTED_FILE_FORMATS = new Set([
  'filenamew',
  'filename',
  'cf_hdrop',
  'text/uri-list',
  'nsfilenamespboardtype',
  'public.file-url',
  'application/x-moz-file',
  'shell idlist array',
]);

export interface ClipboardSnapshot {
  text: string;
  html: string;
  rtf: string;
  image: NativeImage | null;
}

export interface ClipboardAdapter {
  availableFormats(): string[];
  readText(): string;
  readHTML(): string;
  readRTF(): string;
  readImage(): NativeImage | null;
  readBuffer(format: string): Buffer;
  write(data: Electron.Data): void;
  writeBuffer(format: string, buffer: Buffer): void;
  clear(): void;
}

function createElectronClipboardAdapter(): ClipboardAdapter {
  return {
    availableFormats: () => clipboard.availableFormats(),
    readText: () => clipboard.readText(),
    readHTML: () => clipboard.readHTML(),
    readRTF: () => clipboard.readRTF(),
    readImage: () => {
      const img = clipboard.readImage();
      return img && !img.isEmpty() ? img : null;
    },
    readBuffer: (format: string) => {
      try {
        return clipboard.readBuffer(format);
      } catch {
        return Buffer.alloc(0);
      }
    },
    write: (data: Electron.Data) => clipboard.write(data),
    writeBuffer: (format: string, buffer: Buffer) => {
      try {
        clipboard.writeBuffer(format, buffer);
      } catch {
        // Best-effort custom format marker
      }
    },
    clear: () => clipboard.clear(),
  };
}

export function inspectClipboardSafety(
  formats: string[],
  snapshot: ClipboardSnapshot,
): { safe: boolean; reason?: string } {
  for (const rawFmt of formats) {
    const lower = rawFmt.trim().toLowerCase();
    if (PROTECTED_FILE_FORMATS.has(lower)) {
      return { safe: false, reason: 'clipboard_file_list' };
    }
  }

  const hasRestorableContent = Boolean(
    snapshot.text || snapshot.html || snapshot.rtf || snapshot.image,
  );

  // Non-empty clipboard with zero restorable text/html/rtf/image -> proprietary binary object
  const nonMarkerFormats = formats.filter(
    (f) => f.trim().toLowerCase() !== KEYNO_OWNERSHIP_FORMAT,
  );
  if (nonMarkerFormats.length > 0 && !hasRestorableContent) {
    return { safe: false, reason: 'clipboard_proprietary' };
  }

  return { safe: true };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface ClipboardInjectorOptions {
  restoreDelayMs?: number;
  prePasteDelayMs?: number;
  clipboardAdapter?: ClipboardAdapter;
  delayFn?: (ms: number) => Promise<void>;
}

/**
 * Safely injects text via system clipboard with:
 * - Protected format detection (file lists & proprietary binary objects -> not_sent / F1)
 * - Target identity verification before write and inside native bridge before keystroke
 * - Ownership token + OS clipboard sequence number tracking so user copies are never overwritten
 * - Snapshot & ownership state held in main process (survives bridge exit)
 */
export class ClipboardInjector {
  private readonly restoreDelayMs: number;
  private readonly prePasteDelayMs: number;
  private readonly clip: ClipboardAdapter;
  private readonly delayFn: (ms: number) => Promise<void>;

  constructor(
    private readonly performer: PastePerformer,
    restoreDelayOrOptions: number | ClipboardInjectorOptions = 150,
  ) {
    if (typeof restoreDelayOrOptions === 'number') {
      this.restoreDelayMs = restoreDelayOrOptions;
      this.prePasteDelayMs = 25;
      this.clip = createElectronClipboardAdapter();
      this.delayFn = delay;
    } else {
      this.restoreDelayMs = restoreDelayOrOptions.restoreDelayMs ?? 150;
      this.prePasteDelayMs = restoreDelayOrOptions.prePasteDelayMs ?? 25;
      this.clip = restoreDelayOrOptions.clipboardAdapter ?? createElectronClipboardAdapter();
      this.delayFn = restoreDelayOrOptions.delayFn ?? delay;
    }
  }

  public async injectText(
    text: string,
    options: { expectedTarget?: TargetContext } = {},
  ): Promise<InjectionResult> {
    if (!text) {
      return { outcome: 'not_sent', reason: 'empty_text' };
    }

    const expectedTarget = options.expectedTarget;
    if (expectedTarget && this.performer.getForegroundTarget) {
      const currentTarget = await this.performer.getForegroundTarget();
      if (!isSameTarget(expectedTarget, currentTarget)) {
        return { outcome: 'not_sent', reason: 'target_changed' };
      }
    }

    const formats = this.clip.availableFormats();
    const snapshot = this.captureSnapshot(formats);
    const safety = inspectClipboardSafety(formats, snapshot);
    if (!safety.safe) {
      return { outcome: 'not_sent', reason: safety.reason };
    }

    const requestId = crypto.randomUUID();
    const ownershipToken = crypto.randomUUID();

    // Write text + private ownership token marker
    this.clip.write({ text });
    this.clip.writeBuffer(KEYNO_OWNERSHIP_FORMAT, Buffer.from(ownershipToken, 'utf8'));

    const seqAfterWrite = this.performer.getClipboardSequenceNumber
      ? await this.performer.getClipboardSequenceNumber()
      : null;

    // Immediately verify ownership token after write to close the write->seq window
    if (!this.matchesOwnershipMarker(ownershipToken, text)) {
      return {
        outcome: 'not_sent',
        reason: 'clipboard_changed',
        pasteRequestId: requestId,
      };
    }

    let result: InjectionResult = {
      outcome: 'not_sent',
      reason: 'aborted',
      pasteRequestId: requestId,
    };
    let shouldWaitBeforeRestore = false;

    try {
      // Brief yield so OS clipboard ownership settles before Ctrl+V / Cmd+V
      if (this.prePasteDelayMs > 0) {
        await this.delayFn(this.prePasteDelayMs);
      }

      // Re-verify clipboard ownership right before requesting paste
      const stillOwned = await this.verifyStillOwned(ownershipToken, seqAfterWrite, text);
      if (!stillOwned.owned) {
        result = {
          outcome: 'not_sent',
          reason: stillOwned.reason || 'clipboard_changed',
          pasteRequestId: requestId,
        };
        return result;
      }

      // Re-verify target right before requesting paste
      if (expectedTarget && this.performer.getForegroundTarget) {
        const currentTarget = await this.performer.getForegroundTarget();
        if (!isSameTarget(expectedTarget, currentTarget)) {
          result = {
            outcome: 'not_sent',
            reason: 'target_changed',
            pasteRequestId: requestId,
          };
          return result;
        }
      }

      shouldWaitBeforeRestore = true;
      const pasteAttempt = await this.performer.paste({
        requestId,
        expectedTarget,
        expectedSeq: seqAfterWrite,
        ownershipToken,
      });

      result = {
        outcome: pasteAttempt.status,
        reason: pasteAttempt.reason,
        pasteRequestId: requestId,
      };
      return result;
    } catch (err) {
      result = {
        outcome: 'uncertain',
        reason: err instanceof Error ? err.message : String(err),
        pasteRequestId: requestId,
      };
      return result;
    } finally {
      if (shouldWaitBeforeRestore && this.restoreDelayMs > 0) {
        await this.delayFn(this.restoreDelayMs);
      }

      try {
        const ownership = await this.verifyStillOwned(ownershipToken, seqAfterWrite, text);
        if (ownership.owned) {
          this.restoreSnapshot(snapshot);
        } else if (ownership.indeterminate) {
          // Do not blindly overwrite clipboard when sequence/ownership cannot be verified (e.g. bridge exited)
          result.cleanupError = '无法确认剪贴板归属，已跳过自动还原，请检查剪贴板';
        }
      } catch (cleanupErr) {
        result.cleanupError =
          cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr);
      }
    }
  }

  private captureSnapshot(formats: string[]): ClipboardSnapshot {
    const hasImage = formats.some((f) => f.toLowerCase().startsWith('image/'));
    const image = hasImage ? this.clip.readImage() : null;
    return {
      text: this.clip.readText(),
      html: this.clip.readHTML(),
      rtf: this.clip.readRTF(),
      image,
    };
  }

  private restoreSnapshot(snapshot: ClipboardSnapshot): void {
    const data: Electron.Data = {};
    if (snapshot.text) data.text = snapshot.text;
    if (snapshot.html) data.html = snapshot.html;
    if (snapshot.rtf) data.rtf = snapshot.rtf;
    if (snapshot.image) data.image = snapshot.image;

    if (Object.keys(data).length === 0) {
      this.clip.clear();
    } else {
      this.clip.write(data);
    }
  }

  private matchesOwnershipMarker(expectedToken: string, expectedText: string): boolean {
    const buf = this.clip.readBuffer(KEYNO_OWNERSHIP_FORMAT);
    if (!buf || buf.length === 0) return false;
    const token = buf.toString('utf8');
    if (token !== expectedToken) return false;
    return this.clip.readText() === expectedText;
  }

  private async verifyStillOwned(
    expectedToken: string,
    seqAfterWrite: number | null,
    expectedText: string,
  ): Promise<{ owned: boolean; indeterminate?: boolean; reason?: string }> {
    if (!this.matchesOwnershipMarker(expectedToken, expectedText)) {
      return { owned: false, reason: 'clipboard_changed' };
    }

    if (this.performer.getClipboardSequenceNumber) {
      const currentSeq = await this.performer.getClipboardSequenceNumber();
      if (seqAfterWrite !== null) {
        if (currentSeq === null) {
          return { owned: false, indeterminate: true, reason: 'clipboard_seq_unavailable' };
        }
        if (currentSeq !== seqAfterWrite) {
          return { owned: false, reason: 'clipboard_changed' };
        }
      }
    }

    return { owned: true };
  }
}
