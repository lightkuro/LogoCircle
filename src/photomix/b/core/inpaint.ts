/**
 * Fill: paints over a marked part of a photo with texture borrowed from the rest of it.
 *
 * No model, just searching. For every small square that touches the hole, find the most
 * similar square elsewhere in the photo (PatchMatch: guess, pass good guesses to neighbours,
 * try a few random ones nearby), then let every square vote on the pixels it covers. This is
 * done on a shrunken copy first and repeated on larger and larger ones, so big shapes are
 * settled before the fine texture.
 */

export interface InpaintOptions {
  /** Side of the square that is compared, in pixels. Odd. */
  patch?: number;
  /** The search guesses at random; the same seed gives the same fill. */
  seed?: number;
  /** Called with 0 to 1 as the fill goes on. */
  onProgress?: (done: number) => void;
}

interface Level {
  w: number;
  h: number;
  /** RGB, three floats per pixel. */
  img: Float32Array;
  /** 1 where pixels are to be made up. */
  hole: Uint8Array;
  /** 1 where pixels cannot be borrowed from: the hole, and anything transparent. */
  bad: Uint8Array;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Running totals, so "how many marked pixels in this box" is four reads. */
function integral(mask: Uint8Array, w: number, h: number): Uint32Array {
  const I = new Uint32Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += mask[y * w + x];
      I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + row;
    }
  }
  return I;
}

function boxCount(I: Uint32Array, w: number, h: number, x0: number, y0: number, x1: number, y1: number): number {
  x0 = Math.max(0, x0);
  y0 = Math.max(0, y0);
  x1 = Math.min(w, x1);
  y1 = Math.min(h, y1);
  const s = w + 1;
  return I[y1 * s + x1] - I[y0 * s + x1] - I[y1 * s + x0] + I[y0 * s + x0];
}

function downsample(l: Level): Level {
  const w = Math.ceil(l.w / 2);
  const h = Math.ceil(l.h / 2);
  const img = new Float32Array(w * h * 3);
  const hole = new Uint8Array(w * h);
  const bad = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      let ar = 0;
      let ag = 0;
      let ab = 0;
      let an = 0;
      let anyHole = 0;
      let anyBad = 0;
      for (let k = 0; k < 4; k++) {
        const sx = x * 2 + (k & 1);
        const sy = y * 2 + (k >> 1);
        if (sx >= l.w || sy >= l.h) continue;
        const p = sy * l.w + sx;
        ar += l.img[p * 3];
        ag += l.img[p * 3 + 1];
        ab += l.img[p * 3 + 2];
        an++;
        if (l.hole[p]) anyHole = 1;
        if (l.bad[p]) anyBad = 1;
        else {
          r += l.img[p * 3];
          g += l.img[p * 3 + 1];
          b += l.img[p * 3 + 2];
          n++;
        }
      }
      const o = y * w + x;
      // Only real pixels go into the average where there are any.
      img[o * 3] = n ? r / n : ar / an;
      img[o * 3 + 1] = n ? g / n : ag / an;
      img[o * 3 + 2] = n ? b / n : ab / an;
      hole[o] = anyHole;
      bad[o] = anyBad;
    }
  }
  return { w, h, img, hole, bad };
}

/** Centres of squares that lie wholly inside the picture and touch nothing bad. */
function sourceCentres(l: Level, half: number): Uint8Array {
  const { w, h } = l;
  const I = integral(l.bad, w, h);
  const ok = new Uint8Array(w * h);
  for (let y = half; y < h - half; y++) {
    for (let x = half; x < w - half; x++) {
      if (boxCount(I, w, h, x - half, y - half, x + half + 1, y + half + 1) === 0) ok[y * w + x] = 1;
    }
  }
  return ok;
}

/** Pixels whose square overlaps the hole. */
function targetPixels(l: Level, half: number): Int32Array {
  const { w, h } = l;
  const I = integral(l.hole, w, h);
  const list: number[] = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (boxCount(I, w, h, x - half, y - half, x + half + 1, y + half + 1) > 0) list.push(y * w + x);
    }
  }
  return Int32Array.from(list);
}

