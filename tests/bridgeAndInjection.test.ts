import { describe, expect, it, vi } from 'vitest';
import { MacBridgeClient } from '../src/main/bridge/macBridgeClient';
import { PasteAttemptResult, PastePerformer, PasteRequest } from '../src/main/bridge/platformBridge';
import {
  ClipboardAdapter,
  ClipboardInjector,
  KEYNO_OWNERSHIP_FORMAT,
} from '../src/main/pipeline/clipboardInjector';
import { RecoverableResultStore } from '../src/main/recoverableResultStore';
import { isSameTarget } from '../src/main/targetContext';
import { Win32BridgeClient } from '../src/main/win32BridgeClient';
import { TargetContext } from '../src/shared/types';

class FakeClipboard implements ClipboardAdapter {
  public text = '';
  public html = '';
  public rtf = '';
  public extraFormats: string[] = [];
  public buffers = new Map<string, Buffer>();
  public seq = 1;
  public throwOnWrite = false;

  public userCopy(newText: string): void {
    this.text = newText;
    this.html = '';
    this.rtf = '';
    this.buffers.delete(KEYNO_OWNERSHIP_FORMAT);
    this.seq += 1;
  }

  availableFormats(): string[] {
    const out: string[] = [...this.extraFormats];
    if (this.text) out.push('text/plain');
    if (this.html) out.push('text/html');
    if (this.rtf) out.push('text/rtf');
    if (this.buffers.has(KEYNO_OWNERSHIP_FORMAT)) out.push(KEYNO_OWNERSHIP_FORMAT);
    return out;
  }
  readText(): string {
    return this.text;
  }
  readHTML(): string {
    return this.html;
  }
  readRTF(): string {
    return this.rtf;
  }
  readImage() {
    return null;
  }
  readBuffer(format: string): Buffer {
    return this.buffers.get(format) ?? Buffer.alloc(0);
  }
  write(data: Electron.Data): void {
    if (this.throwOnWrite) {
      throw new Error('clipboard_write_failed');
    }
    this.text = data.text ?? '';
    this.html = data.html ?? '';
    this.rtf = data.rtf ?? '';
    this.extraFormats = [];
    this.buffers.clear();
    this.seq += 1;
  }
  writeBuffer(format: string, buffer: Buffer): void {
    this.buffers.set(format, Buffer.from(buffer));
  }
  clear(): void {
    if (this.throwOnWrite) {
      throw new Error('clipboard_clear_failed');
    }
    this.text = '';
    this.html = '';
    this.rtf = '';
    this.extraFormats = [];
    this.buffers.clear();
    this.seq += 1;
  }
}

const targetA: TargetContext = {
  pid: 1001,
  windowId: '0xAAA',
  focusControlId: '0xF1',
  processName: 'notepad.exe',
  windowTitle: 'Untitled - Notepad',
};

describe('isSameTarget (B03 / Q3)', () => {
  it('matches same PID and windowId even if windowTitle changes', () => {
    expect(
      isSameTarget(targetA, { ...targetA, windowTitle: '*Untitled - Notepad' }),
    ).toBe(true);
  });

  it('rejects different process, same process different window, or different focusControlId', () => {
    expect(isSameTarget(targetA, { ...targetA, pid: 2002 })).toBe(false);
    expect(isSameTarget(targetA, { ...targetA, windowId: '0xBBB' })).toBe(false);
    expect(isSameTarget(targetA, { ...targetA, focusControlId: '0xF2' })).toBe(false);
    expect(isSameTarget(targetA, null)).toBe(false);
  });

  it('allows when focusControlId is unavailable on either side', () => {
    expect(
      isSameTarget(
        { pid: 1001, windowId: '0xAAA', processName: 'Code.exe' },
        { pid: 1001, windowId: '0xAAA', focusControlId: '0xF1', processName: 'Code.exe' },
      ),
    ).toBe(true);
  });
});

