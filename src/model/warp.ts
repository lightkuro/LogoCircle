/**
 * Warping outlines and colored shapes with the 3 × 3 grid of src/geom/warp.ts.
 *
 * Nothing stays a circle or a rectangle once it is bent, so every warped outline becomes a pen
 * path (an outline made of exact edges stays one, so a word's letters keep their holes), made of
 * cubic pieces: each edge is turned into cubics and each cubic warped by its ends and the warp's
 * slope there, cut smaller only while it strays more than a unit (a tenth of a percent of the
 * board) from the warped original, so a bent circle has about eight points, not dozens. Fills that follow
 * their outlines are worked out again from them, as after any reshape; shapes that stand alone
 * have their own edges warped the same way.
 */
import { cubic, derivC, evalC, subCubic, type Chain, type CubicC, type Edge, type Pt, type Ring } from '@/geom';
import { restGrid, sameGrid, warpMap, type WarpGrid } from '@/geom/warp';
import type { Doc, Guide, PathGuide, PathNode, Shape } from './types';
import { guideCenterline } from './guides';
import { followSet, syncLinks } from './link';

/** The box the grid is laid over: an oriented box in document units, as the selection frame is. */
export interface WarpBox {
  cx: number;
  cy: number;
  w: number;
  h: number;
  rot: number;
}

/** How close a warped piece must stay to the warped original, in document units. */
const TOL = 1;

/**
 * A box to lay the grid over: the selection's, made a little taller (or wider) when it is very
 * thin, so a straight line still has a grid to bend it with.
 */
export function warpBoxOf(f: WarpBox): WarpBox {
  const min = Math.max(4, Math.max(f.w, f.h) * 0.25);
  return { ...f, w: Math.max(f.w, min), h: Math.max(f.h, min) };
}

/** The grid of a box before anything is moved, in document units. */
export function boxGrid(b: WarpBox): Pt[] {
  const c = Math.cos(b.rot);
  const s = Math.sin(b.rot);
  return restGrid((u, v) => {
    const lx = (u - 0.5) * b.w;
    const ly = (v - 0.5) * b.h;
    return { x: b.cx + lx * c - ly * s, y: b.cy + lx * s + ly * c };
  });
}

/** Document point → where the grid takes it. */
export function warpPoint(b: WarpBox, grid: WarpGrid): (p: Pt) => Pt {
  const f = warpMap(grid);
  const c = Math.cos(-b.rot);
  const s = Math.sin(-b.rot);
  return (p) => {
    const dx = p.x - b.cx;
    const dy = p.y - b.cy;
    return f((dx * c - dy * s) / b.w + 0.5, (dx * s + dy * c) / b.h + 0.5);
  };
}

// --- Edges as cubics ---------------------------------------------------------------------------------

const lerp = (a: Pt, b: Pt, t: number): Pt => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
const cubicOf = (p0: Pt, p1: Pt, p2: Pt, p3: Pt): CubicC => cubic(p0.x, p0.y, p1.x, p1.y, p2.x, p2.y, p3.x, p3.y);

/**
 * An edge as cubics, in its own direction. A straight edge and a cubic are exact; an arc is cut
 * into quarter turns or less, each the usual cubic for it (off by under 0.03% of the radius).
 */
export function edgeCubics(e: Edge): CubicC[] {
  const c = e.c;
  switch (c.k) {
    case 'L': {
      const a = evalC(c, e.t0);
      const b = evalC(c, e.t1);
      return [cubicOf(a, lerp(a, b, 1 / 3), lerp(a, b, 2 / 3), b)];
    }
    case 'C':
      return [subCubic(c, e.t0, e.t1)];
    case 'E': {
      const span = e.t1 - e.t0;
      const n = Math.max(1, Math.ceil(Math.abs(span) / (Math.PI / 2) - 1e-9));
      const out: CubicC[] = [];
      for (let i = 0; i < n; i++) {
        const a = e.t0 + (span * i) / n;
        const b = e.t0 + (span * (i + 1)) / n;
        const k = (4 / 3) * Math.tan((b - a) / 4);
        const p0 = evalC(c, a);
        const p3 = evalC(c, b);
        const d0 = derivC(c, a);
        const d3 = derivC(c, b);
        out.push(cubicOf(p0, { x: p0.x + k * d0.x, y: p0.y + k * d0.y }, { x: p3.x - k * d3.x, y: p3.y - k * d3.y }, p3));
      }
      return out;
    }
  }
}

const pts = (c: CubicC): [Pt, Pt, Pt, Pt] => [
  { x: c.x0, y: c.y0 },
  { x: c.x1, y: c.y1 },
  { x: c.x2, y: c.y2 },
  { x: c.x3, y: c.y3 },
];

/** Where the warp takes a short step `v` from `p`: the step through the warp's slope at `p`. */
function stepAt(f: (p: Pt) => Pt, p: Pt, v: Pt): Pt {
  const e = 1e-4;
  const a = f({ x: p.x + v.x * e, y: p.y + v.y * e });
  const b = f({ x: p.x - v.x * e, y: p.y - v.y * e });
  return { x: (a.x - b.x) / (2 * e), y: (a.y - b.y) / (2 * e) };
}

/**
 * A cubic through the warp. Its ends are warped, and its handles turned and stretched as the warp
 * turns and stretches things there, so the warped piece leaves and arrives in the right direction
 * at the right speed; it is cut in two only while it strays more than `tol` from the warped
 * original. Pieces that met smoothly still meet smoothly.
 */
