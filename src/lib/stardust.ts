// Samples any cover image or canvas into a compact pixel-accurate stardust pointcloud
// that orbits its central node and spirals into the exact cover artwork on focus.

export const STARDUST_COLS = 14;
export const STARDUST_ROWS = 20;
export const STARDUST_COUNT = STARDUST_COLS * STARDUST_ROWS; // 280 particles per book/stack

export interface StardustSample {
  // Normalized RGB (0..1) per particle, length = STARDUST_COUNT * 3
  colors: Float32Array;
  // Alpha mask (0 for transparent margins like fanned stacks, 1 for solid pixels)
  weights: Float32Array;
}

export function sampleCoverToStardust(
  source: HTMLImageElement | HTMLCanvasElement,
  fallbackHexPalette: string[]
): StardustSample {
  const c = document.createElement('canvas');
  c.width = STARDUST_COLS;
  c.height = STARDUST_ROWS;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  const colors = new Float32Array(STARDUST_COUNT * 3);
  const weights = new Float32Array(STARDUST_COUNT);

  if (!ctx) {
    fillFallback(colors, weights, fallbackHexPalette);
    return { colors, weights };
  }

  try {
    ctx.clearRect(0, 0, STARDUST_COLS, STARDUST_ROWS);
    ctx.drawImage(source, 0, 0, STARDUST_COLS, STARDUST_ROWS);
    const { data } = ctx.getImageData(0, 0, STARDUST_COLS, STARDUST_ROWS);

    for (let i = 0; i < STARDUST_COUNT; i++) {
      const r = data[i * 4] / 255;
      const g = data[i * 4 + 1] / 255;
      const b = data[i * 4 + 2] / 255;
      const a = data[i * 4 + 3] / 255;

      // Gently lift very dark shadows so stardust still shimmers brightly in space
      const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const lift = luma < 0.14 ? 0.14 - luma : 0;

      // Convert sRGB to approx linear for Three.js HalfFloat HDR pipeline
      const lr = Math.pow(Math.min(1, r + lift * 0.9), 2.1);
      const lg = Math.pow(Math.min(1, g + lift * 0.95), 2.1);
      const lb = Math.pow(Math.min(1, b + lift * 1.15), 2.1);

      colors[i * 3] = lr;
      colors[i * 3 + 1] = lg;
      colors[i * 3 + 2] = lb;
      weights[i] = a > 0.12 ? 1.0 : 0.0;
    }
  } catch {
    fillFallback(colors, weights, fallbackHexPalette);
  }

  return { colors, weights };
}

function fillFallback(colors: Float32Array, weights: Float32Array, palette: string[]) {
  const safe = palette.length > 0 ? palette : ['#E0AE60', '#4A7BB8', '#C85E42', '#1C2438'];
  for (let i = 0; i < STARDUST_COUNT; i++) {
    const hex = safe[i % safe.length].replace('#', '');
    const n = parseInt(hex, 16) || 0xd4a359;
    colors[i * 3] = Math.pow(((n >> 16) & 255) / 255, 2.1);
    colors[i * 3 + 1] = Math.pow(((n >> 8) & 255) / 255, 2.1);
    colors[i * 3 + 2] = Math.pow((n & 255) / 255, 2.1);
    weights[i] = 1.0;
  }
}
