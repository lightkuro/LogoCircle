/**
 * Smart fill, the parts without a model in them: which piece of the photo the model looks at,
 * what goes in, and how its answer is put back.
 *
 * LaMa works on a 512 × 512 picture. So for each group of marks a piece of the photo around
 * them is cut out (about twice their size, at least 512 pixels, so the model sees what
 * surrounds them), shrunk to 512 when it is larger, filled, grown back, and only the marked
 * pixels are replaced, with a soft seam. Everything else keeps the photo's own pixels.
 */
import { channelOf, resizePlane } from './resample';

/** Side of the square the model works on. */
export const FILL_SIZE = 512;
/** The cut-out piece is this many times the size of the marks in it. */
const CONTEXT = 2;
/** Marks are grouped on a grid of this many pixels; marks a cell or two apart are filled together. */
const CELL = 16;
/** No more model runs than this for one fill; the closest groups are joined to stay under it. */
const MAX_REGIONS = 6;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const right = (r: Rect): number => r.x + r.w;
const bottom = (r: Rect): number => r.y + r.h;

export function union(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(right(a), right(b)) - x, h: Math.max(bottom(a), bottom(b)) - y };
}

/** True where a pixel is to be filled. */
const marked = (v: number): boolean => v > 127;

/** The smallest rectangle around all marked pixels, or null when nothing is marked. */
export function holeBounds(hole: Uint8Array | Uint8ClampedArray, w: number, h: number, within: Rect = { x: 0, y: 0, w, h }): Rect | null {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -1;
  let y1 = -1;
  for (let y = within.y; y < bottom(within); y++) {
    const row = y * w;
    for (let x = within.x; x < right(within); x++) {
      if (!marked(hole[row + x])) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/** How far the marks are grown before filling, in photo pixels, for a piece of this size. */
export function growFor(crop: Rect): number {
  return Math.round(2 + (2 * Math.max(crop.w, crop.h)) / FILL_SIZE);
}

/**
 * The piece of the photo the model looks at for marks inside `bounds`: centred on them, about
 * twice their size, at least 512 pixels, square where the photo allows, and always inside it.
 */
export function cropFor(bounds: Rect, w: number, h: number): Rect {
  const side = Math.max(FILL_SIZE, Math.ceil(Math.max(bounds.w, bounds.h) * CONTEXT));
  const cw = Math.min(w, side);
  const ch = Math.min(h, side);
  const x = Math.max(0, Math.min(w - cw, Math.round(bounds.x + bounds.w / 2 - cw / 2)));
  const y = Math.max(0, Math.min(h - ch, Math.round(bounds.y + bounds.h / 2 - ch / 2)));
  return { x, y, w: cw, h: ch };
}

/**
 * Separate groups of marks, each as the rectangle around it, in reading order. Groups that
 * fit one 512-pixel piece together, or that lie close, are joined; so are the closest ones
 * when there are more than six.
 */
export function planRegions(hole: Uint8Array | Uint8ClampedArray, w: number, h: number): Rect[] {
  const gw = Math.ceil(w / CELL);
  const gh = Math.ceil(h / CELL);
  const grid = new Uint8Array(gw * gh);
  // Bounds of the marks in each cell, so groups get exact rectangles.
  const bx0 = new Int32Array(gw * gh).fill(w);
  const by0 = new Int32Array(gw * gh).fill(h);
  const bx1 = new Int32Array(gw * gh).fill(-1);
  const by1 = new Int32Array(gw * gh).fill(-1);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    const gy = (y / CELL) | 0;
    for (let x = 0; x < w; x++) {
      if (!marked(hole[row + x])) continue;
      const g = gy * gw + ((x / CELL) | 0);
      grid[g] = 1;
      if (x < bx0[g]) bx0[g] = x;
      if (x > bx1[g]) bx1[g] = x;
      if (y < by0[g]) by0[g] = y;
      if (y > by1[g]) by1[g] = y;
    }
  }
  // Cells joined through neighbours up to two cells away make one group.
  const seen = new Uint8Array(gw * gh);
  let rects: Rect[] = [];
  const stack: number[] = [];
  for (let start = 0; start < grid.length; start++) {
    if (!grid[start] || seen[start]) continue;
    let x0 = w;
    let y0 = h;
    let x1 = -1;
    let y1 = -1;
    stack.push(start);
    seen[start] = 1;
    while (stack.length) {
      const g = stack.pop() as number;
      x0 = Math.min(x0, bx0[g]);
      y0 = Math.min(y0, by0[g]);
      x1 = Math.max(x1, bx1[g]);
      y1 = Math.max(y1, by1[g]);
      const gx = g % gw;
      const gy = (g / gw) | 0;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const nx = gx + dx;
          const ny = gy + dy;
          if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
          const n = ny * gw + nx;
          if (grid[n] && !seen[n]) ((seen[n] = 1), stack.push(n));
        }
      }
    }
    rects.push({ x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 });
  }

  const gap = (a: Rect, b: Rect): number => Math.max(0, Math.max(a.x, b.x) - Math.min(right(a), right(b)), Math.max(a.y, b.y) - Math.min(bottom(a), bottom(b)));
  const fitsOnePiece = (r: Rect): boolean => Math.max(r.w, r.h) * CONTEXT <= FILL_SIZE;
  for (;;) {
    let best = -1;
    let with_ = -1;
    let bestGap = Infinity;
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const d = gap(rects[i], rects[j]);
        const close = d <= Math.max(rects[i].w, rects[i].h, rects[j].w, rects[j].h) / 4;
        if ((close || fitsOnePiece(union(rects[i], rects[j])) || rects.length > MAX_REGIONS) && d < bestGap) {
          bestGap = d;
          best = i;
          with_ = j;
        }
      }
    }
    if (best < 0) break;
    const joined = union(rects[best], rects[with_]);
    rects = rects.filter((_, i) => i !== best && i !== with_);
    rects.push(joined);
  }
  return rects.sort((a, b) => a.y - b.y || a.x - b.x);
}

