import { Menu, NativeImage, nativeImage, Tray } from 'electron';
import { getTriggerLabel } from '../shared/labels';
import {
  KeynoSettings,
  PolishingMode,
  RecoverableResult,
  RuntimeStatus,
  VramPolicy,
} from '../shared/types';

export interface TrayControllerHandlers {
  onOpenDashboard: () => void;
  onCopyLastResult: (kind: 'polished' | 'raw') => void;
  onTogglePaused: () => void;
  onSetVramPolicy: (policy: VramPolicy) => void;
  onSetPolishingMode: (mode: PolishingMode) => void;
  onToggleLaunchAtStartup: (enabled: boolean) => void;
  onReleaseVram: () => void;
  onQuit: () => void;
}

function createCircleIcon(r: number, g: number, b: number): NativeImage {
  const size = 16;
  const buf = Buffer.alloc(size * size * 4);
  const cx = 7.5;
  const cy = 7.5;
  const outerR = 6.5;
  const innerR = 2.6;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const offset = (y * size + x) * 4;

      if (dist <= outerR) {
        const isInner = dist <= innerR;
        // BGRA format for Electron nativeImage.createFromBitmap
        buf[offset] = isInner ? 255 : b;
        buf[offset + 1] = isInner ? 255 : g;
        buf[offset + 2] = isInner ? 255 : r;
        buf[offset + 3] = 255;
      } else {
        buf[offset] = 0;
        buf[offset + 1] = 0;
        buf[offset + 2] = 0;
        buf[offset + 3] = 0;
      }
    }
  }

  return nativeImage.createFromBitmap(buf, { width: size, height: size });
}

export class TrayController {
  private tray: Tray | null = null;
  private readonly idleIcon = createCircleIcon(16, 185, 129); // Emerald
  private readonly recordingIcon = createCircleIcon(239, 68, 68); // Red
  private readonly pausedIcon = createCircleIcon(148, 163, 184); // Slate

  constructor(private readonly handlers: TrayControllerHandlers) {}

  public init(
    status: RuntimeStatus,
    settings: KeynoSettings,
    recoverableResult: RecoverableResult | null = null,
  ): void {
    if (this.tray) return;
    this.tray = new Tray(this.idleIcon);
    this.tray.setToolTip('Keyno — 本地语音精修输入');
    this.tray.on('double-click', () => this.handlers.onOpenDashboard());
    this.update(status, settings, recoverableResult);
  }

  public update(
    status: RuntimeStatus,
    settings: KeynoSettings,
    recoverableResult: RecoverableResult | null = null,
  ): void {
    if (!this.tray) return;

    const triggerLabel = getTriggerLabel(status.platform, settings);
    const isRecording =
      status.phase === 'pressing' ||
      status.phase === 'hold' ||
      status.phase === 'hands_free';

    if (status.paused) {
      this.tray.setImage(this.pausedIcon);
    } else if (isRecording) {
      this.tray.setImage(this.recordingIcon);
    } else {
      this.tray.setImage(this.idleIcon);
    }

    const tooltipSuffix = status.paused
      ? '（已暂停热键接管）'
      : status.typelessConflict
        ? '（检测到 Typeless 冲突）'
        : `（${triggerLabel} 待命）`;
    this.tray.setToolTip(`Keyno ${tooltipSuffix}`);

    const isOfflineOnly = settings.polishingMode === 'offline_only';

    const hasRecoverable = Boolean(recoverableResult);

    const menu = Menu.buildFromTemplate([
      {
        label: '打开主面板与词典',
        click: () => this.handlers.onOpenDashboard(),
      },
      {
        label: '复制上次结果（精修稿）',
        enabled: hasRecoverable,
        click: () => this.handlers.onCopyLastResult('polished'),
      },
      {
        label: '复制上次结果（原始转写）',
        enabled: hasRecoverable,
        click: () => this.handlers.onCopyLastResult('raw'),
      },
      { type: 'separator' },
      {
        label: status.paused ? `恢复 ${triggerLabel} 热键接管` : `暂停 ${triggerLabel} 热键接管`,
        click: () => this.handlers.onTogglePaused(),
      },
      ...(status.typelessConflict
        ? [
            {
              label: '⚠ 检测到原版 Typeless 正在运行',
              enabled: false,
            },
          ]
        : []),
      { type: 'separator' },
      {
        label: '模式：本地模型精修 (Ollama)',
        type: 'radio' as const,
        checked: !isOfflineOnly,
        click: () => this.handlers.onSetPolishingMode('ollama'),
      },
      {
        label: '模式：仅离线转写（基础清洗）',
        type: 'radio' as const,
        checked: isOfflineOnly,
        click: () => this.handlers.onSetPolishingMode('offline_only'),
      },
      ...(!isOfflineOnly
        ? [
            { type: 'separator' as const },
            {
              label: '显存策略：闲置 15 分钟自动释放',
              type: 'radio' as const,
              checked: settings.vramPolicy === '15m',
              click: () => this.handlers.onSetVramPolicy('15m'),
            },
            {
              label: '显存策略：始终常驻 GPU',
              type: 'radio' as const,
              checked: settings.vramPolicy === 'always',
              click: () => this.handlers.onSetVramPolicy('always'),
            },
            {
              label: '立即释放显存 (0 MB)',
              click: () => this.handlers.onReleaseVram(),
            },
          ]
        : []),
      { type: 'separator' },
      {
        label: '开机自启动',
        type: 'checkbox' as const,
        checked: settings.launchAtStartup,
        click: (menuItem) => this.handlers.onToggleLaunchAtStartup(menuItem.checked),
      },
      { type: 'separator' },
      {
        label: '退出 Keyno',
        click: () => this.handlers.onQuit(),
      },
    ]);

    this.tray.setContextMenu(menu);
  }

  public destroy(): void {
    if (this.tray) {
      this.tray.destroy();
      this.tray = null;
    }
  }
}
