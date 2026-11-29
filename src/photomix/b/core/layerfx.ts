/**
 * A layer's finished pixels: its picture, treated with its look and adjustments (everywhere,
 * or where they were painted on) and cut out by its mask. The same code makes the quick small
 * preview on the page and the full-size version in the worker.
 */
import { buildPipeline, feather, renderPixels } from './adjust';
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
  return out;
}
