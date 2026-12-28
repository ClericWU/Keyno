import { describe, expect, it } from 'vitest';
import { renderKeynoEmblemBgra, TRAY_PALETTES } from '../src/main/trayIcon';

function getBgra(buf: Buffer, size: number, x: number, y: number) {
  const idx = (y * size + x) * 4;
  return {
    b: buf[idx],
    g: buf[idx + 1],
    r: buf[idx + 2],
    a: buf[idx + 3],
  };
}

describe('renderKeynoEmblemBgra (tray icon unification)', () => {
  it('renders a 32x32 BGRA rounded-square emblem with transparent corners and white center wave bar', () => {
    const size = 32;
    const buf = renderKeynoEmblemBgra(size, TRAY_PALETTES.idle);
    expect(buf.byteLength).toBe(size * size * 4);

    // Outer corner is transparent (rounded square, not full opaque square)
    expect(getBgra(buf, size, 0, 0).a).toBe(0);
    expect(getBgra(buf, size, size - 1, size - 1).a).toBe(0);

    // Center pixel sits on the middle white voice-wave bar
    const center = getBgra(buf, size, 16, 16);
    expect(center.a).toBe(255);
    expect(center.r).toBeGreaterThanOrEqual(240);
    expect(center.g).toBeGreaterThanOrEqual(240);
    expect(center.b).toBeGreaterThanOrEqual(240);

    // Background pixel inside the rounded square (between bars) is emerald
    const bg = getBgra(buf, size, 6, 16);
    expect(bg.a).toBe(255);
    expect(bg.g).toBeGreaterThan(bg.r);
  });

  it('uses distinct emerald, red, and slate palettes for idle, recording, and paused states', () => {
    const size = 32;
    const idleBg = getBgra(renderKeynoEmblemBgra(size, TRAY_PALETTES.idle), size, 6, 16);
    const recBg = getBgra(renderKeynoEmblemBgra(size, TRAY_PALETTES.recording), size, 6, 16);
    const pausedBg = getBgra(renderKeynoEmblemBgra(size, TRAY_PALETTES.paused), size, 6, 16);

    // Idle: emerald (green dominant)
    expect(idleBg.g).toBeGreaterThan(idleBg.r + 60);
    // Recording: red dominant
    expect(recBg.r).toBeGreaterThan(recBg.g + 120);
    // Paused: slate (balanced muted gray-blue)
    expect(Math.abs(pausedBg.r - pausedBg.g)).toBeLessThan(35);
    expect(pausedBg.b).toBeGreaterThanOrEqual(pausedBg.r);
  });
});