describe('Bridge clients paste protocol (B03)', () => {
  it('returns not_sent immediately when Win32BridgeClient or MacBridgeClient is not ready', async () => {
    const win = new Win32BridgeClient('nonexistent.js');
    const mac = new MacBridgeClient('nonexistent-bin');
    expect(win.isReady()).toBe(false);
    expect(mac.isReady()).toBe(false);

    const r1 = await win.paste({ requestId: 'req-1' });
    const r2 = await mac.paste({ requestId: 'req-2' });
    expect(r1).toEqual({ requestId: 'req-1', status: 'not_sent', reason: 'bridge_not_ready' });
    expect(r2).toEqual({ requestId: 'req-2', status: 'not_sent', reason: 'bridge_not_ready' });
  });

  it('isolates paste acks by requestId so late ack for old request never settles a newer request', async () => {
    vi.useFakeTimers();
    const win = new Win32BridgeClient('mock.js');
    // Simulate ready connected client
    (win as unknown as { ready: boolean; proc: unknown }).ready = true;
    (win as unknown as { ready: boolean; proc: unknown }).proc = {
      killed: false,
      stdin: { writable: true, write: vi.fn() },
    };

    const p1 = win.paste({ requestId: 'req-old' });
    const p2 = win.paste({ requestId: 'req-new' });

    // Ack only req-old -> req-new must remain pending until its own ack
    win.handleMessage({ type: 'ack', cmd: 'paste', requestId: 'req-old', status: 'sent' });
    expect(await p1).toEqual({ requestId: 'req-old', status: 'sent', reason: undefined });

    // Unknown/late ack does nothing
    win.handleMessage({ type: 'ack', cmd: 'paste', requestId: 'req-old', status: 'sent' });

    // Timeout settles req-new as uncertain
    vi.advanceTimersByTime(1000);
    expect(await p2).toEqual({
      requestId: 'req-new',
      status: 'uncertain',
      reason: 'paste_ack_timeout',
    });
    vi.useRealTimers();
  });
});

describe('ClipboardInjector (B03 + B04)', () => {
  it('restores original text/html clipboard after sent paste and tolerates VS Code extra metadata', async () => {
    const clip = new FakeClipboard();
    clip.text = 'original A';
    clip.html = '<b>original A</b>';
    clip.extraFormats = ['vscode-editor-data'];

    const pasteCalls: PasteRequest[] = [];
    const performer: PastePerformer = {
      getForegroundTarget: async () => targetA,
      getClipboardSequenceNumber: async () => clip.seq,
      paste: async (req) => {
        pasteCalls.push(req!);
        expect(clip.readText()).toBe('dictated T');
        return { requestId: req!.requestId, status: 'sent' };
      },
    };

    const injector = new ClipboardInjector(performer, {
      clipboardAdapter: clip,
      prePasteDelayMs: 0,
      restoreDelayMs: 0,
    });

    const res = await injector.injectText('dictated T', { expectedTarget: targetA });
    expect(res.outcome).toBe('sent');
    expect(pasteCalls).toHaveLength(1);
    expect(pasteCalls[0].ownershipToken).toBeTruthy();
    expect(clip.readText()).toBe('original A');
    expect(clip.readHTML()).toBe('<b>original A</b>');
  });

  it('protects file-list and pure proprietary binary clipboards without overwriting (not_sent -> F1)', async () => {
    for (const fmt of ['FileNameW', 'CF_HDROP', 'text/uri-list', 'NSFilenamesPboardType', 'CustomBinaryObj']) {
      const clip = new FakeClipboard();
      clip.extraFormats = [fmt];
      if (fmt !== 'CustomBinaryObj') clip.text = 'C:\\secret.pdf';

      const pasteSpy = vi.fn();
      const injector = new ClipboardInjector(
        {
          getForegroundTarget: async () => targetA,
          getClipboardSequenceNumber: async () => clip.seq,
          paste: pasteSpy,
        },
        { clipboardAdapter: clip, prePasteDelayMs: 0, restoreDelayMs: 0 },
      );

      const res = await injector.injectText('dictated T', { expectedTarget: targetA });
      expect(res.outcome).toBe('not_sent');
      expect(pasteSpy).not.toHaveBeenCalled();
      expect(clip.extraFormats).toContain(fmt);
    }
  });

  it('preserves user new copy (both different text B and identical text T) during paste', async () => {
    for (const userCopiedText of ['user copy B', 'dictated T']) {
      const clip = new FakeClipboard();
      clip.text = 'initial A';

      const performer: PastePerformer = {
        getForegroundTarget: async () => targetA,
        getClipboardSequenceNumber: async () => clip.seq,
        paste: async (req) => {
          // User copies during paste
          clip.userCopy(userCopiedText);
          return { requestId: req!.requestId, status: 'sent' };
        },
      };

      const injector = new ClipboardInjector(performer, {
        clipboardAdapter: clip,
        prePasteDelayMs: 0,
        restoreDelayMs: 0,
      });

      const res = await injector.injectText('dictated T', { expectedTarget: targetA });
      expect(res.outcome).toBe('sent');
      // Must NOT restore initial A over user's new copy!
      expect(clip.readText()).toBe(userCopiedText);
    }
  });

  it('aborts paste and preserves user copy if user copies between write T and seq query', async () => {
    const clip = new FakeClipboard();
    clip.text = 'initial A';
    const pasteSpy = vi.fn();

    const performer: PastePerformer = {
      getForegroundTarget: async () => targetA,
      getClipboardSequenceNumber: async () => {
        // Simulate race: user copies B right after write T, before seq query returns
        clip.userCopy('user copy B');
        return clip.seq;
      },
      paste: pasteSpy,
    };

    const injector = new ClipboardInjector(performer, {
      clipboardAdapter: clip,
      prePasteDelayMs: 0,
      restoreDelayMs: 0,
    });

    const res = await injector.injectText('dictated T', { expectedTarget: targetA });
    expect(res.outcome).toBe('not_sent');
    expect(res.reason).toBe('clipboard_changed');
    expect(pasteSpy).not.toHaveBeenCalled();
    expect(clip.readText()).toBe('user copy B');
  });

  it('handles all four post-write exit paths accurately', async () => {
    // 1. Target changed / bridge rejected zero SendInput -> not_sent & restores original A
    const clip1 = new FakeClipboard();
    clip1.text = 'initial A';
    const inj1 = new ClipboardInjector(
      {
        getForegroundTarget: async () => targetA,
        getClipboardSequenceNumber: async () => clip1.seq,
        paste: async (req) => ({ requestId: req!.requestId, status: 'not_sent', reason: 'target_changed' }),
      },
      { clipboardAdapter: clip1, prePasteDelayMs: 0, restoreDelayMs: 0 },
    );
    const r1 = await inj1.injectText('dictated T', { expectedTarget: targetA });
    expect(r1.outcome).toBe('not_sent');
    expect(clip1.readText()).toBe('initial A');

    // 2. Bridge disconnected during paste -> uncertain, seq unavailable so does NOT blindly restore
    const clip2 = new FakeClipboard();
    clip2.text = 'initial A';
    let bridgeAlive = true;
    const inj2 = new ClipboardInjector(
      {
        getForegroundTarget: async () => targetA,
        getClipboardSequenceNumber: async () => (bridgeAlive ? clip2.seq : null),
        paste: async (req) => {
          bridgeAlive = false;
          return { requestId: req!.requestId, status: 'uncertain', reason: 'bridge_exited' };
        },
      },
      { clipboardAdapter: clip2, prePasteDelayMs: 0, restoreDelayMs: 0 },
    );
    const r2 = await inj2.injectText('dictated T', { expectedTarget: targetA });
    expect(r2.outcome).toBe('uncertain');
    expect(r2.cleanupError).toBeTruthy();

    // 3. Paste sent, but restore throws -> outcome remains sent with cleanupError
    const clip3 = new FakeClipboard();
    clip3.text = 'initial A';
    const inj3 = new ClipboardInjector(
      {
        getForegroundTarget: async () => targetA,
        getClipboardSequenceNumber: async () => clip3.seq,
        paste: async (req): Promise<PasteAttemptResult> => {
          clip3.throwOnWrite = true;
          return { requestId: req!.requestId, status: 'sent' };
        },
      },
      { clipboardAdapter: clip3, prePasteDelayMs: 0, restoreDelayMs: 0 },
    );
    const r3 = await inj3.injectText('dictated T', { expectedTarget: targetA });
    expect(r3.outcome).toBe('sent');
    expect(r3.cleanupError).toBeTruthy();
  });
});

