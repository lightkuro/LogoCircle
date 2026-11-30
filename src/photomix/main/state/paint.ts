/**
 * Brushing on a layer: the cut-out mask, the mask that says where a look applies, and the
 * marks for Fill. Strokes go onto a working canvas the size of the layer's picture; when a
 * stroke ends the canvas is copied into a new stored mask (so undo is just the old id).
 */
import type { Layer } from '../core/model';
import { copyCanvas, createAsset, ensureAsset, getCanvas, makeCanvas } from './assets';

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
  /** A soft-edged stroke in progress: its whole path is redrawn in one go, so the soft edge does not build up. */
  soft: { path: { x: number; y: number }[]; size: number; softness: number; erase: boolean; before: HTMLCanvasElement; stale: boolean } | null;
}

const baseOf = (kind: PaintKind, layer: Layer): string | null => (kind === 'mask' ? layer.mask : kind === 'fxMask' ? layer.fxMask : null);

export function openSession(kind: PaintKind, layer: Layer): Session {
  const work = makeCanvas(layer.w, layer.h);
  const s: Session = { kind, layerId: layer.id, base: null, work, g: work.getContext('2d', { willReadFrequently: kind === 'fill' })!, dirty: false, primed: false, soft: null };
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
  s.soft = null;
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

/**
 * Brushing with an edge that may be soft. `softness` is 0 (crisp) to 1. Call `strokeStart`, then
 * `strokeMove` for each move, `strokeFlush` before the working canvas is looked at, and
 * `strokeEnd` when the pointer lifts.
 */
export function strokeStart(s: Session, at: { x: number; y: number }, size: number, erase: boolean, softness: number): void {
  if (softness <= 0.01) {
    s.soft = null;
    stroke(s, at, at, size, erase);
    return;
  }
  prime(s, erase);
  s.soft = { path: [at], size, softness: Math.min(1, softness), erase, before: copyCanvas(s.work), stale: true };
  s.dirty = true;
}

export function strokeMove(s: Session, from: { x: number; y: number }, to: { x: number; y: number }, size: number, erase: boolean): void {
  if (!s.soft) return stroke(s, from, to, size, erase);
  s.soft.path.push(to);
  s.soft.stale = true;
}

/** Bring the working canvas up to date with a soft stroke in progress (once a frame is plenty). */
export function strokeFlush(s: Session): void {
  const soft = s.soft;
  if (!soft || !soft.stale) return;
  soft.stale = false;
  const g = s.g;
  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalCompositeOperation = 'copy';
  g.drawImage(soft.before, 0, 0);
  // Only the blurred shadow of the line lands on the canvas: the line itself is drawn far off to the side.
  const far = s.work.width + soft.size * 4 + 1000;
  // The blur is half as wide as the fade; at full softness the solid middle is half the brush, fading out to its rim.
  const fade = soft.size * 0.25 * soft.softness;
  g.globalCompositeOperation = soft.erase ? 'destination-out' : 'source-over';
  g.shadowColor = '#fff';
  g.shadowBlur = fade;
  g.shadowOffsetX = far;
  g.shadowOffsetY = 0;
  g.strokeStyle = '#fff';
  g.fillStyle = '#fff';
  g.lineCap = 'round';
  g.lineJoin = 'round';
  const core = Math.max(1, soft.size - fade * 2);
  g.lineWidth = core;
  g.beginPath();
  const [first, ...rest] = soft.path;
  if (rest.length === 0) {
    g.arc(first.x - far, first.y, core / 2, 0, Math.PI * 2);
    g.fill();
  } else {
    g.moveTo(first.x - far, first.y);
    for (const p of rest) g.lineTo(p.x - far, p.y);
    g.stroke();
  }
  g.restore();
}

export function strokeEnd(s: Session): void {
  strokeFlush(s);
  s.soft = null;
}

/** Add a found shape (a canvas whose alpha is the shape, any size) to the mask, or take it away. */
export function applyShape(s: Session, shape: HTMLCanvasElement, erase: boolean): void {
  prime(s, erase);
  const g = s.g;
  g.globalCompositeOperation = erase ? 'destination-out' : 'source-over';
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
  g.drawImage(shape, 0, 0, s.work.width, s.work.height);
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
  strokeEnd(s);
  const id = createAsset('mask', copyCanvas(s.work));
  s.base = id;
  s.dirty = false;
  s.primed = false;
  return id;
}

/** The marks as one byte per pixel (for Fill). They stay on the canvas, to be seen, until `clearMarks`. */
export function readMarks(s: Session): Uint8ClampedArray {
  const img = s.g.getImageData(0, 0, s.work.width, s.work.height);
  const out = new Uint8ClampedArray(s.work.width * s.work.height);
  for (let p = 0, i = 3; p < out.length; p++, i += 4) out[p] = img.data[i];
  return out;
}

export function clearMarks(s: Session): void {
  s.g.globalCompositeOperation = 'source-over';
  s.g.clearRect(0, 0, s.work.width, s.work.height);
  s.dirty = false;
  s.primed = false;
  s.soft = null;
}
