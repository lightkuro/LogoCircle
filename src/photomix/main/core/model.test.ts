import { describe, expect, it } from 'vitest';
import {
  addLayer,
  apply,
  clampCrop,
  cropRect,
  cropToAspect,
  dragCrop,
  duplicateLayer,
  fitBackgrounds,
  insideLayer,
  isBackground,
  keepSeen,
  invert,
  isUntouched,
  layerCorners,
  layerMatrix,
  makeLayer,
  moveLayer,
  mul,
  newDoc,
  normalizeDoc,
  patchLayer,
  pixelKey,
  removeLayer,
  resizeCanvas,
  setCrop,
  straighten,
  toLayer,
  uid,
  usedAssets,
  workingSize,
  type Doc,
  type ShapeSpec,
} from './model';

function sample(): Doc {
  let doc = newDoc('p1', 'Test', 800, 600, 1);
  doc = addLayer(doc, makeLayer(doc, { id: 'a', name: 'Sky', kind: 'photo', src: 'img-a', w: 800, h: 600 }));
  doc = addLayer(doc, makeLayer(doc, { id: 'b', name: 'Cat', kind: 'photo', src: 'img-b', w: 400, h: 400 }));
  doc = addLayer(doc, makeLayer(doc, { id: 'c', name: 'Logo', kind: 'logo', src: 'img-c', w: 1000, h: 500 }));
  return doc;
}

describe('ids', () => {
  it('are unique', () => {
    const ids = new Set(Array.from({ length: 500 }, () => uid('l')));
    expect(ids.size).toBe(500);
  });
});

describe('layer geometry', () => {
  it('centres a layer on its position', () => {
    const doc = sample();
    const [a] = doc.layers;
    const c = layerCorners(a);
    expect(c[0]).toEqual({ x: 0, y: 0 });
    expect(c[2]).toEqual({ x: 800, y: 600 });
  });

  it('turns, scales and flips around the centre', () => {
    const l = { ...sample().layers[1], x: 100, y: 50, scale: 2, rot: Math.PI / 2, flipX: true };
    const m = layerMatrix(l);
    const centre = apply(m, l.w / 2, l.h / 2);
    expect(centre.x).toBeCloseTo(100);
    expect(centre.y).toBeCloseTo(50);
    // A quarter turn with a mirror: the picture's left edge ends up at the bottom.
    const left = apply(m, 0, l.h / 2);
    expect(left.x).toBeCloseTo(100);
    expect(left.y).toBeCloseTo(50 + 400);
  });

  it('inverts', () => {
    const l = { ...sample().layers[2], x: 320, y: 110, scale: 0.37, rot: 0.6, flipY: true };
    const m = layerMatrix(l);
    const p = apply(mul(invert(m), m), 12, 34);
    expect(p.x).toBeCloseTo(12);
    expect(p.y).toBeCloseTo(34);
    const q = toLayer(l, 320, 110);
    expect(q.x).toBeCloseTo(l.w / 2);
    expect(q.y).toBeCloseTo(l.h / 2);
  });

  it('knows what is inside a turned layer', () => {
    const l = { ...sample().layers[1], x: 400, y: 300, scale: 1, rot: Math.PI / 4 };
    expect(insideLayer(l, 400, 300)).toBe(true);
    expect(insideLayer(l, 400, 300 - 270)).toBe(true); // a corner points up
    expect(insideLayer(l, 400 - 195, 300 - 195)).toBe(false); // where the corner used to be
  });
});

