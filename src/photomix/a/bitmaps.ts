import { createStore, del, get, set } from 'idb-keyval';
import type { Mask } from './mask';

/**
 * Pixels, by id. Kept in memory while in use and in the browser's IndexedDB so projects
 * survive a reload. A bitmap never changes once made.
 */
export const db = createStore('photomix-a', 'kv');

type Entry = { kind: 'image'; canvas: HTMLCanvasElement; type: 'image/jpeg' | 'image/png' } | { kind: 'mask'; mask: Mask };

const mem = new Map<string, Entry>();
/** Ids already written to IndexedDB. */
const stored = new Set<string>();

const key = (id: string): string => `bmp:${id}`;

export function canvasOf(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

export const ctx2d = (c: HTMLCanvasElement): CanvasRenderingContext2D => c.getContext('2d', { willReadFrequently: true })!;

export function putImage(id: string, canvas: HTMLCanvasElement, type: 'image/jpeg' | 'image/png' = 'image/png'): void {
  mem.set(id, { kind: 'image', canvas, type });
}

export function putMask(id: string, mask: Mask): void {
  mem.set(id, { kind: 'mask', mask });
}

export function imageOf(id: string): HTMLCanvasElement | undefined {
  const e = mem.get(id);
  return e?.kind === 'image' ? e.canvas : undefined;
}

export function maskOf(id: string): Mask | undefined {
  const e = mem.get(id);
  return e?.kind === 'mask' ? e.mask : undefined;
}

export const has = (id: string): boolean => mem.has(id);

export function toBlob(c: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not encode the image'))), type, quality));
}

export async function blobToCanvas(blob: Blob, maxSide = Infinity): Promise<HTMLCanvasElement> {
  const bmp = await createImageBitmap(blob);
  const k = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const c = canvasOf(bmp.width * k, bmp.height * k);
  const g = ctx2d(c);
  g.imageSmoothingQuality = 'high';
  g.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  return c;
}

/** Load whatever of `ids` is not in memory yet. */
export async function ensure(ids: Iterable<string>): Promise<void> {
  await Promise.all(
    [...ids]
      .filter((id) => !mem.has(id))
      .map(async (id) => {
        const v = (await get(key(id), db)) as Blob | { w: number; h: number; data: Uint8Array } | undefined;
        if (!v) return;
        stored.add(id);
        if (v instanceof Blob) mem.set(id, { kind: 'image', canvas: await blobToCanvas(v), type: v.type === 'image/jpeg' ? 'image/jpeg' : 'image/png' });
        else mem.set(id, { kind: 'mask', mask: { w: v.w, h: v.h, data: v.data } });
      }),
  );
}

/** Write to IndexedDB whatever of `ids` is not there yet. */
export async function persist(ids: Iterable<string>, ready?: Map<string, Blob>): Promise<void> {
  for (const id of ids) {
    if (stored.has(id)) continue;
    const e = mem.get(id);
    if (!e) continue;
    const value = e.kind === 'mask' ? { w: e.mask.w, h: e.mask.h, data: e.mask.data } : (ready?.get(id) ?? (await toBlob(e.canvas, e.type, 0.92)));
    await set(key(id), value, db);
    stored.add(id);
  }
}

/** Store an encoded image now (a photo just added: its file is already compressed). */
export async function persistBlob(id: string, blob: Blob): Promise<void> {
  await set(key(id), blob, db);
  stored.add(id);
}

export async function forget(ids: Iterable<string>, keepInMemory = false): Promise<void> {
  for (const id of ids) {
    await del(key(id), db);
    stored.delete(id);
    if (!keepInMemory) mem.delete(id);
  }
}

/** Drop from memory what nothing refers to any more. */
export function prune(keep: Set<string>): void {
  for (const id of mem.keys()) if (!keep.has(id)) mem.delete(id);
}
