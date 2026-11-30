/**
 * The cut-out model, running on this device. Used inside a worker so the page stays
 * responsive, and directly on the page where a worker cannot run it.
 *
 * It is Google's MagicTouch through MediaPipe: given a photo and a point (or a scribble) on
 * something, it answers with a mask of that thing. Nothing is sent anywhere; the model and
 * its WebAssembly are fetched from this site.
 */
import { FilesetResolver, ImageSegmenter, InteractiveSegmenterLegacy } from '@mediapipe/tasks-vision';
import { refineMask } from '../core/filters';

export interface Point {
  /** 0 to 1 across the photo. */
  x: number;
  y: number;
}

export interface MaskResult {
  mask: Uint8Array;
  w: number;
  h: number;
}

const WASM = '/photomix/wasm';
const MODEL = '/photomix/models/magic_touch.tflite';
/** A small model (DeepLab v3, Apache-2.0) that knows 20 everyday things: people, pets, cars, bikes, bottles, plants… */
const SUBJECT_MODEL = '/photomix/models/deeplab_v3.tflite';

let segmenter: InteractiveSegmenterLegacy | null = null;
let files: Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>> | null = null;
let subjects: ImageSegmenter | null = null;
let loading: Promise<void> | null = null;
const images = new Map<string, ImageData>();

export function load(): Promise<void> {
  loading ??= (async () => {
    if (typeof document === 'undefined') {
      // In a module worker MediaPipe cannot pull in its loader script the usual way, and falls
      // back to `self.import`. The loader is a plain script from this site, run here as one.
      (self as unknown as { import: (url: string) => Promise<void> }).import = async (url) => {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`Could not load ${url}`);
        (0, eval)(await res.text());
      };
    }
    files = await FilesetResolver.forVisionTasks(WASM);
    segmenter = await InteractiveSegmenterLegacy.createFromOptions(files, {
      baseOptions: { modelAssetPath: MODEL, delegate: 'CPU' },
      outputConfidenceMasks: true,
      outputCategoryMask: false,
    });
  })();
  loading.catch(() => (loading = null));
  return loading;
}

/** Remember a photo to cut from. Only the latest few are kept. */
export function setImage(key: string, image: ImageData): void {
  images.delete(key);
  images.set(key, image);
  while (images.size > 2) images.delete(images.keys().next().value as string);
}

export const hasImage = (key: string): boolean => images.has(key);

/** The thing under one point, or under a scribble of several. */
export function segment(key: string, points: Point[]): MaskResult {
  const image = images.get(key);
  if (!segmenter || !image) throw new Error('not-ready');
  if (points.length === 0) throw new Error('no-points');
  const roi = points.length === 1 ? { keypoint: points[0] } : { scribble: points };
  let out: MaskResult | null = null;
  segmenter.segment(image, roi, (result) => {
    const masks = result.confidenceMasks;
    if (!masks || masks.length === 0) return;
    // The last mask is the thing that was pointed at (the first, when there are two, is everything else).
    const m = masks[masks.length - 1];
    const conf = m.getAsFloat32Array();
    const sameSize = m.width === image.width && m.height === image.height;
    out = {
      mask: sameSize ? refineMask(conf, image.data, m.width, m.height) : Uint8Array.from(conf, (v) => (v > 0.5 ? 255 : 0)),
      w: m.width,
      h: m.height,
    };
  });
  if (!out) throw new Error('no-mask');
  return out;
}

/** The deepest point of a blob in each of a few bands down it: a path that stays inside the blob. */
export function spine(inside: Uint8Array, w: number, h: number, bands = 6): Point[] {
  // How far each pixel is from the blob's edge (city-block distance, two passes).
  const d = new Uint16Array(w * h);
  const big = w + h;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      d[i] = inside[i] ? Math.min(x > 0 ? d[i - 1] + 1 : 1, y > 0 ? d[i - w] + 1 : 1, big) : 0;
    }
  let y0 = h;
  let y1 = -1;
  for (let y = h - 1; y >= 0; y--)
    for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x;
      if (!inside[i]) continue;
      d[i] = Math.min(d[i], x < w - 1 ? d[i + 1] + 1 : 1, y < h - 1 ? d[i + w] + 1 : 1);
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  if (y1 < 0) return [];
  const out: Point[] = [];
  const n = Math.max(1, Math.min(bands, Math.floor((y1 - y0 + 1) / 4)));
  for (let b = 0; b < n; b++) {
    const from = y0 + Math.floor(((y1 - y0 + 1) * b) / n);
    const to = y0 + Math.floor(((y1 - y0 + 1) * (b + 1)) / n);
    let best = -1;
    let bestD = 1;
    for (let y = from; y < to; y++) for (let x = 0; x < w; x++) if (d[y * w + x] > bestD) ((bestD = d[y * w + x]), (best = y * w + x));
    if (best >= 0) out.push({ x: ((best % w) + 0.5) / w, y: (Math.floor(best / w) + 0.5) / h });
  }
  return out;
}

