import { describe, expect, it } from 'vitest';
import { inpaint, inpaintRegion, maskBounds } from './inpaint';

function image(w: number, h: number, fn: (x: number, y: number) => [number, number, number]): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out.set([...fn(x, y), 255], (y * w + x) * 4);
  return out;
}
function rectMask(w: number, h: number, x0: number, y0: number, x1: number, y1: number): Uint8Array {
  const m = new Uint8Array(w * h);
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) m[y * w + x] = 255;
  return m;
}
/** Mean difference per channel between two pictures inside a mask. */
function error(a: Uint8ClampedArray, b: Uint8ClampedArray, mask: Uint8Array): number {
  let sum = 0;
  let n = 0;
  for (let p = 0; p < mask.length; p++) {
    if (!mask[p]) continue;
    for (let c = 0; c < 3; c++) sum += Math.abs(a[p * 4 + c] - b[p * 4 + c]);
    n += 3;
  }
  return sum / n;
}

describe('fill', () => {
  it('leaves everything outside the hole exactly alone, and all alpha', () => {
    const w = 64;
    const h = 48;
    const src = image(w, h, (x, y) => [(x * 7) % 256, (y * 11) % 256, (x + y) % 256]);
    src[(20 * w + 30) * 4 + 3] = 77;
    const mask = rectMask(w, h, 24, 16, 40, 30);
    const out = inpaint(src, w, h, mask);
    for (let p = 0; p < w * h; p++) {
      expect(out[p * 4 + 3]).toBe(src[p * 4 + 3]);
      if (mask[p]) continue;
      expect(out[p * 4]).toBe(src[p * 4]);
      expect(out[p * 4 + 1]).toBe(src[p * 4 + 1]);
      expect(out[p * 4 + 2]).toBe(src[p * 4 + 2]);
    }
    expect(out).not.toBe(src);
  });

  it('with nothing marked, returns the picture unchanged', () => {
    const src = image(16, 16, (x) => [x, x, x]);
    expect([...inpaint(src, 16, 16, new Uint8Array(256))]).toEqual([...src]);
  });

  it('fills a flat colour with that colour', () => {
    const w = 60;
    const h = 60;
    const src = image(w, h, () => [40, 120, 200]);
    const mask = rectMask(w, h, 20, 20, 40, 40);
    // put something else in the hole first: it must not survive
    const dirty = new Uint8ClampedArray(src);
    for (let p = 0; p < w * h; p++) if (mask[p]) dirty.set([255, 0, 0], p * 4);
    expect(error(inpaint(dirty, w, h, mask), src, mask)).toBeLessThan(1);
  });

  it('continues stripes through the hole', () => {
    const w = 96;
    const h = 96;
    const stripes = image(w, h, (x) => (Math.floor(x / 6) % 2 ? [230, 230, 220] : [30, 40, 60]));
    const mask = rectMask(w, h, 36, 34, 62, 60);
    const dirty = new Uint8ClampedArray(stripes);
    for (let p = 0; p < w * h; p++) if (mask[p]) dirty.set([255, 0, 255], p * 4);
    const out = inpaint(dirty, w, h, mask);
    // a blur of the surroundings would be about 95 off per channel; a real continuation is close
    expect(error(out, stripes, mask)).toBeLessThan(18);
  });

  it('continues an edge between two areas', () => {
    const w = 80;
    const h = 80;
    const src = image(w, h, (x) => (x < 40 ? [20, 20, 20] : [220, 220, 220]));
    const mask = rectMask(w, h, 28, 28, 52, 52);
    const dirty = new Uint8ClampedArray(src);
    for (let p = 0; p < w * h; p++) if (mask[p]) dirty.set([0, 255, 0], p * 4);
    const out = inpaint(dirty, w, h, mask);
    const px = (x: number, y: number): number => out[(y * w + x) * 4];
    expect(px(31, 40)).toBeLessThan(60);
    expect(px(49, 40)).toBeGreaterThan(180);
    expect(out[(40 * w + 40) * 4 + 1]).toBeLessThan(235); // no green left
    expect(error(out, src, mask)).toBeLessThan(15);
  });

  it('reproduces a repeating texture', () => {
    const w = 96;
    const h = 96;
    const tex = image(w, h, (x, y) => {
      const v = (Math.floor(x / 8) + Math.floor(y / 8)) % 2 ? 200 : 60;
      return [v, v * 0.8, 255 - v];
    });
    const mask = rectMask(w, h, 40, 40, 60, 60);
    const dirty = new Uint8ClampedArray(tex);
    for (let p = 0; p < w * h; p++) if (mask[p]) dirty.set([0, 0, 0], p * 4);
    expect(error(inpaint(dirty, w, h, mask), tex, mask)).toBeLessThan(25);
  });

  it('gives the same result for the same seed', () => {
    const w = 64;
    const h = 64;
    const src = image(w, h, (x, y) => [(x * 13 + y * 7) % 256, (x * 3) % 256, (y * 5) % 256]);
    const mask = rectMask(w, h, 20, 20, 44, 40);
    expect([...inpaint(src, w, h, mask, { seed: 7 })]).toEqual([...inpaint(src, w, h, mask, { seed: 7 })]);
  });

  it('never borrows from transparent pixels', () => {
    const w = 60;
    const h = 60;
    // left half is a real blue; right half is transparent red that must not leak in
    const src = image(w, h, (x) => (x < 34 ? [20, 60, 200] : [255, 0, 0]));
    for (let y = 0; y < h; y++) for (let x = 34; x < w; x++) src[(y * w + x) * 4 + 3] = 0;
    const mask = rectMask(w, h, 12, 22, 24, 38);
    const out = inpaint(src, w, h, mask);
    for (let p = 0; p < w * h; p++) if (mask[p]) expect(out[p * 4]).toBeLessThan(60);
  });

  it('copes when the hole is everything', () => {
    const src = image(12, 12, () => [9, 9, 9]);
    const out = inpaint(src, 12, 12, new Uint8Array(144).fill(1));
    expect(out.length).toBe(src.length);
  });

  it('reports progress up to done', () => {
    const src = image(64, 64, (x, y) => [x * 4, y * 4, 0]);
    const seen: number[] = [];
    inpaint(src, 64, 64, rectMask(64, 64, 20, 20, 40, 40), { onProgress: (p) => seen.push(p) });
    expect(seen.length).toBeGreaterThan(1);
    expect(seen[seen.length - 1]).toBeCloseTo(1);
    expect([...seen].sort((a, b) => a - b)).toEqual(seen);
  });
});