/** Grow a 0/1 mask by `r` pixels in every direction (a square brush: two running passes). */
export function grow(mask: Uint8Array, w: number, h: number, r: number): Uint8Array {
  if (r <= 0) return mask.slice();
  const mid = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let reach = -1;
    for (let x = 0; x < w; x++) {
      if (mask[row + x]) reach = x + r;
      if (x <= reach) mid[row + x] = 1;
    }
    reach = w;
    for (let x = w - 1; x >= 0; x--) {
      if (mask[row + x]) reach = x - r;
      if (x >= reach) mid[row + x] = 1;
    }
  }
  const out = new Uint8Array(w * h);
  for (let x = 0; x < w; x++) {
    let reach = -1;
    for (let y = 0; y < h; y++) {
      if (mid[y * w + x]) reach = y + r;
      if (y <= reach) out[y * w + x] = 1;
    }
    reach = h;
    for (let y = h - 1; y >= 0; y--) {
      if (mid[y * w + x]) reach = y - r;
      if (y >= reach) out[y * w + x] = 1;
    }
  }
  return out;
}

/** Average over a square of side `2r + 1`, edges repeated. */
function boxBlur(src: Float32Array, w: number, h: number, r: number): Float32Array {
  if (r <= 0) return src.slice();
  const mid = new Float32Array(w * h);
  const k = 1 / (2 * r + 1);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    for (let i = -r; i <= r; i++) sum += src[row + Math.max(0, Math.min(w - 1, i))];
    for (let x = 0; x < w; x++) {
      mid[row + x] = sum * k;
      sum += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
    }
  }
  const out = new Float32Array(w * h);
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let i = -r; i <= r; i++) sum += mid[Math.max(0, Math.min(h - 1, i)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = sum * k;
      sum += mid[Math.min(h - 1, y + r + 1) * w + x] - mid[Math.max(0, y - r) * w + x];
    }
  }
  return out;
}

export interface FillJob {
  /** The piece of the photo the model looks at. */
  crop: Rect;
  /** How far the marks were grown, in photo pixels. */
  grown: number;
  /** Red, green, blue planes of the piece at 512 × 512, each 0 to 1. */
  image: Float32Array;
  /** 512 × 512, 1 where the model is to make pixels up. */
  mask: Float32Array;
  /** How much of the model's answer each pixel of the piece takes, 0 to 1: 1 on the marks, fading out just past them. */
  blend: Float32Array;
  /** One byte per pixel of the piece: 1 where the model made the pixel up (the marks, grown). */
  made: Uint8Array;
  /** The part of the piece that changes, in photo pixels. */
  changed: Rect;
}

/**
 * Everything the model needs for the marks inside `crop`. The marks are grown a little, so
 * soft brush edges and the thin rim around a thing are made up too rather than kept.
 */
