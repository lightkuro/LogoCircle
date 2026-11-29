import { NO_ADJUST, type Adjust } from './model';

/**
 * Looks and adjustments, done per pixel on the CPU. Everything per channel goes through lookup
 * tables, so a 2-megapixel photo takes a few tens of milliseconds.
 */

export interface Look {
  id: string;
  label: string;
  adjust?: Partial<Adjust>;
  /** Lifts the blacks, 0 to 1. */
  fade?: number;
  /** Darkens the corners, 0 to 1. */
  vignette?: number;
  /** Colour added to the shadows and to the highlights, each -1 to 1 per channel. */
  shadowTint?: [number, number, number];
  highlightTint?: [number, number, number];
}

export const LOOKS: Look[] = [
  { id: 'none', label: 'Original' },
  { id: 'vivid', label: 'Vivid', adjust: { contrast: 18, saturation: 38, shadows: 10 } },
  { id: 'warm', label: 'Golden', adjust: { warmth: 45, saturation: 12, exposure: 6 }, highlightTint: [0.05, 0.02, -0.03] },
  { id: 'cool', label: 'Cool', adjust: { warmth: -40, contrast: 8 }, shadowTint: [-0.02, 0, 0.05] },
  { id: 'film', label: 'Film', adjust: { contrast: -10, saturation: -12, warmth: 12 }, fade: 0.08, shadowTint: [0, 0.03, 0.05], highlightTint: [0.05, 0.03, 0] },
  { id: 'fade', label: 'Faded', adjust: { contrast: -22, saturation: -25, exposure: 6 }, fade: 0.16 },
  { id: 'drama', label: 'Drama', adjust: { contrast: 40, highlights: -35, shadows: 25, saturation: -10 }, vignette: 0.45 },
  { id: 'mono', label: 'Mono', adjust: { saturation: -100, contrast: 12 } },
  { id: 'noir', label: 'Noir', adjust: { saturation: -100, contrast: 50, exposure: -6 }, vignette: 0.55 },
  { id: 'pastel', label: 'Pastel', adjust: { saturation: -30, exposure: 14, contrast: -18, highlights: -10 }, fade: 0.06, highlightTint: [0.03, 0, 0.04] },
  { id: 'teal', label: 'Teal & orange', adjust: { contrast: 15, saturation: 15 }, shadowTint: [-0.05, 0.02, 0.06], highlightTint: [0.07, 0.02, -0.05] },
];

export const lookById = (id: string): Look => LOOKS.find((l) => l.id === id) ?? LOOKS[0];

export interface Tone {
  adjust: Adjust;
  fade: number;
  vignette: number;
  shadowTint: [number, number, number];
  highlightTint: [number, number, number];
}

/** The look at `amount` (0 to 100) plus the sliders. */
export function toneOf(lookId: string, amount: number, adjust: Adjust): Tone {
  const look = lookById(lookId);
  const k = Math.max(0, Math.min(1, amount / 100));
  const sum = { ...NO_ADJUST };
  for (const key of Object.keys(sum) as (keyof Adjust)[]) sum[key] = Math.max(-100, Math.min(100, adjust[key] + (look.adjust?.[key] ?? 0) * k));
  const tint = (t?: [number, number, number]): [number, number, number] => (t ? [t[0] * k, t[1] * k, t[2] * k] : [0, 0, 0]);
  return { adjust: sum, fade: (look.fade ?? 0) * k, vignette: (look.vignette ?? 0) * k, shadowTint: tint(look.shadowTint), highlightTint: tint(look.highlightTint) };
}

export function isNeutral(t: Tone): boolean {
  const a = t.adjust;
  return (
    a.exposure === 0 &&
    a.contrast === 0 &&
    a.highlights === 0 &&
    a.shadows === 0 &&
    a.saturation === 0 &&
    a.warmth === 0 &&
    t.fade === 0 &&
    t.vignette === 0 &&
    t.shadowTint.every((v) => v === 0) &&
    t.highlightTint.every((v) => v === 0)
  );
}

