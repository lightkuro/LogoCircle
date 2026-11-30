/**
 * A layer's finished pixels: its picture, treated with its look and adjustments (everywhere,
 * or where they were painted on) and cut out by its mask. The same code makes the quick small
 * preview on the page and the full-size version in the worker.
 */
import { buildPipeline, feather, renderPixels } from './adjust';
import { blurFloat } from './filters';
import type { Adjust, Layer, LookRef } from './model';

/** What decides a layer's pixels, with stored pictures named by id. */
export interface FxSpec {
  src: string;
  mask: string | null;
  feather: number;
  fxMask: string | null;
  adjust: Adjust;
  look: LookRef | null;
}

export function fxSpec(l: Layer): FxSpec {
  return { src: l.src, mask: l.mask, feather: l.feather, fxMask: l.fxMask, adjust: l.adjust, look: l.look };
}

export interface FxInput {
  src: Uint8ClampedArray;
  w: number;
  h: number;
  /** One byte per pixel, the same size as the picture. */
  mask: Uint8Array | Uint8ClampedArray | null;
  fxMask: Uint8Array | Uint8ClampedArray | null;
  /** In this picture's pixels (scale it down for a smaller preview). */
  feather: number;
  adjust: Adjust;
  look: LookRef | null;
}

export function renderLayer(input: FxInput): Uint8ClampedArray {
  const out = new Uint8ClampedArray(input.src.length);
  const cut = input.mask && input.feather >= 0.5 ? feather(input.mask, input.w, input.h, input.feather) : input.mask;
  renderPixels(input.src, out, buildPipeline(input.adjust, input.look), input.fxMask, cut);
  if (input.adjust.clarity) clarify(out, input.w, input.h, input.adjust.clarity, input.fxMask);
  return out;
}

/**
 * Clarity: push each pixel away from the average brightness around it, most in the middle
 * tones, so detail stands out without the whole photo gaining contrast. Below zero it does the
 * opposite and softens. The neighbourhood is 1.5% of the long side, so a small preview matches.
 */
export function clarify(px: Uint8ClampedArray, w: number, h: number, amount: number, where: Uint8Array | Uint8ClampedArray | null): void {
  const n = w * h;
  const luma = new Float32Array(n);
  for (let p = 0, i = 0; p < n; p++, i += 4) luma[p] = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
  const around = blurFloat(luma, w, h, Math.max(2, Math.max(w, h) * 0.015));
  const k = (amount / 100) * (amount > 0 ? 1.1 : 0.8);
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    if (px[i + 3] === 0) continue;
    const m = where ? where[p] / 255 : 1;
    if (m === 0) continue;
    const x = luma[p] / 255;
    const d = (luma[p] - around[p]) * k * (0.25 + 3 * x * (1 - x)) * m;
    px[i] += d;
    px[i + 1] += d;
    px[i + 2] += d;
  }
}
