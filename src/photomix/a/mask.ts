/**
 * Masks: one byte per pixel, 0 hidden to 255 shown. Used for cut-outs, for where adjustments
 * apply, and for what Fill removes.
 */
export interface Mask {
  w: number;
  h: number;
  data: Uint8Array;
}

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export const filled = (w: number, h: number, v: number): Mask => ({ w, h, data: new Uint8Array(w * h).fill(v) });

export const copyMask = (m: Mask): Mask => ({ w: m.w, h: m.h, data: m.data.slice() });

export function invertMask(m: Mask): Mask {
  const out = new Uint8Array(m.data.length);
  for (let i = 0; i < out.length; i++) out[i] = 255 - m.data[i];
  return { w: m.w, h: m.h, data: out };
}

/**
 * Press a round brush into `m` at (x, y), radius `r` pixels. `hardness` 0 to 1 is how much of the
 * radius is solid before it fades. Adding raises towards 255, removing lowers towards 0.
 * Returns the touched area.
 */
export function stamp(m: Mask, x: number, y: number, r: number, hardness: number, add: boolean, strength = 1): Box {
  const x0 = Math.max(0, Math.floor(x - r));
  const y0 = Math.max(0, Math.floor(y - r));
  const x1 = Math.min(m.w - 1, Math.ceil(x + r));
  const y1 = Math.min(m.h - 1, Math.ceil(y + r));
  const solid = Math.min(0.999, Math.max(0, hardness));
  for (let py = y0; py <= y1; py++) {
    for (let px = x0; px <= x1; px++) {
      const t = Math.hypot(px + 0.5 - x, py + 0.5 - y) / r;
      if (t >= 1) continue;
      const a = (t <= solid ? 1 : 1 - (t - solid) / (1 - solid)) * strength;
      const i = py * m.w + px;
      const v = m.data[i];
      m.data[i] = add ? Math.max(v, Math.round(v + (255 - v) * a)) : Math.min(v, Math.round(v * (1 - a)));
    }
  }
  return { x0, y0, x1, y1 };
}

/** Brush from one point to the next, pressing every quarter radius. */
export function strokeTo(m: Mask, from: { x: number; y: number }, to: { x: number; y: number }, r: number, hardness: number, add: boolean): Box {
  const dist = Math.hypot(to.x - from.x, to.y - from.y);
  const steps = Math.max(1, Math.ceil(dist / Math.max(0.5, r * 0.25)));
  let box: Box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (let s = 1; s <= steps; s++) {
    const t = s / steps;
    box = union(box, stamp(m, from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t, r, hardness, add));
  }
  return box;
}

export const union = (a: Box, b: Box): Box => ({ x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) });

/** Add (`keep` true) or take away a selection given as 0-1 confidence per pixel, same size. */
export function combine(base: Mask, conf: Float32Array, keep: boolean): Mask {
  const out = new Uint8Array(base.data.length);
  for (let i = 0; i < out.length; i++) {
    const c = Math.round(Math.max(0, Math.min(1, conf[i])) * 255);
    out[i] = keep ? Math.max(base.data[i], c) : Math.min(base.data[i], 255 - c);
  }
  return { w: base.w, h: base.h, data: out };
}

/** Running box sums along rows then columns, `passes` times: close to a Gaussian blur. */
export function blurFloat(src: Float32Array, w: number, h: number, r: number, passes = 2): Float32Array {
  const a = Float32Array.from(src);
  if (r < 1) return a;
  const b = new Float32Array(a.length);
  const rad = Math.round(r);
  for (let p = 0; p < passes; p++) {
    boxRows(a, b, w, h, rad);
    boxCols(b, a, w, h, rad);
  }
  return a;
}

function boxRows(src: Float32Array, dst: Float32Array, w: number, h: number, r: number): void {
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    let n = 0;
    for (let x = 0; x <= Math.min(r, w - 1); x++) {
      sum += src[row + x];
      n++;
    }
    for (let x = 0; x < w; x++) {
      dst[row + x] = sum / n;
      const add = x + r + 1;
      const sub = x - r;
      if (add < w) {
        sum += src[row + add];
        n++;
      }
      if (sub >= 0) {
        sum -= src[row + sub];
        n--;
      }
    }
  }
}