export function prepareFill(rgba: Uint8ClampedArray | Uint8Array, hole: Uint8Array | Uint8ClampedArray, w: number, crop: Rect): FillJob | null {
  const { x: cx, y: cy, w: cw, h: ch } = crop;
  const marks = new Uint8Array(cw * ch);
  let any = false;
  for (let y = 0; y < ch; y++) {
    const from = (cy + y) * w + cx;
    for (let x = 0; x < cw; x++) if (marked(hole[from + x])) ((marks[y * cw + x] = 1), (any = true));
  }
  if (!any) return null;
  const grown = growFor(crop);
  const inner = Math.max(1, grown >> 1);
  const wide = grow(marks, cw, ch, grown);
  // The seam: marks grown half-way, then blurred by the other half, so it is 1 on the marks and
  // has faded to 0 before the edge of what the model made up.
  const half = grow(marks, cw, ch, inner);
  let blend: Float32Array = Float32Array.from(half);
  const r = Math.max(1, (grown - inner) >> 1);
  blend = boxBlur(boxBlur(blend, cw, ch, r), cw, ch, r);
  for (let i = 0; i < blend.length; i++) if (marks[i]) blend[i] = 1;

  const n = FILL_SIZE * FILL_SIZE;
  const image = new Float32Array(n * 3);
  for (let c = 0; c < 3; c++) {
    const plane = resizePlane(channelOf(rgba, w, cx, cy, cw, ch, c), cw, ch, FILL_SIZE, FILL_SIZE);
    for (let i = 0; i < n; i++) image[c * n + i] = plane[i] / 255;
  }
  // Any 512-pixel square that touches a grown mark is made up: a mark must never be half-kept.
  const small = resizePlane(Float32Array.from(wide), cw, ch, FILL_SIZE, FILL_SIZE);
  const mask = new Float32Array(n);
  for (let i = 0; i < n; i++) mask[i] = small[i] > 1e-4 ? 1 : 0;
  // What is under the marks is blanked, so nothing of it (a removed thing, or the empty edge of
  // a picture being made larger) can colour the fill.
  for (let i = 0; i < n; i++) if (mask[i]) image[i] = image[n + i] = image[2 * n + i] = 0;

  let x0 = cw;
  let y0 = ch;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      if (blend[y * cw + x] <= 0) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  return { crop, grown, image, mask, blend, made: wide, changed: { x: cx + x0, y: cy + y0, w: x1 - x0 + 1, h: y1 - y0 + 1 } };
}

/** Side of the squares of fine detail that are borrowed, and how far neighbours overlap. */
const BLOCK = 32;
const OVERLAP = 8;
/** Places tried for each square. */
const TRIES_PER_BLOCK = 32;
/** A square is borrowed only from a place whose red, green and blue together differ by no more than this from the fill (each 0 to 255). */
const MAX_COLOUR_GAP = 90;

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

/** Running totals of a plane, so the sum over any rectangle is four reads. */
function totals(src: ArrayLike<number>, w: number, h: number): Float64Array {
  const t = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += src[y * w + x];
      t[(y + 1) * (w + 1) + x + 1] = t[y * (w + 1) + x + 1] + row;
    }
  }
  return t;
}
const sumOver = (t: Float64Array, w: number, x: number, y: number, bw: number, bh: number): number =>
  t[(y + bh) * (w + 1) + x + bw] - t[y * (w + 1) + x + bw] - t[(y + bh) * (w + 1) + x] + t[y * (w + 1) + x];

/**
 * The fine detail a piece loses on its way through 512 pixels (grain, grit, weave), borrowed
 * for the made-up part from the kept part.
 *
 * A piece larger than 512 pixels comes back from the model softer than the photo around it.
 * What is missing is exactly what shrinking and growing removes, and that can be measured on
 * the kept pixels: the photo minus the photo shrunk and grown. The made-up part is covered
 * with small squares of it, faded into each other. A square is borrowed only from a kept
 * place of about the same colour as the fill there, and no busier than the photo just around
 * the marks, so a patterned thing nearby does not leak into a plain fill. Only brightness
 * detail is borrowed, so no colour is invented.
 *
 * `photo` and `filled` are the red, green and blue planes of the piece, before and after.
 * Returns one value per pixel of the piece to add to all three, or null when the piece is not
 * large enough to have lost anything, or has no kept square to borrow from.
 */