describe('fill on a big photo', () => {
  it('finds the marked box', () => {
    const m = rectMask(50, 40, 10, 5, 20, 9);
    expect(maskBounds(m, 50, 40)).toEqual({ x: 10, y: 5, w: 10, h: 4 });
    expect(maskBounds(new Uint8Array(100), 10, 10)).toBeNull();
  });

  it('works on the surroundings only and says what changed', () => {
    const w = 700;
    const h = 500;
    const src = image(w, h, (x, y) => [(x * 3) % 256, (y * 3) % 256, 120]);
    const mask = rectMask(w, h, 300, 200, 330, 226);
    const region = inpaintRegion(src, w, h, mask)!;
    expect(region.w).toBeLessThan(200);
    expect(region.h).toBeLessThan(200);
    expect(region.x).toBeLessThanOrEqual(300 - 48);
    expect(region.x + region.w).toBeGreaterThanOrEqual(330 + 48);
    // far from the brush mark the region is the same as the photo
    expect(region.data[0]).toBe(src[(region.y * w + region.x) * 4]);
    expect(inpaintRegion(src, w, h, new Uint8Array(w * h))).toBeNull();
  });

  it('stays inside the photo at a corner', () => {
    const w = 120;
    const h = 90;
    const src = image(w, h, () => [100, 100, 100]);
    const region = inpaintRegion(src, w, h, rectMask(w, h, 0, 0, 12, 10))!;
    expect(region.x).toBe(0);
    expect(region.y).toBe(0);
    expect(region.x + region.w).toBeLessThanOrEqual(w);
    expect(
      error(
        region.data,
        image(region.w, region.h, () => [100, 100, 100]),
        new Uint8Array(region.w * region.h).fill(1),
      ),
    ).toBeLessThan(1);
  });
});
