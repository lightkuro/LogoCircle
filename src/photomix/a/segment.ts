import type { InteractiveSegmenterLegacy } from '@mediapipe/tasks-vision';

/**
 * Smart cut-out: Google's MagicTouch model (MediaPipe, Apache-2.0), run on this device.
 * The WebAssembly (about 15 MB) and the model (about 6 MB) are fetched the first time it is
 * used, from this site, then come from the browser cache. Nothing is uploaded.
 */
const WASM = '/photomix/wasm/vision_wasm_internal';
const MODEL = '/photomix/models/magic_touch.tflite';
const SIZES = { wasm: 14_665_716, model: 6_227_884 };

let ready: Promise<InteractiveSegmenterLegacy> | null = null;

async function fetchWithProgress(url: string, expected: number, onBytes: (n: number) => void): Promise<Uint8Array> {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`Could not load ${url}`);
  const total = Number(res.headers.get('content-length')) || expected;
  const reader = res.body.getReader();
  const out = new Uint8Array(total);
  let n = 0;
  const parts: Uint8Array[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (n + value.length <= out.length) out.set(value, n);
    else parts.push(value);
    n += value.length;
    onBytes(value.length);
  }
  if (!parts.length && n === out.length) return out;
  // the size was not what the header said: put it together the slow way
  const all = new Uint8Array(n);
  all.set(out.subarray(0, Math.min(n, out.length)));
  let at = Math.min(n, out.length);
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  return all;
}

/** Get the cut-out ready. `onProgress` gets 0 to 1 while downloading. */
export function loadSegmenter(onProgress?: (f: number) => void): Promise<InteractiveSegmenterLegacy> {
  if (ready) return ready;
  ready = (async () => {
    const total = SIZES.wasm + SIZES.model;
    let got = 0;
    const tick = (n: number): void => {
      got += n;
      onProgress?.(Math.min(1, got / total));
    };
    const [mp, wasm, model] = await Promise.all([import('@mediapipe/tasks-vision'), fetchWithProgress(`${WASM}.wasm`, SIZES.wasm, tick), fetchWithProgress(MODEL, SIZES.model, tick)]);
    const wasmUrl = URL.createObjectURL(new Blob([wasm as BlobPart], { type: 'application/wasm' }));
    const fileset = { wasmLoaderPath: `${WASM}.js`, wasmBinaryPath: wasmUrl };
    const make = (delegate: 'GPU' | 'CPU') =>
      mp.InteractiveSegmenterLegacy.createFromOptions(fileset, {
        baseOptions: { modelAssetBuffer: model, delegate },
        outputCategoryMask: false,
        outputConfidenceMasks: true,
      });
    try {
      return await make('GPU');
    } catch {
      return await make('CPU');
    }
  })();
  ready.catch(() => (ready = null));
  return ready;
}

export type Hint = { point: { x: number; y: number } } | { scribble: { x: number; y: number }[] };

/**
 * How sure the model is, 0 to 1 per pixel, that each pixel of `image` belongs to the thing the
 * hint is on. Points are 0-1 across the image.
 */
export async function segment(image: HTMLCanvasElement, hint: Hint): Promise<Float32Array> {
  const seg = await loadSegmenter();
  const roi = 'point' in hint ? { keypoint: hint.point } : { scribble: hint.scribble };
  const result = seg.segment(image, roi);
  try {
    const m = result.confidenceMasks?.[0];
    if (!m) throw new Error('The cut-out found nothing there');
    const data = m.getAsFloat32Array().slice();
    if (data.length !== image.width * image.height) throw new Error('Unexpected mask size');
    return data;
  } finally {
    result.close();
  }
}
