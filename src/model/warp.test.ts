import { describe, expect, it } from 'vitest';
import { faceAt } from '@/engine';
import { arcEdge, ellipseEdge, evalC, lineEdge, ringArea, ringsBBox, type Pt } from '@/geom';
import { moveWarpPoint } from '@/geom/warp';
import { newDoc } from './doc';
import { guideCenterline } from './guides';
import { buildDocArrangement, paintFaces } from './paint';
import type { Doc, Guide, Shape } from './types';
import { boxGrid, edgeCubics, warpBoxOf, warpItems, warpPoint, type WarpBox } from './warp';

const circle = (id: string, cx: number, cy: number, r: number): Guide => ({ id, type: 'ellipse', cx, cy, rx: r, ry: r, rot: 0, width: 0 });
const dist = (a: Pt, b: Pt): number => Math.hypot(a.x - b.x, a.y - b.y);
const area = (s: Shape): number => Math.abs(s.rings.reduce((a, r) => a + ringArea(r, 0.01), 0));

/** Points along a guide's outline, `n` per edge. */
function along(g: Guide, n = 16): Pt[] {
  const out: Pt[] = [];
  for (const e of guideCenterline(g)[0]!.edges) for (let i = 0; i <= n; i++) out.push(evalC(e.c, e.t0 + ((e.t1 - e.t0) * i) / n));
  return out;
}

/** How far points are from a circle. */
const offCircle = (points: Pt[], cx: number, cy: number, r: number): number => Math.max(...points.map((p) => Math.abs(Math.hypot(p.x - cx, p.y - cy) - r)));

/** How far the points are from the nearest point of a dense sampling of `g`. */
function farthest(points: Pt[], g: Guide): number {
  const dense = along(g, 400);
  return Math.max(...points.map((p) => Math.min(...dense.map((q) => dist(p, q)))));
}

describe('edges as cubics', () => {
  it('a straight edge is exact', () => {
    const e = lineEdge(10, 20, 110, 70);
    const [c] = edgeCubics(e);
    for (const t of [0, 0.3, 0.5, 1]) expect(dist(evalC(c!, t), evalC(e.c, t))).toBeLessThan(1e-9);
  });

  it('a circle becomes four quarter turns that stay on it', () => {
    const e = ellipseEdge(0, 0, 100, 100);
    const pieces = edgeCubics(e);
    expect(pieces).toHaveLength(4);
    for (const c of pieces) for (let t = 0; t <= 1; t += 0.05) expect(Math.abs(Math.hypot(evalC(c, t).x, evalC(c, t).y) - 100)).toBeLessThan(0.03);
  });

  it('an arc walked backwards keeps its direction', () => {
    const e = arcEdge(0, 0, 50, Math.PI, 0);
    const pieces = edgeCubics(e);
    expect(pieces).toHaveLength(2);
    expect(dist({ x: pieces[0]!.x0, y: pieces[0]!.y0 }, evalC(e.c, e.t0))).toBeLessThan(1e-9);
    const last = pieces[pieces.length - 1]!;
    expect(dist({ x: last.x3, y: last.y3 }, evalC(e.c, e.t1))).toBeLessThan(1e-9);
  });
});

