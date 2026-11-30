/** Drawing a project onto a canvas (the screen, layer buttons, project previews). */
import { canvasOp } from '../core/blend';
import { cropRect, layerMatrix, mul, type Doc, type Layer, type Mat } from '../core/model';
import { makeCanvas } from './assets';
import { drawableFor } from './surfaces';

/** A layer's matrix for drawing a stand-in canvas of any size in its place. */
export function drawMatrix(toCanvas: Mat, layer: Layer, canvas: { width: number; height: number }): Mat {
  return mul(toCanvas, mul(layerMatrix(layer), [layer.w / canvas.width, 0, 0, layer.h / canvas.height, 0, 0]));
}

/**
 * Draw every visible layer, bottom first. `toCanvas` takes project coordinates to canvas
 * pixels. Returns false if some layer was not ready or only had its stand-in.
 */
export function drawLayers(ctx: CanvasRenderingContext2D, doc: Doc, toCanvas: Mat): boolean {
  let complete = true;
  ctx.save();
  for (const layer of doc.layers) {
    if (layer.hidden || layer.opacity <= 0) continue;
    const d = drawableFor(layer);
    if (!d) {
      complete = false;
      continue;
    }
    if (!d.exact) complete = false;
    const m = drawMatrix(toCanvas, layer, d.canvas);
    ctx.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);
    ctx.globalAlpha = layer.opacity;
    ctx.globalCompositeOperation = canvasOp(layer.blend);
    ctx.drawImage(d.canvas, 0, 0);
  }
  ctx.restore();
  return complete;
}

/** A small picture of the whole project, as it would be saved. */
export function drawThumb(doc: Doc, side: number): { canvas: HTMLCanvasElement; complete: boolean } {
  const box = cropRect(doc);
  const k = Math.min(1, side / Math.max(box.w, box.h));
  const canvas = makeCanvas(box.w * k, box.h * k);
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  const complete = drawLayers(ctx, doc, [k, 0, 0, k, -box.x * k, -box.y * k]);
  return { canvas, complete };
}

/** One layer on its own, fitted into a square button. */
export function drawLayerThumb(canvas: HTMLCanvasElement, layer: Layer): void {
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const d = drawableFor(layer);
  if (!d) return;
  const k = Math.min(canvas.width / d.canvas.width, canvas.height / d.canvas.height);
  const w = d.canvas.width * k;
  const h = d.canvas.height * k;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(d.canvas, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
}
