/**
 * The pictures a project points at: photos, and masks (kept in a canvas's alpha).
 *
 * A picture never changes once made, so undo only has to remember ids. Pictures in use are
 * held as canvases; ones that only undo can still reach are squeezed down to their encoded
 * bytes; ones nothing in this visit has made are read from the browser's storage when asked for.
 */
import { uid } from '../core/model';
import { getStoredAsset, putStoredAsset, type StoredAsset } from './storage';

export type AssetKind = 'image' | 'mask';

interface Entry {
  id: string;
  kind: AssetKind;
  w: number;
  h: number;
  opaque: boolean;
  canvas?: HTMLCanvasElement;
  blob?: Blob;
  encoding?: Promise<Blob>;
  loading?: Promise<HTMLCanvasElement | undefined>;
  /** Already in the browser's storage. */
  stored?: boolean;
  missing?: boolean;
  proxy?: Proxy;
  /** When it was last drawn or made (a counter, not a time). */
  used: number;
}

/** A small copy for instant previews: RGBA for a photo, one byte per pixel for a mask. */
export interface Proxy {
  w: number;
  h: number;
  data: Uint8ClampedArray;
}

export const PROXY_SIDE = 560;

const entries = new Map<string, Entry>();
let clock = 0;

/** How many pixels of pictures that are not on screen stay decoded, so undo is instant. Less on phones. */
function spareBudget(): number {
  return typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches ? 7e6 : 26e6;
}
const listeners = new Set<() => void>();