describe('layers', () => {
  it('the first photo covers the canvas, later ones come in smaller', () => {
    const doc = sample();
    expect(doc.layers[0].scale).toBe(1);
    // a small photo keeps its own size, in the middle
    expect(doc.layers[1].scale).toBe(1);
    expect(doc.layers[1].x).toBe(400);
    const big = makeLayer(doc, { id: 'd', name: 'Big', kind: 'photo', src: 'img-d', w: 1600, h: 1200 });
    expect(big.scale).toBeCloseTo(0.35);
    // a logo twice as wide as the canvas is shrunk to sit inside it
    expect(doc.layers[2].scale * 1000).toBeLessThanOrEqual(800 * 0.5 + 1e-6);
  });

  it('reorders within bounds', () => {
    const doc = sample();
    expect(moveLayer(doc, 'a', 1).layers.map((l) => l.id)).toEqual(['b', 'a', 'c']);
    expect(moveLayer(doc, 'a', 9).layers.map((l) => l.id)).toEqual(['b', 'c', 'a']);
    expect(moveLayer(doc, 'a', -1)).toBe(doc);
    expect(moveLayer(doc, 'nope', 1)).toBe(doc);
  });

  it('patches, duplicates and removes without touching the original', () => {
    const doc = sample();
    const patched = patchLayer(doc, 'b', { opacity: 0.5 });
    expect(patched.layers[1].opacity).toBe(0.5);
    expect(doc.layers[1].opacity).toBe(1);
    expect(patched.layers[0]).toBe(doc.layers[0]);
    expect(patchLayer(doc, 'nope', { opacity: 0 })).toBe(doc);

    const dup = duplicateLayer(doc, 'b', 'b2');
    expect(dup.layers.map((l) => l.id)).toEqual(['a', 'b', 'b2', 'c']);
    expect(dup.layers[2].src).toBe('img-b');
    expect(dup.layers[2].adjust).not.toBe(dup.layers[1].adjust);
    expect(dup.layers[2].x).toBeGreaterThan(dup.layers[1].x);

    expect(removeLayer(doc, 'b').layers.map((l) => l.id)).toEqual(['a', 'c']);
    expect(removeLayer(doc, 'nope')).toBe(doc);
  });

  it('lists the pictures a project needs', () => {
    let doc = sample();
    doc = patchLayer(doc, 'b', { mask: 'mask-b', fxMask: 'fx-b' });
    expect([...usedAssets(doc)].sort()).toEqual(['fx-b', 'img-a', 'img-b', 'img-c', 'mask-b']);
  });

  it('keys pixels by what changes them only', () => {
    const l = sample().layers[1];
    expect(isUntouched(l)).toBe(true);
    const moved = { ...l, x: 5, opacity: 0.2, blend: 'multiply' as const };
    expect(pixelKey(moved)).toBe(pixelKey(l));
    expect(pixelKey({ ...l, adjust: { ...l.adjust, contrast: 10 } })).not.toBe(pixelKey(l));
    expect(pixelKey({ ...l, mask: 'm' })).not.toBe(pixelKey(l));
    expect(isUntouched({ ...l, mask: 'm' })).toBe(false);
    // feather means nothing without a cut-out, and a look at zero is no look
    expect(pixelKey({ ...l, feather: 9 })).toBe(pixelKey(l));
    expect(pixelKey({ ...l, look: { id: 'mono', amount: 0 } })).toBe(pixelKey(l));
    expect(isUntouched({ ...l, look: { id: 'mono', amount: 0 } })).toBe(true);
  });
});

describe('canvas size', () => {
  it('grows about the middle and keeps every layer where it looks', () => {
    const doc = sample();
    const big = resizeCanvas(doc, 1000, 700);
    expect([big.w, big.h, big.crop]).toEqual([1000, 700, null]);
    // 100 more on each side, 50 above and below: everything moves that far from the new corner.
    expect(big.layers.map((l) => [l.x - doc.layers[big.layers.indexOf(l)].x, l.y - doc.layers[big.layers.indexOf(l)].y])).toEqual(doc.layers.map(() => [100, 50]));
  });

  it('bakes a crop in, about the middle of what was kept', () => {
    const doc = setCrop(sample(), { x: 100, y: 50, w: 300, h: 200 });
    const out = resizeCanvas(doc, 300, 200);
    expect([out.w, out.h, out.crop]).toEqual([300, 200, null]);
    expect(out.layers[0].x).toBe(doc.layers[0].x - 100);
    expect(out.layers[0].y).toBe(doc.layers[0].y - 50);
  });

  it('leaves an unchanged size alone and keeps to sensible limits', () => {
    const doc = sample();
    expect(resizeCanvas(doc, 800, 600)).toBe(doc);
    expect(resizeCanvas(doc, 1, 99999).w).toBe(16);
    expect(resizeCanvas(doc, 1, 99999).h).toBe(8000);
  });
});

describe('patching a layer', () => {
  it('is not a change when nothing changes', () => {
    const doc = sample();
    expect(patchLayer(doc, 'b', { scale: doc.layers[1].scale, adjust: { ...doc.layers[1].adjust }, look: null })).toBe(doc);
    expect(patchLayer(doc, 'b', { adjust: { ...doc.layers[1].adjust, clarity: 5 } })).not.toBe(doc);
    expect(patchLayer(doc, 'b', { mask: 'm1' }).layers[1].mask).toBe('m1');
  });
});

