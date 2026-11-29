/// <reference lib="webworker" />
/**
 * The heavy pixel work, off the page: full-size looks and adjustments, Fill, and putting the
 * finished picture together for saving. Pictures are sent here once and kept by id.
 */
import { renderDoc, type Pixels } from '../core/compose';
import { inpaintRegion } from '../core/inpaint';
import { renderLayer, fxSpec, type FxSpec } from '../core/layerfx';
import type { Doc } from '../core/model';

export type PixelRequest =
  | { id: number; type: 'put'; key: string; kind: 'rgba' | 'alpha'; w: number; h: number; data: ArrayBuffer }
  | { id: number; type: 'drop'; keys: string[] }
  | { id: number; type: 'fx'; spec: FxSpec }
  | { id: number; type: 'inpaint'; src: string; dst: string; mask: ArrayBuffer }
  | { id: number; type: 'export'; doc: Doc; scale: number; format: 'png' | 'jpeg'; quality: number };

export type PixelReply =
  | { id: number; ok: true; type: 'done' }
  | { id: number; ok: true; type: 'pixels'; data: ArrayBuffer; w: number; h: number }
  | { id: number; ok: true; type: 'region'; data: ArrayBuffer; x: number; y: number; w: number; h: number }
  | { id: number; ok: true; type: 'nothing' }
  | { id: number; ok: true; type: 'blob'; blob: Blob; w: number; h: number }
  | { id: number; ok: false; error: string }
  | { id: number; progress: number };

interface Stored {
  w: number;
  h: number;
  data: Uint8ClampedArray;
}

const store = new Map<string, Stored>();
const scope = self as unknown as DedicatedWorkerGlobalScope;
const post = (msg: PixelReply, transfer: Transferable[] = []): void => scope.postMessage(msg, transfer);

function need(key: string): Stored {
  const s = store.get(key);
  if (!s) throw new Error(`missing:${key}`);
  return s;
}

function layerPixels(spec: FxSpec): Pixels {
  const src = need(spec.src);
  const mask = spec.mask ? need(spec.mask) : null;
  const fxMask = spec.fxMask ? need(spec.fxMask) : null;
  const same = (m: Stored | null): Uint8ClampedArray | null => (m && m.w === src.w && m.h === src.h ? m.data : null);
  return { data: renderLayer({ src: src.data, w: src.w, h: src.h, mask: same(mask), fxMask: same(fxMask), feather: spec.feather, adjust: spec.adjust, look: spec.look }), w: src.w, h: src.h };
}

async function handle(msg: PixelRequest): Promise<void> {
  switch (msg.type) {
    case 'put':
      store.set(msg.key, { w: msg.w, h: msg.h, data: new Uint8ClampedArray(msg.data) });
      return post({ id: msg.id, ok: true, type: 'done' });
    case 'drop':
      for (const k of msg.keys) store.delete(k);
      return post({ id: msg.id, ok: true, type: 'done' });
    case 'fx': {
      const px = layerPixels(msg.spec);
      return post({ id: msg.id, ok: true, type: 'pixels', data: px.data.buffer as ArrayBuffer, w: px.w, h: px.h }, [px.data.buffer]);
    }
    case 'inpaint': {
      const src = need(msg.src);
      let last = 0;
      const region = inpaintRegion(src.data, src.w, src.h, new Uint8Array(msg.mask), {
        onProgress: (p) => {
          if (p - last < 0.04) return;
          last = p;
          post({ id: msg.id, progress: p });
        },
      });
      if (!region) return post({ id: msg.id, ok: true, type: 'nothing' });
      // Keep the filled picture here under its new name, so it need not be sent back in.
      const next = new Uint8ClampedArray(src.data);
      for (let y = 0; y < region.h; y++) next.set(region.data.subarray(y * region.w * 4, (y + 1) * region.w * 4), ((y + region.y) * src.w + region.x) * 4);
      store.set(msg.dst, { w: src.w, h: src.h, data: next });
      return post({ id: msg.id, ok: true, type: 'region', data: region.data.buffer as ArrayBuffer, x: region.x, y: region.y, w: region.w, h: region.h }, [region.data.buffer]);
    }
    case 'export': {
      const total = msg.doc.layers.length + 1;
      let step = 0;
      const out = renderDoc(
        msg.doc,
        (layer) => {
          const px = store.has(layer.src) ? layerPixels(fxSpec(layer)) : undefined;
          post({ id: msg.id, progress: ++step / total });
          return px;
        },
        msg.scale,
        msg.format === 'jpeg' ? [255, 255, 255] : null,
      );
      // Encode here where the browser can; otherwise hand the pixels back for the page to encode.
      if (typeof OffscreenCanvas !== 'undefined') {
        try {
          const canvas = new OffscreenCanvas(out.w, out.h);
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.putImageData(new ImageData(out.data as Uint8ClampedArray<ArrayBuffer>, out.w, out.h), 0, 0);
            const blob = await canvas.convertToBlob({ type: msg.format === 'jpeg' ? 'image/jpeg' : 'image/png', quality: msg.quality });
            return post({ id: msg.id, ok: true, type: 'blob', blob, w: out.w, h: out.h });
          }
        } catch {
          /* fall through to the page */
        }
      }
      return post({ id: msg.id, ok: true, type: 'pixels', data: out.data.buffer as ArrayBuffer, w: out.w, h: out.h }, [out.data.buffer]);
    }
  }
}

// One job at a time, in the order asked.
let chain: Promise<void> = Promise.resolve();
self.onmessage = (e: MessageEvent<PixelRequest>) => {
  const msg = e.data;
  chain = chain
    .then(() => handle(msg))
    .catch((err) => post({ id: msg.id, ok: false, error: err instanceof Error ? err.message : String(err) }));
};
