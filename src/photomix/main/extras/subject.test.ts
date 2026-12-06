import { describe, expect, it } from 'vitest';
import { channelOf, resizePlane } from './resample';
import { PACKS } from './packs';
import pins from './packs.json';
import { SUBJECT_SIZE, dropSpecks, normaliseAnswer, squashAnswer, subjectInput, subjectMask, sureAnswer, tone } from './subject';

const N = SUBJECT_SIZE * SUBJECT_SIZE;

function solid(w: number, h: number, r: number, g: number, b: number, a = 255): Uint8ClampedArray {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) px.set([r, g, b, a], i * 4);
  return px;
}

/** A model answer: `inside` in a rectangle given as shares of the picture, `outside` elsewhere. */
function answer(x0: number, y0: number, x1: number, y1: number, inside = 0.98, outside = 0.01): Float32Array {
  const p = new Float32Array(N).fill(outside);
  for (let y = Math.round(y0 * SUBJECT_SIZE); y < Math.round(y1 * SUBJECT_SIZE); y++)
    p.fill(inside, y * SUBJECT_SIZE + Math.round(x0 * SUBJECT_SIZE), y * SUBJECT_SIZE + Math.round(x1 * SUBJECT_SIZE));
  return p;
}

describe('resizing', () => {
  it('copies exactly at the same size', () => {
    const src = Float32Array.from({ length: 12 }, (_, i) => i * 3);
    expect([...resizePlane(src, 4, 3, 4, 3)]).toEqual([...src]);
  });

  it('keeps a flat picture flat, up and down', () => {
    const src = new Float32Array(30 * 20).fill(77);
    for (const [w, h] of [
      [7, 5],
      [60, 40],
      [30, 9],
      [512, 512],
    ])
      for (const v of resizePlane(src, 30, 20, w, h)) expect(v).toBeCloseTo(77, 3);
  });

  it('averages every pixel when shrinking', () => {
    // One white pixel in sixteen must not vanish, nor take over.
    const src = new Float32Array(16 * 16);
    for (let y = 0; y < 16; y += 4) for (let x = 0; x < 16; x += 4) src[y * 16 + x] = 160;
    const out = resizePlane(src, 16, 16, 4, 4);
    const mean = out.reduce((a, b) => a + b, 0) / out.length;
    expect(mean).toBeGreaterThan(8);
    expect(mean).toBeLessThan(12);
    for (const v of out) expect(v).toBeGreaterThan(0);
  });

  it('stays within the range of its source when growing', () => {
    const src = Float32Array.from({ length: 25 }, (_, i) => (i % 2 ? 255 : 0));
    for (const v of resizePlane(src, 5, 5, 23, 17)) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(255);
    }
  });

  it('reads one channel of a rectangle', () => {
    const px = new Uint8ClampedArray(4 * 3 * 4);
    for (let i = 0; i < 12; i++) px.set([i, 100 + i, 200 + i, 255], i * 4);
    expect([...channelOf(px, 4, 1, 1, 2, 2, 1)]).toEqual([105, 106, 109, 110]);
  });
});

describe('what goes into the subject model', () => {
  it('is three 1024 × 1024 planes of value / 255 − 0.5, red first', () => {
    const input = subjectInput(solid(40, 30, 255, 0, 51), 40, 30);
    expect(input).toHaveLength(N * 3);
    expect(input[0]).toBeCloseTo(0.5, 5);
    expect(input[N + 10]).toBeCloseTo(-0.5, 5);
    expect(input[2 * N + N - 1]).toBeCloseTo(51 / 255 - 0.5, 5);
  });

  it('stretches the photo over the whole square', () => {
    // Left half white, right half black, in a wide photo.
    const px = solid(200, 50, 0, 0, 0);
    for (let y = 0; y < 50; y++) for (let x = 0; x < 100; x++) px.set([255, 255, 255, 255], (y * 200 + x) * 4);
    const input = subjectInput(px, 200, 50);
    expect(input[500 * SUBJECT_SIZE + 100]).toBeCloseTo(0.5, 3);
    expect(input[500 * SUBJECT_SIZE + 900]).toBeCloseTo(-0.5, 3);
  });
});

