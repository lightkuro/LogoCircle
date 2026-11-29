import { describe, expect, it } from 'vitest';
import { composite, flatten, halve, outputSize, renderDoc, type Pixels } from './compose';
import { addLayer, makeLayer, newDoc, patchLayer, setCrop, type Doc, type Layer } from './model';

function solid(w: number, h: number, r: number, g: number, b: number, a = 255): Pixels {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set([r, g, b, a], i * 4);
  return { data, w, h };
}
const at = (p: Pixels, x: number, y: number): number[] => [...p.data.slice((y * p.w + x) * 4, (y * p.w + x) * 4 + 4)];

function docWith(sizes: [string, number, number][]): Doc {
  let doc = newDoc('p', 'T', 40, 30, 1);
  for (const [id, w, h] of sizes) doc = addLayer(doc, makeLayer(doc, { id, name: id, kind: 'photo', src: id, w, h }));
  return doc;
}

describe('halving', () => {
  it('averages, and clear pixels do not drag colours down', () => {
    const p: Pixels = { w: 2, h: 2, data: new Uint8ClampedArray([200, 0, 0, 255, 100, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 0]) };
    const half = halve(p);
    expect(half.w).toBe(1);
    expect([...half.data]).toEqual([150, 0, 0, 128]);
  });

  it('rounds odd sizes up', () => {
    const half = halve(solid(5, 3, 9, 9, 9));
    expect([half.w, half.h]).toEqual([3, 2]);
    expect(at(half, 2, 1)).toEqual([9, 9, 9, 255]);
  });
});

describe('compositing', () => {
  it('draws a layer exactly where its matrix says', () => {
    const out = new Uint8ClampedArray(10 * 10 * 4);
    composite(out, 10, 10, [{ ...solid(4, 4, 255, 0, 0), matrix: [1, 0, 0, 1, 3, 2], opacity: 1, blend: 'normal' }]);
    const p: Pixels = { data: out, w: 10, h: 10 };
    expect(at(p, 3, 2)).toEqual([255, 0, 0, 255]);
    expect(at(p, 6, 5)).toEqual([255, 0, 0, 255]);
    expect(at(p, 2, 2)[3]).toBe(0);
    expect(at(p, 7, 5)[3]).toBe(0);
    expect(at(p, 6, 6)[3]).toBe(0);
  });

  it('softens an edge that falls between pixels', () => {
    const out = new Uint8ClampedArray(10 * 4);
    composite(out, 10, 1, [{ ...solid(4, 1, 255, 255, 255), matrix: [1, 0, 0, 1, 2.5, 0], opacity: 1, blend: 'normal' }]);
    expect(out[2 * 4 + 3]).toBe(128);
    expect(out[3 * 4 + 3]).toBe(255);
    expect(out[6 * 4 + 3]).toBe(128);
    expect(out[2 * 4]).toBe(255); // half there, but still white
  });

  it('scales up and down keeping flat colour flat', () => {
    const big = new Uint8ClampedArray(20 * 20 * 4);
    composite(big, 20, 20, [{ ...solid(2, 2, 10, 200, 30), matrix: [10, 0, 0, 10, 0, 0], opacity: 1, blend: 'normal' }]);
    expect([...big.slice((10 * 20 + 10) * 4, (10 * 20 + 10) * 4 + 4)]).toEqual([10, 200, 30, 255]);
    const small = new Uint8ClampedArray(4 * 4 * 4);
    composite(small, 4, 4, [{ ...solid(64, 64, 10, 200, 30), matrix: [1 / 16, 0, 0, 1 / 16, 0, 0], opacity: 1, blend: 'normal' }]);
    expect([...small.slice(5 * 4, 5 * 4 + 4)]).toEqual([10, 200, 30, 255]);
  });

  it('shrinking averages fine detail instead of skipping it', () => {
    // one-pixel black and white stripes shrunk 8 times must come out grey, not black or white
    const stripes = solid(64, 8, 0, 0, 0);
    for (let y = 0; y < 8; y++) for (let x = 0; x < 64; x += 2) stripes.data.set([255, 255, 255, 255], (y * 64 + x) * 4);
    const out = new Uint8ClampedArray(8 * 4);
    composite(out, 8, 1, [{ ...stripes, matrix: [1 / 8, 0, 0, 1 / 8, 0, 0], opacity: 1, blend: 'normal' }]);
    for (let x = 1; x < 7; x++) expect(Math.abs(out[x * 4] - 128)).toBeLessThanOrEqual(2);
  });

  it('turns a layer', () => {
    // a 4 by 2 bar turned a quarter turn about the middle of an 8 by 8 picture
    const out = new Uint8ClampedArray(8 * 8 * 4);
    composite(out, 8, 8, [{ ...solid(4, 2, 255, 0, 0), matrix: [0, 1, -1, 0, 5, 2], opacity: 1, blend: 'normal' }]);
    const p: Pixels = { data: out, w: 8, h: 8 };
    expect(at(p, 3, 2)[3]).toBe(255);
    expect(at(p, 4, 5)[3]).toBe(255);
    expect(at(p, 2, 3)[3]).toBe(0);
    expect(at(p, 5, 3)[3]).toBe(0);
    expect(at(p, 3, 6)[3]).toBe(0);
  });

  it('flattens onto a colour', () => {
    const p = solid(1, 1, 0, 0, 0, 128);
    flatten(p.data, 255, 255, 255);
    expect([...p.data]).toEqual([127, 127, 127, 255]);
  });
});

