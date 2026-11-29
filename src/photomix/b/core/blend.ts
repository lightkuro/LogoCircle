/**
 * How one layer mixes with what is under it. The formulas are the ones browsers use for
 * canvas blending (W3C Compositing and Blending), so the saved picture matches the screen.
 * Colours here are 0 to 1 and not multiplied by alpha.
 */
import type { BlendMode } from './model';

export const BLEND_MODES: { id: BlendMode; name: string }[] = [
  { id: 'normal', name: 'Normal' },
  { id: 'multiply', name: 'Multiply' },
  { id: 'screen', name: 'Screen' },
  { id: 'overlay', name: 'Overlay' },
  { id: 'soft-light', name: 'Soft light' },
  { id: 'hard-light', name: 'Hard light' },
  { id: 'darken', name: 'Darken' },
  { id: 'lighten', name: 'Lighten' },
  { id: 'difference', name: 'Difference' },
  { id: 'color', name: 'Color' },
  { id: 'luminosity', name: 'Luminosity' },
];

/** The name canvas uses for a blend mode. */
export const canvasOp = (mode: BlendMode): GlobalCompositeOperation => (mode === 'normal' ? 'source-over' : mode);

const hardLight = (cb: number, cs: number): number => (cs <= 0.5 ? cb * 2 * cs : cb + (2 * cs - 1) - cb * (2 * cs - 1));

/** One channel: `cb` is what is underneath, `cs` the layer on top. */
export function blendChannel(mode: BlendMode, cb: number, cs: number): number {
  switch (mode) {
    case 'multiply':
      return cb * cs;
    case 'screen':
      return cb + cs - cb * cs;
    case 'overlay':
      return hardLight(cs, cb);
    case 'hard-light':
      return hardLight(cb, cs);
    case 'soft-light': {
      if (cs <= 0.5) return cb - (1 - 2 * cs) * cb * (1 - cb);
      const d = cb <= 0.25 ? ((16 * cb - 12) * cb + 4) * cb : Math.sqrt(cb);
      return cb + (2 * cs - 1) * (d - cb);
    }
    case 'darken':
      return Math.min(cb, cs);
    case 'lighten':
      return Math.max(cb, cs);
    case 'difference':
      return Math.abs(cb - cs);
    default:
      return cs;
  }
}

type Rgb = [number, number, number];
const lum = (r: number, g: number, b: number): number => 0.3 * r + 0.59 * g + 0.11 * b;

/** A colour with the brightness of `l`, pulled back into range without changing its hue. */
function setLum(r: number, g: number, b: number, l: number, out: Rgb): void {
  const d = l - lum(r, g, b);
  r += d;
  g += d;
  b += d;
  const lo = Math.min(r, g, b);
  const hi = Math.max(r, g, b);
  if (lo < 0) {
    const k = l / (l - lo);
    r = l + (r - l) * k;
    g = l + (g - l) * k;
    b = l + (b - l) * k;
  }
  if (hi > 1) {
    const k = (1 - l) / (hi - l);
    r = l + (r - l) * k;
    g = l + (g - l) * k;
    b = l + (b - l) * k;
  }
  out[0] = r;
  out[1] = g;
  out[2] = b;
}

/** All three channels at once (Color and Luminosity look at the whole colour). */
export function blendRgb(mode: BlendMode, br: number, bg: number, bb: number, sr: number, sg: number, sb: number, out: Rgb): void {
  if (mode === 'color') setLum(sr, sg, sb, lum(br, bg, bb), out);
  else if (mode === 'luminosity') setLum(br, bg, bb, lum(sr, sg, sb), out);
  else {
    out[0] = blendChannel(mode, br, sr);
    out[1] = blendChannel(mode, bg, sg);
    out[2] = blendChannel(mode, bb, sb);
  }
}

const tmp: Rgb = [0, 0, 0];

/**
 * Put one source pixel over one pixel of `dst` (RGBA bytes, not premultiplied).
 * `sr`, `sg`, `sb` are bytes; `sa` is the source's alpha from 0 to 1, opacity included.
 */
export function blendOver(dst: Uint8ClampedArray, i: number, sr: number, sg: number, sb: number, sa: number, mode: BlendMode): void {
  if (sa <= 0) return;
  const ab = dst[i + 3] / 255;
  if (ab <= 0) {
    dst[i] = sr;
    dst[i + 1] = sg;
    dst[i + 2] = sb;
    dst[i + 3] = sa * 255;
    return;
  }
  const ao = sa + ab - sa * ab;
  if (mode === 'normal') {
    const ks = sa / ao;
    const kb = (ab * (1 - sa)) / ao;
    dst[i] = sr * ks + dst[i] * kb;
    dst[i + 1] = sg * ks + dst[i + 1] * kb;
    dst[i + 2] = sb * ks + dst[i + 2] * kb;
    dst[i + 3] = ao * 255;
    return;
  }
  const br = dst[i] / 255;
  const bg = dst[i + 1] / 255;
  const bb = dst[i + 2] / 255;
  const r = sr / 255;
  const g = sg / 255;
  const b = sb / 255;
  blendRgb(mode, br, bg, bb, r, g, b, tmp);
  // Source alone where nothing is under it, the blend where both are, the backdrop where only it is.
  const k1 = (1 - ab) * sa;
  const k2 = ab * sa;
  const k3 = (1 - sa) * ab;
  const s = 255 / ao;
  dst[i] = (k1 * r + k2 * tmp[0] + k3 * br) * s;
  dst[i + 1] = (k1 * g + k2 * tmp[1] + k3 * bg) * s;
  dst[i + 2] = (k1 * b + k2 * tmp[2] + k3 * bb) * s;
  dst[i + 3] = ao * 255;
}
