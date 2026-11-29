/**
 * Fill: remove what is painted over by rebuilding it from the rest of the photo, without AI.
 *
 * Multi-scale PatchMatch completion (Barnes et al. 2009, Wexler et al. 2007): at each scale,
 * find for every patch touching the hole its most similar patch outside it, then set each hole
 * pixel to the weighted average of what those patches say it should be. Repeat from coarse to
 * fine. Pure and synchronous: it runs in a worker (fill.worker.ts) and in tests.
 */

export interface InpaintOptions {
  /** Patch radius: 3 gives 7 × 7 patches. */
  radius?: number;
  /** For repeatable results. */
  seed?: number;
}

/** A small fast random generator (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Level {
  w: number;
  h: number;
  /** RGBA, 0-255 floats. */
  img: Float32Array;
  /** 1 where pixels are missing. */
  hole: Uint8Array;
}

function downsample(l: Level): Level {
  const w = Math.max(1, l.w >> 1);
  const h = Math.max(1, l.h >> 1);
  const img = new Float32Array(w * h * 4);
  const hole = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let n = 0;
      let any = 0;
      const acc = [0, 0, 0, 0];
      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          const sx = Math.min(l.w - 1, x * 2 + dx);
          const sy = Math.min(l.h - 1, y * 2 + dy);
          const i = sy * l.w + sx;
          if (l.hole[i]) {
            any = 1;
            continue;
          }
          for (let c = 0; c < 4; c++) acc[c] += l.img[i * 4 + c];
          n++;
        }
      }
      const o = y * w + x;
      hole[o] = any;
      if (n) for (let c = 0; c < 4; c++) img[o * 4 + c] = acc[c] / n;
    }
  }
  return { w, h, img, hole };
}

/** Fill the hole by repeatedly averaging known neighbours inward (the starting guess). */
function diffuse(l: Level): void {
  const { w, h, img } = l;
  const known = Uint8Array.from(l.hole, (v) => (v ? 0 : 1));
  let left = known.reduce((s, v) => s + (v ? 0 : 1), 0);
  let guard = w + h;
  while (left > 0 && guard-- > 0) {
    const next = known.slice();
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (known[i]) continue;
        let n = 0;
        const acc = [0, 0, 0, 0];
        for (const [dx, dy] of [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ]) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const j = ny * w + nx;
          if (!known[j]) continue;
          for (let c = 0; c < 4; c++) acc[c] += img[j * 4 + c];
          n++;
        }
        if (n) {
          for (let c = 0; c < 4; c++) img[i * 4 + c] = acc[c] / n;
          next[i] = 1;
          left--;
        }
      }
    }
    known.set(next);
  }
}

/** Patch centres whose whole patch is inside the image and outside the hole. */
function validSources(l: Level, r: number): Uint8Array {
  const { w, h, hole } = l;
  // summed-area table of hole pixels
  const sat = new Int32Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += hole[y * w + x];
      sat[(y + 1) * (w + 1) + x + 1] = sat[y * (w + 1) + x + 1] + row;
    }
  }
  const valid = new Uint8Array(w * h);
  for (let y = r; y < h - r; y++) {
    for (let x = r; x < w - r; x++) {
      const x0 = x - r;
      const y0 = y - r;
      const x1 = x + r + 1;
      const y1 = y + r + 1;
      const n = sat[y1 * (w + 1) + x1] - sat[y0 * (w + 1) + x1] - sat[y1 * (w + 1) + x0] + sat[y0 * (w + 1) + x0];
      if (n === 0) valid[y * w + x] = 1;
    }
  }
  return valid;
}

/** Pixels whose patch touches the hole: the hole grown by `r`. */
function targetsOf(l: Level, r: number): Int32Array {
  const { w, h, hole } = l;
  const mark = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!hole[y * w + x]) continue;
      for (let dy = -r; dy <= r; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -r; dx <= r; dx++) {
          const xx = x + dx;
          if (xx >= 0 && xx < w) mark[yy * w + xx] = 1;
        }
      }
    }
  }
  const out: number[] = [];
  for (let i = 0; i < mark.length; i++) if (mark[i]) out.push(i);
  return Int32Array.from(out);
}

/**
 * Fill the pixels where `hole` is non-zero. `rgba` is w × h × 4 and is not changed; the result
 * is a new array with only the hole pixels replaced.
 */
