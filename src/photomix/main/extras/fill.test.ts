import { describe, expect, it } from 'vitest';
import { channelOf, resizePlane } from './resample';
import { FILL_SIZE, borrowDetail, cropFor, matchColour, grow, growFor, holeBounds, pasteFill, planRegions, prepareFill, union, type FillJob, type Rect } from './fill';

const N = FILL_SIZE * FILL_SIZE;

/** A photo with a gentle gradient and some grit, so every pixel is its own. */
function photo(w: number, h: number): Uint8ClampedArray {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const grit = ((x * 7919 + y * 104729) % 23) - 11;
      px.set([40 + (x * 150) / w + grit, 60 + (y * 120) / h + grit, 90 + grit, 255], (y * w + x) * 4);
    }
  }
  return px;
}

function marks(w: number, h: number, ...rects: Rect[]): Uint8Array {
  const m = new Uint8Array(w * h);
  for (const r of rects) for (let y = r.y; y < r.y + r.h; y++) m.fill(255, y * w + r.x, y * w + r.x + r.w);
  return m;
}

/** A stand-in for the model: answers with a flat colour everywhere. */
const flatAnswer = (r: number, g: number, b: number): Float32Array => {
  const a = new Float32Array(N * 3);
  a.fill(r, 0, N);
  a.fill(g, N, 2 * N);
  a.fill(b, 2 * N);
  return a;
};

/** A stand-in for a perfect model: answers with the piece as it was, marks and all, at 512 × 512. */
function sameAnswer(px: Uint8ClampedArray, w: number, job: FillJob): Float32Array {
  const { x, y, w: cw, h: ch } = job.crop;
  const a = new Float32Array(N * 3);
  for (let c = 0; c < 3; c++) a.set(resizePlane(channelOf(px, w, x, y, cw, ch, c), cw, ch, FILL_SIZE, FILL_SIZE), c * N);
  return a;
}

describe('finding the marks', () => {
  it('bounds everything above 127 and nothing else', () => {
    const m = new Uint8Array(20 * 10);
    m[3 * 20 + 4] = 128;
    m[7 * 20 + 15] = 255;
    m[1 * 20 + 1] = 127;
    expect(holeBounds(m, 20, 10)).toEqual({ x: 4, y: 3, w: 12, h: 5 });
    expect(holeBounds(new Uint8Array(200), 20, 10)).toBeNull();
    expect(holeBounds(m, 20, 10, { x: 0, y: 0, w: 10, h: 10 })).toEqual({ x: 4, y: 3, w: 1, h: 1 });
  });

  it('keeps marks far apart as separate groups, in reading order', () => {
    const m = marks(2000, 1500, { x: 1500, y: 1200, w: 60, h: 40 }, { x: 100, y: 100, w: 50, h: 50 });
    expect(planRegions(m, 2000, 1500)).toEqual([
      { x: 100, y: 100, w: 50, h: 50 },
      { x: 1500, y: 1200, w: 60, h: 40 },
    ]);
  });

  it('joins marks that fit one 512-pixel piece', () => {
    const m = marks(2000, 1500, { x: 100, y: 100, w: 40, h: 40 }, { x: 260, y: 180, w: 40, h: 40 });
    expect(planRegions(m, 2000, 1500)).toEqual([{ x: 100, y: 100, w: 200, h: 120 }]);
  });

  it('joins large marks that lie close', () => {
    const m = marks(2000, 1500, { x: 100, y: 100, w: 400, h: 400 }, { x: 560, y: 100, w: 400, h: 400 });
    expect(planRegions(m, 2000, 1500)).toEqual([{ x: 100, y: 100, w: 860, h: 400 }]);
  });

  it('never plans more than six pieces', () => {
    const many: Rect[] = [];
    for (let i = 0; i < 12; i++) many.push({ x: 60 + (i % 4) * 900, y: 60 + Math.floor(i / 4) * 900, w: 30, h: 30 });
    const regions = planRegions(marks(3600, 2700, ...many), 3600, 2700);
    expect(regions.length).toBeLessThanOrEqual(6);
    const all = regions.reduce(union);
    expect(all).toEqual({ x: 60, y: 60, w: 2730, h: 1830 });
  });

  it('plans nothing when nothing is marked', () => {
    expect(planRegions(new Uint8Array(64 * 64), 64, 64)).toEqual([]);
  });
});

