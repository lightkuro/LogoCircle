import { describe, expect, it } from 'vitest';
import { applyTone, LOOKS, toneOf, isNeutral } from './adjust';
import { addLayer, bitmapsOf, cropProject, duplicateLayer, moveLayer, newLayer, newProject, NO_ADJUST, removeLayer, updateLayer } from './model';
import { apply, invert, layerCorners, layerMatrix, mul, toLayer } from './geom';
import { combine, featherMask, filled, guidedFilter, invertMask, isFull, resizeFloat, stamp, strokeTo, boundsAbove } from './mask';
import { inpaint } from './inpaint';

const pixels = (w: number, h: number, f: (x: number, y: number) => [number, number, number]): Uint8ClampedArray => {
  const a = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const [r, g, b] = f(x, y);
      a.set([r, g, b, 255], (y * w + x) * 4);
    }
  return a;
};

describe('looks and adjustments', () => {
  const src = pixels(16, 16, (x, y) => [x * 16, y * 16, 128]);
  it('no change leaves pixels as they are', () => {
    const t = toneOf('none', 100, NO_ADJUST);
    expect(isNeutral(t)).toBe(true);
    const out = new Uint8ClampedArray(src.length);
    applyTone(src, out, 16, 16, t);
    let worst = 0;
    for (let i = 0; i < src.length; i++) worst = Math.max(worst, Math.abs(out[i] - src[i]));
    expect(worst).toBeLessThanOrEqual(1);
  });
  it('exposure brightens and saturation -100 makes grey', () => {
    const out = new Uint8ClampedArray(src.length);
    applyTone(src, out, 16, 16, toneOf('none', 100, { ...NO_ADJUST, exposure: 50 }));
    let brighter = 0;
    for (let i = 0; i < src.length; i += 4) if (out[i + 1] >= src[i + 1]) brighter++;
    expect(brighter).toBe(256);
    applyTone(src, out, 16, 16, toneOf('none', 100, { ...NO_ADJUST, saturation: -100 }));
    for (let i = 0; i < out.length; i += 4) {
      expect(Math.abs(out[i] - out[i + 1])).toBeLessThanOrEqual(1);
      expect(Math.abs(out[i + 1] - out[i + 2])).toBeLessThanOrEqual(1);
    }
  });
  it('a painted area limits where it applies', () => {
    const where = filled(16, 16, 0);
    for (let x = 0; x < 8; x++) for (let y = 0; y < 16; y++) where.data[y * 16 + x] = 255;
    const out = new Uint8ClampedArray(src.length);
    applyTone(src, out, 16, 16, toneOf('mono', 100, NO_ADJUST), where);
    const i = (5 * 16 + 12) * 4; // right half: untouched
    expect([...out.slice(i, i + 4)]).toEqual([...src.slice(i, i + 4)]);
    const j = (5 * 16 + 3) * 4; // left half: grey
    expect(Math.abs(out[j] - out[j + 2])).toBeLessThanOrEqual(2);
  });
  it('every look keeps alpha and stays in range at full and half strength', () => {
    for (const look of LOOKS)
      for (const amount of [50, 100]) {
        const out = new Uint8ClampedArray(src.length);
        applyTone(src, out, 16, 16, toneOf(look.id, amount, NO_ADJUST));
        for (let i = 3; i < out.length; i += 4) expect(out[i]).toBe(255);
      }
  });
});

describe('project model', () => {
  const base = () => {
    let p = newProject(1000, 800);
    const a = newLayer(p, { kind: 'photo', name: 'A', src: 'iA', w: 2000, h: 1600 });
    const b = newLayer(p, { kind: 'photo', name: 'B', src: 'iB', w: 400, h: 400 }, 0.7);
    p = addLayer(addLayer(p, a), b);
    return { p, a, b };
  };
  it('new layers are centred and fit', () => {
    const { a, b } = base();
    expect(a.scale).toBeCloseTo(0.5);
    expect(b.scale).toBe(1);
    expect([a.x, a.y]).toEqual([500, 400]);
  });
  it('reorders, duplicates and removes', () => {
    const { p, a, b } = base();
    expect(moveLayer(p, a.id, 1).layers.map((l) => l.id)).toEqual([b.id, a.id]);
    expect(moveLayer(p, b.id, 1)).toBe(p);
    const d = duplicateLayer(p, a.id);
    expect(d.project.layers.map((l) => l.id)).toEqual([a.id, d.id, b.id]);
    expect(removeLayer(d.project, a.id).layers).toHaveLength(2);
  });
  it('crop keeps layers in place in the picture', () => {
    const { p, a } = base();
    const c = cropProject(p, { x: 100, y: 50, w: 600, h: 500 });
    expect([c.width, c.height]).toEqual([600, 500]);
    expect([c.layers[0].x, c.layers[0].y]).toEqual([a.x - 100, a.y - 50]);
  });
  it('lists every bitmap in use', () => {
    const { p, a } = base();
    const q = updateLayer(p, a.id, { mask: 'm1', adjustMask: 'm2', patches: [{ id: 'f1', x: 0, y: 0 }] });
    expect([...bitmapsOf(q)].sort()).toEqual(['f1', 'iA', 'iB', 'm1', 'm2']);
  });
});

