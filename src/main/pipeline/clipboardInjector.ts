import { clipboard, NativeImage } from 'electron';

export interface PastePerformer {
  paste(): Promise<void>;
}

interface ClipboardSnapshot {
  text: string;
  html: string;
  rtf: string;
  image: NativeImage | null;
}

function captureSnapshot(): ClipboardSnapshot {
  const formats = clipboard.availableFormats();
  const hasImage = formats.some((f) => f.startsWith('image/'));
  const image = hasImage ? clipboard.readImage() : null;
  return {
    text: clipboard.readText(),
    html: clipboard.readHTML(),
    rtf: clipboard.readRTF(),
    image: image && !image.isEmpty() ? image : null,
  };
}

function restoreSnapshot(snapshot: ClipboardSnapshot): void {
  const data: Electron.Data = {};
  if (snapshot.text) data.text = snapshot.text;
  if (snapshot.html) data.html = snapshot.html;
  if (snapshot.rtf) data.rtf = snapshot.rtf;
  if (snapshot.image) data.image = snapshot.image;

  if (Object.keys(data).length === 0) {
    clipboard.clear();
  } else {
    clipboard.write(data);
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class ClipboardInjector {
  constructor(
    private readonly performer: PastePerformer,
    private readonly restoreDelayMs = 150,
  ) {}

  public async injectText(text: string): Promise<void> {
    if (!text) return;

    const snapshot = captureSnapshot();
    clipboard.writeText(text);

    // Brief yield so OS clipboard ownership settles before Ctrl+V
    await delay(25);
    await this.performer.paste();
    await delay(this.restoreDelayMs);

    restoreSnapshot(snapshot);
  }
}