describe('the piece the model looks at', () => {
  it('is 512 pixels for small marks, centred on them: no resizing at all', () => {
    expect(cropFor({ x: 1000, y: 800, w: 40, h: 60 }, 2560, 1920)).toEqual({ x: 764, y: 574, w: 512, h: 512 });
  });

  it('is twice the size of larger marks', () => {
    const c = cropFor({ x: 1000, y: 700, w: 400, h: 300 }, 2560, 1920);
    expect(c).toEqual({ x: 800, y: 450, w: 800, h: 800 });
  });

  it('stays inside the photo', () => {
    expect(cropFor({ x: 0, y: 0, w: 30, h: 30 }, 2560, 1920)).toEqual({ x: 0, y: 0, w: 512, h: 512 });
    expect(cropFor({ x: 2500, y: 1900, w: 60, h: 20 }, 2560, 1920)).toEqual({ x: 2048, y: 1408, w: 512, h: 512 });
  });

  it('takes what there is of a photo smaller than the piece', () => {
    expect(cropFor({ x: 10, y: 10, w: 20, h: 20 }, 300, 200)).toEqual({ x: 0, y: 0, w: 300, h: 200 });
    // Marks wider than the photo is tall: as wide as needed, as tall as the photo.
    expect(cropFor({ x: 100, y: 400, w: 700, h: 100 }, 1280, 960)).toEqual({ x: 0, y: 0, w: 1280, h: 960 });
  });

  it('always holds the marks it was made for', () => {
    for (const b of [
      { x: 0, y: 0, w: 1280, h: 10 },
      { x: 600, y: 0, w: 10, h: 960 },
      { x: 1200, y: 900, w: 80, h: 60 },
      { x: 300, y: 300, w: 500, h: 500 },
    ]) {
      const c = cropFor(b, 1280, 960);
      expect(c.x).toBeLessThanOrEqual(b.x);
      expect(c.y).toBeLessThanOrEqual(b.y);
      expect(c.x + c.w).toBeGreaterThanOrEqual(b.x + b.w);
      expect(c.y + c.h).toBeGreaterThanOrEqual(b.y + b.h);
      expect(c.x + c.w).toBeLessThanOrEqual(1280);
      expect(c.y + c.h).toBeLessThanOrEqual(960);
    }
  });

  it('grows the marks more in a larger piece', () => {
    expect(growFor({ x: 0, y: 0, w: 512, h: 512 })).toBe(4);
    expect(growFor({ x: 0, y: 0, w: 2048, h: 1024 })).toBe(10);
  });
});

describe('growing marks', () => {
  it('adds a border of the given width, and stops at the edge', () => {
    const m = new Uint8Array(9 * 9);
    m[4 * 9 + 4] = 1;
    m[0] = 1;
    const g = grow(m, 9, 9, 2);
    const rows = Array.from({ length: 9 }, (_, y) => [...g.subarray(y * 9, y * 9 + 9)].join(''));
    expect(rows).toEqual(['111000000', '111000000', '111111100', '001111100', '001111100', '001111100', '001111100', '000000000', '000000000']);
    expect([...grow(m, 9, 9, 0)]).toEqual([...m]);
  });
});