/** Called whenever a picture that was being fetched or decoded becomes drawable. */
export function onAssetReady(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

export function copyCanvas(src: CanvasImageSource & { width: number; height: number }): HTMLCanvasElement {
  const c = makeCanvas(src.width, src.height);
  c.getContext('2d')!.drawImage(src, 0, 0);
  return c;
}

export const newAssetId = (kind: AssetKind): string => uid(kind === 'image' ? 'i' : 'm');

/** Keep a new picture. The canvas now belongs to the store: do not draw on it again. */
export function createAsset(kind: AssetKind, canvas: HTMLCanvasElement, opaque = false, id = newAssetId(kind)): string {
  entries.set(id, { id, kind, w: canvas.width, h: canvas.height, opaque: kind === 'image' && opaque, canvas, used: ++clock });
  return id;
}

/** The picture, if it is ready to draw. If not, it is fetched, and listeners hear when it arrives. */
export function getCanvas(id: string): HTMLCanvasElement | undefined {
  const e = entries.get(id);
  if (e?.canvas) {
    e.used = ++clock;
    return e.canvas;
  }
  if (!e?.missing) void ensureAsset(id);
  return undefined;
}

export function assetInfo(id: string): { w: number; h: number; opaque: boolean; kind: AssetKind } | undefined {
  const e = entries.get(id);
  return e ? { w: e.w, h: e.h, opaque: e.opaque, kind: e.kind } : undefined;
}

async function decode(blob: Blob): Promise<HTMLCanvasElement> {
  const bmp = await createImageBitmap(blob);
  const c = copyCanvas(bmp);
  bmp.close();
  return c;
}

export function ensureAsset(id: string): Promise<HTMLCanvasElement | undefined> {
  let e = entries.get(id);
  if (e?.canvas) return Promise.resolve(e.canvas);
  if (e?.loading) return e.loading;
  if (!e) {
    e = { id, kind: 'image', w: 0, h: 0, opaque: false, used: ++clock };
    entries.set(id, e);
  }
  const entry = e;
  entry.loading = (async () => {
    try {
      if (!entry.blob) {
        if (entry.encoding) await entry.encoding;
        else {
          const stored = await getStoredAsset(id);
          if (!stored) {
            entry.missing = true;
            return undefined;
          }
          Object.assign(entry, { kind: stored.kind, w: stored.w, h: stored.h, opaque: stored.opaque, blob: stored.blob, stored: true });
        }
      }
      entry.canvas ??= await decode(entry.blob!);
      return entry.canvas;
    } catch {
      entry.missing = true;
      return undefined;
    } finally {
      entry.loading = undefined;
      for (const fn of listeners) fn();
    }
  })();
  return entry.loading;
}

/** The encoded bytes of a picture: a JPEG for a photo with no see-through parts, a PNG otherwise. */
export function getBlob(id: string): Promise<Blob> {
  const e = entries.get(id);
  if (!e) return Promise.reject(new Error('no such picture'));
  if (e.blob) return Promise.resolve(e.blob);
  if (e.encoding) return e.encoding;
  const canvas = e.canvas;
  if (!canvas) return Promise.reject(new Error('picture not loaded'));
  e.encoding = new Promise<Blob>((resolve, reject) => {
    const jpeg = e.kind === 'image' && e.opaque;
    canvas.toBlob(
      (b) => {
        e.encoding = undefined;
        if (!b) return reject(new Error('could not encode'));
        e.blob = b;
        resolve(b);
      },
      jpeg ? 'image/jpeg' : 'image/png',
      0.95,
    );
  });
  return e.encoding;
}

/** Write to the browser's storage every listed picture that is not there yet. */
export async function persistAssets(ids: Iterable<string>): Promise<void> {
  for (const id of ids) {
    const e = entries.get(id);
    if (!e || e.stored || e.missing) continue;
    const blob = await getBlob(id);
    const record: StoredAsset = { kind: e.kind, w: e.w, h: e.h, opaque: e.opaque, blob };
    await putStoredAsset(id, record);
    e.stored = true;
  }
}

/**
 * Free the memory of pictures that are not on screen (`keep` are). The most recently used few
 * stay decoded so undo is instant; the rest stay reachable as encoded bytes, which are small.
 */
export function squeeze(keep: Set<string>): void {
  kept = keep;
  const spare = [...entries.values()].filter((e) => !keep.has(e.id) && e.canvas).sort((a, b) => b.used - a.used);
  let pixels = 0;
  for (const e of spare) {
    pixels += e.w * e.h;
    const drop = pixels > spareBudget();
    if (e.blob) {
      if (drop) {
        e.canvas = undefined;
        e.proxy = undefined;
      }
      continue;
    }
    // Encode now either way, so it can be dropped the moment room is needed.
    void getBlob(e.id)
      .then(() => {
        if (drop && !kept.has(e.id)) {
          e.canvas = undefined;
          e.proxy = undefined;
        }
      })
      .catch(() => undefined);
  }
}
let kept = new Set<string>();

/** Forget everything (a project was closed). */
export function clearAssets(): void {
  entries.clear();
  kept = new Set();
}

/** Full pixels of a photo. */
export function readRgba(id: string): ImageData | undefined {
  const c = entries.get(id)?.canvas;
  return c ? c.getContext('2d')!.getImageData(0, 0, c.width, c.height) : undefined;
}

/** A mask as one byte per pixel. */
export function readAlpha(id: string): Uint8ClampedArray | undefined {
  const img = readRgba(id);
  if (!img) return undefined;
  const out = new Uint8ClampedArray(img.width * img.height);
  for (let p = 0, i = 3; p < out.length; p++, i += 4) out[p] = img.data[i];
  return out;
}

export function proxySize(w: number, h: number): { w: number; h: number } {
  const k = Math.min(1, PROXY_SIDE / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

/** The small copy of a picture (made once). `as` gives the size to make a mask's copy at: its photo's. */
export function getProxy(id: string, as?: { w: number; h: number }): Proxy | undefined {
  const e = entries.get(id);
  if (!e?.canvas) {
    if (e && !e.missing) void ensureAsset(id);
    else if (!e) void ensureAsset(id);
    return undefined;
  }
  const size = proxySize(as?.w ?? e.w, as?.h ?? e.h);
  if (e.proxy && e.proxy.w === size.w && e.proxy.h === size.h) return e.proxy;
  const c = makeCanvas(size.w, size.h);
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.imageSmoothingQuality = 'high';
  g.drawImage(e.canvas, 0, 0, size.w, size.h);
  const img = g.getImageData(0, 0, size.w, size.h);
  if (e.kind === 'image') e.proxy = { w: size.w, h: size.h, data: img.data };
  else {
    const a = new Uint8ClampedArray(size.w * size.h);
    for (let p = 0, i = 3; p < a.length; p++, i += 4) a[p] = img.data[i];
    e.proxy = { w: size.w, h: size.h, data: a };
  }
  return e.proxy;
}

/** A canvas whose alpha is the given mask bytes. */
export function alphaCanvas(data: Uint8Array | Uint8ClampedArray, w: number, h: number): HTMLCanvasElement {
  const c = makeCanvas(w, h);
  const g = c.getContext('2d')!;
  const img = g.createImageData(w, h);
  for (let p = 0, i = 0; p < data.length; p++, i += 4) {
    img.data[i] = img.data[i + 1] = img.data[i + 2] = 255;
    img.data[i + 3] = data[p];
  }
  g.putImageData(img, 0, 0);
  return c;
}