describe('a cropped layer', () => {
  const before = { of: 'img-cut', src: 'img-whole', w: 400, h: 300, mask: 'm-whole', fxMask: null, feather: 0, x: 40, y: 20, kind: 'photo' as const };

  it('keeps what it was, and the pictures that needs, while its own picture is still the cropped one', () => {
    const doc = sample();
    const cut = { ...doc.layers[1], src: 'img-cut', w: 200, h: 150, uncropped: before };
    const d = { ...doc, layers: [doc.layers[0], cut] };
    expect([...usedAssets(d)].sort()).toEqual(['img-a', 'img-cut', 'img-whole', 'm-whole']);
    expect(normalizeDoc(JSON.parse(JSON.stringify(d)))!.layers[1].uncropped).toEqual(before);
  });

  it('forgets it once the picture has become something else', () => {
    const doc = sample();
    const filled = { ...doc.layers[1], src: 'img-filled', uncropped: before };
    const d = { ...doc, layers: [doc.layers[0], filled] };
    expect([...usedAssets(d)].sort()).toEqual(['img-a', 'img-filled']);
    expect(normalizeDoc(JSON.parse(JSON.stringify(d)))!.layers[1].uncropped).toBeUndefined();
  });
});

describe('a warped layer', () => {
  const grid = [0, 1, 2].flatMap((j) => [0, 1, 2].map((i) => ({ x: i * 200, y: j * 150 + (i === 1 ? -30 : 0) })));
  const before = { src: 'img-flat', w: 400, h: 300, mask: null, fxMask: null, feather: 0, x: 0, y: -30, kind: 'photo' as const, grid };

  it('keeps what it was, and the pictures that needs, while its pictures are the warped ones', () => {
    const doc = sample();
    const bent = { ...doc.layers[1], src: 'img-bent', mask: null, fxMask: null, unwarped: { ...before, of: 'img-bent||' } };
    const d = { ...doc, layers: [doc.layers[0], bent] };
    expect([...usedAssets(d)].sort()).toEqual(['img-a', 'img-bent', 'img-flat']);
    expect(normalizeDoc(JSON.parse(JSON.stringify(d)))!.layers[1].unwarped).toEqual({ ...before, of: 'img-bent||' });
  });

  it('forgets it once the layer is cut afterwards', () => {
    const doc = sample();
    const cut = { ...doc.layers[1], src: 'img-bent', mask: 'm-new', fxMask: null, unwarped: { ...before, of: 'img-bent||' } };
    const d = { ...doc, layers: [doc.layers[0], cut] };
    expect(usedAssets(d).has('img-flat')).toBe(false);
    expect(normalizeDoc(JSON.parse(JSON.stringify(d)))!.layers[1].unwarped).toBeUndefined();
  });
});

describe('borders', () => {
  it('survive a save and a load, and nonsense is dropped', () => {
    const doc = sample();
    const text = { ...doc.layers[0], id: 't', kind: 'text' as const, text: { content: 'Hi', font: 'poppins', color: '#fff', align: 'center' as const, border: { color: '#000000', width: 12 } } };
    const shape = { ...doc.layers[0], id: 's', kind: 'shape' as const, shape: { type: 'star' as const, color: '#fff', border: { color: '#ff0000', width: 500 } } };
    const none = { ...doc.layers[0], id: 'n', kind: 'shape' as const, shape: { type: 'rect' as const, color: '#fff', border: { color: '#ff0000', width: 0 } } };
    const back = normalizeDoc(JSON.parse(JSON.stringify({ ...doc, layers: [text, shape, none] })))!;
    expect(back.layers[0].text?.border).toEqual({ color: '#000000', width: 12 });
    expect(back.layers[1].shape?.border).toEqual({ color: '#ff0000', width: 60 });
    expect(back.layers[2].shape?.border).toBeUndefined();
  });
});