export function warpCubic(c: CubicC, f: (p: Pt) => Pt, out: CubicC[] = [], tol = TOL, depth = 0): CubicC[] {
  const [p0, p1, p2, p3] = pts(c);
  const q0 = f(p0);
  const q3 = f(p3);
  const d0 = stepAt(f, p0, { x: p1.x - p0.x, y: p1.y - p0.y });
  const d3 = stepAt(f, p3, { x: p3.x - p2.x, y: p3.y - p2.y });
  const m = cubicOf(q0, { x: q0.x + d0.x, y: q0.y + d0.y }, { x: q3.x - d3.x, y: q3.y - d3.y }, q3);
  let worst = 0;
  if (depth < 10) {
    for (const t of [0.2, 0.4, 0.5, 0.6, 0.8]) {
      const want = f(evalC(c, t));
      const got = evalC(m, t);
      worst = Math.max(worst, Math.hypot(want.x - got.x, want.y - got.y));
    }
  }
  if (worst <= tol) {
    out.push(m);
    return out;
  }
  warpCubic(subCubic(c, 0, 0.5), f, out, tol, depth + 1);
  warpCubic(subCubic(c, 0.5, 1), f, out, tol, depth + 1);
  return out;
}

const asEdge = (c: CubicC): Edge => ({ c, t0: 0, t1: 1 });

/** A chain's edges through the warp, as cubic edges. */
function warpEdges(edges: readonly Edge[], f: (p: Pt) => Pt, tol = TOL): CubicC[] {
  const out: CubicC[] = [];
  for (const e of edges) for (const c of edgeCubics(e)) warpCubic(c, f, out, tol);
  return out;
}

/** Pen-path points for a run of cubics, each ending where the next begins. */
function nodesOf(pieces: CubicC[], closed: boolean): PathNode[] {
  const nodes: PathNode[] = [];
  const n = pieces.length;
  for (let i = 0; i < n; i++) {
    const c = pieces[i]!;
    const prev = i > 0 ? pieces[i - 1] : closed ? pieces[n - 1] : undefined;
    nodes.push({ x: c.x0, y: c.y0, ox: c.x1, oy: c.y1, ...(prev ? { ix: prev.x2, iy: prev.y2 } : null) });
  }
  if (!closed && n) {
    const last = pieces[n - 1]!;
    nodes.push({ x: last.x3, y: last.y3, ix: last.x2, iy: last.y2 });
  }
  return nodes;
}

/** Can this outline be warped? One unbroken outline; cut lines (the dashed ones) stay as they are. */
export function canWarpGuide(g: Guide): boolean {
  if (g.type === 'line' && g.cut) return false;
  return guideCenterline(g).length === 1;
}

/** An outline through the warp: a pen path (exact edges stay exact edges), same id, thickness and band. */
export function warpGuide(g: Guide, f: (p: Pt) => Pt): Guide {
  if (!canWarpGuide(g)) return g;
  const chain: Chain = guideCenterline(g)[0]!;
  const pieces = warpEdges(chain.edges, f);
  if (!pieces.length) return g;
  const width = g.width ?? 0;
  const band = g.type === 'line' ? undefined : g.band;
  const common = { id: g.id, hidden: g.hidden, locked: g.locked, name: g.name, group: g.group, width, band };
  if (g.type === 'edges') return { ...common, type: 'edges', edges: pieces.map(asEdge), closed: chain.closed };
  const path: PathGuide = { ...common, type: 'path', nodes: nodesOf(pieces, chain.closed), closed: chain.closed };
  return path;
}

/** A colored shape's own edges through the warp. */
export function warpRings(rings: readonly Ring[], f: (p: Pt) => Pt): Ring[] {
  return rings.map((r) => warpEdges(r, f).map(asEdge));
}

/**
 * The document with `ids` warped: `box` is where the grid started, `grid` where its points are
 * now. Photos are left alone. Fills that follow the warped outlines are worked out again. A grid
 * that is still straight gives back `doc` itself.
 */
export function warpItems(doc: Doc, ids: Iterable<string>, box: WarpBox, grid: WarpGrid): Doc {
  // A straight grid bends nothing: the items stay as they were (a circle stays a circle).
  if (sameGrid(grid, boxGrid(box), 1e-9)) return doc;
  const set = followSet(doc, ids);
  const f = warpPoint(box, grid);
  const groups = new Set<string>();
  const guides = doc.guides.map((g) => {
    if (!set.has(g.id)) return g;
    const next = warpGuide(g, f);
    if (next !== g && g.group) groups.add(g.group);
    return next;
  });
  const shapes = doc.shapes.map((s): Shape => {
    if (!set.has(s.id)) return s;
    if (s.group) groups.add(s.group);
    // Bent on its own, a fill no longer follows outlines; its box starts upright again.
    return { ...s, rings: warpRings(s.rings, f), rot: undefined, from: undefined };
  });
  // A word that is bent can no longer be retyped.
  let g2 = doc.groups;
  for (const id of groups) {
    const g = g2[id];
    if (g?.text?.pristine) {
      if (g2 === doc.groups) g2 = { ...g2 };
      g2[id] = { ...g, text: { ...g.text, pristine: false } };
    }
  }
  const next: Doc = { ...doc, guides, shapes, groups: g2, updatedAt: Date.now() };
  return syncLinks(doc, next);
}

/** Whether anything in `ids` can be warped (outlines or colored shapes, not only photos). */
export function warpable(doc: Doc, ids: readonly string[]): string[] {
  return ids.filter((id) => doc.shapes.some((s) => s.id === id) || doc.guides.some((g) => g.id === id && canWarpGuide(g)));
}
