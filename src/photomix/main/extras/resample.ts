/**
 * Resizing for the models: smooth in both directions. Going down, every source pixel under a
 * target pixel counts (no shimmer from skipped pixels); going up it is plain bilinear; at the
 * same size it is an exact copy.
 */

interface Taps {
  /** First source index of each target pixel's run of weights. */
  first: Int32Array;
  /** Number of weights per target pixel. */
  count: number;
  weights: Float32Array;
}

function taps(src: number, dst: number): Taps {
  const scale = src / dst;
  const support = Math.max(1, scale);
  const count = Math.min(src, Math.ceil(support * 2) + 1);
  const first = new Int32Array(dst);
  const weights = new Float32Array(dst * count);
  for (let i = 0; i < dst; i++) {
    const centre = (i + 0.5) * scale - 0.5;
    let lo = Math.ceil(centre - support);
    lo = Math.max(0, Math.min(src - count, lo));
    first[i] = lo;
    let sum = 0;
    for (let k = 0; k < count; k++) {
      const w = Math.max(0, 1 - Math.abs(lo + k - centre) / support);
      weights[i * count + k] = w;
      sum += w;
    }
    // At an edge the nearest pixel takes whatever weight fell outside the picture.
    if (sum === 0) weights[i * count + Math.max(0, Math.min(count - 1, Math.round(centre) - lo))] = sum = 1;
    for (let k = 0; k < count; k++) weights[i * count + k] /= sum;
  }
  return { first, count, weights };
}

/** Resize one channel held as floats. `src` is `sw × sh`; the result is `dw × dh`. */
export function resizePlane(src: Float32Array, sw: number, sh: number, dw: number, dh: number): Float32Array {
  if (sw === dw && sh === dh) return src.slice();
  const tx = taps(sw, dw);
  const mid = new Float32Array(dw * sh);
  for (let y = 0; y < sh; y++) {
    const row = y * sw;
    for (let x = 0; x < dw; x++) {
      const lo = row + tx.first[x];
      const wi = x * tx.count;
      let v = 0;
      for (let k = 0; k < tx.count; k++) v += src[lo + k] * tx.weights[wi + k];
      mid[y * dw + x] = v;
    }
  }
  const ty = taps(sh, dh);
  const out = new Float32Array(dw * dh);
  for (let y = 0; y < dh; y++) {
    const lo = ty.first[y];
    const wi = y * ty.count;
    for (let k = 0; k < ty.count; k++) {
      const w = ty.weights[wi + k];
      if (w === 0) continue;
      const from = (lo + k) * dw;
      const to = y * dw;
      for (let x = 0; x < dw; x++) out[to + x] += mid[from + x] * w;
    }
  }
  return out;
}

/** One channel (0 red, 1 green, 2 blue, 3 alpha) of a rectangle of an RGBA picture, as floats 0 to 255. */
export function channelOf(rgba: Uint8ClampedArray | Uint8Array, w: number, x0: number, y0: number, cw: number, ch: number, channel: number): Float32Array {
  const out = new Float32Array(cw * ch);
  for (let y = 0; y < ch; y++) {
    let i = ((y0 + y) * w + x0) * 4 + channel;
    const row = y * cw;
    for (let x = 0; x < cw; x++, i += 4) out[row + x] = rgba[i];
  }
  return out;
}
