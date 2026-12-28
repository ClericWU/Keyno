export interface TrayIconPalette {
  start: [number, number, number]; // RGB top-left
  end: [number, number, number]; // RGB bottom-right
}

export const TRAY_PALETTES = {
  // Matches build/icon.ico (#0f766e -> #10b981)
  idle: {
    start: [15, 118, 110],
    end: [16, 185, 129],
  },
  // Recording (#dc2626 -> #ef4444)
  recording: {
    start: [220, 38, 38],
    end: [239, 68, 68],
  },
  // Paused (#64748b -> #94a3b8)
  paused: {
    start: [100, 116, 139],
    end: [148, 163, 184],
  },
} as const satisfies Record<string, TrayIconPalette>;

function roundedBoxSdf(px: number, py: number, bx: number, by: number, r: number): number {
  const qx = Math.abs(px) - bx + r;
  const qy = Math.abs(py) - by + r;
  const out = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
  const inn = Math.min(Math.max(qx, qy), 0);
  return out + inn - r;
}

/**
 * Renders the Keyno rounded-square + 3 white voice-wave bars emblem into a BGRA buffer
 * suitable for Electron's nativeImage.createFromBitmap().
 */
export function renderKeynoEmblemBgra(size: number, palette: TrayIconPalette): Buffer {
  const buf = Buffer.alloc(size * size * 4);
  const half = (size - 1) / 2;
  const cornerR = size * 0.22;
  const boxHalf = size * 0.45;

  // Slightly bolder bars at small tray resolutions so the 3 voice waves stay crisp at 16px DIP
  const bars = [
    { x: -0.18, halfH: 0.145, halfW: 0.056 },
    { x: 0.0, halfH: 0.25, halfW: 0.06 },
    { x: 0.18, halfH: 0.145, halfW: 0.056 },
  ];

  const [r0, g0, b0] = palette.start;
  const [r1, g1, b1] = palette.end;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = x - half;
      const py = y - half;
      const nx = px / size;
      const ny = py / size;
      const idx = (y * size + x) * 4;

      const dBox = roundedBoxSdf(px, py, boxHalf, boxHalf, cornerR);
      if (dBox > 1.0) {
        buf[idx] = 0;
        buf[idx + 1] = 0;
        buf[idx + 2] = 0;
        buf[idx + 3] = 0;
        continue;
      }

      const edgeAlpha = Math.max(0, Math.min(1, 0.5 - dBox));
      const t = Math.max(0, Math.min(1, (nx + ny + 0.9) / 1.8));
      let r = Math.round(r0 * (1 - t) + r1 * t);
      let g = Math.round(g0 * (1 - t) + g1 * t);
      let b = Math.round(b0 * (1 - t) + b1 * t);

      // Subtle inner highlight border matching scripts/generate-icon.mjs
      if (dBox > -size * 0.035) {
        r = Math.min(255, r + 24);
        g = Math.min(255, g + 24);
        b = Math.min(255, b + 20);
      }

      let barCoverage = 0;
      for (const bar of bars) {
        const dBar = roundedBoxSdf(
          (nx - bar.x) * size,
          ny * size,
          bar.halfW * size,
          bar.halfH * size,
          bar.halfW * size,
        );
        const cov = Math.max(0, Math.min(1, 0.5 - dBar));
        if (cov > barCoverage) barCoverage = cov;
      }

      if (barCoverage > 0) {
        r = Math.round(r * (1 - barCoverage) + 255 * barCoverage);
        g = Math.round(g * (1 - barCoverage) + 255 * barCoverage);
        b = Math.round(b * (1 - barCoverage) + 255 * barCoverage);
      }

      // Electron nativeImage.createFromBitmap uses BGRA byte order
      buf[idx] = b;
      buf[idx + 1] = g;
      buf[idx + 2] = r;
      buf[idx + 3] = Math.round(edgeAlpha * 255);
    }
  }

  return buf;
}