export function borrowDetail(photo: Float32Array[], filled: Float32Array[], job: FillJob): Float32Array | null {
  const { w: cw, h: ch } = job.crop;
  if (Math.max(cw, ch) <= FILL_SIZE * 1.2 || cw < BLOCK * 2 || ch < BLOCK * 2) return null;
  const lum = new Float32Array(cw * ch);
  for (let i = 0; i < lum.length; i++) lum[i] = 0.299 * photo[0][i] + 0.587 * photo[1][i] + 0.114 * photo[2][i];
  const low = resizePlane(resizePlane(lum, cw, ch, FILL_SIZE, FILL_SIZE), FILL_SIZE, FILL_SIZE, cw, ch);
  const detail = new Float32Array(cw * ch);
  const squared = new Float32Array(cw * ch);
  for (let i = 0; i < detail.length; i++) {
    detail[i] = lum[i] - low[i];
    squared[i] = detail[i] * detail[i];
  }
  // Kept pixels a few pixels from a made-up one are still smeared with what was there: stay clear of them.
  const unsafe = totals(grow(job.made, cw, ch, Math.ceil(Math.max(cw, ch) / FILL_SIZE) + 1), cw, ch);
  const near = totals(grow(job.made, cw, ch, BLOCK * 2), cw, ch);
  const busy = totals(squared, cw, ch);
  const from = photo.map((p) => totals(p, cw, ch));
  const to = filled.map((p) => totals(p, cw, ch));
  const area = BLOCK * BLOCK;
  const step = BLOCK - OVERLAP;

  // How busy the photo is just around the marks: the middle value over the kept squares there.
  const around: number[] = [];
  const anywhere: number[] = [];
  for (let y = 0; y + BLOCK <= ch; y += step) {
    for (let x = 0; x + BLOCK <= cw; x += step) {
      if (sumOver(unsafe, cw, x, y, BLOCK, BLOCK) > 0) continue;
      const e = sumOver(busy, cw, x, y, BLOCK, BLOCK) / area;
      anywhere.push(e);
      if (sumOver(near, cw, x, y, BLOCK, BLOCK) > 0) around.push(e);
    }
  }
  const sample = around.length >= 4 ? around : anywhere;
  if (sample.length === 0) return null;
  sample.sort((p, q) => p - q);
  const tooBusy = sample[sample.length >> 1] * 2.5 + 1;

  const random = mulberry32(job.crop.x * 73856093 + job.crop.y * 19349663 + cw);
  const acc = new Float32Array(cw * ch);
  const power = new Float32Array(cw * ch);
  const { changed, crop } = job;
  const x0 = changed.x - crop.x;
  const y0 = changed.y - crop.y;
  let placed = false;
  for (let by = y0 - OVERLAP; by < y0 + changed.h; by += step) {
    for (let bx = x0 - OVERLAP; bx < x0 + changed.w; bx += step) {
      const tx = Math.max(0, Math.min(cw - BLOCK, bx));
      const ty = Math.max(0, Math.min(ch - BLOCK, by));
      const want = to.map((t) => sumOver(t, cw, tx, ty, BLOCK, BLOCK) / area);
      let best = -1;
      let bestCost = Infinity;
      for (let k = 0; k < TRIES_PER_BLOCK; k++) {
        const sx = Math.floor(random() * (cw - BLOCK + 1));
        const sy = Math.floor(random() * (ch - BLOCK + 1));
        if (sumOver(unsafe, cw, sx, sy, BLOCK, BLOCK) > 0) continue;
        if (sumOver(busy, cw, sx, sy, BLOCK, BLOCK) / area > tooBusy) continue;
        let cost = 0;
        for (let c = 0; c < 3; c++) cost += Math.abs(sumOver(from[c], cw, sx, sy, BLOCK, BLOCK) / area - want[c]);
        if (cost < bestCost) ((bestCost = cost), (best = sy * cw + sx));
      }
      // Nothing of a similar colour: better soft than wrong.
      if (best < 0 || bestCost > MAX_COLOUR_GAP) continue;
      placed = true;
      for (let y = 0; y < BLOCK; y++) {
        const wy = Math.min(1, (y + 0.5) / OVERLAP, (BLOCK - y - 0.5) / OVERLAP);
        for (let x = 0; x < BLOCK; x++) {
          const wgt = wy * Math.min(1, (x + 0.5) / OVERLAP, (BLOCK - x - 0.5) / OVERLAP);
          const at = (ty + y) * cw + tx + x;
          acc[at] += detail[best + y * cw + x] * wgt;
          power[at] += wgt * wgt;
        }
      }
    }
  }
  if (!placed) return null;
  // Divided by the root of the squared weights, not their sum: where squares overlap, the grain keeps its strength.
  for (let i = 0; i < acc.length; i++) acc[i] = power[i] > 0 ? acc[i] / Math.sqrt(power[i]) : 0;
  return acc;
}