describe('what goes into the fill model', () => {
  const w = 1280;
  const h = 960;
  const px = photo(w, h);

  it('is the piece itself when it is 512 pixels: every value the pixel / 255', () => {
    const hole = marks(w, h, { x: 600, y: 500, w: 30, h: 20 });
    const crop = cropFor(holeBounds(hole, w, h) as Rect, w, h);
    const job = prepareFill(px, hole, w, crop) as FillJob;
    expect(crop.w).toBe(512);
    for (const [x, y] of [
      [0, 0],
      [511, 511],
      [100, 37],
      [300, 200],
    ]) {
      for (let c = 0; c < 3; c++) expect(job.image[c * N + y * 512 + x]).toBeCloseTo(px[((crop.y + y) * w + crop.x + x) * 4 + c] / 255, 6);
    }
  });

  it('masks the marks and a rim around them, and nothing far from them', () => {
    const hole = marks(w, h, { x: 600, y: 500, w: 30, h: 20 });
    const crop = cropFor(holeBounds(hole, w, h) as Rect, w, h);
    const job = prepareFill(px, hole, w, crop) as FillJob;
    const at = (x: number, y: number): number => job.mask[(y - crop.y) * 512 + (x - crop.x)];
    expect(job.grown).toBe(4);
    expect(at(600, 500)).toBe(1);
    expect(at(629, 519)).toBe(1);
    expect(at(596, 496)).toBe(1);
    expect(at(633, 523)).toBe(1);
    expect(at(594, 500)).toBe(0);
    expect(at(636, 510)).toBe(0);
    for (const v of job.mask) expect(v === 0 || v === 1).toBe(true);
    expect(job.mask.reduce((a, b) => a + b, 0)).toBe(38 * 28);
  });

  it('blanks what is under the marks', () => {
    const hole = marks(w, h, { x: 600, y: 500, w: 30, h: 20 });
    const crop = cropFor(holeBounds(hole, w, h) as Rect, w, h);
    const job = prepareFill(px, hole, w, crop) as FillJob;
    for (let i = 0; i < N; i++) {
      if (job.mask[i]) expect(job.image[i] + job.image[N + i] + job.image[2 * N + i]).toBe(0);
    }
    expect(job.image[0]).toBeGreaterThan(0);
  });

  it('never half-keeps a mark when the piece is shrunk', () => {
    const hole = marks(w, h, { x: 300, y: 200, w: 500, h: 400 });
    const crop = cropFor(holeBounds(hole, w, h) as Rect, w, h);
    expect(crop).toEqual({ x: 50, y: 0, w: 1000, h: 960 });
    const job = prepareFill(px, hole, w, crop) as FillJob;
    // Every marked photo pixel lands on a masked model pixel.
    for (let y = 200; y < 600; y += 7) {
      for (let x = 300; x < 800; x += 7) {
        const mx = Math.floor(((x - crop.x) * 512) / crop.w);
        const my = Math.floor(((y - crop.y) * 512) / crop.h);
        expect(job.mask[my * 512 + mx]).toBe(1);
      }
    }
  });

  it('blends fully on the marks, not at all beyond the rim, and only where the model made pixels up', () => {
    const hole = marks(w, h, { x: 300, y: 200, w: 500, h: 400 });
    const crop = cropFor(holeBounds(hole, w, h) as Rect, w, h);
    const job = prepareFill(px, hole, w, crop) as FillJob;
    for (let y = 0; y < crop.h; y++) {
      for (let x = 0; x < crop.w; x++) {
        const i = y * crop.w + x;
        const a = job.blend[i];
        if (hole[(crop.y + y) * w + crop.x + x]) expect(a).toBe(1);
        if (a > 0) expect(job.made[i]).toBe(1);
        expect(a).toBeGreaterThanOrEqual(0);
        expect(a).toBeLessThanOrEqual(1);
      }
    }
    expect(job.changed.x).toBeLessThan(300);
    expect(job.changed.x).toBeGreaterThanOrEqual(300 - job.grown);
    expect(job.changed.w).toBeLessThanOrEqual(500 + 2 * job.grown);
  });

  it('has nothing to do where nothing is marked', () => {
    expect(prepareFill(px, new Uint8Array(w * h), w, { x: 0, y: 0, w: 512, h: 512 })).toBeNull();
  });
});