describe('warping a logo', () => {
  const box: WarpBox = warpBoxOf({ cx: 500, cy: 500, w: 400, h: 400, rot: 0 });

  it('leaves things as they are while the grid is untouched (a circle stays a circle)', () => {
    const doc: Doc = { ...newDoc(), guides: [circle('c', 500, 500, 200)] };
    expect(warpItems(doc, ['c'], box, boxGrid(box))).toBe(doc);
  });

  it('turns a circle into a path that stays on it when the grid only slides', () => {
    const doc: Doc = { ...newDoc(), guides: [circle('c', 500, 500, 200)] };
    const next = warpItems(
      doc,
      ['c'],
      box,
      boxGrid(box).map((p) => ({ x: p.x + 30, y: p.y })),
    );
    const g = next.guides[0]!;
    expect(g.type).toBe('path');
    expect(offCircle(along(g), 530, 500, 200)).toBeLessThan(0.1);
  });

  it('puts a warped circle where the grid takes it', () => {
    const doc: Doc = { ...newDoc(), guides: [circle('c', 500, 500, 200)] };
    // pull the top's middle up, and one corner out
    let grid = moveWarpPoint(boxGrid(box), 1, { x: 500, y: 220 });
    grid = moveWarpPoint(grid, 8, { x: 760, y: 740 });
    const next = warpItems(doc, ['c'], box, grid);
    const g = next.guides[0]!;
    expect(g.type === 'path' && g.closed).toBe(true);
    const f = warpPoint(box, grid);
    const want = along(doc.guides[0]!, 64).map(f);
    // every warped point of the circle lies on the new outline, and the top went up
    expect(farthest(want, g)).toBeLessThan(1.05);
    expect(ringsBBox(guideCenterline(g).map((c) => c.edges)).y).toBeLessThan(290);
  });

  it('a bent circle has few points, and bending it again adds few more', () => {
    const doc: Doc = { ...newDoc(), guides: [circle('c', 500, 500, 200)] };
    let grid = moveWarpPoint(boxGrid(box), 1, { x: 520, y: 200 });
    grid = moveWarpPoint(grid, 8, { x: 780, y: 760 });
    const once = warpItems(doc, ['c'], box, grid);
    const count = (d: Doc): number => {
      const g = d.guides[0]!;
      return g.type === 'path' ? g.nodes.length : 0;
    };
    expect(count(once)).toBeGreaterThanOrEqual(4);
    expect(count(once)).toBeLessThanOrEqual(12);
    const twice = warpItems(once, ['c'], box, moveWarpPoint(boxGrid(box), 7, { x: 480, y: 760 }));
    expect(count(twice)).toBeLessThanOrEqual(count(once) + 4);
    // and the points still meet smoothly: each handle pair stays in line through its point
    const g = once.guides[0]!;
    if (g.type !== 'path') throw new Error('not a path');
    for (const n of g.nodes) {
      const a = Math.atan2(n.oy! - n.y, n.ox! - n.x);
      const b = Math.atan2(n.y - n.iy!, n.x - n.ix!);
      expect(Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)))).toBeLessThan(0.01);
    }
  });

  it('keeps a turned box turned', () => {
    const turned: WarpBox = { ...box, rot: Math.PI / 6 };
    const doc: Doc = { ...newDoc(), guides: [circle('c', 500, 500, 150)] };
    const next = warpItems(doc, ['c'], turned, boxGrid(turned));
    expect(offCircle(along(next.guides[0]!), 500, 500, 150)).toBeLessThan(0.1);
  });

  it('a fill follows its warped outline', () => {
    let doc: Doc = { ...newDoc(), guides: [circle('c', 500, 500, 150)] };
    const arr = buildDocArrangement(doc, true);
    doc = paintFaces(doc, arr, [faceAt(arr, { x: 500, y: 500 })], 0);
    const before = area(doc.shapes[0]!);
    const grid = moveWarpPoint(boxGrid(box), 5, { x: 900, y: 500 });
    const next = warpItems(doc, ['c'], box, grid);
    expect(next.shapes).toHaveLength(1);
    expect(next.shapes[0]!.from).toBeTruthy();
    expect(area(next.shapes[0]!)).toBeGreaterThan(before * 1.1);
  });

  it('a shape on its own is bent with its edges', () => {
    const shape: Shape = { id: 's', rings: guideCenterline(circle('x', 500, 500, 100)).map((c) => c.edges), fill: 0 };
    const doc: Doc = { ...newDoc(), shapes: [shape] };
    const grid = moveWarpPoint(boxGrid(box), 7, { x: 500, y: 900 });
    const next = warpItems(doc, ['s'], box, grid);
    expect(ringsBBox(next.shapes[0]!.rings).h).toBeGreaterThan(205);
    expect(next.shapes[0]!.rings[0]!.every((e) => e.c.k === 'C')).toBe(true);
  });

  it('a word that is bent can no longer be retyped', () => {
    const shape: Shape = { id: 's', rings: guideCenterline(circle('x', 500, 500, 100)).map((c) => c.edges), fill: 0, group: 'w' };
    const doc: Doc = {
      ...newDoc(),
      shapes: [shape],
      groups: { w: { id: 'w', kind: 'text', text: { value: 'o', fontId: 'x', size: 100, spacing: 0, fill: 0, m: [1, 0, 0, 1, 0, 0], pristine: true } } },
    };
    const next = warpItems(doc, ['s'], box, moveWarpPoint(boxGrid(box), 4, { x: 520, y: 520 }));
    expect(next.groups.w!.text!.pristine).toBe(false);
  });
});