describe("what is made of the subject model's answer", () => {
  it('stretches the answer over its own range', () => {
    const norm = normaliseAnswer(Float32Array.from([0.1, 0.5, 0.9])) as Float32Array;
    expect(norm[0]).toBeCloseTo(0);
    expect(norm[1]).toBeCloseTo(0.5);
    expect(norm[2]).toBeCloseTo(1);
  });

  it('finds no subject in a flat or faint answer', () => {
    expect(normaliseAnswer(new Float32Array(100).fill(0.7))).toBeNull();
    expect(normaliseAnswer(Float32Array.from([0.01, 0.2, 0.05]))).toBeNull();
    expect(subjectMask(new Float32Array(N).fill(0.02), solid(64, 64, 9, 9, 9), 64, 64)).toBeNull();
  });

  it('cuts haze, keeps what is sure, and is smooth between', () => {
    expect(tone(0)).toBe(0);
    expect(tone(0.2)).toBe(0);
    expect(tone(0.4)).toBe(128);
    expect(tone(0.6)).toBe(255);
    expect(tone(1)).toBe(255);
    let last = -1;
    for (let v = 0; v <= 1; v += 0.01) {
      expect(tone(v)).toBeGreaterThanOrEqual(last);
      last = tone(v);
    }
  });

  it('maps the answer onto the photo, whatever its shape', () => {
    const w = 300;
    const h = 120;
    const mask = subjectMask(answer(0.25, 0.25, 0.75, 0.75), solid(w, h, 90, 90, 90), w, h) as Uint8Array;
    expect(mask).toHaveLength(w * h);
    expect(mask[60 * w + 150]).toBe(255);
    expect(mask[60 * w + 80]).toBe(255);
    expect(mask[60 * w + 70]).toBe(0);
    expect(mask[25 * w + 150]).toBe(0);
    expect(mask[35 * w + 150]).toBe(255);
    expect(mask[5 * w + 5]).toBe(0);
    const on = mask.reduce((n, v) => n + (v > 127 ? 1 : 0), 0);
    expect(on / mask.length).toBeCloseTo(0.25, 1);
  });

  it('never selects transparent pixels', () => {
    const px = solid(64, 64, 200, 10, 10);
    for (let y = 0; y < 64; y++) for (let x = 32; x < 64; x++) px[(y * 64 + x) * 4 + 3] = 0;
    const mask = subjectMask(answer(0, 0, 1, 1, 0.99, 0.99).fill(0.01, 0, 2000), px, 64, 64) as Uint8Array;
    expect(mask[32 * 64 + 10]).toBe(255);
    expect(mask[32 * 64 + 50]).toBe(0);
  });

  it('drops a loose speck but keeps soft detail joined to the subject', () => {
    const w = 40;
    const h = 20;
    const mask = new Uint8Array(w * h);
    for (let y = 4; y < 16; y++) mask.fill(255, y * w + 4, y * w + 16);
    // A faint line out of the subject (a strap, a spoke), and a speck far away.
    for (let x = 16; x < 26; x++) mask[10 * w + x] = 60;
    mask[3 * w + 35] = 255;
    mask[3 * w + 36] = 200;
    dropSpecks(mask, w, h);
    expect(mask[10 * w + 10]).toBe(255);
    expect(mask[10 * w + 22]).toBe(60);
    expect(mask[3 * w + 35]).toBe(0);
    expect(mask[3 * w + 36]).toBe(0);
  });

  it('keeps a second subject of similar size', () => {
    const w = 40;
    const mask = new Uint8Array(w * 20);
    for (let y = 4; y < 16; y++) {
      mask.fill(255, y * w + 2, y * w + 14);
      mask.fill(255, y * w + 24, y * w + 34);
    }
    dropSpecks(mask, w, 20);
    expect(mask[10 * w + 8]).toBe(255);
    expect(mask[10 * w + 30]).toBe(255);
  });
});