/** The fill's colour is never moved by more than this (each of red, green, blue, 0 to 255). */
const MAX_COLOUR_SHIFT = 28;

/**
 * Take a colour cast off the fill. The model sometimes answers a shade off, most of all when
 * the marks are a frame around the whole picture (a picture being made larger). The fill just
 * inside the seam and the photo just outside it show much the same things, so the difference
 * between their average colours is the cast; it is taken off the whole fill, within a limit.
 * `filled` is changed in place.
 */
export function matchColour(photo: Float32Array[], filled: Float32Array[], job: FillJob): void {
  const { w: cw, h: ch } = job.crop;
  const reach = Math.max(8, job.grown * 3);
  // Kept pixels near the fill, but not so near that they are smeared with what was there.
  const near = grow(job.made, cw, ch, reach);
  const smeared = grow(job.made, cw, ch, Math.ceil(Math.max(cw, ch) / FILL_SIZE) + 1);
  // Made-up pixels near kept ones: everything made up, less what is deeper in than `reach`.
  const kept = new Uint8Array(cw * ch);
  for (let i = 0; i < kept.length; i++) kept[i] = job.made[i] ? 0 : 1;
  const rim = grow(kept, cw, ch, reach);
  const outside = [0, 0, 0];
  const inside = [0, 0, 0];
  let nOut = 0;
  let nIn = 0;
  for (let i = 0; i < kept.length; i++) {
    if (job.made[i]) {
      if (!rim[i]) continue;
      nIn++;
      for (let c = 0; c < 3; c++) inside[c] += filled[c][i];
    } else if (near[i] && !smeared[i]) {
      nOut++;
      for (let c = 0; c < 3; c++) outside[c] += photo[c][i];
    }
  }
  if (nOut < 64 || nIn < 64) return;
  for (let c = 0; c < 3; c++) {
    const shift = Math.max(-MAX_COLOUR_SHIFT, Math.min(MAX_COLOUR_SHIFT, outside[c] / nOut - inside[c] / nIn));
    if (Math.abs(shift) < 0.5) continue;
    const plane = filled[c];
    for (let i = 0; i < plane.length; i++) plane[i] += shift;
  }
}

/**
 * Put the model's answer (red, green, blue planes, each 0 to 255; 512 × 512 unless `aw` × `ah` says otherwise) into the photo.
 * Only pixels on or just around the marks change; where the photo was see-through and is
 * filled, it becomes solid. A piece larger than 512 pixels gets its fine detail back from the
 * kept pixels around it (see `borrowDetail`).
 */
export function pasteFill(rgba: Uint8ClampedArray, w: number, job: FillJob, answer: Float32Array, aw = FILL_SIZE, ah = FILL_SIZE): void {
  const { x: cx, y: cy, w: cw, h: ch } = job.crop;
  const n = aw * ah;
  const planes = [0, 1, 2].map((c) => resizePlane(answer.subarray(c * n, (c + 1) * n), aw, ah, cw, ch));
  const photo = [0, 1, 2].map((c) => channelOf(rgba, w, cx, cy, cw, ch, c));
  matchColour(photo, planes, job);
  const detail = borrowDetail(photo, planes, job);
  const { changed } = job;
  for (let y = changed.y - cy; y < changed.y - cy + changed.h; y++) {
    for (let x = changed.x - cx; x < changed.x - cx + changed.w; x++) {
      const a = job.blend[y * cw + x];
      if (a <= 0) continue;
      const i = ((cy + y) * w + cx + x) * 4;
      const p = y * cw + x;
      const d = detail ? detail[p] : 0;
      for (let c = 0; c < 3; c++) rgba[i + c] = rgba[i + c] + (planes[c][p] + d - rgba[i + c]) * a;
      rgba[i + 3] = rgba[i + 3] + (255 - rgba[i + 3]) * a;
    }
  }
}