/** A first guess for the hole: colour creeps in from its edge, ring by ring. */
function diffuse(l: Level): void {
  const { w, h, img, hole } = l;
  const known = new Uint8Array(w * h);
  let left = 0;
  for (let i = 0; i < known.length; i++) {
    known[i] = hole[i] ? 0 : 1;
    if (hole[i]) left++;
  }
  let guard = w + h;
  while (left > 0 && guard-- > 0) {
    const ring: number[] = [];
    const vals: number[] = [];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = y * w + x;
        if (known[p]) continue;
        let r = 0;
        let g = 0;
        let b = 0;
        let n = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= w) continue;
            const q = yy * w + xx;
            if (!known[q]) continue;
            r += img[q * 3];
            g += img[q * 3 + 1];
            b += img[q * 3 + 2];
            n++;
          }
        }
        if (n) {
          ring.push(p);
          vals.push(r / n, g / n, b / n);
        }
      }
    }
    if (ring.length === 0) break;
    for (let k = 0; k < ring.length; k++) {
      const p = ring[k];
      img[p * 3] = vals[k * 3];
      img[p * 3 + 1] = vals[k * 3 + 1];
      img[p * 3 + 2] = vals[k * 3 + 2];
      known[p] = 1;
    }
    left -= ring.length;
  }
}

/** How different the square around (px, py) is from the one around (qx, qy). Stops early past `cutoff`. */
function patchDist(img: Float32Array, w: number, h: number, px: number, py: number, qx: number, qy: number, half: number, cutoff: number): number {
  let sum = 0;
  for (let dy = -half; dy <= half; dy++) {
    const ty = py + dy;
    if (ty < 0 || ty >= h) continue;
    const rowT = ty * w;
    const rowS = (qy + dy) * w;
    for (let dx = -half; dx <= half; dx++) {
      const tx = px + dx;
      if (tx < 0 || tx >= w) continue;
      const i = (rowT + tx) * 3;
      const j = (rowS + qx + dx) * 3;
      const d0 = img[i] - img[j];
      const d1 = img[i + 1] - img[j + 1];
      const d2 = img[i + 2] - img[j + 2];
      sum += d0 * d0 + d1 * d1 + d2 * d2;
    }
    if (sum >= cutoff) return sum;
  }
  return sum;
}

/**
 * Fill the pixels marked in `hole` (non-zero) of an RGBA picture. Returns a new array;
 * everything outside the hole, and all alpha, is left exactly as it was.
 */
