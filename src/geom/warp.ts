/**
 * Warp: bending a picture or an outline by dragging the points of a 3 × 3 grid laid over it.
 * Used by both apps (LogoCircle's outlines, PhotoCircle Mix's layers).
 *
 * The four corners set a perspective, so straight lines stay straight (a flat picture seen at an
 * angle). The other five points (the middle of each side and the centre) bend on top of that:
 * each is kept as how far it was pulled from where the perspective alone would put it, and those
 * pulls are spread smoothly over the whole grid. So moving a corner keeps the bends, and pulling
 * the middle of a side out makes that side an arc.
 *
 * Points are in whatever space the caller works in; (u, v) runs over the unit square, (0, 0) at the
 * first point and (1, 1) at the last.
 */
import type { Pt } from './types';

/** Nine points, row by row: top left, top, top right, left, centre, right, bottom left, bottom, bottom right. */
export type WarpGrid = readonly Pt[];

/** Where each grid point sits in the unit square. */
export const WARP_UV: readonly (readonly [number, number])[] = [0, 1, 2].flatMap((j) => [0, 1, 2].map((i) => [i / 2, j / 2] as const));

/** Grid points that are corners (they set the perspective) rather than bends. */
export const WARP_CORNERS = [0, 2, 8, 6] as const;
export const isWarpCorner = (i: number): boolean => i === 0 || i === 2 || i === 6 || i === 8;

/** The grid of a box that is not warped: `at(u, v)` places a point of the unit square. */
export function restGrid(at: (u: number, v: number) => Pt): Pt[] {
  return WARP_UV.map(([u, v]) => at(u, v));
}

type Map2 = (u: number, v: number) => Pt;

/**
 * The unit square onto four corners (top left, top right, bottom right, bottom left) in
 * perspective. A quad that is not convex has no perspective that fits: it is spread evenly instead.
 */
export function perspective(q: readonly [Pt, Pt, Pt, Pt]): Map2 {
  const [p0, p1, p2, p3] = q;
  const bilinear: Map2 = (u, v) => ({
    x: (1 - u) * (1 - v) * p0.x + u * (1 - v) * p1.x + u * v * p2.x + (1 - u) * v * p3.x,
    y: (1 - u) * (1 - v) * p0.y + u * (1 - v) * p1.y + u * v * p2.y + (1 - u) * v * p3.y,
  });
  if (!convex(q)) return bilinear;
  const sx = p0.x - p1.x + p2.x - p3.x;
  const sy = p0.y - p1.y + p2.y - p3.y;
  let g = 0;
  let h = 0;
  if (Math.abs(sx) > 1e-12 || Math.abs(sy) > 1e-12) {
    const dx1 = p1.x - p2.x;
    const dx2 = p3.x - p2.x;
    const dy1 = p1.y - p2.y;
    const dy2 = p3.y - p2.y;
    const den = dx1 * dy2 - dx2 * dy1;
    if (Math.abs(den) < 1e-12) return bilinear;
    g = (sx * dy2 - dx2 * sy) / den;
    h = (dx1 * sy - sx * dy1) / den;
  }
  const a = p1.x - p0.x + g * p1.x;
  const b = p3.x - p0.x + h * p3.x;
  const d = p1.y - p0.y + g * p1.y;
  const e = p3.y - p0.y + h * p3.y;
  return (u, v) => {
    const w = g * u + h * v + 1;
    return { x: (a * u + b * v + p0.x) / w, y: (d * u + e * v + p0.y) / w };
  };
}

function convex(q: readonly Pt[]): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i];
    const b = q[(i + 1) % 4];
    const c = q[(i + 2) % 4];
    const z = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(z) < 1e-9) return false;
    const s = Math.sign(z);
    if (sign && s !== sign) return false;
    sign = s;
  }
  return true;
}

const cornersOf = (g: WarpGrid): [Pt, Pt, Pt, Pt] => [g[0], g[2], g[8], g[6]];

// Quadratic pieces through 0, ½ and 1: each is 1 at its own point and 0 at the other two.
const L0 = (t: number): number => 2 * (t - 0.5) * (t - 1);
const L1 = (t: number): number => -4 * t * (t - 1);
const L2 = (t: number): number => 2 * t * (t - 0.5);
const LS = [L0, L1, L2];

/** How far each grid point is from where the corners' perspective alone puts it (corners: nothing). */
function pulls(g: WarpGrid, base: Map2): Pt[] {
  return g.map((p, i) => {
    if (isWarpCorner(i)) return { x: 0, y: 0 };
    const [u, v] = WARP_UV[i];
    const b = base(u, v);
    return { x: p.x - b.x, y: p.y - b.y };
  });
}

/** The warp as a map from the unit square. It passes through all nine grid points. */
export function warpMap(g: WarpGrid): Map2 {
  const base = perspective(cornersOf(g));
  const d = pulls(g, base);
  const bent = d.some((p) => p.x !== 0 || p.y !== 0);
  if (!bent) return base;
  return (u, v) => {
    const p = base(u, v);
    let x = p.x;
    let y = p.y;
    for (let j = 0; j < 3; j++) {
      const lv = LS[j](v);
      for (let i = 0; i < 3; i++) {
        const k = d[j * 3 + i];
        if (k.x === 0 && k.y === 0) continue;
        const w = LS[i](u) * lv;
        x += w * k.x;
        y += w * k.y;
      }
    }
    return { x, y };
  };
}

/**
 * Move one grid point. A corner takes the bends with it (each bend stays as far from the new
 * perspective as it was from the old); any other point just moves.
 */
export function moveWarpPoint(g: WarpGrid, index: number, to: Pt): Pt[] {
  const next = g.map((p, i) => (i === index ? to : p));
  if (!isWarpCorner(index)) return next;
  const d = pulls(g, perspective(cornersOf(g)));
  const base = perspective(cornersOf(next));
  return next.map((p, i) => {
    if (isWarpCorner(i)) return p;
    const [u, v] = WARP_UV[i];
    const b = base(u, v);
    return { x: b.x + d[i].x, y: b.y + d[i].y };
  });
}

/** Whether the grid is still exactly `rest` (nothing to do). */
export function sameGrid(a: WarpGrid, b: WarpGrid, eps = 1e-6): boolean {
  return a.length === b.length && a.every((p, i) => Math.abs(p.x - b[i].x) <= eps && Math.abs(p.y - b[i].y) <= eps);
}

/** Points of the warp at n × n steps, row by row ((n + 1)² of them), for drawing a mesh. */
export function warpSamples(g: WarpGrid, n: number): Pt[] {
  const f = warpMap(g);
  const out: Pt[] = [];
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) out.push(f(i / n, j / n));
  return out;
}

/** The box around the warped square (sampled, so a bulge past the grid points is counted). */
export function warpBounds(g: WarpGrid, n = 32): { x: number; y: number; w: number; h: number } {
  const pts = warpSamples(g, n);
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const p of pts) {
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x);
    y1 = Math.max(y1, p.y);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/**
 * The curves of the grid as seen after warping, for drawing over the work: `lines` rows and as
 * many columns, each as a list of points.
 */
export function warpLines(g: WarpGrid, lines = 3, steps = 24): Pt[][] {
  const f = warpMap(g);
  const out: Pt[][] = [];
  for (let k = 0; k <= lines; k++) {
    const t = k / lines;
    const row: Pt[] = [];
    const col: Pt[] = [];
    for (let s = 0; s <= steps; s++) {
      row.push(f(s / steps, t));
      col.push(f(t, s / steps));
    }
    out.push(row, col);
  }
  return out;
}
