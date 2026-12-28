import { describe, expect, it } from 'vitest';
import { computeHudBounds, ScreenLike } from '../src/main/hudPosition';

const primaryDisplay = { workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
const upperDisplay = { workArea: { x: 0, y: -1440, width: 2560, height: 1400 } };
const rightDisplay = { workArea: { x: 1920, y: 0, width: 1920, height: 1040 } };

function makeScreen(cursor = { x: 500, y: 500 }, dpiScale = 1): ScreenLike {
  return {
    getPrimaryDisplay: () => primaryDisplay,
    getCursorScreenPoint: () => cursor,
    screenToDipPoint: (pt) => ({
      x: Math.round(pt.x / dpiScale),
      y: Math.round(pt.y / dpiScale),
    }),
    getDisplayNearestPoint: (pt) => {
      if (pt.y < 0) return upperDisplay;
      if (pt.x >= 1920) return rightDisplay;
      return primaryDisplay;
    },
  };
}

describe('computeHudBounds (multi-monitor HUD positioning)', () => {
  it('places HUD bottom-centered on an upper secondary display (negative Y) matching target window', () => {
    const screenApi = makeScreen({ x: 500, y: 500 }, 1);
    const bounds = computeHudBounds(
      { x: -11, y: -1451, width: 2582, height: 1422, coordinateSpace: 'physical' },
      screenApi,
      440,
      84,
      24,
    );
    expect(bounds).toEqual({
      x: Math.round(0 + (2560 - 440) / 2),
      y: Math.round(-1440 + 1400 - 84 - 24),
      width: 440,
      height: 84,
    });
  });

  it('converts Windows physical coordinates to DIP before selecting display under DPI scaling', () => {
    // 150% DPI scaling: physical x=3000 -> DIP x=2000 (rightDisplay)
    const screenApi = makeScreen({ x: 100, y: 100 }, 1.5);
    const bounds = computeHudBounds(
      { x: 2900, y: 150, width: 600, height: 400, coordinateSpace: 'physical' },
      screenApi,
      440,
      84,
      24,
    );
    expect(bounds.x).toBe(Math.round(1920 + (1920 - 440) / 2));
    expect(bounds.y).toBe(Math.round(0 + 1040 - 84 - 24));
  });

  it('falls back to cursor display when target window bounds are unavailable', () => {
    const screenApi = makeScreen({ x: 2400, y: 300 }, 1);
    const bounds = computeHudBounds(null, screenApi, 440, 84, 24);
    expect(bounds.x).toBe(Math.round(1920 + (1920 - 440) / 2));
  });
});
