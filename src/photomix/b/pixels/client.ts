/** The page's side of the pixel worker. Pictures are sent across once, by id. */
import type { Doc } from '../core/model';
import { usedAssets } from '../core/model';
import type { FxSpec } from '../core/layerfx';
import { assetInfo, ensureAsset, readAlpha, readRgba } from '../state/assets';
import type { PixelReply, PixelRequest } from './pixel.worker';

type Send = PixelRequest extends infer R ? (R extends { id: number } ? Omit<R, 'id'> : never) : never;
type Done = Extract<PixelReply, { ok: true }>;

let worker: Worker | null = null;
let seq = 0;
const waiting = new Map<number, { resolve: (r: Done) => void; reject: (e: Error) => void; progress?: (p: number) => void }>();
const sent = new Set<string>();

function start(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('./pixel.worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (e: MessageEvent<PixelReply>) => {
    const msg = e.data;
    const w = waiting.get(msg.id);
    if (!w) return;
    if ('progress' in msg) return w.progress?.(msg.progress);
    waiting.delete(msg.id);
    if (msg.ok) w.resolve(msg);
    else w.reject(new Error(msg.error));
  };
  worker.onerror = () => {
    for (const w of waiting.values()) w.reject(new Error('worker-failed'));
    waiting.clear();
    sent.clear();
    worker = null;
  };
  return worker;
}

function call(msg: Send, transfer: Transferable[] = [], progress?: (p: number) => void): Promise<Done> {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    waiting.set(id, { resolve, reject, progress });
    start().postMessage({ ...msg, id }, transfer);
  });
}

/** Make sure the worker holds these pictures. */
async function ensure(ids: (string | null)[]): Promise<void> {
  for (const id of ids) {
    if (!id || sent.has(id)) continue;
    await ensureAsset(id);
    const info = assetInfo(id);
    if (!info) throw new Error('missing picture');
    if (info.kind === 'mask') {
      const a = readAlpha(id);
      if (!a) throw new Error('missing picture');
      await call({ type: 'put', key: id, kind: 'alpha', w: info.w, h: info.h, data: a.buffer as ArrayBuffer }, [a.buffer]);
    } else {
      const img = readRgba(id);
      if (!img) throw new Error('missing picture');
      await call({ type: 'put', key: id, kind: 'rgba', w: img.width, h: img.height, data: img.data.buffer as ArrayBuffer }, [img.data.buffer]);
    }
    sent.add(id);
  }
}

/** A layer's finished pixels at full size. */
export async function layerFx(spec: FxSpec): Promise<ImageData> {
  await ensure([spec.src, spec.mask, spec.fxMask]);
  const r = await call({ type: 'fx', spec });
  if (r.type !== 'pixels') throw new Error('unexpected reply');
  return new ImageData(new Uint8ClampedArray(r.data), r.w, r.h);
}

/**
 * Fill the brushed part of a photo. `mask` is one byte per pixel of that photo. The worker
 * keeps the result as `dst`; the changed rectangle comes back to be painted in here.
 */
export async function fill(src: string, dst: string, mask: Uint8ClampedArray, progress?: (p: number) => void): Promise<{ data: ImageData; x: number; y: number } | null> {
  await ensure([src]);
  const r = await call({ type: 'inpaint', src, dst, mask: mask.buffer as ArrayBuffer }, [mask.buffer], progress);
  if (r.type === 'nothing') return null;
  if (r.type !== 'region') throw new Error('unexpected reply');
  sent.add(dst);
  return { data: new ImageData(new Uint8ClampedArray(r.data), r.w, r.h), x: r.x, y: r.y };
}

async function encodeOnPage(data: ArrayBuffer, w: number, h: number, type: string, quality: number): Promise<Blob> {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(data), w, h), 0, 0);
  return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('could not encode'))), type, quality));
}

/** The finished picture as a file. */
export async function exportImage(doc: Doc, scale: number, format: 'png' | 'jpeg', quality: number, progress?: (p: number) => void): Promise<{ blob: Blob; w: number; h: number }> {
  const visible = { ...doc, layers: doc.layers.filter((l) => !l.hidden) };
  await ensure([...usedAssets(visible)]);
  const r = await call({ type: 'export', doc: visible, scale, format, quality }, [], progress);
  if (r.type === 'blob') return { blob: r.blob, w: r.w, h: r.h };
  if (r.type !== 'pixels') throw new Error('unexpected reply');
  return { blob: await encodeOnPage(r.data, r.w, r.h, format === 'jpeg' ? 'image/jpeg' : 'image/png', quality), w: r.w, h: r.h };
}

/** Let the worker forget pictures nothing can reach any more. */
export function forget(keep: Set<string>): void {
  const gone = [...sent].filter((id) => !keep.has(id));
  if (gone.length === 0 || !worker) return;
  for (const id of gone) sent.delete(id);
  void call({ type: 'drop', keys: gone }).catch(() => undefined);
}

/** Start the worker ahead of the first job. */
export function warmPixels(): void {
  start();
}
