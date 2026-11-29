import { describe, expect, it } from 'vitest';
import { LOOKS, autoAdjust, buildPipeline, feather, renderPixels, toneCurve, warmthGains } from './adjust';
import { NO_ADJUST, type Adjust } from './model';

const adj = (p: Partial<Adjust>): Adjust => ({ ...NO_ADJUST, ...p });
const px = (...v: number[]): Uint8ClampedArray => new Uint8ClampedArray(v);
function run(src: Uint8ClampedArray, a: Adjust, look: { id: string; amount: number } | null = null, fx: Uint8Array | null = null, cut: Uint8Array | null = null): Uint8ClampedArray {
  const out = new Uint8ClampedArray(src.length);
  renderPixels(src, out, buildPipeline(a, look), fx, cut);
  return out;
}

describe('tone curve', () => {
  it('does nothing at zero', () => {
    for (const v of [0, 0.1, 0.5, 0.9, 1]) expect(toneCurve(v, NO_ADJUST, 1)).toBeCloseTo(v);
    expect(buildPipeline(NO_ADJUST, null)).toBeNull();
    expect(buildPipeline(NO_ADJUST, { id: 'mono', amount: 0 })).toBeNull();
    expect(buildPipeline(NO_ADJUST, { id: 'no-such-look', amount: 1 })).toBeNull();
  });

  it('never runs backwards: brighter in, brighter (or equal) out', () => {
    const extremes: Partial<Adjust>[] = [];
    for (const k of ['exposure', 'contrast', 'highlights', 'shadows', 'warmth'] as const) extremes.push({ [k]: 100 }, { [k]: -100 });
    extremes.push({ exposure: 100, contrast: 100, highlights: -100, shadows: 100 }, { exposure: -100, contrast: -100, highlights: 100, shadows: -100 });
    for (const e of extremes) {
      let last = -1;
      for (let i = 0; i <= 255; i++) {
        const v = toneCurve(i / 255, adj(e), 1);
        expect(v).toBeGreaterThanOrEqual(last - 1e-9);
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
        last = v;
      }
    }
  });

  it('each slider moves what it says', () => {
    expect(toneCurve(0.4, adj({ exposure: 50 }), 1)).toBeGreaterThan(0.4);
    expect(toneCurve(0.4, adj({ exposure: -50 }), 1)).toBeLessThan(0.4);
    // contrast pushes away from the middle and leaves the middle alone
    expect(toneCurve(0.5, adj({ contrast: 60 }), 1)).toBeCloseTo(0.5);
    expect(toneCurve(0.7, adj({ contrast: 60 }), 1)).toBeGreaterThan(0.7);
    expect(toneCurve(0.3, adj({ contrast: 60 }), 1)).toBeLessThan(0.3);
    // highlights move the bright end far more than the dark end, shadows the reverse
    const hi = (v: number): number => Math.abs(toneCurve(v, adj({ highlights: -80 }), 1) - v);
    const sh = (v: number): number => Math.abs(toneCurve(v, adj({ shadows: 80 }), 1) - v);
    expect(hi(0.75)).toBeGreaterThan(hi(0.2) * 3);
    expect(sh(0.25)).toBeGreaterThan(sh(0.8) * 3);
    // black and white stay put for both
    expect(toneCurve(0, adj({ shadows: 100, highlights: 100 }), 1)).toBe(0);
    expect(toneCurve(1, adj({ shadows: -100, highlights: -100 }), 1)).toBe(1);
  });

  it('warmth trades blue for red at the same brightness', () => {
    const [r, g, b] = warmthGains(60);
    expect(r).toBeGreaterThan(1);
    expect(b).toBeLessThan(1);
    expect(0.2126 * r + 0.7152 * g + 0.0722 * b).toBeCloseTo(1);
    const [r2, , b2] = warmthGains(-60);
    expect(r2).toBeLessThan(1);
    expect(b2).toBeGreaterThan(1);
  });
});

describe('pixels', () => {
  it('copies untouched when there is nothing to do', () => {
    const src = px(10, 20, 30, 255, 200, 100, 50, 128);
    expect([...run(src, NO_ADJUST)]).toEqual([...src]);
  });

  it('saturation: zero is grey, more is further from grey', () => {
    const src = px(200, 100, 50, 255);
    const grey = run(src, adj({ saturation: -100 }));
    expect(grey[0]).toBe(grey[1]);
    expect(grey[1]).toBe(grey[2]);
    const vivid = run(src, adj({ saturation: 60 }));
    expect(vivid[0]).toBeGreaterThan(src[0]);
    expect(vivid[2]).toBeLessThan(src[2]);
    // grey has no colour to push
    expect([...run(px(120, 120, 120, 255), adj({ saturation: 100 }))]).toEqual([120, 120, 120, 255]);
  });

  it('keeps alpha, and a cut-out mask scales it', () => {
    const src = px(10, 20, 30, 200, 10, 20, 30, 200, 10, 20, 30, 200);
    const out = run(src, adj({ exposure: 30 }), null, null, new Uint8Array([255, 128, 0]));
    expect([out[3], out[7], out[11]]).toEqual([200, 100, 0]);
    const plain = run(src, NO_ADJUST, null, null, new Uint8Array([255, 128, 0]));
    expect([plain[3], plain[7], plain[11]]).toEqual([200, 100, 0]);
    expect([...plain.slice(0, 3)]).toEqual([10, 20, 30]);
  });

  it('a painted mask decides how much each pixel is treated', () => {
    const src = px(100, 100, 100, 255, 100, 100, 100, 255, 100, 100, 100, 255);
    const out = run(src, adj({ exposure: 60 }), null, new Uint8Array([0, 128, 255]));
    expect(out[0]).toBe(100);
    expect(out[8]).toBeGreaterThan(150);
    expect(out[4]).toBeGreaterThan(out[0]);
    expect(out[4]).toBeLessThan(out[8]);
    expect(Math.abs(out[4] - (out[0] + out[8]) / 2)).toBeLessThanOrEqual(1);
  });

  it('can write in place', () => {
    const src = px(40, 80, 120, 255);
    const expected = run(src, adj({ contrast: 40, saturation: 20 }));
    renderPixels(src, src, buildPipeline(adj({ contrast: 40, saturation: 20 }), null), null, null);
    expect([...src]).toEqual([...expected]);
  });
});

