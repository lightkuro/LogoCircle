/** Small one-channel image filters shared by the cut-out and the soft edge. */

function boxPass(src: Float32Array, dst: Float32Array, w: number, h: number, r: number, horizontal: boolean): void {
  const len = horizontal ? w : h;
  const lines = horizontal ? h : w;
  const step = horizontal ? 1 : w;
  const norm = 1 / (2 * r + 1);
  for (let line = 0; line < lines; line++) {
    const base = horizontal ? line * w : line;
    const first = src[base];
    const last = src[base + (len - 1) * step];
    let sum = first * (r + 1);
    for (let k = 1; k <= r; k++) sum += src[base + Math.min(len - 1, k) * step];
    for (let k = 0; k < len; k++) {
      dst[base + k * step] = sum * norm;
      const add = k + r + 1 < len ? src[base + (k + r + 1) * step] : last;
      const sub = k - r >= 0 ? src[base + (k - r) * step] : first;
      sum += add - sub;
    }
  }
}

/** The average of the (2r+1) square around each pixel. Edges repeat. Returns a new array. */
export function boxBlur(data: Float32Array, w: number, h: number, r: number): Float32Array {
  const tmp = new Float32Array(data.length);
  const out = new Float32Array(data.length);
  boxPass(data, tmp, w, h, r, true);
  boxPass(tmp, out, w, h, r, false);
  return out;
}

/** Blur (three box passes, close to a Gaussian). Returns a new array. */
export function blurFloat(data: Float32Array, w: number, h: number, radius: number): Float32Array {
  const r = Math.max(1, Math.round(radius / 2));
  let a = data;
  const b = new Float32Array(data.length);
  for (let pass = 0; pass < 3; pass++) {
    boxPass(a, b, w, h, r, true);
    if (pass === 0) a = new Float32Array(data.length);
    boxPass(b, a, w, h, r, false);
  }
  return a;
}

/** Brightness of RGBA pixels, 0 to 1. */
export function toGray(rgba: Uint8ClampedArray | Uint8Array): Float32Array {
  const n = rgba.length >> 2;
  const out = new Float32Array(n);
  for (let p = 0, i = 0; p < n; p++, i += 4) out[p] = (0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]) / 255;
  return out;
}

/**
 * Guided filter: smooths `p` but lets it keep the edges of `guide` (both 0 to 1). A rough
 * mask comes out hugging the outlines that are really in the photo.
 */
export function guidedFilter(guide: Float32Array, p: Float32Array, w: number, h: number, r: number, eps: number): Float32Array {
  const n = guide.length;
  const ii = new Float32Array(n);
  const ip = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    ii[i] = guide[i] * guide[i];
    ip[i] = guide[i] * p[i];
  }
  const meanI = boxBlur(guide, w, h, r);
  const meanP = boxBlur(p, w, h, r);
  const corrI = boxBlur(ii, w, h, r);
  const corrIp = boxBlur(ip, w, h, r);
  const a = ii;
  const b = ip;
  for (let i = 0; i < n; i++) {
    const varI = corrI[i] - meanI[i] * meanI[i];
    const cov = corrIp[i] - meanI[i] * meanP[i];
    a[i] = cov / (varI + eps);
    b[i] = meanP[i] - a[i] * meanI[i];
  }
  const meanA = boxBlur(a, w, h, r);
  const meanB = boxBlur(b, w, h, r);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = meanA[i] * guide[i] + meanB[i];
  return out;
}

/** A mask from the model (0 to 1, soft and a little blobby) made into a clean 0 to 255 one that follows the photo's edges. */
export function refineMask(conf: Float32Array, rgba: Uint8ClampedArray | Uint8Array, w: number, h: number): Uint8Array {
  const r = Math.max(2, Math.round(Math.max(w, h) / 160));
  const soft = guidedFilter(toGray(rgba), conf, w, h, r, 2e-3);
  const out = new Uint8Array(conf.length);
  for (let i = 0; i < out.length; i++) {
    // Where the model is sure, it stays sure; the filter only decides the in-between band.
    const c = conf[i];
    const v = c > 0.92 ? 1 : c < 0.08 ? 0 : soft[i];
    const t = Math.max(0, Math.min(1, (v - 0.3) / 0.4));
    out[i] = t * t * (3 - 2 * t) * 255 + 0.5;
  }
  return out;
}

/** Resize a one-channel image, smoothly. */
export function resizeAlpha(src: Uint8Array | Uint8ClampedArray, sw: number, sh: number, dw: number, dh: number): Uint8Array {
  const out = new Uint8Array(dw * dh);
  if (sw === dw && sh === dh) {
    out.set(src);
    return out;
  }
  const kx = sw / dw;
  const ky = sh / dh;
  for (let y = 0; y < dh; y++) {
    const fy = Math.max(0, Math.min(sh - 1, (y + 0.5) * ky - 0.5));
    const y0 = Math.floor(fy);
    const y1 = Math.min(sh - 1, y0 + 1);
    const ty = fy - y0;
    for (let x = 0; x < dw; x++) {
      const fx = Math.max(0, Math.min(sw - 1, (x + 0.5) * kx - 0.5));
      const x0 = Math.floor(fx);
      const x1 = Math.min(sw - 1, x0 + 1);
      const tx = fx - x0;
      const top = src[y0 * sw + x0] * (1 - tx) + src[y0 * sw + x1] * tx;
      const bottom = src[y1 * sw + x0] * (1 - tx) + src[y1 * sw + x1] * tx;
      out[y * dw + x] = top * (1 - ty) + bottom * ty + 0.5;
    }
  }
  return out;
}
