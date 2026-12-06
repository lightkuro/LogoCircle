import { describe, expect, it } from 'vitest';
import { moveWarpPoint, restGrid, warpMap } from '@/geom/warp';
import { apply } from './model';
import { triangleMatrix, warpPixels, type Pixels } from './warp';

function picture(w: number, h: number): Pixels {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      data[i] = (x * 37) % 256;
      data[i + 1] = (y * 53) % 256;
      data[i + 2] = (x * y) % 256;
      data[i + 3] = 255;
    }
  return { data, w, h };
}

describe('layer warp', () => {
  it('copies the picture exactly when nothing is bent', () => {
    const src = picture(40, 30);
    const out = warpPixels(src, (u, v) => ({ x: u * 40, y: v * 30 }), 40, 30);
    expect(Array.from(out)).toEqual(Array.from(src.data));
  });

  it('leaves no seams between the pieces of a bent picture', () => {
    const src = picture(60, 60);
    let g = restGrid((u, v) => ({ x: 10 + u * 60, y: 10 + v * 60 }));
    g = moveWarpPoint(g, 1, { x: 40, y: 0 });
    g = moveWarpPoint(g, 8, { x: 78, y: 75 });
    const f = warpMap(g);
    const out = warpPixels(src, f, 90, 90);
    // Well inside (the middle of the picture, bent), every pixel is solid.
    let holes = 0;
    for (let j = 0.2; j <= 0.8; j += 0.01)
      for (let i = 0.2; i <= 0.8; i += 0.01) {
        const p = f(i, j);
        if (out[(Math.floor(p.y) * 90 + Math.floor(p.x)) * 4 + 3] !== 255) holes++;
      }
    expect(holes).toBe(0);
  });

  it('softens the outer edge instead of leaving it jagged', () => {
    const src = picture(50, 50);
    // Turned a little: the edges run across pixels.
    const t = 0.2;
    const map = (u: number, v: number) => ({ x: 30 + (u - 0.5) * 50 * Math.cos(t) - (v - 0.5) * 50 * Math.sin(t), y: 30 + (u - 0.5) * 50 * Math.sin(t) + (v - 0.5) * 50 * Math.cos(t) });
    const out = warpPixels(src, map, 60, 60);
    let partial = 0;
    for (let i = 3; i < out.length; i += 4) if (out[i] > 0 && out[i] < 255) partial++;
    expect(partial).toBeGreaterThan(40);
  });

  it('finds the stretch from one triangle onto another', () => {
    const m = triangleMatrix({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }, { x: 5, y: 5 }, { x: 25, y: 9 }, { x: 3, y: 30 })!;
    expect(apply(m, 0, 0)).toEqual({ x: 5, y: 5 });
    const b = apply(m, 10, 0);
    const c = apply(m, 0, 10);
    expect(b.x).toBeCloseTo(25);
    expect(b.y).toBeCloseTo(9);
    expect(c.x).toBeCloseTo(3);
    expect(c.y).toBeCloseTo(30);
  });
});