describe('rendering a project', () => {
  const colours: Record<string, Pixels> = { a: solid(40, 30, 200, 0, 0), b: solid(10, 10, 0, 0, 200) };
  const px = (l: Layer): Pixels | undefined => colours[l.src];

  it('stacks bottom first, in the middle', () => {
    const out = renderDoc(
      docWith([
        ['a', 40, 30],
        ['b', 10, 10],
      ]),
      px,
    );
    expect([out.w, out.h]).toEqual([40, 30]);
    expect(at(out, 0, 0)).toEqual([200, 0, 0, 255]);
    expect(at(out, 20, 15)).toEqual([0, 0, 200, 255]);
    expect(at(out, 14, 15)).toEqual([200, 0, 0, 255]);
    expect(at(out, 15, 10)).toEqual([0, 0, 200, 255]);
  });

  it('respects hidden, opacity and blend', () => {
    const doc = docWith([
      ['a', 40, 30],
      ['b', 10, 10],
    ]);
    expect(at(renderDoc(patchLayer(doc, 'b', { hidden: true }), px), 20, 15)).toEqual([200, 0, 0, 255]);
    expect(at(renderDoc(patchLayer(doc, 'b', { opacity: 0.5 }), px), 20, 15)).toEqual([100, 0, 100, 255]);
    expect(at(renderDoc(patchLayer(doc, 'b', { blend: 'screen' }), px), 20, 15)).toEqual([200, 0, 200, 255]);
    expect(at(renderDoc(patchLayer(doc, 'b', { blend: 'multiply' }), px), 20, 15)).toEqual([0, 0, 0, 255]);
  });

  it('crops, and scales the output', () => {
    const doc = setCrop(
      docWith([
        ['a', 40, 30],
        ['b', 10, 10],
      ]),
      { x: 15, y: 10, w: 20, h: 16 },
    );
    expect(outputSize(doc, 1)).toEqual({ w: 20, h: 16 });
    const out = renderDoc(doc, px);
    expect(at(out, 0, 0)).toEqual([0, 0, 200, 255]); // the blue square starts at the crop's corner
    expect(at(out, 12, 5)).toEqual([200, 0, 0, 255]);
    const half = renderDoc(doc, px, 0.5);
    expect([half.w, half.h]).toEqual([10, 8]);
    expect(at(half, 2, 2)).toEqual([0, 0, 200, 255]);
    expect(at(half, 8, 2)).toEqual([200, 0, 0, 255]);
  });

  it('uses smaller stand-in pixels at the layer’s real size', () => {
    // the layer says 40 by 30 but only a 4 by 3 preview is on hand: it still covers the canvas
    const out = renderDoc(docWith([['a', 40, 30]]), () => solid(4, 3, 9, 9, 9));
    expect(at(out, 20, 15)).toEqual([9, 9, 9, 255]);
    expect(at(out, 38, 28)[3]).toBe(255);
  });

  it('keeps transparency, or fills it for formats without', () => {
    const doc = patchLayer(docWith([['b', 10, 10]]), 'b', { scale: 0.5 });
    const clear = renderDoc({ ...doc, w: 40, h: 30 }, px);
    expect(at(clear, 0, 0)[3]).toBe(0);
    const white = renderDoc({ ...doc, w: 40, h: 30 }, px, 1, [255, 255, 255]);
    expect(at(white, 0, 0)).toEqual([255, 255, 255, 255]);
  });

  it('skips layers whose pixels are missing', () => {
    const out = renderDoc(
      docWith([
        ['a', 40, 30],
        ['zzz', 10, 10],
      ]),
      px,
    );
    expect(at(out, 20, 15)).toEqual([200, 0, 0, 255]);
  });
});
