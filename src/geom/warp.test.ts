import { describe, expect, it } from 'vitest';
import { moveWarpPoint, perspective, restGrid, WARP_UV, warpBounds, warpMap } from './warp';
import type { Pt } from './types';

const box = (x: number, y: number, w: number, h: number): Pt[] => restGrid((u, v) => ({ x: x + w * u, y: y + h * v }));
const close = (a: Pt, b: Pt, eps = 1e-6): void => {
  expect(Math.abs(a.x - b.x)).toBeLessThan(eps);
  expect(Math.abs(a.y - b.y)).toBeLessThan(eps);
};
const cross = (a: Pt, b: Pt, c: Pt): number => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);

describe('warp', () => {
  it('leaves a box that is not warped as it is', () => {
    const g = box(10, 20, 200, 100);
    const f = warpMap(g);
    for (const [u, v] of [
      [0.3, 0.7],
      [0.9, 0.1],
      [0.5, 0.5],
    ])
      close(f(u, v), { x: 10 + 200 * u, y: 20 + 100 * v });
  });

  it('passes through all nine points', () => {
    let g = box(0, 0, 100, 100);
    g = moveWarpPoint(g, 0, { x: 20, y: 10 });
    g = moveWarpPoint(g, 1, { x: 50, y: -30 });
    g = moveWarpPoint(g, 4, { x: 60, y: 45 });
    g = moveWarpPoint(g, 8, { x: 130, y: 90 });
    const f = warpMap(g);
    WARP_UV.forEach(([u, v], i) => close(f(u, v), g[i]));
  });

  it('keeps straight lines straight when only corners move (perspective)', () => {
    const q: [Pt, Pt, Pt, Pt] = [
      { x: 0, y: 0 },
      { x: 100, y: 20 },
      { x: 90, y: 80 },
      { x: 10, y: 100 },
    ];
    const f = perspective(q);
    close(f(0, 0), q[0]);
    close(f(1, 0), q[1]);
    close(f(1, 1), q[2]);
    close(f(0, 1), q[3]);
    // Three points on one line of the square stay on one line.
    const a = f(0.1, 0.2);
    const b = f(0.5, 0.5);
    const c = f(0.9, 0.8);
    expect(Math.abs(cross(a, b, c))).toBeLessThan(1e-6);
  });

  it('moves the bends with a corner', () => {
    let g = box(0, 0, 100, 100);
    g = moveWarpPoint(g, 1, { x: 50, y: -20 });
    const before = { x: g[1].x - (g[0].x + g[2].x) / 2, y: g[1].y - (g[0].y + g[2].y) / 2 };
    g = moveWarpPoint(g, 2, { x: 140, y: 0 });
    // The top is still pulled up from the straight line between its corners.
    expect(g[1].y).toBeLessThan(-15);
    expect(before.y).toBeCloseTo(-20);
  });

  it('spreads a quad that is not convex evenly instead of in perspective', () => {
    const g = moveWarpPoint(box(0, 0, 100, 100), 8, { x: 20, y: 20 });
    const f = warpMap(g);
    for (let i = 0; i <= 10; i++) {
      const p = f(i / 10, i / 10);
      expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
      expect(Math.abs(p.x)).toBeLessThan(200);
    }
  });

  it('measures a bulge past the grid points', () => {
    const g = moveWarpPoint(box(0, 0, 100, 100), 1, { x: 50, y: -40 });
    expect(warpBounds(g).y).toBeLessThanOrEqual(-40 + 1e-9);
  });
});
