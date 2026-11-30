/**
 * Looks and adjustments: the arithmetic that turns a layer's picture into what is shown.
 *
 * Everything tonal is baked into three 256-entry tables per stage, so a photo costs a few
 * table reads per pixel. The same code runs on a small preview while a slider moves and on
 * the full picture in the worker afterwards.
 */
import { blurFloat } from './filters';
import { ADJUST_KEYS, NO_ADJUST, type Adjust, type LookRef } from './model';

export interface Look {
  id: string;
  name: string;
  adjust?: Partial<Adjust>;
  /** 0 to 1: how far towards black and white. */
  mono?: number;
  /** 0 to 1: lifts the blacks and dulls the whites, like an old print. */
  fade?: number;
  /** Colour pushed into the dark and the bright parts, each channel -1 to 1. */
  shadows?: [number, number, number];
  highlights?: [number, number, number];
}

export const LOOKS: Look[] = [
  { id: 'vivid', name: 'Vivid', adjust: { contrast: 16, saturation: 36, exposure: 3 } },
  { id: 'warm', name: 'Warm', adjust: { warmth: 34, saturation: 8 }, highlights: [0.05, 0.02, -0.03] },
  { id: 'cool', name: 'Cool', adjust: { warmth: -34, contrast: 6 }, shadows: [-0.03, 0, 0.05] },
  { id: 'soft', name: 'Soft', adjust: { contrast: -18, exposure: 8, shadows: 24, saturation: -6 } },
  { id: 'faded', name: 'Faded', adjust: { contrast: -10, saturation: -20 }, fade: 0.22 },
  { id: 'drama', name: 'Drama', adjust: { contrast: 42, shadows: -22, highlights: -24, saturation: -8 } },
  { id: 'sunset', name: 'Sunset', adjust: { warmth: 22, saturation: 16, contrast: 6 }, shadows: [0.06, -0.02, 0.09], highlights: [0.09, 0.03, -0.07] },
  { id: 'mint', name: 'Mint', adjust: { saturation: -10 }, fade: 0.08, shadows: [-0.05, 0.05, 0.04], highlights: [0.03, 0.04, -0.03] },
  // Three from the first version A, which this set did not have.
  { id: 'film', name: 'Film', adjust: { contrast: -10, saturation: -12, warmth: 12 }, fade: 0.08, shadows: [0, 0.03, 0.05], highlights: [0.05, 0.03, 0] },
  { id: 'pastel', name: 'Pastel', adjust: { saturation: -30, exposure: 14, contrast: -18, highlights: -10 }, fade: 0.06, highlights: [0.03, 0, 0.04] },
  { id: 'teal', name: 'Teal & orange', adjust: { contrast: 15, saturation: 15 }, shadows: [-0.05, 0.02, 0.06], highlights: [0.07, 0.02, -0.05] },
  { id: 'mono', name: 'Mono', adjust: { contrast: 10 }, mono: 1 },
  { id: 'noir', name: 'Noir', adjust: { contrast: 46, exposure: -6, shadows: -12 }, mono: 1 },
  { id: 'sepia', name: 'Sepia', adjust: { contrast: 4 }, mono: 1, fade: 0.06, shadows: [0.07, 0.02, -0.05], highlights: [0.07, 0.03, -0.08] },
];

export function findLook(id: string | null | undefined): Look | undefined {
  return id ? LOOKS.find((l) => l.id === id) : undefined;
}

type Tables = [Uint8ClampedArray, Uint8ClampedArray, Uint8ClampedArray];

/** A layer's whole tonal treatment: tables, then saturation, then the look's tables. */
export interface Pipeline {
  a: Tables | null;
  sat: number;
  b: Tables | null;
}

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/** One channel's tone curve for a set of sliders; `gain` carries the warmth for that channel. */
export function toneCurve(v: number, a: Adjust, gain: number): number {
  // Exposure: up to a stop and a half either way.
  v = v * Math.pow(2, (a.exposure / 100) * 1.5) * gain;
  v = clamp01(v);
  // Contrast pivots on middle grey.
  if (a.contrast) v = clamp01(0.5 + (v - 0.5) * Math.pow(2, (a.contrast / 100) * 1.2));
  // Highlights and shadows each move one end of the range and leave black and white where they are.
  if (a.highlights) v += (a.highlights / 100) * 0.8 * v * v * (1 - v);
  if (a.shadows) v += (a.shadows / 100) * 0.8 * (1 - v) * (1 - v) * v;
  return clamp01(v);
}