describe('crop', () => {
  it('defaults to the whole canvas and snaps back to it', () => {
    const doc = sample();
    expect(cropRect(doc)).toEqual({ x: 0, y: 0, w: 800, h: 600 });
    const c = setCrop(doc, { x: 100, y: 50, w: 300, h: 200 });
    expect(c.crop).toEqual({ x: 100, y: 50, w: 300, h: 200 });
    expect(setCrop(c, { x: 0, y: 0, w: 800, h: 600 }).crop).toBeNull();
    expect(setCrop(c, null).crop).toBeNull();
  });

  it('stays on the canvas', () => {
    expect(clampCrop({ w: 800, h: 600 }, { x: -50, y: 500, w: 900, h: 300 })).toEqual({ x: 0, y: 300, w: 800, h: 300 });
    expect(clampCrop({ w: 800, h: 600 }, { x: 10, y: 10, w: 1, h: 1 }).w).toBe(16);
  });

  it('fits a shape', () => {
    const doc = sample();
    const sq = cropToAspect(doc, 1);
    expect(sq).toEqual({ x: 100, y: 0, w: 600, h: 600 });
    const wide = cropToAspect(doc, 16 / 9);
    expect(wide.w).toBe(800);
    expect(wide.h).toBeCloseTo(450);
    expect(wide.y).toBeCloseTo(75);
  });

  it('drags handles', () => {
    const doc = { w: 800, h: 600 };
    const start = { x: 100, y: 100, w: 400, h: 300 };
    expect(dragCrop(doc, start, 'se', 50, 20, null)).toEqual({ x: 100, y: 100, w: 450, h: 320 });
    expect(dragCrop(doc, start, 'nw', -500, -500, null)).toEqual({ x: 0, y: 0, w: 500, h: 400 });
    expect(dragCrop(doc, start, 'move', 1000, -1000, null)).toEqual({ x: 400, y: 0, w: 400, h: 300 });
    // cannot turn inside out
    expect(dragCrop(doc, start, 'e', -1000, 0, null).w).toBe(16);
  });

  it('keeps a shape while dragging', () => {
    const doc = { w: 800, h: 600 };
    const start = { x: 100, y: 100, w: 300, h: 300 };
    const r = dragCrop(doc, start, 'se', 100, 40, 1);
    expect(r.w).toBeCloseTo(r.h);
    expect(r.x).toBe(100);
    expect(r.y).toBe(100);
    // against the edge of the canvas the square stops growing rather than bending
    const big = dragCrop(doc, start, 'se', 900, 900, 1);
    expect(big.w).toBeCloseTo(big.h);
    expect(big.y + big.h).toBeLessThanOrEqual(600 + 1e-6);
    const side = dragCrop(doc, start, 'e', 100, 0, 1);
    expect(side.w).toBeCloseTo(side.h);
    expect(side.y + side.h / 2).toBeCloseTo(250);
  });
});

describe('saved projects', () => {
  it('round-trip through JSON', () => {
    const doc = setCrop(patchLayer(sample(), 'b', { mask: 'm1', look: { id: 'mono', amount: 0.5 }, blend: 'screen' }), { x: 10, y: 10, w: 100, h: 100 });
    expect(normalizeDoc(JSON.parse(JSON.stringify(doc)))).toEqual(doc);
  });

  it('repairs what it can and refuses the rest', () => {
    expect(normalizeDoc(null)).toBeNull();
    expect(normalizeDoc({ id: 'x' })).toBeNull();
    expect(normalizeDoc({ id: 'x', layers: [], w: 0, h: 10 })).toBeNull();
    const doc = normalizeDoc({
      id: 'x',
      w: 100,
      h: 80,
      crop: { x: -5, y: 0, w: 500, h: 40 },
      layers: [{ id: 'l', src: 's', w: 10, h: 10, opacity: 7, blend: 'sparkle', adjust: { exposure: 900, contrast: 'no' } }, { id: 'broken' }, 'junk'],
    });
    expect(doc).not.toBeNull();
    expect(doc!.layers).toHaveLength(1);
    expect(doc!.layers[0].opacity).toBe(1);
    expect(doc!.layers[0].blend).toBe('normal');
    expect(doc!.layers[0].adjust.exposure).toBe(100);
    expect(doc!.layers[0].adjust.contrast).toBe(0);
    expect(doc!.crop).toEqual({ x: 0, y: 0, w: 100, h: 40 });
  });
});

describe('working size', () => {
  it('caps the long side and never enlarges', () => {
    expect(workingSize(4032, 3024, 2048)).toEqual({ w: 2048, h: 1536 });
    expect(workingSize(3024, 4032, 2048)).toEqual({ w: 1536, h: 2048 });
    expect(workingSize(640, 480, 2048)).toEqual({ w: 640, h: 480 });
  });
});

