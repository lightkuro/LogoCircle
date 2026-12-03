import { describe, expect, it } from 'vitest';
import { evalC, ringArea } from '@/geom/carrier';
import { rectChain, roundedPolygonChain } from '@/geom/build';
import type { Edge, LineC, Pt } from '@/geom/types';
import { guideCenterline, rectToPoly } from './guides';
import type { RectGuide } from './types';

/** How sharply an edge bends at one of its ends, from three points close together. */
function bendAt(e: Edge, end: 0 | 1): number {
  const h = 1e-3;
  const t = end === 0 ? e.t0 : e.t1;
  const dir = end === 0 ? Math.sign(e.t1 - e.t0) : -Math.sign(e.t1 - e.t0);
  const [a, b, c] = [0, 1, 2].map((k) => evalC(e.c, t + dir * h * k)) as [Pt, Pt, Pt];
  const ab = Math.hypot(b.x - a.x, b.y - a.y);
  const bc = Math.hypot(c.x - b.x, c.y - b.y);
  const ca = Math.hypot(a.x - c.x, a.y - c.y);
  const area2 = Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
  return (2 * area2) / (ab * bc * ca);
}

const square: Pt[] = [
  { x: 0, y: 0 },
  { x: 400, y: 0 },
  { x: 400, y: 400 },
  { x: 0, y: 400 },
];
const kinds = (edges: Edge[]): string => edges.map((e) => e.c.k).join('');

describe('G2 smooth corners', () => {
  it('ease into the same circle: a curve, the arc, a curve', () => {
    const plain = roundedPolygonChain(square, [60, 60, 60, 60]);
    const smooth = roundedPolygonChain(square, [60, 60, 60, 60], true);
    expect(plain.edges.length).toBe(8);
    expect(smooth.edges.length).toBe(16);
    // Each corner: line, curve, arc, curve.
    expect(kinds(smooth.edges).replace(/LCEC/g, '')).toBe('');
    const arcs = smooth.edges.filter((e) => e.c.k === 'E');
    for (const a of arcs) expect(Math.abs(a.t1 - a.t0)).toBeCloseTo((Math.PI / 2) * 0.4, 6);
    // The corner is cut exactly as deep as the plain arc cuts it: the middle of the arc is the same point.
    const mid = (e: Edge): Pt => evalC(e.c, (e.t0 + e.t1) / 2);
    const plainArcs = plain.edges.filter((e) => e.c.k === 'E');
    arcs.forEach((a, i) => {
      expect(mid(a).x).toBeCloseTo(mid(plainArcs[i]!).x, 6);
      expect(mid(a).y).toBeCloseTo(mid(plainArcs[i]!).y, 6);
    });
  });

  it('never jump in how sharply they bend', () => {
    const { edges } = roundedPolygonChain(square, [60, 60, 60, 60], true);
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i]!;
      if (e.c.k !== 'C') continue;
      const first = edges[(i + 1) % edges.length]!.c.k === 'E';
      // The end on the side has no bend; the end on the circle bends as the circle does (1/60).
      expect(bendAt(e, first ? 0 : 1)).toBeLessThan(2e-4);
      expect(bendAt(e, first ? 1 : 0)).toBeCloseTo(1 / 60, 3);
    }
    // A plain arc jumps from 0 to 1/60 where it leaves the side.
    const plain = roundedPolygonChain(square, [60, 60, 60, 60]).edges.find((e) => e.c.k === 'E')!;
    expect(bendAt(plain, 0)).toBeCloseTo(1 / 60, 4);
  });

  it('start further back along the side, and stop at half a side', () => {
    const start = (r: number, smooth: boolean): number => (roundedPolygonChain(square, [r, r, r, r], smooth).edges.find((e) => e.c.k === 'L')!.c as LineC).x0;
    // A right angle: the plain arc starts one radius from the corner, the smooth one about a third more.
    expect(start(60, false)).toBeCloseTo(60, 6);
    expect(start(60, true) / 60).toBeGreaterThan(1.25);
    expect(start(60, true) / 60).toBeLessThan(1.45);
    // Asked for more than fits: no straight side is left, and the shape is still closed and whole.
    const full = roundedPolygonChain(square, [400, 400, 400, 400], true);
    expect(kinds(full.edges)).toBe('CECCECCECCEC');
    const area = Math.abs(ringArea(full.edges, 0.05));
    // Rounder than the square, fuller than the circle that fits in it.
    expect(area).toBeLessThan(400 * 400);
    expect(area).toBeGreaterThan(Math.PI * 200 * 200);
  });

  it('work on any corner, and on rectangles as on polygons', () => {
    const tri: Pt[] = [
      { x: 200, y: 0 },
      { x: 400, y: 346.41 },
      { x: 0, y: 346.41 },
    ];
    const t = roundedPolygonChain(tri, [30, 30, 30], true);
    expect(kinds(t.edges)).toBe('LCECLCECLCEC');
    for (const e of t.edges) if (e.c.k === 'E') expect(Math.abs(e.t1 - e.t0)).toBeCloseTo(((Math.PI * 2) / 3) * 0.4, 5);
    const rect: RectGuide = { id: 'r', type: 'rect', cx: 200, cy: 200, w: 400, h: 400, rot: 0, radius: 60, smooth: true };
    const viaRect = guideCenterline(rect)[0]!;
    expect(viaRect.edges.length).toBe(16);
    expect(Math.abs(ringArea(viaRect.edges, 0.05))).toBeCloseTo(Math.abs(ringArea(rectChain(200, 200, 400, 400, 0, 60, true).edges, 0.05)), 3);
    // Turning a rectangle into free points keeps the choice.
    expect(rectToPoly(rect).smooth).toBe(true);
    expect(guideCenterline({ ...rect, smooth: undefined })[0]!.edges.length).toBe(8);
  });
});