const smooth = (e0: number, e1: number, x: number): number => {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/** Per-channel curves: exposure, warmth and contrast, as 0-255 → 0-1 tables. */
function channelTables(a: Adjust): [Float32Array, Float32Array, Float32Array] {
  const gain = Math.pow(2, (a.exposure / 100) * 1.6);
  const warm = a.warmth / 100;
  const gains = [1 + warm * 0.16, 1 + warm * 0.03, 1 - warm * 0.16];
  const c = a.contrast / 100;
  const k = c >= 0 ? 1 + c * 1.1 : 1 + c * 0.75;
  return gains.map((g) => {
    const t = new Float32Array(256);
    for (let v = 0; v < 256; v++) {
      // exposure in (roughly) linear light, so it brightens like a camera would
      let x = Math.pow(v / 255, 2.2) * gain * g;
      x = Math.pow(Math.min(1, x), 1 / 2.2);
      // contrast around middle grey, eased at the ends so it does not clip hard
      x = 0.5 + (x - 0.5) * k;
      t[v] = Math.max(0, Math.min(1, x));
    }
    return t;
  }) as [Float32Array, Float32Array, Float32Array];
}

/** How much to lift or lower each brightness (0-255), for highlights and shadows. */
function toneTable(a: Adjust): Float32Array {
  const t = new Float32Array(256);
  const h = a.highlights / 100;
  const s = a.shadows / 100;
  for (let v = 0; v < 256; v++) {
    const L = v / 255;
    t[v] = h * 0.32 * smooth(0.45, 1, L) * (h < 0 ? L : 1 - L * 0.5) + s * 0.32 * (1 - smooth(0, 0.55, L)) * (s > 0 ? 1 - L : 1);
  }
  return t;
}

/**
 * Apply `tone` to RGBA pixels `src` (w × h) into `dst` (may be the same array). Alpha is kept.
 * With `where` (one byte per pixel, at `where.w` × `where.h`, stretched over the image), the
 * change shows only where it is painted.
 */
export function applyTone(src: Uint8ClampedArray, dst: Uint8ClampedArray, w: number, h: number, tone: Tone, where?: { data: Uint8Array; w: number; h: number } | null): void {
  const [tr, tg, tb] = channelTables(tone.adjust);
  const lift = toneTable(tone.adjust);
  const sat = 1 + (tone.adjust.saturation / 100) * (tone.adjust.saturation > 0 ? 0.9 : 1);
  const fade = tone.fade;
  const [sr, sg, sb] = tone.shadowTint;
  const [hr, hg, hb] = tone.highlightTint;
  const vig = tone.vignette;
  const cx = w / 2;
  const cy = h / 2;
  const rmax = Math.hypot(cx, cy) || 1;
  for (let y = 0; y < h; y++) {
    const my = where ? Math.min(where.h - 1, Math.floor((y * where.h) / h)) * where.w : 0;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const r0 = src[i];
      const g0 = src[i + 1];
      const b0 = src[i + 2];
      let k = 1;
      if (where) {
        k = where.data[my + Math.min(where.w - 1, Math.floor((x * where.w) / w))] / 255;
        if (k === 0) {
          dst[i] = r0;
          dst[i + 1] = g0;
          dst[i + 2] = b0;
          dst[i + 3] = src[i + 3];
          continue;
        }
      }
      let r = tr[r0];
      let g = tg[g0];
      let b = tb[b0];
      let L = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const d = lift[(L * 255) | 0];
      r += d;
      g += d;
      b += d;
      L += d;
      r = L + (r - L) * sat;
      g = L + (g - L) * sat;
      b = L + (b - L) * sat;
      if (fade) {
        r = fade + r * (1 - fade);
        g = fade + g * (1 - fade);
        b = fade + b * (1 - fade);
      }
      const lo = 1 - L;
      r += sr * lo + hr * L;
      g += sg * lo + hg * L;
      b += sb * lo + hb * L;
      if (vig) {
        const v = 1 - vig * smooth(0.45, 1.05, Math.hypot(x - cx, y - cy) / rmax);
        r *= v;
        g *= v;
        b *= v;
      }
      r *= 255;
      g *= 255;
      b *= 255;
      if (k < 1) {
        r = r0 + (r - r0) * k;
        g = g0 + (g - g0) * k;
        b = b0 + (b - b0) * k;
      }
      dst[i] = r;
      dst[i + 1] = g;
      dst[i + 2] = b;
      dst[i + 3] = src[i + 3];
    }
  }
}