describe('putting the fill back', () => {
  const w = 1280;
  const h = 960;

  it('replaces marked pixels, fades over a thin seam, and leaves every other pixel exactly as it was', () => {
    const before = photo(w, h);
    const px = new Uint8ClampedArray(before);
    const hole = marks(w, h, { x: 600, y: 500, w: 30, h: 20 });
    const crop = cropFor(holeBounds(hole, w, h) as Rect, w, h);
    const job = prepareFill(px, hole, w, crop) as FillJob;
    pasteFill(px, w, job, flatAnswer(10, 200, 30));
    const rgb = (x: number, y: number): number[] => [...px.subarray((y * w + x) * 4, (y * w + x) * 4 + 4)];
    // The stand-in's colour is far from the photo around the marks, so it is pulled towards it by the limit, 28.
    expect(rgb(610, 510)).toEqual([38, 172, 58, 255]);
    expect(rgb(600, 500)).toEqual([38, 172, 58, 255]);
    // Just outside the marks: between the photo and the fill.
    const seam = rgb(598, 510);
    const was = [...before.subarray((510 * w + 598) * 4, (510 * w + 598) * 4 + 3)];
    expect(seam[1]).toBeGreaterThan(was[1]);
    expect(seam[1]).toBeLessThanOrEqual(172);
    let outside = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const inRect = x >= job.changed.x && x < job.changed.x + job.changed.w && y >= job.changed.y && y < job.changed.y + job.changed.h;
        if (inRect) continue;
        const i = (y * w + x) * 4;
        if (px[i] !== before[i] || px[i + 1] !== before[i + 1] || px[i + 2] !== before[i + 2] || px[i + 3] !== before[i + 3]) outside++;
      }
    }
    expect(outside).toBe(0);
    // The seam reaches as far as the marks were grown, and no further.
    expect(job.changed).toEqual({ x: 596, y: 496, w: 38, h: 28 });
  });

  it('changes nothing when the model gives back the same picture at its own size', () => {
    const before = photo(w, h);
    const px = new Uint8ClampedArray(before);
    const hole = marks(w, h, { x: 600, y: 500, w: 30, h: 20 });
    const job = prepareFill(px, hole, w, cropFor(holeBounds(hole, w, h) as Rect, w, h)) as FillJob;
    pasteFill(px, w, job, sameAnswer(px, w, job));
    let worst = 0;
    for (let i = 0; i < px.length; i++) worst = Math.max(worst, Math.abs(px[i] - before[i]));
    expect(worst).toBeLessThanOrEqual(1);
  });

  it('makes filled pixels solid where the photo was see-through', () => {
    const px = photo(w, h);
    for (let y = 495; y < 525; y++) for (let x = 595; x < 635; x++) px[(y * w + x) * 4 + 3] = 0;
    const hole = marks(w, h, { x: 600, y: 500, w: 30, h: 20 });
    const job = prepareFill(px, hole, w, cropFor(holeBounds(hole, w, h) as Rect, w, h)) as FillJob;
    pasteFill(px, w, job, flatAnswer(1, 2, 3));
    expect(px[(510 * w + 610) * 4 + 3]).toBe(255);
    expect(px[(495 * w + 595) * 4 + 3]).toBe(0);
  });

  it('gives a large fill the grit of the photo around it', () => {
    const before = photo(w, h);
    const px = new Uint8ClampedArray(before);
    const hole = marks(w, h, { x: 400, y: 250, w: 400, h: 400 });
    const crop = cropFor(holeBounds(hole, w, h) as Rect, w, h);
    expect(crop.w).toBe(800);
    const job = prepareFill(px, hole, w, crop) as FillJob;
    pasteFill(px, w, job, sameAnswer(px, w, job));
    // The model's answer, grown back from 512 pixels, has lost the grit; the paste must have most of it back.
    const spread = (data: Uint8ClampedArray): number => {
      let sum = 0;
      let n = 0;
      for (let y = 300; y < 600; y++) for (let x = 450; x < 750; x++, n++) sum += Math.abs(data[(y * w + x) * 4 + 2] - data[(y * w + x + 1) * 4 + 2]);
      return sum / n;
    };
    expect(spread(px)).toBeGreaterThan(spread(before) * 0.5);
    expect(spread(px)).toBeLessThan(spread(before) * 1.5);
    // And the colour underneath is still the model's.
    let drift = 0;
    for (let y = 300; y < 600; y += 5) for (let x = 450; x < 750; x += 5) drift += px[(y * w + x) * 4] - before[(y * w + x) * 4];
    expect(Math.abs(drift / 3600)).toBeLessThan(3);
  });

  it('borrows no detail for a piece that was not shrunk, or when there is nothing kept to borrow from', () => {
    const px = photo(w, h);
    const small = marks(w, h, { x: 600, y: 500, w: 30, h: 20 });
    const job = prepareFill(px, small, w, cropFor(holeBounds(small, w, h) as Rect, w, h)) as FillJob;
    const blank = (n: number): Float32Array[] => [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
    expect(borrowDetail(blank(512 * 512), blank(512 * 512), job)).toBeNull();
    const all = new Uint8Array(w * h).fill(255);
    const whole = prepareFill(px, all, w, { x: 0, y: 0, w, h }) as FillJob;
    expect(borrowDetail(blank(w * h), blank(w * h), whole)).toBeNull();
  });

  it('does not borrow from a busier or differently coloured thing nearby', () => {
    // A plain grey wall with fine grain, and a bold checked cloth to the right of the marks.
    const px = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const cloth = x >= 800;
        const v = cloth ? (((x >> 2) + (y >> 2)) & 1 ? 235 : 20) : 128 + (((x * 7919 + y * 104729) % 5) - 2);
        px.set(cloth ? [v, 255 - v, v] : [v, v, v, 255], (y * w + x) * 4);
        px[(y * w + x) * 4 + 3] = 255;
      }
    }
    const hole = marks(w, h, { x: 380, y: 250, w: 400, h: 400 });
    const job = prepareFill(px, hole, w, cropFor(holeBounds(hole, w, h) as Rect, w, h)) as FillJob;
    const before = new Uint8ClampedArray(px);
    pasteFill(px, w, job, flatAnswer(128, 128, 128));
    let worst = 0;
    for (let y = 260; y < 640; y++) for (let x = 390; x < 770; x++) worst = Math.max(worst, Math.abs(px[(y * w + x) * 4] - 128));
    // Grain of the wall is a couple of levels; the cloth's checks would be a hundred.
    expect(worst).toBeLessThan(12);
    expect(before[(300 * w + 900) * 4]).toBe(px[(300 * w + 900) * 4]);
  });

  it('fills a frame around the whole picture (making a picture larger) in one piece', () => {
    // 960 × 720 with the outer 80 pixels empty and see-through, as Expand hands it over.
    const fw = 960;
    const fh = 720;
    const px = photo(fw, fh);
    const hole = new Uint8Array(fw * fh);
    for (let y = 0; y < fh; y++) {
      for (let x = 0; x < fw; x++) {
        if (x >= 80 && x < fw - 80 && y >= 80 && y < fh - 80) continue;
        hole[y * fw + x] = 255;
        px.set([0, 0, 0, 0], (y * fw + x) * 4);
      }
    }
    const before = new Uint8ClampedArray(px);
    const regions = planRegions(hole, fw, fh);
    expect(regions).toEqual([{ x: 0, y: 0, w: fw, h: fh }]);
    const crop = cropFor(regions[0], fw, fh);
    expect(crop).toEqual({ x: 0, y: 0, w: fw, h: fh });
    const job = prepareFill(px, hole, fw, crop) as FillJob;
    expect(job.changed).toEqual({ x: 0, y: 0, w: fw, h: fh });
    // The model is shown the kept middle and a blank, masked frame.
    expect(job.mask[0]).toBe(1);
    expect(job.mask[511 * 512 + 511]).toBe(1);
    expect(job.mask[256 * 512 + 256]).toBe(0);
    expect(job.mask[256 * 512 + 20]).toBe(1);
    expect(job.mask[256 * 512 + 60]).toBe(0);
    pasteFill(px, fw, job, flatAnswer(90, 120, 150));
    // The frame is filled and solid, right into the corners; the middle is the photo's own.
    // (It carries the grain of the middle and is nudged towards its colour, so each value is near the model's, not exactly it.)
    for (const [x, y] of [
      [0, 0],
      [fw - 1, fh - 1],
      [40, 360],
      [480, 700],
      [fw - 1, 0],
    ]) {
      const [r, g, b, a] = px.subarray((y * fw + x) * 4, (y * fw + x) * 4 + 4);
      expect(Math.abs(r - 90)).toBeLessThan(50);
      expect(Math.abs(g - 120)).toBeLessThan(50);
      expect(Math.abs(b - 150)).toBeLessThan(50);
      expect(a).toBe(255);
    }
    let inner = 0;
    for (let y = 80 + job.grown; y < fh - 80 - job.grown; y++)
      for (let x = 80 + job.grown; x < fw - 80 - job.grown; x++) for (let c = 0; c < 4; c++) if (px[(y * fw + x) * 4 + c] !== before[(y * fw + x) * 4 + c]) inner++;
    expect(inner).toBe(0);
  });

  it('takes a colour cast off the fill, within a limit', () => {
    const cw = 600;
    const job = prepareFill(photo(w, h), marks(w, h, { x: 500, y: 400, w: 200, h: 200 }), w, { x: 300, y: 200, w: cw, h: cw }) as FillJob;
    const flat = (v: number): Float32Array[] => [new Float32Array(cw * cw).fill(v), new Float32Array(cw * cw).fill(v), new Float32Array(cw * cw).fill(v)];
    // The photo around the marks is grey 100; the fill came back at 110, 90 and 180.
    const filled = [new Float32Array(cw * cw).fill(110), new Float32Array(cw * cw).fill(90), new Float32Array(cw * cw).fill(180)];
    matchColour(flat(100), filled, job);
    expect(filled[0][300 * cw + 300]).toBeCloseTo(100, 3);
    expect(filled[1][300 * cw + 300]).toBeCloseTo(100, 3);
    // Too far off to be a cast: moved by the limit only.
    expect(filled[2][300 * cw + 300]).toBeCloseTo(152, 3);
    // A fill of the right colour is left alone.
    const right = flat(100);
    matchColour(flat(100), right, job);
    expect(right[0][300 * cw + 300]).toBe(100);
  });

  it('borrows the same detail every time', () => {
    const run = (): Uint8ClampedArray => {
      const px = photo(w, h);
      const hole = marks(w, h, { x: 400, y: 250, w: 400, h: 400 });
      const job = prepareFill(px, hole, w, cropFor(holeBounds(hole, w, h) as Rect, w, h)) as FillJob;
      pasteFill(px, w, job, sameAnswer(px, w, job));
      return px;
    };
    expect(run()).toEqual(run());
  });
});