export function inpaint(rgba: Uint8ClampedArray, w: number, h: number, hole: Uint8Array, options: InpaintOptions = {}): Uint8ClampedArray {
  const random = rng(options.seed ?? 1);
  let r = options.radius ?? 3;
  // a tiny image cannot hold big patches
  while (r > 1 && (w < 4 * r + 2 || h < 4 * r + 2)) r--;

  // the pyramid, finest first
  const fine: Level = { w, h, img: Float32Array.from(rgba), hole: Uint8Array.from(hole, (v) => (v ? 1 : 0)) };
  const pyramid: Level[] = [fine];
  for (;;) {
    const top = pyramid[pyramid.length - 1];
    if (top.w < 8 * r || top.h < 8 * r || pyramid.length >= 7) break;
    // stop once the hole is small compared with a patch
    let span = 0;
    for (let y = 0; y < top.h; y++) {
      let run = 0;
      for (let x = 0; x < top.w; x++) {
        run = top.hole[y * top.w + x] ? run + 1 : 0;
        span = Math.max(span, run);
      }
    }
    if (span <= 2 * r) break;
    pyramid.push(downsample(top));
  }

  let prevNnf: Int32Array | null = null;
  let prev: Level | null = null;

  for (let li = pyramid.length - 1; li >= 0; li--) {
    const L = pyramid[li];
    const { w: lw, h: lh, img, hole: lhole } = L;
    const n = lw * lh;
    if (!lhole.some((v) => v)) {
      prev = L;
      prevNnf = null;
      continue;
    }
    const valid = validSources(L, r);
    const pool: number[] = [];
    for (let i = 0; i < n; i++) if (valid[i]) pool.push(i);
    if (!pool.length) {
      // nothing to copy from at this scale: keep the smooth guess
      diffuse(L);
      prev = L;
      prevNnf = null;
      continue;
    }
    // starting guess for the hole: the coarser result, or a smooth fill
    if (prev && prev !== L && prev.w < lw) {
      for (let y = 0; y < lh; y++) {
        for (let x = 0; x < lw; x++) {
          const i = y * lw + x;
          if (!lhole[i]) continue;
          const j = Math.min(prev.h - 1, y >> 1) * prev.w + Math.min(prev.w - 1, x >> 1);
          for (let c = 0; c < 4; c++) img[i * 4 + c] = prev.img[j * 4 + c];
        }
      }
    } else diffuse(L);

    const targets = targetsOf(L, r);
    const nnf = new Int32Array(n).fill(-1);
    const dist = new Float64Array(n).fill(Infinity);
    const randomSource = (): number => pool[(random() * pool.length) | 0];

    const D = (q: number, s: number, cutoff: number): number => {
      const qx = q % lw;
      const qy = (q / lw) | 0;
      const sx = s % lw;
      const sy = (s / lw) | 0;
      let sum = 0;
      for (let dy = -r; dy <= r; dy++) {
        const ty = qy + dy;
        if (ty < 0 || ty >= lh) continue;
        const trow = ty * lw;
        const srow = (sy + dy) * lw;
        for (let dx = -r; dx <= r; dx++) {
          const tx = qx + dx;
          if (tx < 0 || tx >= lw) continue;
          const a = (trow + tx) * 4;
          const b = (srow + sx + dx) * 4;
          const d0 = img[a] - img[b];
          const d1 = img[a + 1] - img[b + 1];
          const d2 = img[a + 2] - img[b + 2];
          const d3 = img[a + 3] - img[b + 3];
          sum += d0 * d0 + d1 * d1 + d2 * d2 + d3 * d3;
        }
        if (sum > cutoff) return sum;
      }
      return sum;
    };

    // initial matches: carried up from the coarser scale where they still fit, else random
    for (const q of targets) {
      let s = -1;
      if (prevNnf && prev) {
        const qx = q % lw;
        const qy = (q / lw) | 0;
        const pq = Math.min(prev.h - 1, qy >> 1) * prev.w + Math.min(prev.w - 1, qx >> 1);
        const ps = prevNnf[pq];
        if (ps >= 0) {
          const sx = Math.min(lw - 1, (ps % prev.w) * 2 + (qx & 1));
          const sy = Math.min(lh - 1, ((ps / prev.w) | 0) * 2 + (qy & 1));
          const cand = sy * lw + sx;
          if (valid[cand]) s = cand;
        }
      }
      if (s < 0) s = randomSource();
      nnf[q] = s;
      dist[q] = D(q, s, Infinity);
    }

    const isTarget = new Uint8Array(n);
    for (const q of targets) isTarget[q] = 1;
    const em = li === 0 ? 3 : li === pyramid.length - 1 ? 8 : 5;
    const pm = 4;
    const maxR = Math.max(lw, lh);
    const area = (2 * r + 1) * (2 * r + 1);
    // a colour difference of about 40 per channel counts as "different"
    const sigma2 = 2 * area * 4 * 40 * 40;

    for (let e = 0; e < em; e++) {
      for (let it = 0; it < pm; it++) {
        const forward = it % 2 === 0;
        const step = forward ? 1 : -1;
        for (let k = 0; k < targets.length; k++) {
          const q = targets[forward ? k : targets.length - 1 - k];
          const qx = q % lw;
          const qy = (q / lw) | 0;
          let best = nnf[q];
          let bestD = dist[q];
          // propagation: a neighbour's match, shifted by one, often fits here too
          for (const [nx, ny] of [
            [qx - step, qy],
            [qx, qy - step],
          ]) {
            if (nx < 0 || ny < 0 || nx >= lw || ny >= lh) continue;
            const nq = ny * lw + nx;
            if (!isTarget[nq]) continue;
            const ns = nnf[nq];
            const cx = (ns % lw) + (qx - nx);
            const cy = ((ns / lw) | 0) + (qy - ny);
            if (cx < 0 || cy < 0 || cx >= lw || cy >= lh) continue;
            const c = cy * lw + cx;
            if (!valid[c] || c === best) continue;
            const d = D(q, c, bestD);
            if (d < bestD) {
              best = c;
              bestD = d;
            }
          }
          // random search in shrinking windows around the best so far
          const bx = best % lw;
          const by = (best / lw) | 0;
          for (let rad = maxR; rad >= 1; rad >>= 1) {
            const cx = Math.round(bx + (random() * 2 - 1) * rad);
            const cy = Math.round(by + (random() * 2 - 1) * rad);
            if (cx < 0 || cy < 0 || cx >= lw || cy >= lh) continue;
            const c = cy * lw + cx;
            if (!valid[c] || c === best) continue;
            const d = D(q, c, bestD);
            if (d < bestD) {
              best = c;
              bestD = d;
            }
          }
          nnf[q] = best;
          dist[q] = bestD;
        }
      }

      // vote: each hole pixel takes what the overlapping matched patches say it should be
      const acc = new Float64Array(n * 4);
      const wsum = new Float64Array(n);
      for (const q of targets) {
        const s = nnf[q];
        const weight = Math.exp(-dist[q] / sigma2) + 1e-6;
        const qx = q % lw;
        const qy = (q / lw) | 0;
        const sx = s % lw;
        const sy = (s / lw) | 0;
        for (let dy = -r; dy <= r; dy++) {
          const ty = qy + dy;
          if (ty < 0 || ty >= lh) continue;
          for (let dx = -r; dx <= r; dx++) {
            const tx = qx + dx;
            if (tx < 0 || tx >= lw) continue;
            const p = ty * lw + tx;
            if (!lhole[p]) continue;
            const b = ((sy + dy) * lw + sx + dx) * 4;
            acc[p * 4] += weight * img[b];
            acc[p * 4 + 1] += weight * img[b + 1];
            acc[p * 4 + 2] += weight * img[b + 2];
            acc[p * 4 + 3] += weight * img[b + 3];
            wsum[p] += weight;
          }
        }
      }
      for (let p = 0; p < n; p++) {
        if (!lhole[p] || !wsum[p]) continue;
        for (let c = 0; c < 4; c++) img[p * 4 + c] = acc[p * 4 + c] / wsum[p];
      }
      // the image changed under the matches: refresh their distances
      for (const q of targets) dist[q] = D(q, nnf[q], Infinity);
    }
    prev = L;
    prevNnf = nnf;
  }

  const out = new Uint8ClampedArray(rgba);
  for (let i = 0; i < w * h; i++) {
    if (!hole[i]) continue;
    for (let c = 0; c < 4; c++) out[i * 4 + c] = fine.img[i * 4 + c];
  }
  return out;
}
