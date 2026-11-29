import { describe, expect, it } from 'vitest';
import { BLEND_MODES, blendChannel, blendOver, blendRgb, canvasOp } from './blend';
import type { BlendMode } from './model';

const over = (dst: number[], src: [number, number, number], sa: number, mode: BlendMode): number[] => {
  const d = new Uint8ClampedArray(dst);
  blendOver(d, 0, src[0], src[1], src[2], sa, mode);
  return [...d];
};

describe('blend formulas', () => {
  it('match the textbook values', () => {
    expect(blendChannel('normal', 0.2, 0.7)).toBe(0.7);
    expect(blendChannel('multiply', 0.5, 0.4)).toBeCloseTo(0.2);
    expect(blendChannel('screen', 0.5, 0.4)).toBeCloseTo(0.7);
    expect(blendChannel('darken', 0.5, 0.4)).toBe(0.4);
    expect(blendChannel('lighten', 0.5, 0.4)).toBe(0.5);
    expect(blendChannel('difference', 0.3, 0.9)).toBeCloseTo(0.6);
    // overlay multiplies in the dark half and screens in the bright half of what is underneath
    expect(blendChannel('overlay', 0.25, 0.5)).toBeCloseTo(0.25);
    expect(blendChannel('overlay', 0.2, 0.6)).toBeCloseTo(0.24);
    expect(blendChannel('overlay', 0.8, 0.6)).toBeCloseTo(0.84);
    // hard light is overlay with the two swapped
    expect(blendChannel('hard-light', 0.6, 0.2)).toBeCloseTo(blendChannel('overlay', 0.2, 0.6));
    expect(blendChannel('soft-light', 0.5, 0.5)).toBeCloseTo(0.5);
    expect(blendChannel('soft-light', 0.5, 1)).toBeCloseTo(Math.sqrt(0.5));
    expect(blendChannel('soft-light', 0.5, 0)).toBeCloseTo(0.25);
  });

  it('have their neutral colours', () => {
    for (const cb of [0, 0.3, 0.8, 1]) {
      expect(blendChannel('multiply', cb, 1)).toBeCloseTo(cb);
      expect(blendChannel('screen', cb, 0)).toBeCloseTo(cb);
      expect(blendChannel('overlay', cb, 0.5)).toBeCloseTo(cb);
      expect(blendChannel('hard-light', cb, 0.5)).toBeCloseTo(cb);
      expect(blendChannel('soft-light', cb, 0.5)).toBeCloseTo(cb);
      expect(blendChannel('difference', cb, 0)).toBeCloseTo(cb);
      expect(blendChannel('darken', cb, 1)).toBeCloseTo(cb);
      expect(blendChannel('lighten', cb, 0)).toBeCloseTo(cb);
    }
  });

  it('stay in range', () => {
    const out: [number, number, number] = [0, 0, 0];
    for (const { id } of BLEND_MODES) {
      for (let b = 0; b <= 1; b += 0.125) {
        for (let s = 0; s <= 1; s += 0.125) {
          blendRgb(id, b, 1 - b, b * s, s, s * b, 1 - s, out);
          for (const v of out) {
            expect(v, id).toBeGreaterThanOrEqual(-1e-9);
            expect(v, id).toBeLessThanOrEqual(1 + 1e-9);
          }
        }
      }
    }
  });

  it('color takes the hue from the top and the brightness from below; luminosity the reverse', () => {
    const lum = (c: number[]): number => 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
    const out: [number, number, number] = [0, 0, 0];
    blendRgb('color', 0.5, 0.5, 0.5, 0.9, 0.2, 0.2, out);
    expect(lum(out)).toBeCloseTo(0.5);
    expect(out[0]).toBeGreaterThan(out[1]);
    blendRgb('luminosity', 0.9, 0.2, 0.2, 0.5, 0.5, 0.5, out);
    expect(lum(out)).toBeCloseTo(0.5);
    expect(out[0]).toBeGreaterThan(out[1]);
    // grey on top in color mode removes the colour below
    blendRgb('color', 0.9, 0.2, 0.2, 0.4, 0.4, 0.4, out);
    expect(out[0]).toBeCloseTo(out[1]);
    expect(out[1]).toBeCloseTo(out[2]);
  });

  it('names map onto canvas operations', () => {
    expect(canvasOp('normal')).toBe('source-over');
    expect(canvasOp('soft-light')).toBe('soft-light');
    expect(new Set(BLEND_MODES.map((m) => m.id)).size).toBe(BLEND_MODES.length);
  });
});

describe('putting a pixel over another', () => {
  it('opaque normal replaces', () => {
    expect(over([10, 20, 30, 255], [200, 100, 50], 1, 'normal')).toEqual([200, 100, 50, 255]);
  });

  it('half opacity is halfway', () => {
    expect(over([0, 0, 0, 255], [200, 100, 50], 0.5, 'normal')).toEqual([100, 50, 25, 255]);
  });

  it('onto nothing, the layer shows as it is whatever the mode', () => {
    for (const { id } of BLEND_MODES) expect(over([0, 0, 0, 0], [200, 100, 50], 0.5, id), id).toEqual([200, 100, 50, 128]);
  });

  it('a clear source changes nothing', () => {
    expect(over([10, 20, 30, 40], [200, 100, 50], 0, 'multiply')).toEqual([10, 20, 30, 40]);
  });

  it('two half-clear pixels build up alpha', () => {
    const out = over([255, 0, 0, 128], [0, 0, 255], 0.5, 'normal');
    expect(Math.abs(out[3] - 191)).toBeLessThanOrEqual(1);
    // the top one counts for two thirds of the colour
    expect(out[2]).toBeGreaterThan(out[0]);
    expect(Math.abs(out[2] - 170)).toBeLessThanOrEqual(1);
  });

  it('multiply darkens, screen lightens, on an opaque backdrop', () => {
    expect(over([128, 128, 128, 255], [128, 128, 128], 1, 'multiply')[0]).toBe(64);
    expect(over([128, 128, 128, 255], [128, 128, 128], 1, 'screen')[0]).toBe(192);
    // opacity fades between the backdrop and the blended result
    expect(over([128, 128, 128, 255], [128, 128, 128], 0.5, 'multiply')[0]).toBe(96);
  });

  it('blends only where there is something underneath', () => {
    // backdrop half there: half the source multiplies, the other half shows plain
    const out = over([0, 0, 0, 128], [200, 200, 200], 1, 'multiply');
    expect(out[3]).toBe(255);
    expect(Math.abs(out[0] - 100)).toBeLessThanOrEqual(1);
  });
});
