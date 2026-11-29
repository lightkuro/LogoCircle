import { applyTone, isNeutral, toneOf } from './adjust';
import { canvasOf, ctx2d, imageOf, maskOf } from './bitmaps';
import { layerMatrix } from './geom';
import { featherMask, type Mask } from './mask';
import type { Layer, Project } from './model';

/**
 * Drawing a picture. Each layer goes photo → its removed objects → look and adjustments →
 * cut-out, each step cached until something it depends on changes. Then the layers are stacked
 * with their blend mode and opacity.
 */

interface Cached {
  key: string;
  canvas: HTMLCanvasElement;
}
const base = new Map<string, Cached>();
const toned = new Map<string, Cached>();
const cut = new Map<string, Cached>();
const masks = new Map<string, Cached>();

/** While a slider moves, looks are worked out on a smaller copy. */
const DRAFT = 900;

const baseKey = (l: Layer): string => `${l.src}|${l.patches.map((p) => p.id).join(',')}`;
const toneKey = (l: Layer, draft: boolean): string => `${baseKey(l)}|${l.look}:${l.lookAmount}|${JSON.stringify(l.adjust)}|${l.adjustMask}|${draft}`;

/** The photo with its removed objects filled in. */
export function baseOf(l: Layer): HTMLCanvasElement | undefined {
  const img = imageOf(l.src);
  if (!img) return undefined;
  if (!l.patches.length) return img;
  const key = baseKey(l);
  const hit = base.get(l.id);
  if (hit?.key === key) return hit.canvas;
  const c = hit && hit.canvas.width === l.w && hit.canvas.height === l.h ? hit.canvas : canvasOf(l.w, l.h);
  const g = ctx2d(c);
  g.clearRect(0, 0, c.width, c.height);
  g.drawImage(img, 0, 0, l.w, l.h);
  for (const p of l.patches) {
    const patch = imageOf(p.id);
    if (patch) g.drawImage(patch, p.x, p.y);
  }
  base.set(l.id, { key, canvas: c });
  return c;
}

/** With its look and adjustments. */
export function tonedOf(l: Layer, draft = false): HTMLCanvasElement | undefined {
  const src = baseOf(l);
  if (!src) return undefined;
  const tone = toneOf(l.look, l.lookAmount, l.adjust);
  if (isNeutral(tone)) return src;
  const key = toneKey(l, draft);
  const hit = toned.get(l.id);
  if (hit?.key === key) return hit.canvas;
  const k = draft ? Math.min(1, DRAFT / Math.max(l.w, l.h)) : 1;
  const w = Math.max(1, Math.round(l.w * k));
  const h = Math.max(1, Math.round(l.h * k));
  const c = hit && hit.canvas.width === w && hit.canvas.height === h ? hit.canvas : canvasOf(w, h);
  const g = ctx2d(c);
  g.clearRect(0, 0, w, h);
  g.drawImage(src, 0, 0, w, h);
  const data = g.getImageData(0, 0, w, h);
  const where = l.adjustMask ? maskOf(l.adjustMask) : null;
  applyTone(data.data, data.data, w, h, tone, where);
  g.putImageData(data, 0, 0);
  toned.set(l.id, { key, canvas: c });
  return c;
}

/** A mask as a canvas whose alpha is the mask. */
export function maskCanvas(id: string, feather = 0): HTMLCanvasElement | undefined {
  const key = `${id}|${feather}`;
  const hit = masks.get(key);
  if (hit) return hit.canvas;
  const m = maskOf(id);
  if (!m) return undefined;
  const c = alphaCanvas(feather > 0 ? featherMask(m, feather) : m);
  masks.set(key, { key, canvas: c });
  if (masks.size > 24) masks.delete(masks.keys().next().value!);
  return c;
}

export function alphaCanvas(m: Mask, rgb: [number, number, number] = [0, 0, 0], invert = false, strength = 1): HTMLCanvasElement {
  const c = canvasOf(m.w, m.h);
  const g = ctx2d(c);
  const img = g.createImageData(m.w, m.h);
  writeAlpha(img.data, m, 0, 0, m.w, m.h, rgb, invert, strength);
  g.putImageData(img, 0, 0);
  return c;
}

