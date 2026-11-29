import { describe, expect, it } from 'vitest';
import { fxSpec, renderLayer } from './layerfx';
import { NO_ADJUST, addLayer, makeLayer, newDoc } from './model';

const src = (): Uint8ClampedArray => {
  const d = new Uint8ClampedArray(16 * 16 * 4);
  for (let i = 0; i < 256; i++) d.set([100, 150, 200, 255], i * 4);
  return d;
};

describe('a layer’s pixels', () => {
  it('are the picture itself when nothing is set', () => {
    const out = renderLayer({ src: src(), w: 16, h: 16, mask: null, fxMask: null, feather: 0, adjust: NO_ADJUST, look: null });
    expect([...out]).toEqual([...src()]);
  });

  it('are cut by the mask, softened by the feather', () => {
    const mask = new Uint8Array(256);
    for (let y = 4; y < 12; y++) for (let x = 4; x < 12; x++) mask[y * 16 + x] = 255;
    const hard = renderLayer({ src: src(), w: 16, h: 16, mask, fxMask: null, feather: 0, adjust: NO_ADJUST, look: null });
    expect(hard[(8 * 16 + 8) * 4 + 3]).toBe(255);
    expect(hard[(8 * 16 + 4) * 4 + 3]).toBe(255);
    expect(hard[(8 * 16 + 3) * 4 + 3]).toBe(0);
    const soft = renderLayer({ src: src(), w: 16, h: 16, mask, fxMask: null, feather: 4, adjust: NO_ADJUST, look: null });
    expect(soft[(8 * 16 + 4) * 4 + 3]).toBeLessThan(120);
    expect(soft[(8 * 16 + 3) * 4 + 3]).toBe(0);
    expect(soft[(8 * 16 + 8) * 4 + 3]).toBeGreaterThan(200);
  });

  it('take the look only where it was painted on', () => {
    const fxMask = new Uint8Array(256);
    fxMask[0] = 255;
    const out = renderLayer({ src: src(), w: 16, h: 16, mask: null, fxMask, feather: 0, adjust: NO_ADJUST, look: { id: 'mono', amount: 1 } });
    expect(out[0]).toBe(out[1]);
    expect([...out.slice(4, 8)]).toEqual([100, 150, 200, 255]);
  });

  it('spec lists exactly what matters', () => {
    let doc = newDoc('p', 'T', 10, 10);
    doc = addLayer(doc, makeLayer(doc, { id: 'a', name: 'a', kind: 'photo', src: 's', w: 10, h: 10 }));
    expect(fxSpec(doc.layers[0])).toEqual({ src: 's', mask: null, feather: 0, fxMask: null, adjust: NO_ADJUST, look: null });
  });
});
