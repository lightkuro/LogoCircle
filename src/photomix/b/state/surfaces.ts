/**
 * What each layer looks like right now, ready to draw.
 *
 * A layer that is only a photo is drawn straight from the photo. A cut-out with a hard edge is
 * made here with two canvas draws. Anything with a look, adjustments or a soft edge is
 * arithmetic: a small preview is worked out at once (so sliders feel instant) and the full-size
 * version follows from the worker a moment after the last change.
 */
import { isPlain, isUntouched, pixelKey, type Layer } from '../core/model';
import { fxSpec, renderLayer, type FxSpec } from '../core/layerfx';
import { layerFx } from '../pixels/client';
import { getCanvas, getProxy, makeCanvas } from './assets';

interface Surface {
  full?: HTMLCanvasElement;
  fullKey?: string;
  proxy?: HTMLCanvasElement;
  proxyKey?: string;
  /** The key a full-size version has been asked for. */
  want?: string;
  failed?: string;
  timer?: ReturnType<typeof setTimeout>;
}

export interface Drawable {
  canvas: HTMLCanvasElement;
  /** False while this is the small stand-in. */
  exact: boolean;
}

const surfaces = new Map<string, Surface>();
const listeners = new Set<() => void>();
const DELAY = 200;

/** Called when a full-size version arrives. */
export function onSurfaceReady(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function sized(c: HTMLCanvasElement | undefined, w: number, h: number): HTMLCanvasElement {
  if (c && c.width === w && c.height === h) return c;
  return makeCanvas(w, h);
}

function request(id: string, s: Surface, spec: FxSpec, key: string): void {
  if (s.want === key || s.failed === key) return;
  s.want = key;
  clearTimeout(s.timer);
  s.timer = setTimeout(() => {
    void layerFx(spec)
      .then((img) => {
        if (surfaces.get(id) !== s || s.want !== key) return;
        s.full = sized(s.full, img.width, img.height);
        s.full.getContext('2d')!.putImageData(img, 0, 0);
        s.fullKey = key;
        for (const fn of listeners) fn();
      })
      .catch(() => {
        if (s.want === key) {
          s.want = undefined;
          s.failed = key;
        }
      });
  }, DELAY);
}

/** The layer's pixels to draw now, or null while its pictures are still being read. */
export function drawableFor(layer: Layer): Drawable | null {
  const src = getCanvas(layer.src);
  if (!src) return null;
  if (isUntouched(layer)) return { canvas: src, exact: true };
  const key = pixelKey(layer);
  let s = surfaces.get(layer.id);
  if (!s) surfaces.set(layer.id, (s = {}));
  if (s.full && s.fullKey === key) return { canvas: s.full, exact: true };

  const treated = !isPlain(layer.adjust) || !!(layer.look && layer.look.amount > 0);
  if (!treated && layer.feather < 0.5 && layer.mask) {
    // Just a hard-edged cut-out: the photo, kept where the mask is.
    const mask = getCanvas(layer.mask);
    if (!mask) return null;
    s.full = sized(s.full, src.width, src.height);
    const g = s.full.getContext('2d')!;
    g.globalCompositeOperation = 'copy';
    g.drawImage(src, 0, 0);
    g.globalCompositeOperation = 'destination-in';
    g.drawImage(mask, 0, 0, src.width, src.height);
    g.globalCompositeOperation = 'source-over';
    s.fullKey = key;
    s.want = undefined;
    clearTimeout(s.timer);
    return { canvas: s.full, exact: true };
  }

  if (s.proxyKey !== key) {
    const size = { w: layer.w, h: layer.h };
    const p = getProxy(layer.src);
    const mask = layer.mask ? getProxy(layer.mask, size) : null;
    const fxMask = treated && layer.fxMask ? getProxy(layer.fxMask, size) : null;
    if (!p || (layer.mask && !mask) || (treated && layer.fxMask && !fxMask)) return s.proxy ? { canvas: s.proxy, exact: false } : null;
    const data = renderLayer({ src: p.data, w: p.w, h: p.h, mask: mask?.data ?? null, fxMask: fxMask?.data ?? null, feather: (layer.feather * p.w) / layer.w, adjust: layer.adjust, look: layer.look });
    s.proxy = sized(s.proxy, p.w, p.h);
    s.proxy.getContext('2d')!.putImageData(new ImageData(data as Uint8ClampedArray<ArrayBuffer>, p.w, p.h), 0, 0);
    s.proxyKey = key;
  }
  request(layer.id, s, fxSpec(layer), key);
  return s.proxy ? { canvas: s.proxy, exact: false } : null;
}

/** True when the layer can be drawn at full quality right now. */
export function isExact(layer: Layer): boolean {
  if (isUntouched(layer)) return !!getCanvas(layer.src);
  const s = surfaces.get(layer.id);
  return !!s?.full && s.fullKey === pixelKey(layer);
}

/** Drop what belongs to layers that are gone. */
export function pruneSurfaces(alive: Set<string>): void {
  for (const [id, s] of surfaces) {
    if (alive.has(id)) continue;
    clearTimeout(s.timer);
    surfaces.delete(id);
  }
}