export function inpaint(rgba: Uint8ClampedArray, w: number, h: number, hole: Uint8Array | Uint8ClampedArray, opts: InpaintOptions = {}): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba);
  const P = Math.max(3, (opts.patch ?? 7) | 1);
  const half = P >> 1;
  const rand = mulberry32(opts.seed ?? 1);
  const n = w * h;

  const base: Level = { w, h, img: new Float32Array(n * 3), hole: new Uint8Array(n), bad: new Uint8Array(n) };
  let holes = 0;
  for (let p = 0; p < n; p++) {
    base.img[p * 3] = rgba[p * 4];
    base.img[p * 3 + 1] = rgba[p * 4 + 1];
    base.img[p * 3 + 2] = rgba[p * 4 + 2];
    if (hole[p]) {
      base.hole[p] = 1;
      base.bad[p] = 1;
      holes++;
    } else if (rgba[p * 4 + 3] < 128) base.bad[p] = 1;
  }
  if (holes === 0) return out;

  const write = (): Uint8ClampedArray => {
    for (let p = 0; p < n; p++) {
      if (!base.hole[p]) continue;
      out[p * 4] = base.img[p * 3];
      out[p * 4 + 1] = base.img[p * 3 + 1];
      out[p * 4 + 2] = base.img[p * 3 + 2];
    }
    return out;
  };

  const count = (m: Uint8Array): number => {
    let c = 0;
    for (let i = 0; i < m.length; i++) c += m[i];
    return c;
  };
  // Nothing to borrow from: all that can be done is to bleed colour in from the edge.
  if (count(sourceCentres(base, half)) < 4) {
    diffuse(base);
    return write();
  }

  // Smaller and smaller copies, while there is still something to borrow from in them.
  const levels: Level[] = [base];
  for (;;) {
    const cur = levels[levels.length - 1];
    if (Math.min(cur.w, cur.h) < P * 3 || levels.length >= 9) break;
    const next = downsample(cur);
    if (count(sourceCentres(next, half)) < 16) break;
    levels.push(next);
    if (count(next.hole) <= 4) break;
  }

  let prev: { nnf: Int32Array; w: number; h: number; img: Float32Array } | null = null;
  const totalWork = levels.reduce((s, l) => s + l.w * l.h, 0);
  let doneWork = 0;

  for (let L = levels.length - 1; L >= 0; L--) {
    const lvl = levels[L];
    const { w: lw, h: lh, img } = lvl;
    const ok = sourceCentres(lvl, half);
    const okList: number[] = [];
    for (let i = 0; i < ok.length; i++) if (ok[i]) okList.push(i);
    const targets = targetPixels(lvl, half);
    const randomSource = (): number => okList[Math.floor(rand() * okList.length)];

    // First colours for the hole: bled in at the smallest size, taken from the size below otherwise.
    if (!prev) diffuse(lvl);
    else {
      for (let y = 0; y < lh; y++) {
        for (let x = 0; x < lw; x++) {
          const p = y * lw + x;
          if (!lvl.hole[p]) continue;
          const q = Math.min(prev.h - 1, y >> 1) * prev.w + Math.min(prev.w - 1, x >> 1);
          img[p * 3] = prev.img[q * 3];
          img[p * 3 + 1] = prev.img[q * 3 + 1];
          img[p * 3 + 2] = prev.img[q * 3 + 2];
        }
      }
    }

    // Where each square borrows from: carried up from the size below, or a random start.
    const nnf = new Int32Array(lw * lh).fill(-1);
    const dist = new Float32Array(lw * lh);
    for (let t = 0; t < targets.length; t++) {
      const p = targets[t];
      const x = p % lw;
      const y = (p - x) / lw;
      let q = -1;
      if (prev) {
        const pq = prev.nnf[Math.min(prev.h - 1, y >> 1) * prev.w + Math.min(prev.w - 1, x >> 1)];
        if (pq >= 0) {
          const qx = (pq % prev.w) * 2 + (x & 1);
          const qy = Math.floor(pq / prev.w) * 2 + (y & 1);
          if (qx < lw && qy < lh && ok[qy * lw + qx]) q = qy * lw + qx;
        }
      }
      if (q < 0) q = randomSource();
      nnf[p] = q;
      dist[p] = patchDist(img, lw, lh, x, y, q % lw, Math.floor(q / lw), half, Infinity);
    }

    // Big fills get fewer rounds at full size so they finish in reasonable time.
    const heavy = targets.length > 150_000;
    const rounds = L === 0 ? (heavy ? 1 : 2) : Math.min(6, 2 + L);
    const acc = new Float32Array(lw * lh * 3);
    const wsum = new Float32Array(lw * lh);

    for (let round = 0; round < rounds; round++) {
      const passes = heavy ? 1 : 2;
      for (let pass = 0; pass < passes; pass++) {
        const forward = (round * passes + pass) % 2 === 0;
        const step = forward ? 1 : -1;
        for (let t = forward ? 0 : targets.length - 1; t >= 0 && t < targets.length; t += step) {
          const p = targets[t];
          const x = p % lw;
          const y = (p - x) / lw;
          let best = nnf[p];
          let bd = patchDist(img, lw, lh, x, y, best % lw, Math.floor(best / lw), half, Infinity);
          const consider = (q: number): void => {
            if (q < 0 || q >= ok.length || !ok[q] || q === best) return;
            const d = patchDist(img, lw, lh, x, y, q % lw, Math.floor(q / lw), half, bd);
            if (d < bd) {
              bd = d;
              best = q;
            }
          };
          // A neighbour's choice, shifted by one, is usually a good choice here too.
          const nx = x - step;
          if (nx >= 0 && nx < lw) {
            const nq = nnf[y * lw + nx];
            if (nq >= 0 && (nq % lw) + step >= 0 && (nq % lw) + step < lw) consider(nq + step);
          }
          const ny = y - step;
          if (ny >= 0 && ny < lh) {
            const nq = nnf[ny * lw + x];
            if (nq >= 0) consider(nq + step * lw);
          }
          // A few random tries, nearer and nearer the best so far.
          let radius = Math.max(lw, lh) * (L === 0 && prev ? 0.25 : 1);
          while (radius >= 1) {
            const bx = best % lw;
            const by = Math.floor(best / lw);
            const cx = Math.max(half, Math.min(lw - 1 - half, Math.round(bx + (rand() * 2 - 1) * radius)));
            const cy = Math.max(half, Math.min(lh - 1 - half, Math.round(by + (rand() * 2 - 1) * radius)));
            consider(cy * lw + cx);
            radius *= heavy ? 0.35 : 0.5;
          }
          nnf[p] = best;
          dist[p] = bd;
        }
      }

      // Every square votes on the hole pixels it covers; closer matches count for more.
      let mean = 0;
      for (let t = 0; t < targets.length; t++) mean += dist[targets[t]];
      mean = mean / Math.max(1, targets.length) / (P * P * 3);
      const last = L === 0 && round === rounds - 1;
      const sigma = Math.max(4, mean) * (last ? 0.35 : 1);
      acc.fill(0);
      wsum.fill(0);
      for (let t = 0; t < targets.length; t++) {
        const p = targets[t];
        const x = p % lw;
        const y = (p - x) / lw;
        const q = nnf[p];
        const qx = q % lw;
        const qy = (q - qx) / lw;
        const x0 = Math.max(0, x - half);
        const x1 = Math.min(lw - 1, x + half);
        const y0 = Math.max(0, y - half);
        const y1 = Math.min(lh - 1, y + half);
        const d = dist[p] / ((x1 - x0 + 1) * (y1 - y0 + 1) * 3);
        const weight = Math.exp(-d / (2 * sigma)) + 1e-6;
        for (let ty = y0; ty <= y1; ty++) {
          for (let tx = x0; tx <= x1; tx++) {
            const tp = ty * lw + tx;
            if (!lvl.hole[tp]) continue;
            const sp = (qy + ty - y) * lw + qx + tx - x;
            acc[tp * 3] += img[sp * 3] * weight;
            acc[tp * 3 + 1] += img[sp * 3 + 1] * weight;
            acc[tp * 3 + 2] += img[sp * 3 + 2] * weight;
            wsum[tp] += weight;
          }
        }
      }
      for (let p = 0; p < wsum.length; p++) {
        if (wsum[p] <= 0) continue;
        img[p * 3] = acc[p * 3] / wsum[p];
        img[p * 3 + 1] = acc[p * 3 + 1] / wsum[p];
        img[p * 3 + 2] = acc[p * 3 + 2] / wsum[p];
      }
    }
    prev = { nnf, w: lw, h: lh, img };
    doneWork += lw * lh;
    opts.onProgress?.(doneWork / totalWork);
  }
  return write();
}