describe('the fine cut-out model (desktop app)', () => {
  it('takes each colour centred and scaled the way it was trained', () => {
    const input = subjectInput(solid(8, 6, 255, 0, 124), 8, 6, 'birefnet');
    expect(input[0]).toBeCloseTo((1 - 0.485) / 0.229, 4);
    expect(input[N]).toBeCloseTo(-0.456 / 0.224, 4);
    expect(input[2 * N]).toBeCloseTo((124 / 255 - 0.406) / 0.225, 4);
  });

  it('squashes a raw answer to 0–1, and finds no subject in one that never reaches half', () => {
    const squashed = squashAnswer(Float32Array.from([-20, 0, 20])) as Float32Array;
    expect(squashed[0]).toBeLessThan(1e-6);
    expect(squashed[1]).toBeCloseTo(0.5, 6);
    expect(squashed[2]).toBeGreaterThan(1 - 1e-6);
    expect(squashAnswer(Float32Array.from([-9, -3, -0.1]))).toBeNull();
  });

  it('makes a mask from a raw answer and keeps soft edges soft', () => {
    const w = 64;
    const h = 48;
    // Raw numbers: strongly yes in the middle, strongly no outside, undecided in a band on the right.
    const raw = answer(0.25, 0.25, 0.75, 0.75, 8, -8);
    for (let y = Math.round(0.25 * SUBJECT_SIZE); y < Math.round(0.75 * SUBJECT_SIZE); y++)
      raw.fill(0, y * SUBJECT_SIZE + Math.round(0.75 * SUBJECT_SIZE), y * SUBJECT_SIZE + Math.round(0.85 * SUBJECT_SIZE));
    const mask = subjectMask(raw, solid(w, h, 90, 90, 90), w, h, 'birefnet') as Uint8Array;
    expect(mask[24 * w + 32]).toBe(255);
    expect(mask[4 * w + 4]).toBe(0);
    const soft = mask[24 * w + 51];
    expect(soft).toBeGreaterThan(90);
    expect(soft).toBeLessThan(165);
  });

  it('is not offered in a browser', () => {
    expect(PACKS.map((p) => p.id)).toEqual(['select-subject', 'smart-fill']);
    expect(PACKS.find((p) => p.id === 'smart-fill')?.bytes).toBe(36931151);
  });
});

describe('BEN3 (desktop app)', () => {
  it('takes the same input as the fine cut-out', () => {
    const px = solid(8, 6, 255, 0, 124);
    expect(subjectInput(px, 8, 6, 'ben3')).toEqual(subjectInput(px, 8, 6, 'birefnet'));
  });

  it('keeps an answer that is 0–1 already, and finds no subject in one that never reaches half', () => {
    const ready = Float32Array.from([0, 0.3, 0.9]);
    expect(sureAnswer(ready)).toBe(ready);
    expect(sureAnswer(Float32Array.from([0, 0.2, 0.5]))).toBeNull();
  });

  it('makes a mask from its answer and keeps soft edges soft', () => {
    const w = 64;
    const h = 48;
    // Sure in the middle, sure not outside, half sure in a band on the right.
    const prob = answer(0.25, 0.25, 0.75, 0.75, 0.999, 0.001);
    for (let y = Math.round(0.25 * SUBJECT_SIZE); y < Math.round(0.75 * SUBJECT_SIZE); y++)
      prob.fill(0.5, y * SUBJECT_SIZE + Math.round(0.75 * SUBJECT_SIZE), y * SUBJECT_SIZE + Math.round(0.85 * SUBJECT_SIZE));
    const mask = subjectMask(prob, solid(w, h, 90, 90, 90), w, h, 'ben3') as Uint8Array;
    expect(mask[24 * w + 32]).toBe(255);
    expect(mask[4 * w + 4]).toBe(0);
    const soft = mask[24 * w + 51];
    expect(soft).toBeGreaterThan(90);
    expect(soft).toBeLessThan(165);
    expect(subjectMask(new Float32Array(N).fill(0.2), solid(w, h, 90, 90, 90), w, h, 'ben3')).toBeNull();
  });

  it('is pinned like the other desktop tools, with its licences named', () => {
    const ben3 = pins.desktop.find((p) => p.id === 'subject-ben3');
    expect(ben3?.tool).toBe('subject');
    expect(ben3?.licence).toContain('MIT');
    expect(ben3?.licence).toContain('DINOv3');
    for (const pack of pins.desktop)
      for (const f of pack.files) {
        expect(f.url).toMatch(/^https:\/\/huggingface\.co\/[^/]+\/[^/]+\/resolve\/[0-9a-f]{40}\//);
        expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
      }
    expect(pins.packs.some((p) => p.id === 'subject-ben3')).toBe(false);
  });
});
