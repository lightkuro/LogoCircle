/**
 * Brushing on a layer: the cut-out mask, the mask that says where a look applies, and the
 * marks for Fill. Strokes go onto a working canvas the size of the layer's picture; when a
 * stroke ends the canvas is copied into a new stored mask (so undo is just the old id).
 */
import type { Layer } from '../core/model';
import { alphaCanvas, copyCanvas, createAsset, ensureAsset, getCanvas, makeCanvas } from './assets';

export type PaintKind = 'mask' | 'fxMask' | 'fill';

export interface Session {
  kind: PaintKind;
  layerId: string;
  /** The stored mask the working canvas was last made equal to. Null: no mask, which means "everything". */
  base: string | null;
  work: HTMLCanvasElement;
  g: CanvasRenderingContext2D;
  /** Strokes have been drawn since the working canvas last matched `base`. */
  dirty: boolean;
  /** With no mask yet, the canvas has been made ready for the first stroke. */
  primed: boolean;
}

const baseOf = (kind: PaintKind, layer: Layer): string | null => (kind === 'mask' ? layer.mask : kind === 'fxMask' ? layer.fxMask : null);

export function openSession(kind: PaintKind, layer: Layer): Session {
  const work = makeCanvas(layer.w, layer.h);
  const s: Session = { kind, layerId: layer.id, base: null, work, g: work.getContext('2d', { willReadFrequently: kind === 'fill' })!, dirty: false, primed: false };
  syncSession(s, layer);
  return s;
}

/** Make the working canvas match what the layer has stored (after opening, undo, or a cancelled stroke). */
export function syncSession(s: Session, layer: Layer, force = false): void {
  const base = baseOf(s.kind, layer);
  if (!force && !s.dirty && s.base === base && (base !== null || !s.primed)) return;
  s.base = base;
  s.dirty = false;
  s.primed = false;
  s.g.globalCompositeOperation = 'source-over';
  s.g.clearRect(0, 0, s.work.width, s.work.height);
  if (!base) return;
  const c = getCanvas(base);
  if (c) s.g.drawImage(c, 0, 0, s.work.width, s.work.height);
  else {
    void ensureAsset(base).then((loaded) => {
      if (loaded && s.base === base && !s.dirty) s.g.drawImage(loaded, 0, 0, s.work.width, s.work.height);
    });
  }
}

/**
 * Before the first mark on a layer with no mask: "everything" has to become real pixels.
 * Taking away starts from all of it; keeping starts from nothing, so only what is marked stays.
 */
function prime(s: Session, erase: boolean): void {
  if (s.base !== null || s.primed) return;
  s.primed = true;
  if (erase) {
    s.g.globalCompositeOperation = 'source-over';
    s.g.fillStyle = '#fff';
    s.g.fillRect(0, 0, s.work.width, s.work.height);
  }
}

/** A round brush mark from one point to the next, in the picture's pixels. */
export function stroke(s: Session, from: { x: number; y: number }, to: { x: number; y: number }, size: number, erase: boolean): void {
  prime(s, erase);
  const g = s.g;
  g.globalCompositeOperation = erase ? 'destination-out' : 'source-over';
  g.strokeStyle = '#fff';
  g.fillStyle = '#fff';
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.lineWidth = Math.max(1, size);
  g.beginPath();
  if (from.x === to.x && from.y === to.y) {
    g.arc(to.x, to.y, Math.max(0.5, size / 2), 0, Math.PI * 2);
    g.fill();
  } else {
    g.moveTo(from.x, from.y);
    g.lineTo(to.x, to.y);
    g.stroke();
  }
  g.globalCompositeOperation = 'source-over';
  s.dirty = true;
}

/** Add a found shape (one byte per pixel, any size) to the mask, or take it away. */
export function applyShape(s: Session, mask: Uint8Array, w: number, h: number, erase: boolean): void {
  prime(s, erase);
  const g = s.g;
  g.globalCompositeOperation = erase ? 'destination-out' : 'source-over';
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
  g.drawImage(alphaCanvas(mask, w, h), 0, 0, s.work.width, s.work.height);
  g.globalCompositeOperation = 'source-over';
  s.dirty = true;
}

/** Swap kept and removed. */
export function invert(s: Session): void {
  const g = s.g;
  if (s.base === null && !s.primed) {
    // Everything was kept, so now nothing is.
    s.primed = true;
  } else {
    const before = copyCanvas(s.work);
    g.globalCompositeOperation = 'source-over';
    g.fillStyle = '#fff';
    g.fillRect(0, 0, s.work.width, s.work.height);
    g.globalCompositeOperation = 'destination-out';
    g.drawImage(before, 0, 0);
    g.globalCompositeOperation = 'source-over';
  }
  s.dirty = true;
}

/** Store the working canvas as a new mask and return its id. */
export function commitSession(s: Session): string {
  const id = createAsset('mask', copyCanvas(s.work));
  s.base = id;
  s.dirty = false;
  s.primed = false;
  return id;
}

/** The marks as one byte per pixel (for Fill), then wipe the canvas. */
export function takeMarks(s: Session): Uint8ClampedArray {
  const img = s.g.getImageData(0, 0, s.work.width, s.work.height);
  const out = new Uint8ClampedArray(s.work.width * s.work.height);
  for (let p = 0, i = 3; p < out.length; p++, i += 4) out[p] = img.data[i];
  clearMarks(s);
  return out;
}

export function clearMarks(s: Session): void {
  s.g.globalCompositeOperation = 'source-over';
  s.g.clearRect(0, 0, s.work.width, s.work.height);
  s.dirty = false;
  s.primed = false;
}