/** Red, green and blue gains for a warmth setting, balanced to keep the brightness. */
export function warmthGains(warmth: number): [number, number, number] {
  const t = warmth / 100;
  const r = 1 + 0.22 * t;
  const g = 1 + 0.02 * t;
  const b = 1 - 0.22 * t;
  const k = 1 / (0.2126 * r + 0.7152 * g + 0.0722 * b);
  return [r * k, g * k, b * k];
}

function adjustTables(a: Adjust): Tables {
  const gains = warmthGains(a.warmth);
  return [0, 1, 2].map((c) => {
    const t = new Uint8ClampedArray(256);
    for (let i = 0; i < 256; i++) t[i] = toneCurve(i / 255, a, gains[c]) * 255;
    return t;
  }) as Tables;
}

function lookTables(look: Look, amount: number): Tables {
  const a: Adjust = { ...NO_ADJUST, ...look.adjust, saturation: 0 };
  const gains = warmthGains(a.warmth);
  const fade = look.fade ?? 0;
  return [0, 1, 2].map((c) => {
    const t = new Uint8ClampedArray(256);
    const sh = look.shadows?.[c] ?? 0;
    const hi = look.highlights?.[c] ?? 0;
    for (let i = 0; i < 256; i++) {
      const x = i / 255;
      let v = toneCurve(x, a, gains[c]);
      if (fade) v = v * (1 - fade) + fade * 0.35;
      v += sh * (1 - v) * (1 - v) + hi * v * v;
      t[i] = (x + (clamp01(v) - x) * amount) * 255;
    }
    return t;
  }) as Tables;
}

const isIdentity = (t: Tables): boolean => t.every((c) => c.every((v, i) => v === i));

/** Null when there is nothing to do. */
export function buildPipeline(adjust: Adjust, lookRef: LookRef | null): Pipeline | null {
  const plain = ADJUST_KEYS.every((k) => !adjust[k]);
  const look = lookRef && lookRef.amount > 0 ? LOOKS.find((l) => l.id === lookRef.id) : undefined;
  if (plain && !look) return null;
  let sat = 1 + adjust.saturation / 100;
  let a: Tables | null = plain ? null : adjustTables(adjust);
  let b: Tables | null = null;
  if (look && lookRef) {
    const amount = Math.min(1, lookRef.amount);
    const own = (1 + (look.adjust?.saturation ?? 0) / 100) * (1 - (look.mono ?? 0));
    sat *= 1 + (own - 1) * amount;
    b = lookTables(look, amount);
  }
  if (a && isIdentity(a)) a = null;
  if (b && isIdentity(b)) b = null;
  sat = Math.max(0, sat);
  if (Math.abs(sat - 1) < 1e-6) {
    sat = 1;
    // No saturation step between them: fold the two stages into one.
    if (a && b) {
      const first = a;
      const second = b;
      a = [0, 1, 2].map((c) => first[c].map((v) => second[c][v])) as Tables;
      b = null;
    }
  }
  if (!a && !b && sat === 1) return null;
  return { a, sat, b };
}

/**
 * Turn a picture into a layer's pixels.
 *
 * `src` and `out` are RGBA and may be the same array. `fxMask` (one byte per pixel) says how
 * much of the treatment each pixel gets; `cut` (one byte per pixel) scales its alpha.
 */
