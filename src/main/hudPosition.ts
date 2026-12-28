import { WindowBounds } from '../shared/types';

export interface DisplayWorkArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ScreenLike {
  getPrimaryDisplay(): { workArea: DisplayWorkArea };
  getCursorScreenPoint(): { x: number; y: number };
  getDisplayNearestPoint(point: { x: number; y: number }): { workArea: DisplayWorkArea };
  screenToDipPoint?(point: { x: number; y: number }): { x: number; y: number };
}

/**
 * Computes bottom-centered HUD bounds on the display containing the target application window.
 * Priority: target window display -> cursor display -> primary display.
 */
export function computeHudBounds(
  targetBounds: WindowBounds | null | undefined,
  screenApi: ScreenLike,
  hudWidth = 440,
  hudHeight = 84,
  bottomMargin = 24,
): { x: number; y: number; width: number; height: number } {
  let display = screenApi.getPrimaryDisplay();

  if (
    targetBounds &&
    Number.isFinite(targetBounds.x) &&
    Number.isFinite(targetBounds.y) &&
    Number.isFinite(targetBounds.width) &&
    Number.isFinite(targetBounds.height) &&
    targetBounds.width > 0 &&
    targetBounds.height > 0
  ) {
    let center = {
      x: Math.round(targetBounds.x + targetBounds.width / 2),
      y: Math.round(targetBounds.y + targetBounds.height / 2),
    };
    if (targetBounds.coordinateSpace === 'physical' && screenApi.screenToDipPoint) {
      try {
        center = screenApi.screenToDipPoint(center);
      } catch {
        // Fall back to raw point if screenToDipPoint is unavailable
      }
    }
    try {
      display = screenApi.getDisplayNearestPoint(center);
    } catch {
      display = screenApi.getPrimaryDisplay();
    }
  } else {
    try {
      const cursor = screenApi.getCursorScreenPoint();
      display = screenApi.getDisplayNearestPoint(cursor);
    } catch {
      display = screenApi.getPrimaryDisplay();
    }
  }

  const { x, y, width, height } = display.workArea;
  const posX = Math.round(x + (width - hudWidth) / 2);
  const posY = Math.round(y + height - hudHeight - bottomMargin);
  return { x: posX, y: posY, width: hudWidth, height: hudHeight };
}