describe('looks', () => {
  it('have unique ids and each changes a photo', () => {
    expect(new Set(LOOKS.map((l) => l.id)).size).toBe(LOOKS.length);
    const src = px(180, 120, 60, 255, 30, 60, 90, 255, 128, 128, 128, 255);
    for (const look of LOOKS) {
      const out = run(src, NO_ADJUST, { id: look.id, amount: 1 });
      expect([...out], look.id).not.toEqual([...src]);
    }
  });

  it('mono has no colour, sepia is warm', () => {
    const src = px(200, 80, 40, 255);
    const mono = run(src, NO_ADJUST, { id: 'mono', amount: 1 });
    expect(Math.max(mono[0], mono[1], mono[2]) - Math.min(mono[0], mono[1], mono[2])).toBeLessThanOrEqual(1);
    const sepia = run(src, NO_ADJUST, { id: 'sepia', amount: 1 });
    expect(sepia[0]).toBeGreaterThan(sepia[2]);
  });

  it('amount fades a look in', () => {
    const src = px(200, 80, 40, 255);
    const half = run(src, NO_ADJUST, { id: 'noir', amount: 0.5 });
    const full = run(src, NO_ADJUST, { id: 'noir', amount: 1 });
    const spread = (p: Uint8ClampedArray): number => Math.max(p[0], p[1], p[2]) - Math.min(p[0], p[1], p[2]);
    expect(spread(half)).toBeLessThan(spread(src));
    expect(spread(half)).toBeGreaterThan(spread(full));
  });

  it('stack on top of the sliders', () => {
    const src = px(90, 90, 90, 255);
    const both = run(src, adj({ exposure: 40 }), { id: 'mono', amount: 1 });
    const only = run(src, NO_ADJUST, { id: 'mono', amount: 1 });
    expect(both[0]).toBeGreaterThan(only[0]);
  });
});

describe('soft edge', () => {
  const w = 40;
  const h = 40;
  const square = (): Uint8Array => {
    const m = new Uint8Array(w * h);
    for (let y = 10; y < 30; y++) for (let x = 10; x < 30; x++) m[y * w + x] = 255;
    return m;
  };

  it('zero leaves the mask as it is', () => {
    expect([...feather(square(), w, h, 0)]).toEqual([...square()]);
  });

  it('fades inwards and never lets anything back in', () => {
    const m = square();
    const f = feather(m, w, h, 6);
    for (let i = 0; i < m.length; i++) expect(f[i]).toBeLessThanOrEqual(m[i]);
    expect(f[20 * w + 20]).toBe(255); // the middle is still solid
    expect(f[20 * w + 10]).toBeLessThan(60); // the very edge is nearly clear
    expect(f[20 * w + 12]).toBeGreaterThan(f[20 * w + 10]); // and it rises going in
    expect(f[20 * w + 12]).toBeLessThan(255);
  });
});

describe('auto', () => {
  const image = (fn: (i: number) => [number, number, number]): Uint8ClampedArray => {
    const out = new Uint8ClampedArray(400 * 4);
    for (let i = 0; i < 400; i++) out.set([...fn(i), 255], i * 4);
    return out;
  };

  it('brightens a dark photo and adds contrast to a flat one', () => {
    const dark = autoAdjust(image((i) => [20 + (i % 60), 20 + (i % 60), 25 + (i % 60)]));
    expect(dark.exposure).toBeGreaterThan(10);
    const flat = autoAdjust(image((i) => [110 + (i % 30), 110 + (i % 30), 110 + (i % 30)]));
    expect(flat.contrast).toBeGreaterThan(5);
  });

  it('leaves a full-range photo nearly alone', () => {
    const a = autoAdjust(image((i) => [(i * 37) % 256, (i * 37) % 256, (i * 37) % 256]));
    expect(Math.abs(a.exposure)).toBeLessThanOrEqual(3);
    expect(a.contrast).toBe(0);
  });

  it('copes with nothing to look at', () => {
    expect(autoAdjust(new Uint8ClampedArray(16))).toEqual(NO_ADJUST);
  });
});
