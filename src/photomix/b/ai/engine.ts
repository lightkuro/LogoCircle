/**
 * The cut-out model, running on this device. Used inside a worker so the page stays
 * responsive, and directly on the page where a worker cannot run it.
 *
 * It is Google's MagicTouch through MediaPipe: given a photo and a point (or a scribble) on
 * something, it answers with a mask of that thing. Nothing is sent anywhere; the model and
 * its WebAssembly are fetched from this site.
 */
import { FilesetResolver, InteractiveSegmenterLegacy } from '@mediapipe/tasks-vision';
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

let segmenter: InteractiveSegmenterLegacy | null = null;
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
    const files = await FilesetResolver.forVisionTasks(WASM);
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