function boxCols(src: Float32Array, dst: Float32Array, w: number, h: number, r: number): void {
  for (let x = 0; x < w; x++) {
    let sum = 0;
    let n = 0;
    for (let y = 0; y <= Math.min(r, h - 1); y++) {
      sum += src[y * w + x];
      n++;
    }
    for (let y = 0; y < h; y++) {
      dst[y * w + x] = sum / n;
      const add = y + r + 1;
      const sub = y - r;
      if (add < h) {
        sum += src[add * w + x];
        n++;
      }
      if (sub >= 0) {
        sum -= src[sub * w + x];
        n--;
      }
    }
  }
}

/** Soften a mask's edge by about `r` pixels. */
export function featherMask(m: Mask, r: number): Mask {
  if (r < 1) return m;
  const f = new Float32Array(m.data.length);
  for (let i = 0; i < f.length; i++) f[i] = m.data[i];
  const b = blurFloat(f, m.w, m.h, r / 2, 2);
  const out = new Uint8Array(b.length);
  for (let i = 0; i < out.length; i++) out[i] = Math.round(b[i]);
  return { w: m.w, h: m.h, data: out };
}

/** Bilinear resize of a 0-1 float image. */
export function resizeFloat(src: Float32Array, sw: number, sh: number, w: number, h: number): Float32Array {
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const fy = Math.max(0, Math.min(sh - 1, ((y + 0.5) * sh) / h - 0.5));
    const y0 = Math.floor(fy);
    const y1 = Math.min(sh - 1, y0 + 1);
    const ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.max(0, Math.min(sw - 1, ((x + 0.5) * sw) / w - 0.5));
      const x0 = Math.floor(fx);
      const x1 = Math.min(sw - 1, x0 + 1);
      const tx = fx - x0;
      const top = src[y0 * sw + x0] * (1 - tx) + src[y0 * sw + x1] * tx;
      const bot = src[y1 * sw + x0] * (1 - tx) + src[y1 * sw + x1] * tx;
      out[y * w + x] = top * (1 - ty) + bot * ty;
    }
  }
  return out;
}

/**
 * Guided filter (He et al.): smooths `p` while following the edges of `guide` (both 0-1, w × h).
 * Used to snap an upscaled cut-out to the photo's real edges: hair, leaves, fur.
 */
export function guidedFilter(guide: Float32Array, p: Float32Array, w: number, h: number, r: number, eps: number): Float32Array {
  const n = w * h;
  const box = (a: Float32Array): Float32Array => blurFloat(a, w, h, r, 1);
  const Ip = new Float32Array(n);
  const II = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    Ip[i] = guide[i] * p[i];
    II[i] = guide[i] * guide[i];
  }
  const mI = box(guide);
  const mp = box(p);
  const mIp = box(Ip);
  const mII = box(II);
  const a = new Float32Array(n);
  const b = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const cov = mIp[i] - mI[i] * mp[i];
    const v = mII[i] - mI[i] * mI[i];
    a[i] = cov / (v + eps);
    b[i] = mp[i] - a[i] * mI[i];
  }
  const ma = box(a);
  const mb = box(b);
  const q = new Float32Array(n);
  for (let i = 0; i < n; i++) q[i] = Math.max(0, Math.min(1, ma[i] * guide[i] + mb[i]));
  return q;
}

/** Brightness 0-1 of RGBA pixels. */
export function grayOf(rgba: Uint8ClampedArray, w: number, h: number): Float32Array {
  const g = new Float32Array(w * h);
  for (let i = 0; i < g.length; i++) g[i] = (0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2]) / 255;
  return g;
}

/** The smallest box holding every value above `min`, or null when there is none. */
export function boundsAbove(m: Mask, min = 0): Box | null {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < m.h; y++) {
    const row = y * m.w;
    for (let x = 0; x < m.w; x++) {
      if (m.data[row + x] > min) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        y1 = y;
      }
    }
  }
  return x1 < 0 ? null : { x0, y0, x1, y1 };
}

/** Is every pixel at full strength? (An untouched cut-out.) */
export function isFull(m: Mask): boolean {
  for (let i = 0; i < m.data.length; i++) if (m.data[i] !== 255) return false;
  return true;
}