/** Fill RGBA `out` (the box x0..x1, y0..y1 of mask `m`) with `rgb` at the mask's strength. */
export function writeAlpha(out: Uint8ClampedArray, m: Mask, x0: number, y0: number, x1: number, y1: number, rgb: [number, number, number], invert: boolean, strength: number): void {
  const w = x1 - x0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const v = m.data[y * m.w + x];
      const o = ((y - y0) * w + (x - x0)) * 4;
      out[o] = rgb[0];
      out[o + 1] = rgb[1];
      out[o + 2] = rgb[2];
      out[o + 3] = (invert ? 255 - v : v) * strength;
    }
  }
}

/** The finished layer: toned and cut out. */
export function cutOf(l: Layer, draft = false): HTMLCanvasElement | undefined {
  const src = tonedOf(l, draft);
  if (!src || !l.mask) return src;
  const mc = maskCanvas(l.mask, l.feather);
  if (!mc) return src;
  const key = `${toneKey(l, draft)}|${l.mask}|${l.feather}`;
  const hit = cut.get(l.id);
  if (hit?.key === key) return hit.canvas;
  const c = hit && hit.canvas.width === l.w && hit.canvas.height === l.h ? hit.canvas : canvasOf(l.w, l.h);
  const g = ctx2d(c);
  g.globalCompositeOperation = 'copy';
  g.drawImage(src, 0, 0, l.w, l.h);
  g.globalCompositeOperation = 'destination-in';
  g.drawImage(mc, 0, 0);
  g.globalCompositeOperation = 'source-over';
  cut.set(l.id, { key, canvas: c });
  return c;
}

export interface DrawOptions {
  /** Canvas pixels → output pixels. */
  scale?: number;
  draft?: boolean;
  /** This layer is drawn without its cut-out (while editing the cut-out). */
  uncut?: string | null;
}

/** Stack the layers onto `g`, which is cleared first. */
export function drawPicture(g: CanvasRenderingContext2D, p: Project, o: DrawOptions = {}): void {
  const s = o.scale ?? 1;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalCompositeOperation = 'source-over';
  g.globalAlpha = 1;
  g.clearRect(0, 0, g.canvas.width, g.canvas.height);
  g.imageSmoothingQuality = 'high';
  for (const l of p.layers) {
    if (l.hidden) continue;
    const img = l.id === o.uncut ? tonedOf(l, o.draft) : cutOf(l, o.draft);
    if (!img) continue;
    const m = layerMatrix(l);
    // a draft image is smaller than the layer: stretch it back to size
    const kx = l.w / img.width;
    const ky = l.h / img.height;
    g.setTransform(m[0] * s * kx, m[1] * s * kx, m[2] * s * ky, m[3] * s * ky, m[4] * s, m[5] * s);
    g.globalAlpha = l.opacity;
    g.globalCompositeOperation = l.blend;
    g.drawImage(img, 0, 0);
  }
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalAlpha = 1;
  g.globalCompositeOperation = 'source-over';
}

/** The whole picture at `scale` (1 is full size). */
export function renderPicture(p: Project, scale = 1, background?: string): HTMLCanvasElement {
  const c = canvasOf(p.width * scale, p.height * scale);
  const g = ctx2d(c);
  drawPicture(g, p, { scale: c.width / p.width });
  if (background) {
    g.globalCompositeOperation = 'destination-over';
    g.fillStyle = background;
    g.fillRect(0, 0, c.width, c.height);
    g.globalCompositeOperation = 'source-over';
  }
  return c;
}

/** A small preview for the project list. */
export function thumbnail(p: Project, side = 240): string {
  const k = Math.min(1, side / Math.max(p.width, p.height));
  return renderPicture(p, k, '#e9e9ec').toDataURL('image/jpeg', 0.82);
}

/** A tiny preview of one layer, for the layer list and the looks. */
export function layerThumb(l: Layer, side: number, withLook = true): HTMLCanvasElement | undefined {
  const img = withLook ? cutOf(l) : baseOf(l);
  if (!img) return undefined;
  const k = side / Math.max(l.w, l.h);
  const c = canvasOf(l.w * k, l.h * k);
  ctx2d(c).drawImage(img, 0, 0, c.width, c.height);
  return c;
}

/** Forget cached work for layers that are gone. */
export function forgetLayers(keep: Set<string>): void {
  for (const map of [base, toned, cut]) for (const id of map.keys()) if (!keep.has(id)) map.delete(id);
}
