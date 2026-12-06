/**
 * Warp for layers: the picture redrawn through the bent grid of src/geom/warp.ts.
 *
 * The grid is cut into small triangles; inside each one the bend is near enough flat to treat as
 * one stretch. Every pixel of the result is found in exactly one triangle and read back from the
 * picture there (blended between the four nearest pixels), so there are no seams between
 * triangles. Pixels just outside the edge are read too, from just outside the picture, which
 * softens the edge instead of leaving it jagged.
 */
import type { Mat } from './model';

type Pt = { x: number; y: number };

export interface Pixels {
  data: Uint8ClampedArray;
  w: number;
  h: number;
}

/** How finely the grid is cut: cells per side. */
export const WARP_STEPS = 32;

/**
 * Redraw `src` through `map`, which takes a point of the unit square ((0, 0) is the picture's top
 * left corner, (1, 1) its bottom right) to where it lands in the result, in the result's pixels.
 */
export function warpPixels(src: Pixels, map: (u: number, v: number) => Pt, ow: number, oh: number, n = WARP_STEPS): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(ow * oh * 4);
  const taken = new Uint8Array(ow * oh);
  const dst: Pt[] = [];
  const from: Pt[] = [];
  for (let j = 0; j <= n; j++)
    for (let i = 0; i <= n; i++) {
      dst.push(map(i / n, j / n));
      from.push({ x: (i / n) * src.w, y: (j / n) * src.h });
    }
  const tris: [number, number, number][] = [];
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const a = j * (n + 1) + i;
      tris.push([a, a + 1, a + n + 2], [a, a + n + 2, a + n + 1]);
    }
  // First what lies inside the grid, then a pixel's width round its edge.
  for (const reach of [0, 1]) for (const [a, b, c] of tris) fill(src, out, taken, ow, oh, dst[a], dst[b], dst[c], from[a], from[b], from[c], reach);
  return out;
}

function fill(src: Pixels, out: Uint8ClampedArray, taken: Uint8Array, ow: number, oh: number, A: Pt, B: Pt, C: Pt, a: Pt, b: Pt, c: Pt, reach: number): void {
  const d = (B.y - C.y) * (A.x - C.x) + (C.x - B.x) * (A.y - C.y);
  if (Math.abs(d) < 1e-9) return;
  // A weight times these is the distance in pixels from the side facing that corner.
  const kA = Math.abs(d) / (Math.hypot(B.x - C.x, B.y - C.y) || 1);
  const kB = Math.abs(d) / (Math.hypot(A.x - C.x, A.y - C.y) || 1);
  const kC = Math.abs(d) / (Math.hypot(A.x - B.x, A.y - B.y) || 1);
  const x0 = Math.max(0, Math.floor(Math.min(A.x, B.x, C.x) - reach));
  const x1 = Math.min(ow - 1, Math.ceil(Math.max(A.x, B.x, C.x) + reach));
  const y0 = Math.max(0, Math.floor(Math.min(A.y, B.y, C.y) - reach));
  const y1 = Math.min(oh - 1, Math.ceil(Math.max(A.y, B.y, C.y) + reach));
  const eps = reach ? -reach : -1e-9;
  for (let py = y0; py <= y1; py++) {
    const y = py + 0.5;
    for (let px = x0; px <= x1; px++) {
      const at = py * ow + px;
      if (taken[at]) continue;
      const x = px + 0.5;
      const l0 = ((B.y - C.y) * (x - C.x) + (C.x - B.x) * (y - C.y)) / d;
      const l1 = ((C.y - A.y) * (x - C.x) + (A.x - C.x) * (y - C.y)) / d;
      const l2 = 1 - l0 - l1;
      if (l0 * kA < eps || l1 * kB < eps || l2 * kC < eps) continue;
      taken[at] = 1;
      sample(src, l0 * a.x + l1 * b.x + l2 * c.x, l0 * a.y + l1 * b.y + l2 * c.y, out, at * 4);
    }
  }
}

/** The picture at (sx, sy), blended between the four nearest pixels; outside it is clear. */
function sample(src: Pixels, sx: number, sy: number, out: Uint8ClampedArray, o: number): void {
  const x = sx - 0.5;
  const y = sy - 0.5;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  let A = 0;
  let R = 0;
  let G = 0;
  let B = 0;
  for (let k = 0; k < 4; k++) {
    const tx = ix + (k & 1);
    const ty = iy + (k >> 1);
    if (tx < 0 || ty < 0 || tx >= src.w || ty >= src.h) continue;
    const w = (k & 1 ? fx : 1 - fx) * (k >> 1 ? fy : 1 - fy);
    if (w === 0) continue;
    const i = (ty * src.w + tx) * 4;
    const al = src.data[i + 3] * w;
    A += al;
    R += src.data[i] * al;
    G += src.data[i + 1] * al;
    B += src.data[i + 2] * al;
  }
  if (A <= 0) return;
  out[o] = R / A;
  out[o + 1] = G / A;
  out[o + 2] = B / A;
  out[o + 3] = A;
}

/** The stretch that takes triangle a, b, c onto A, B, C (for drawing the warp on screen while it is changed). */
export function triangleMatrix(a: Pt, b: Pt, c: Pt, A: Pt, B: Pt, C: Pt): Mat | null {
  const den = (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y);
  if (Math.abs(den) < 1e-12) return null;
  const m0 = ((B.x - A.x) * (c.y - a.y) - (C.x - A.x) * (b.y - a.y)) / den;
  const m2 = ((C.x - A.x) * (b.x - a.x) - (B.x - A.x) * (c.x - a.x)) / den;
  const m1 = ((B.y - A.y) * (c.y - a.y) - (C.y - A.y) * (b.y - a.y)) / den;
  const m3 = ((C.y - A.y) * (b.x - a.x) - (B.y - A.y) * (c.x - a.x)) / den;
  return [m0, m1, m2, m3, A.x - m0 * a.x - m2 * a.y, A.y - m1 * a.x - m3 * a.y];
}
