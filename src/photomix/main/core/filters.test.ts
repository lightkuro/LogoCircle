import { describe, expect, it } from 'vitest';
import { blurFloat, boxBlur, guidedFilter, refineMask, resizeAlpha, toGray } from './filters';

describe('filters', () => {
  it('a box blur of a flat image is flat, and it keeps the total', () => {
    const flat = new Float32Array(100).fill(0.4);
    for (const v of boxBlur(flat, 10, 10, 3)) expect(v).toBeCloseTo(0.4);
    const dot = new Float32Array(21 * 21);
    dot[10 * 21 + 10] = 1;
    const b = blurFloat(dot, 21, 21, 4);
    expect(b.reduce((s, v) => s + v, 0)).toBeCloseTo(1, 4);
    expect(b[10 * 21 + 10]).toBeGreaterThan(b[10 * 21 + 13]);
    expect(b[10 * 21 + 13]).toBeGreaterThan(0);
  });

  it('grey follows brightness', () => {
    const g = toGray(new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255, 0, 255, 0, 255]));
    expect(g[0]).toBeCloseTo(1);
    expect(g[1]).toBe(0);
    expect(g[2]).toBeCloseTo(0.587);
  });

  it('the guided filter moves a sloppy mask edge onto the real edge', () => {
    const w = 60;
    const h = 20;
    // the photo has a hard edge at x = 30; the rough mask is a soft ramp centred a few pixels off
    const guide = new Float32Array(w * h);
    const rough = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        guide[y * w + x] = x < 30 ? 0.1 : 0.9;
        rough[y * w + x] = Math.max(0, Math.min(1, (x - 22) / 12));
      }
    }
    const out = guidedFilter(guide, rough, w, h, 6, 1e-3);
    const row = 10 * w;
    // across the real edge the result jumps; the rough mask only crept
    expect(out[row + 30] - out[row + 29]).toBeGreaterThan(0.25);
    expect(rough[row + 30] - rough[row + 29]).toBeLessThan(0.1);
  });

  it('refining keeps what the model was sure of and gives a clean 0 to 255 mask', () => {
    const w = 40;
    const h = 40;
    const rgba = new Uint8ClampedArray(w * h * 4);
    const conf = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const inside = x >= 12 && x < 28 && y >= 12 && y < 28;
        rgba.set(inside ? [240, 240, 240, 255] : [20, 20, 20, 255], (y * w + x) * 4);
        const d = Math.hypot(x - 19.5, y - 19.5);
        conf[y * w + x] = Math.max(0, Math.min(1, (13 - d) / 6));
      }
    }
    const m = refineMask(conf, rgba, w, h);
    expect(m[20 * w + 20]).toBe(255);
    expect(m[2 * w + 2]).toBe(0);
    // the corner of the square: outside the model's round blob, but the photo says it belongs
    expect(m[14 * w + 14]).toBeGreaterThan(m[10 * w + 10]);
  });

  it('resizes smoothly and keeps flat areas flat', () => {
    const src = new Uint8Array([0, 0, 255, 255, 0, 0, 255, 255]);
    const up = resizeAlpha(src, 4, 2, 8, 4);
    expect(up[0]).toBe(0);
    expect(up[7]).toBe(255);
    expect(up[3]).toBeGreaterThan(0);
    expect(up[3]).toBeLessThan(up[4]);
    expect([...resizeAlpha(src, 4, 2, 4, 2)]).toEqual([...src]);
    const down = resizeAlpha(new Uint8Array(64).fill(200), 8, 8, 3, 3);
    expect([...down]).toEqual(new Array(9).fill(200));
  });
});