export function renderPixels(src: Uint8ClampedArray, out: Uint8ClampedArray, pipe: Pipeline | null, fxMask: Uint8Array | Uint8ClampedArray | null, cut: Uint8Array | Uint8ClampedArray | null): void {
  const n = src.length >> 2;
  if (!pipe) {
    if (out !== src) out.set(src);
    if (cut) for (let p = 0, i = 3; p < n; p++, i += 4) out[i] = (src[i] * cut[p]) / 255;
    return;
  }
  const { a, sat, b } = pipe;
  const a0 = a?.[0];
  const a1 = a?.[1];
  const a2 = a?.[2];
  const b0 = b?.[0];
  const b1 = b?.[1];
  const b2 = b?.[2];
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    const sr = src[i];
    const sg = src[i + 1];
    const sb = src[i + 2];
    const alpha = cut ? (src[i + 3] * cut[p]) / 255 : src[i + 3];
    const m = fxMask ? fxMask[p] : 255;
    if (m === 0 || alpha < 0.5) {
      out[i] = sr;
      out[i + 1] = sg;
      out[i + 2] = sb;
      out[i + 3] = alpha;
      continue;
    }
    let r: number = sr;
    let g: number = sg;
    let bl: number = sb;
    if (a0) {
      r = a0[r];
      g = a1![g];
      bl = a2![bl];
    }
    if (sat !== 1) {
      const l = 0.2126 * r + 0.7152 * g + 0.0722 * bl;
      r = l + (r - l) * sat;
      g = l + (g - l) * sat;
      bl = l + (bl - l) * sat;
      r = r < 0 ? 0 : r > 255 ? 255 : (r + 0.5) | 0;
      g = g < 0 ? 0 : g > 255 ? 255 : (g + 0.5) | 0;
      bl = bl < 0 ? 0 : bl > 255 ? 255 : (bl + 0.5) | 0;
    }
    if (b0) {
      r = b0[r];
      g = b1![g];
      bl = b2![bl];
    }
    if (m < 255) {
      const k = m / 255;
      r = sr + (r - sr) * k;
      g = sg + (g - sg) * k;
      bl = sb + (bl - sb) * k;
    }
    out[i] = r;
    out[i + 1] = g;
    out[i + 2] = bl;
    out[i + 3] = alpha;
  }
}

// --- Soft edges --------------------------------------------------------------------------

/**
 * Soften the edge of a cut-out mask by `radius` pixels. The fade runs inwards from the edge,
 * so softening never lets back in what was cut away.
 */
export function feather(mask: Uint8Array | Uint8ClampedArray, w: number, h: number, radius: number): Uint8Array {
  const out = new Uint8Array(mask.length);
  if (radius < 0.5) {
    out.set(mask);
    return out;
  }
  const f = new Float32Array(mask.length);
  for (let i = 0; i < f.length; i++) f[i] = mask[i];
  const blurred = blurFloat(f, w, h, radius);
  for (let i = 0; i < out.length; i++) {
    const v = (blurred[i] - 127.5) * 2;
    // Never more than the mask itself had.
    out[i] = Math.min(mask[i], v < 0 ? 0 : v > 255 ? 255 : v);
  }
  return out;
}

// --- Auto -----------------------------------------------------------------------------------

/** Sliders that give a flat or dark photo a fuller range. Reads RGBA pixels (a small copy is plenty). */
export function autoAdjust(px: Uint8ClampedArray): Adjust {
  const hist = new Uint32Array(256);
  let count = 0;
  let sum = 0;
  let satSum = 0;
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] < 128) continue;
    const l = (0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2] + 0.5) | 0;
    hist[l]++;
    sum += l;
    satSum += Math.max(px[i], px[i + 1], px[i + 2]) - Math.min(px[i], px[i + 1], px[i + 2]);
    count++;
  }
  if (count === 0) return { ...NO_ADJUST };
  const at = (q: number): number => {
    let acc = 0;
    for (let v = 0; v < 256; v++) {
      acc += hist[v];
      if (acc >= count * q) return v / 255;
    }
    return 1;
  };
  const lo = at(0.01);
  const hi = Math.max(0.05, at(0.99));
  const mean = sum / count / 255;
  const round = (v: number): number => Math.round(Math.max(-60, Math.min(60, v)));
  // Bring the brightest parts near white, without blowing out a photo that is already bright.
  const gain = Math.min(2.2, Math.max(1, 0.96 / hi));
  const exposure = (Math.log2(gain) / 1.5) * 100;
  const spread = hi - lo;
  const contrast = spread < 0.75 ? (0.75 - spread) * 60 : 0;
  const shadows = mean * gain < 0.4 ? (0.4 - mean * gain) * 120 : 0;
  const colour = satSum / count / 255;
  const saturation = colour > 0.02 && colour < 0.22 ? (0.22 - colour) * 120 : 0;
  return { exposure: round(exposure), contrast: round(contrast), highlights: 0, shadows: round(shadows), saturation: round(saturation), warmth: 0, clarity: 0 };
}