describe('placing layers', () => {
  const l = { x: 300, y: 200, w: 100, h: 50, scale: 2, rotation: 0.6, flipX: true, flipY: false };
  it('maps the image centre to the layer position and back', () => {
    const m = layerMatrix(l);
    const c = apply(m, 50, 25);
    expect(c.x).toBeCloseTo(300);
    expect(c.y).toBeCloseTo(200);
    const back = apply(invert(m), c.x, c.y);
    expect(back.x).toBeCloseTo(50);
    expect(back.y).toBeCloseTo(25);
    const id = mul(m, invert(m));
    expect(id[0]).toBeCloseTo(1);
    expect(id[4]).toBeCloseTo(0);
  });
  it('finds image pixels under a point, and none outside', () => {
    const [c0] = layerCorners(l);
    const p = toLayer(l, c0.x, c0.y);
    expect(p?.x).toBeCloseTo(0);
    expect(toLayer(l, 0, 0)).toBeNull();
  });
});

describe('masks', () => {
  it('brushes add and remove, and report what they touched', () => {
    const m = filled(40, 40, 0);
    const box = stamp(m, 20, 20, 5, 0.5, true);
    expect(m.data[20 * 40 + 20]).toBe(255);
    expect(m.data[0]).toBe(0);
    expect(box.x0).toBeGreaterThanOrEqual(15);
    strokeTo(m, { x: 5, y: 5 }, { x: 35, y: 5 }, 3, 1, true);
    expect(m.data[5 * 40 + 30]).toBe(255);
    stamp(m, 20, 20, 5, 1, false);
    expect(m.data[20 * 40 + 20]).toBe(0);
    expect(boundsAbove(m)).not.toBeNull();
  });
  it('invert twice gives the same mask; combine adds and takes away', () => {
    const m = filled(4, 4, 30);
    expect([...invertMask(invertMask(m)).data]).toEqual([...m.data]);
    const conf = new Float32Array(16).fill(0);
    conf[5] = 1;
    expect(combine(m, conf, true).data[5]).toBe(255);
    expect(combine(m, conf, false).data[5]).toBe(0);
    expect(combine(m, conf, true).data[0]).toBe(30);
    expect(isFull(filled(3, 3, 255))).toBe(true);
  });
  it('feathering softens the edge and keeps the middle', () => {
    const m = filled(60, 60, 0);
    for (let y = 10; y < 50; y++) for (let x = 10; x < 50; x++) m.data[y * 60 + x] = 255;
    const f = featherMask(m, 8);
    expect(f.data[30 * 60 + 30]).toBe(255);
    const edge = f.data[30 * 60 + 10];
    expect(edge).toBeGreaterThan(40);
    expect(edge).toBeLessThan(215);
  });
  it('the guided filter keeps a sharp edge where the photo has one', () => {
    const w = 64;
    const guide = new Float32Array(w * w);
    const p = new Float32Array(w * w);
    for (let y = 0; y < w; y++)
      for (let x = 0; x < w; x++) {
        guide[y * w + x] = x < 32 ? 0.1 : 0.9;
        // a blurry selection of the left half, as an upscaled cut-out would be
        p[y * w + x] = Math.max(0, Math.min(1, (37 - x) / 10));
      }
    const q = guidedFilter(guide, p, w, w, 4, 1e-3);
    const at = (a: Float32Array, x: number): number => a[20 * w + x];
    // the step between x = 31 and 32 gets much sharper than the input's
    expect(at(q, 30) - at(q, 33)).toBeGreaterThan(1.5 * (at(p, 30) - at(p, 33)));
    expect(at(q, 29)).toBeGreaterThan(at(p, 29));
    expect(at(q, 34)).toBeLessThan(at(p, 34));
  });
  it('resizing keeps a flat image flat', () => {
    const r = resizeFloat(new Float32Array(9).fill(0.5), 3, 3, 7, 5);
    expect(r.every((v) => Math.abs(v - 0.5) < 1e-6)).toBe(true);
  });
});

describe('fill (remove objects)', () => {
  const err = (a: Uint8ClampedArray, b: Uint8ClampedArray, hole: Uint8Array): number => {
    let s = 0;
    let n = 0;
    for (let i = 0; i < hole.length; i++)
      if (hole[i]) {
        for (let c = 0; c < 3; c++) s += Math.abs(a[i * 4 + c] - b[i * 4 + c]);
        n += 3;
      }
    return s / n;
  };
  const square = (w: number, x0: number, y0: number, s: number): Uint8Array => {
    const h = new Uint8Array(w * w);
    for (let y = y0; y < y0 + s; y++) for (let x = x0; x < x0 + s; x++) h[y * w + x] = 1;
    return h;
  };
  it('rebuilds a flat colour exactly', () => {
    const w = 48;
    const truth = pixels(w, w, () => [40, 120, 200]);
    const hole = square(w, 16, 16, 14);
    const broken = truth.slice();
    for (let i = 0; i < hole.length; i++) if (hole[i]) broken.set([255, 0, 0, 255], i * 4);
    const out = inpaint(broken, w, w, hole);
    expect(err(out, truth, hole)).toBeLessThan(1);
  });
  it('continues stripes across the hole', () => {
    const w = 72;
    const truth = pixels(w, w, (x) => (Math.floor(x / 6) % 2 ? [230, 230, 230] : [30, 30, 30]));
    const hole = square(w, 26, 26, 18);
    const broken = truth.slice();
    for (let i = 0; i < hole.length; i++) if (hole[i]) broken.set([255, 0, 0, 255], i * 4);
    const out = inpaint(broken, w, w, hole, { seed: 3 });
    // a smooth guess would be ~100 off; copying the pattern gets close
    expect(err(out, truth, hole)).toBeLessThan(35);
    // untouched outside the hole
    expect(out[0]).toBe(truth[0]);
  });
  it('leaves an image with no hole as it is', () => {
    const img = pixels(20, 20, (x, y) => [x * 10, y * 10, 0]);
    expect([...inpaint(img, 20, 20, new Uint8Array(400))]).toEqual([...img]);
  });
});