describe('a background', () => {
  const withBack = (): Doc => {
    let doc: Doc = { ...newDoc('p2', 'Blank', 1080, 1350, 1), sized: true };
    doc = addLayer(doc, makeLayer(doc, { id: 'bg', name: 'Background', kind: 'background', src: 'img-bg', w: 64, h: 64, color: '#ff0000' }), 0);
    return doc;
  };
  const covers = (doc: Doc, id: string): boolean => {
    const l = doc.layers.find((x) => x.id === id)!;
    return [
      [0, 0],
      [doc.w, 0],
      [doc.w, doc.h],
      [0, doc.h],
    ].every(([x, y]) => insideLayer(l, x, y));
  };

  it('covers the whole canvas, past every edge', () => {
    const doc = withBack();
    expect(isBackground(doc.layers[0])).toBe(true);
    expect(covers(doc, 'bg')).toBe(true);
  });

  it('cannot be moved, flipped or turned: it stays over the canvas', () => {
    const doc = withBack();
    expect(patchLayer(doc, 'bg', { x: 10, y: 10, rot: 1, flipX: true, scale: 0.1 })).toBe(doc);
    const recolored = patchLayer(doc, 'bg', { color: '#00ff00', src: 'img-bg2' });
    expect(recolored.layers[0].color).toBe('#00ff00');
    expect(covers(recolored, 'bg')).toBe(true);
  });

  it('follows the canvas when it changes size or everything is turned', () => {
    const doc = withBack();
    const wide = resizeCanvas(doc, 3000, 1000);
    expect(wide.sized).toBe(true);
    expect(covers(wide, 'bg')).toBe(true);
    const turned = straighten(withBack(), 20);
    expect(turned.layers[0].rot).toBe(0);
    expect(covers(turned, 'bg')).toBe(true);
  });

  it('goes at the bottom, and the first photo on it is the picture, as large as fits', () => {
    let doc = withBack();
    doc = addLayer(doc, makeLayer(doc, { id: 'ph', name: 'Photo', kind: 'photo', src: 'img-ph', w: 2160, h: 2700 }));
    expect(doc.layers.map((l) => l.id)).toEqual(['bg', 'ph']);
    expect(doc.layers[1].scale).toBeCloseTo(0.5);
    // A chosen size is kept: a logo on an empty chosen canvas does not fill it.
    const empty: Doc = { ...newDoc('p3', 'Blank', 1080, 1080, 1), sized: true };
    const logo = makeLayer(empty, { id: 'lg', name: 'Logo', kind: 'logo', src: 'img-lg', w: 500, h: 500 });
    expect(logo.scale).toBeLessThan(1080 / 500);
  });

  it('is not nudged by Duplicate', () => {
    const doc = duplicateLayer(withBack(), 'bg', 'bg2');
    expect(doc.layers[1].x).toBe(doc.layers[0].x);
    expect(covers(doc, 'bg2')).toBe(true);
  });

  it('survives a save and a load with its color, and a canvas that was chosen stays chosen', () => {
    const back = normalizeDoc(JSON.parse(JSON.stringify(withBack())))!;
    expect(back.sized).toBe(true);
    expect(back.layers[0].kind).toBe('background');
    expect(back.layers[0].color).toBe('#ff0000');
    expect(covers(back, 'bg')).toBe(true);
    expect(fitBackgrounds(back)).toBe(back);
  });
});

describe('no color on text and shapes', () => {
  const red: ShapeSpec = { type: 'rect', color: '#e5484d' };
  it('keeps the old color as an outline when no color is picked', () => {
    const now = keepSeen(red, { ...red, color: '' }, 0.5);
    expect(now.color).toBe('');
    expect(now.border).toEqual({ color: '#e5484d', width: 12 });
  });
  it('keeps a border that is already there', () => {
    const framed: ShapeSpec = { ...red, border: { color: '#111113', width: 4 } };
    expect(keepSeen(framed, { ...framed, color: '' }, 1)).toEqual({ ...framed, color: '' });
  });
  it('fills with the border color when the border of an outline comes off', () => {
    const outline: ShapeSpec = { type: 'rect', color: '', border: { color: '#22c55e', width: 6 } };
    const now = keepSeen(outline, { ...outline, border: undefined }, 1);
    expect(now.color).toBe('#22c55e');
    expect(now.border).toBeUndefined();
  });
  it('leaves ordinary changes alone', () => {
    const next = { ...red, color: '#111113' };
    expect(keepSeen(red, next, 1)).toBe(next);
  });
});