describe('RecoverableResultStore (F1)', () => {
  it('expires in-memory recoverable result after TTL and clears immediately on clear()', () => {
    vi.useFakeTimers();
    const changes: Array<string | null> = [];
    const recStore = new RecoverableResultStore({
      ttlMs: 5 * 60 * 1000,
      onChanged: (cur) => changes.push(cur?.id ?? null),
    });

    recStore.set({
      id: 'r1',
      createdAt: new Date().toISOString(),
      appName: 'notepad.exe',
      styleProfile: 'document',
      rawTranscript: 'raw 1',
      polishedText: 'polished 1',
      outcome: 'not_sent',
    });
    expect(recStore.get()?.polishedText).toBe('polished 1');

    // Overwritten by next result
    recStore.set({
      id: 'r2',
      createdAt: new Date().toISOString(),
      appName: 'notepad.exe',
      styleProfile: 'document',
      rawTranscript: 'raw 2',
      polishedText: 'polished 2',
      outcome: 'uncertain',
    });
    expect(recStore.get()?.id).toBe('r2');

    // Expires after 5 minutes
    vi.advanceTimersByTime(5 * 60 * 1000);
    expect(recStore.get()).toBeNull();
    expect(changes).toEqual(['r1', 'r2', null]);

    // Explicit clear destroys immediately
    recStore.set({
      id: 'r3',
      createdAt: new Date().toISOString(),
      appName: 'notepad.exe',
      styleProfile: 'document',
      rawTranscript: 'raw 3',
      polishedText: 'polished 3',
      outcome: 'sent',
    });
    recStore.clear();
    expect(recStore.get()).toBeNull();
    vi.useRealTimers();
  });
});
