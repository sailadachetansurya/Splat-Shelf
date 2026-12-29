// Perceptual / saturation-weighted palette extraction for cover images & layout math.

export interface HSL {
  h: number; // 0..360
  s: number; // 0..1
  l: number; // 0..1
}

export function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const n = parseInt(full, 16);
  if (Number.isNaN(n)) return [120, 140, 170];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return (
    '#' +
    [clamp(r), clamp(g), clamp(b)]
      .map((v) => v.toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  );
}

export function rgbToHsl(r: number, g: number, b: number): HSL {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case rn:
        h = (gn - bn) / d + (gn < bn ? 6 : 0);
        break;
      case gn:
        h = (bn - rn) / d + 2;
        break;
      case bn:
        h = (rn - gn) / d + 4;
        break;
    }
    h *= 60;
  }
  return { h, s, l };
}

export function hexToHsl(hex: string): HSL {
  const [r, g, b] = hexToRgb(hex);
  return rgbToHsl(r, g, b);
}

export function extractPaletteFromImage(img: HTMLImageElement, count = 4): string[] {
  const w = 48;
  const h = 72;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return [];
  ctx.drawImage(img, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);

  // Quantize into 24 hue buckets + luminance/saturation weighting so vivid jacket hues win
  const buckets = new Map<number, { r: number; g: number; b: number; w: number; h: number }>();

  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a < 180) continue;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const hsl = rgbToHsl(r, g, b);
    // Down-weight pure white margins and deep black letterbox borders
    const lumFactor = hsl.l < 0.08 || hsl.l > 0.93 ? 0.08 : 1 - Math.abs(hsl.l - 0.5) * 0.7;
    const satFactor = 0.25 + hsl.s * 2.2;
    const weight = satFactor * lumFactor;
    if (weight < 0.08) continue;

    const hueBin = hsl.s < 0.14 ? 24 + Math.floor(hsl.l * 3) : Math.floor(hsl.h / 15) % 24;
    const prev = buckets.get(hueBin);
    if (prev) {
      prev.r += r * weight;
      prev.g += g * weight;
      prev.b += b * weight;
      prev.w += weight;
    } else {
      buckets.set(hueBin, { r: r * weight, g: g * weight, b: b * weight, w: weight, h: hsl.h });
    }
  }

  const sorted = Array.from(buckets.values())
    .sort((a, b) => b.w - a.w)
    .map((b) => ({
      hex: rgbToHex(b.r / b.w, b.g / b.w, b.b / b.w),
      hsl: rgbToHsl(b.r / b.w, b.g / b.w, b.b / b.w),
    }));

  // Pick visually distinct colors first
  const chosen: Array<{ hex: string; hsl: HSL }> = [];
  for (const c of sorted) {
    if (chosen.length >= count) break;
    const tooClose = chosen.some((p) => {
      const dh = Math.min(Math.abs(p.hsl.h - c.hsl.h), 360 - Math.abs(p.hsl.h - c.hsl.h));
      const dl = Math.abs(p.hsl.l - c.hsl.l);
      return dh < 24 && dl < 0.18;
    });
    if (!tooClose) chosen.push(c);
  }
  for (const c of sorted) {
    if (chosen.length >= count) break;
    if (!chosen.some((p) => p.hex === c.hex)) chosen.push(c);
  }

  return chosen.map((c) => c.hex);
}