/** Blobs of touching pixels, biggest first, each as its own map. Small specks are dropped. */
export function blobs(on: Uint8Array, w: number, h: number, minShare = 0.004): Uint8Array[] {
  const label = new Int32Array(w * h);
  const found: { map: Uint8Array; size: number }[] = [];
  const stack: number[] = [];
  for (let start = 0; start < on.length; start++) {
    if (!on[start] || label[start]) continue;
    const map = new Uint8Array(w * h);
    let size = 0;
    stack.push(start);
    label[start] = 1;
    while (stack.length) {
      const i = stack.pop()!;
      map[i] = 1;
      size++;
      const x = i % w;
      if (x > 0 && on[i - 1] && !label[i - 1]) ((label[i - 1] = 1), stack.push(i - 1));
      if (x < w - 1 && on[i + 1] && !label[i + 1]) ((label[i + 1] = 1), stack.push(i + 1));
      if (i >= w && on[i - w] && !label[i - w]) ((label[i - w] = 1), stack.push(i - w));
      if (i + w < on.length && on[i + w] && !label[i + w]) ((label[i + w] = 1), stack.push(i + w));
    }
    if (size >= on.length * minShare) found.push({ map, size });
  }
  return found.sort((a, b) => b.size - a.size).map((f) => f.map);
}

/**
 * Auto: find the main things in the photo with no pointing at all. A small model says roughly
 * where people, animals and everyday objects are; the cut-out model then traces each one properly.
 * Throws `no-subject` when it recognises nothing.
 */
export async function autoSubject(key: string): Promise<MaskResult> {
  const image = images.get(key);
  if (!segmenter || !files || !image) throw new Error('not-ready');
  subjects ??= await ImageSegmenter.createFromOptions(files, {
    baseOptions: { modelAssetPath: SUBJECT_MODEL, delegate: 'CPU' },
    runningMode: 'IMAGE',
    outputCategoryMask: true,
    outputConfidenceMasks: false,
  });
  let rough: { on: Uint8Array; w: number; h: number } | null = null;
  subjects.segment(image, (result) => {
    const m = result.categoryMask;
    if (!m) return;
    // Category 0 is the background; anything else is a thing.
    rough = { on: Uint8Array.from(m.getAsUint8Array(), (v) => (v ? 1 : 0)), w: m.width, h: m.height };
  });
  if (!rough) throw new Error('no-subject');
  const { on, w, h } = rough as { on: Uint8Array; w: number; h: number };
  // Work on a small map: that is all the rough answer is worth, and it keeps this quick.
  const sw = Math.min(w, 192);
  const sh = Math.max(1, Math.round((h * sw) / w));
  const small = new Uint8Array(sw * sh);
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) small[y * sw + x] = on[Math.min(h - 1, Math.floor(((y + 0.5) * h) / sh)) * w + Math.min(w - 1, Math.floor(((x + 0.5) * w) / sw))];
  if (blobs(small, sw, sh).length === 0) throw new Error('no-subject');
  let out: MaskResult | null = null;
  // Trace the biggest part not yet traced, and go again: touching subjects (a row of pets) come out one by one.
  const left = small.slice();
  for (let round = 0; round < 6; round++) {
    const thing = blobs(left, sw, sh, 0.006)[0];
    if (!thing) break;
    // Whatever happens, this part is not tried again.
    for (let i = 0; i < left.length; i++) if (thing[i]) left[i] = 0;
    const path = spine(thing, sw, sh);
    if (path.length === 0) continue;
    const r = segment(key, path);
    // Keep only what agrees with the rough answer: the tracing may spill onto the background.
    let overlap = 0;
    let area = 0;
    for (let y = 0; y < r.h; y++)
      for (let x = 0; x < r.w; x++) {
        if (r.mask[y * r.w + x] < 128) continue;
        area++;
        if (small[Math.min(sh - 1, Math.floor((y * sh) / r.h)) * sw + Math.min(sw - 1, Math.floor((x * sw) / r.w))]) overlap++;
      }
    if (area === 0 || overlap / area < 0.5) continue;
    // What was traced is done; what is left of the rough answer waits for the next round.
    for (let y = 0; y < sh; y++)
      for (let x = 0; x < sw; x++) if (r.mask[Math.min(r.h - 1, Math.floor(((y + 0.5) * r.h) / sh)) * r.w + Math.min(r.w - 1, Math.floor(((x + 0.5) * r.w) / sw))] >= 128) left[y * sw + x] = 0;
    for (let i = 0; i < left.length; i++) if (thing[i] && small[i] && left[i] === 0) left[i] = 0;
    if (!out) out = r;
    else for (let i = 0; i < out.mask.length; i++) if (r.mask[i] > out.mask[i]) out.mask[i] = r.mask[i];
    // The rest of this blob (another animal beside the first) is still to do.
    for (let y = 0; y < sh; y++)
      for (let x = 0; x < sw; x++) {
        const i = y * sw + x;
        if (thing[i] && r.mask[Math.min(r.h - 1, Math.floor(((y + 0.5) * r.h) / sh)) * r.w + Math.min(r.w - 1, Math.floor(((x + 0.5) * r.w) / sw))] < 128) left[i] = 1;
      }
  }
  if (!out) throw new Error('no-subject');
  return out;
}