export interface Region {
  x: number;
  y: number;
  w: number;
  h: number;
  data: Uint8ClampedArray;
}

/** The box around every marked pixel, or null when nothing is marked. */
export function maskBounds(mask: Uint8Array | Uint8ClampedArray, w: number, h: number, threshold = 1): { x: number; y: number; w: number; h: number } | null {
  let x0 = w;
  let y0 = h;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (mask[row + x] < threshold) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/**
 * Fill a brushed area of a large photo. Only the surroundings of the brush marks are looked
 * at (nearby texture is what fits, and it keeps the work small). Returns the changed
 * rectangle, or null when nothing was marked.
 */
export function inpaintRegion(rgba: Uint8ClampedArray, w: number, h: number, mask: Uint8Array | Uint8ClampedArray, opts: InpaintOptions = {}): Region | null {
  const box = maskBounds(mask, w, h, 24);
  if (!box) return null;
  const grow = 2;
  const margin = Math.round(Math.max(48, Math.min(360, Math.max(box.w, box.h))));
  const x0 = Math.max(0, box.x - margin);
  const y0 = Math.max(0, box.y - margin);
  const x1 = Math.min(w, box.x + box.w + margin);
  const y1 = Math.min(h, box.y + box.h + margin);
  const rw = x1 - x0;
  const rh = y1 - y0;
  const crop = new Uint8ClampedArray(rw * rh * 4);
  const hole = new Uint8Array(rw * rh);
  for (let y = 0; y < rh; y++) {
    crop.set(rgba.subarray(((y + y0) * w + x0) * 4, ((y + y0) * w + x1) * 4), y * rw * 4);
  }
  // A little wider than the brush mark, so no thin rim of the old thing is left behind.
  for (let y = Math.max(y0, box.y - grow); y < Math.min(y1, box.y + box.h + grow); y++) {
    for (let x = Math.max(x0, box.x - grow); x < Math.min(x1, box.x + box.w + grow); x++) {
      let hit = false;
      for (let dy = -grow; dy <= grow && !hit; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -grow; dx <= grow; dx++) {
          const xx = x + dx;
          if (xx >= 0 && xx < w && mask[yy * w + xx] >= 24) {
            hit = true;
            break;
          }
        }
      }
      if (hit) hole[(y - y0) * rw + (x - x0)] = 1;
    }
  }
  return { x: x0, y: y0, w: rw, h: rh, data: inpaint(crop, rw, rh, hole, opts) };
}
