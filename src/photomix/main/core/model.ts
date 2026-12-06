/**
 * The Photo Mix project: a canvas with a few photos stacked as layers.
 *
 * Pixels never live in the project. A layer points at stored pictures by id (its photo, the
 * mask that cuts it out, the mask that says where its look applies), so a project is a small
 * plain object that is cheap to copy for undo and to save.
 */

export type BlendMode = 'normal' | 'multiply' | 'screen' | 'overlay' | 'soft-light' | 'hard-light' | 'darken' | 'lighten' | 'difference' | 'color' | 'luminosity';

/** Sliders, each from -100 to 100, 0 leaves the photo alone. */
export interface Adjust {
  exposure: number;
  contrast: number;
  highlights: number;
  shadows: number;
  saturation: number;
  warmth: number;
  /** Local contrast: makes detail stand out (or, below zero, softens it). */
  clarity: number;
}

export const NO_ADJUST: Adjust = { exposure: 0, contrast: 0, highlights: 0, shadows: 0, saturation: 0, warmth: 0, clarity: 0 };
export const ADJUST_KEYS = ['exposure', 'contrast', 'highlights', 'shadows', 'clarity', 'saturation', 'warmth'] as const;
export type AdjustKey = (typeof ADJUST_KEYS)[number];

export interface LookRef {
  id: string;
  /** 0 to 1: how much of the look. */
  amount: number;
}

/** A line round the edge of text or a shape. `width` is in the pixels of the layer's own picture. */
export interface BorderSpec {
  color: string;
  width: number;
}

/** The widest border, in the pixels of the layer's own picture. */
export const MAX_BORDER = 60;

/**
 * Text and shapes always show something. With no color ('') only the border shows, so picking no
 * color for something without a border keeps its old color as the border (an outline), and taking
 * the border off something with no color fills it with the border's color again. `scale` is the
 * layer's, so a new border is about 6 px on the canvas.
 */
export function keepSeen<T extends { color: string; border?: BorderSpec }>(was: T, now: T, scale: number): T {
  if (now.color || now.border) return now;
  if (was.color) return { ...now, border: { color: was.color, width: Math.min(MAX_BORDER, 6 / (scale || 1)) } };
  return { ...now, color: was.border?.color ?? '#111113' };
}

/** Words set in a font. The layer's picture is drawn from this, and drawn again when it changes. */
export interface TextSpec {
  content: string;
  /** A LogoCircle font id. */
  font: string;
  /** '' for none: only the border shows. */
  color: string;
  align: 'left' | 'center' | 'right';
  border?: BorderSpec;
}

export const SHAPES = ['rect', 'round', 'ellipse', 'triangle', 'star', 'heart', 'arrow', 'line'] as const;
export type ShapeType = (typeof SHAPES)[number];

/** A plain shape in one color. */
export interface ShapeSpec {
  type: ShapeType;
  /** '' for none: only the border shows. */
  color: string;
  border?: BorderSpec;
}

export interface Layer {
  id: string;
  name: string;
  kind: 'photo' | 'logo' | 'text' | 'shape' | 'background';
  /** For a text or shape layer: what its picture is made from. */
  text?: TextSpec;
  shape?: ShapeSpec;
  /** For a background: its one color. */
  color?: string;
  /** The picture, and its size in pixels. */
  src: string;
  w: number;
  h: number;
  /** Cut-out: what is kept. Null keeps everything. */
  mask: string | null;
  /** Softens the cut-out edge, in the picture's pixels. */
  feather: number;
  /** Where the look and adjustments apply. Null is everywhere. */
  fxMask: string | null;
  /** Centre on the canvas, size, turn (radians) and flips. */
  x: number;
  y: number;
  scale: number;
  rot: number;
  flipX: boolean;
  flipY: boolean;
  opacity: number;
  blend: BlendMode;
  hidden: boolean;
  adjust: Adjust;
  look: LookRef | null;
  /** Set by Crop: what the layer was before, so Crop's Reset can bring all of it back. */
  uncropped?: Uncropped;
  /** Set by Warp: the layer before it was warped and how, so Warp can be changed again or undone with Reset. */
  unwarped?: Unwarped;
}

/**
 * A layer as it was before Crop trimmed it. `of` is the trimmed picture this belongs to: once the
 * layer's picture is something else (filled, redrawn), there is nothing left to go back to.
 * `x` and `y` say where the trimmed picture's corner sits in the whole one, in its pixels.
 */
export interface Uncropped {
  of: string;
  src: string;
  w: number;
  h: number;
  mask: string | null;
  fxMask: string | null;
  feather: number;
  x: number;
  y: number;
  kind: Layer['kind'];
  text?: TextSpec;
  shape?: ShapeSpec;
}

/**
 * A layer as it was before Warp bent it, and the grid it was bent with (in its own pixels). `of`
 * says which pictures the warp made (see warpedOf): once any of them is something else (cut,
 * filled, cropped), the warp is part of the picture and a new one starts from there. `x` and `y`
 * say where the warped picture's corner sits in the unwarped one's pixels.
 */
export interface Unwarped extends Omit<Uncropped, 'of'> {
  of: string;
  grid: { x: number; y: number }[];
}

/** What a warp's record is tied to: the pictures it made. */
export const warpedOf = (l: Pick<Layer, 'src' | 'mask' | 'fxMask'>): string => [l.src, l.mask ?? '', l.fxMask ?? ''].join('|');

/** The layer's warp record, while it still describes the layer. */
export const liveUnwarped = (l: Layer): Unwarped | undefined => (l.unwarped && l.unwarped.of === warpedOf(l) ? l.unwarped : undefined);

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Doc {
  v: 1;
  id: string;
  name: string;
  /** The canvas, set by the first photo. */
  w: number;
  h: number;
  /** The part that is kept. Null is the whole canvas. Never destroys anything. */
  crop: Rect | null;
  /** Straighten: how far everything has been turned as one, in degrees (so the slider remembers). */
  angle?: number;
  /** The size was chosen (a blank start, or Canvas size) rather than taken from the first photo, so emptying the canvas keeps it. */
  sized?: boolean;
  /** Bottom first. */
  layers: Layer[];
  createdAt: number;
  updatedAt: number;
}

let counter = 0;
/** Short unique id. */
export function uid(prefix = ''): string {
  counter = (counter + 1) % 1296;
  return (
    prefix +
    Date.now().toString(36) +
    counter.toString(36).padStart(2, '0') +
    Math.floor(Math.random() * 46656)
      .toString(36)
      .padStart(3, '0')
  );
}

// --- Geometry ------------------------------------------------------------------------

/** Affine matrix [a, b, c, d, e, f]: x' = a·x + c·y + e, y' = b·x + d·y + f (as canvas does). */
export type Mat = [number, number, number, number, number, number];

export const IDENTITY: Mat = [1, 0, 0, 1, 0, 0];

export function mul(m: Mat, n: Mat): Mat {
  return [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
}

export function invert(m: Mat): Mat {
  const det = m[0] * m[3] - m[1] * m[2];
  if (Math.abs(det) < 1e-12) return [...IDENTITY];
  const a = m[3] / det;
  const b = -m[1] / det;
  const c = -m[2] / det;
  const d = m[0] / det;
  return [a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])];
}

export function apply(m: Mat, x: number, y: number): { x: number; y: number } {
  return { x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] };
}

/** From a layer's own pixels to the canvas. */
export function layerMatrix(l: Pick<Layer, 'x' | 'y' | 'scale' | 'rot' | 'flipX' | 'flipY' | 'w' | 'h'>): Mat {
  const cos = Math.cos(l.rot);
  const sin = Math.sin(l.rot);
  const sx = l.scale * (l.flipX ? -1 : 1);
  const sy = l.scale * (l.flipY ? -1 : 1);
  const a = cos * sx;
  const b = sin * sx;
  const c = -sin * sy;
  const d = cos * sy;
  return [a, b, c, d, l.x - (a * l.w) / 2 - (c * l.h) / 2, l.y - (b * l.w) / 2 - (d * l.h) / 2];
}

/** The four corners of a layer on the canvas: top-left, top-right, bottom-right, bottom-left of its own picture. */
export function layerCorners(l: Layer): { x: number; y: number }[] {
  const m = layerMatrix(l);
  return [apply(m, 0, 0), apply(m, l.w, 0), apply(m, l.w, l.h), apply(m, 0, l.h)];
}

/** A canvas point in a layer's own pixels. */
export function toLayer(l: Layer, x: number, y: number): { x: number; y: number } {
  return apply(invert(layerMatrix(l)), x, y);
}

export function insideLayer(l: Layer, x: number, y: number): boolean {
  const p = toLayer(l, x, y);
  return p.x >= 0 && p.y >= 0 && p.x <= l.w && p.y <= l.h;
}

// --- Backgrounds -------------------------------------------------------------------------

/**
 * A background is one color over the whole canvas. It is never picked or moved on the picture (a
 * click goes through it), only from the list of layers; it can still go up or down the stack.
 */
export const isBackground = (l: Pick<Layer, 'kind'>): boolean => l.kind === 'background';

/**
 * A background's picture is a small square of its color, stretched to a little more than the
 * canvas's longer side: past every edge, whatever the canvas's shape, so no edge ever shows.
 */
export function fitBackground<T extends Pick<Layer, 'kind' | 'w' | 'x' | 'y' | 'scale' | 'rot' | 'flipX' | 'flipY'>>(l: T, doc: Pick<Doc, 'w' | 'h'>): T {
  if (!isBackground(l)) return l;
  const scale = (Math.max(doc.w, doc.h) * 1.1) / l.w;
  if (l.x === doc.w / 2 && l.y === doc.h / 2 && l.scale === scale && !l.rot && !l.flipX && !l.flipY) return l;
  return { ...l, x: doc.w / 2, y: doc.h / 2, scale, rot: 0, flipX: false, flipY: false };
}

/** Every background back over the whole canvas (after the canvas changed size, or everything turned). */
export function fitBackgrounds(doc: Doc): Doc {
  const layers = doc.layers.map((l) => fitBackground(l, doc));
  return layers.every((l, i) => l === doc.layers[i]) ? doc : { ...doc, layers };
}

// --- Building and changing a project ----------------------------------------------------

export function newDoc(id: string, name: string, w: number, h: number, now = Date.now()): Doc {
  return { v: 1, id, name, w, h, crop: null, layers: [], createdAt: now, updatedAt: now };
}

export interface LayerSource {
  id: string;
  name: string;
  kind: Layer['kind'];
  src: string;
  w: number;
  h: number;
  text?: TextSpec;
  shape?: ShapeSpec;
  color?: string;
}

/**
 * A new layer for this project, placed in the middle of what is kept. The first one covers
 * the canvas; later ones come in smaller so the photo under them still shows.
 */
export function makeLayer(doc: Doc, s: LayerSource): Layer {
  const box = cropRect(doc);
  // The canvas was made for this layer: it fills it.
  const first = doc.layers.length === 0 && !doc.sized;
  // The first photo on a canvas that has nothing yet (a background at most) is the picture: as large as fits.
  const main = s.kind === 'photo' && !doc.layers.some((l) => !isBackground(l));
  const fit = Math.min(box.w / s.w, box.h / s.h);
  // Drawn things come in at a size that reads, whatever size they were drawn at.
  const drawn = s.kind === 'text' || s.kind === 'shape';
  const scale = first ? 1 : drawn ? fit * (s.kind === 'text' ? 0.6 : 0.35) : Math.min(1, fit * (s.kind === 'logo' ? 0.5 : 0.7)) || 1;
  const layer: Layer = {
    id: s.id,
    name: s.name,
    kind: s.kind,
    ...(s.text ? { text: s.text } : null),
    ...(s.shape ? { shape: s.shape } : null),
    ...(s.color ? { color: s.color } : null),
    src: s.src,
    w: s.w,
    h: s.h,
    mask: null,
    feather: 0,
    fxMask: null,
    x: box.x + box.w / 2,
    y: box.y + box.h / 2,
    scale: first || main ? Math.min(doc.w / s.w, doc.h / s.h) : scale,
    rot: 0,
    flipX: false,
    flipY: false,
    opacity: 1,
    blend: 'normal',
    hidden: false,
    adjust: { ...NO_ADJUST },
    look: null,
  };
  return fitBackground(layer, doc);
}

const touch = (doc: Doc, layers: Layer[]): Doc => ({ ...doc, layers, updatedAt: Date.now() });

/** A layer on top, or at `at` in the stack (0 is the bottom). */
export function addLayer(doc: Doc, layer: Layer, at = doc.layers.length): Doc {
  const layers = doc.layers.slice();
  layers.splice(Math.max(0, Math.min(layers.length, at)), 0, layer);
  return touch(doc, layers);
}

export function getLayer(doc: Doc | null, id: string | null): Layer | undefined {
  return id && doc ? doc.layers.find((l) => l.id === id) : undefined;
}

/** The same value, for a layer's fields: plain values, or small plain objects (adjustments, a look, what text is made of). */
const sameValue = (a: unknown, b: unknown): boolean => a === b || (!!a && !!b && typeof a === 'object' && typeof b === 'object' && JSON.stringify(a) === JSON.stringify(b));

/** Change some of a layer's fields. A patch that changes nothing gives the same project back, so it is not a step to undo. */
export function patchLayer(doc: Doc, id: string, patch: Partial<Layer>): Doc {
  let changed = false;
  const layers = doc.layers.map((l) => {
    if (l.id !== id) return l;
    // A background stays over the whole canvas, whatever moved it.
    const next = fitBackground({ ...l, ...patch }, doc);
    const fields = l as unknown as Record<string, unknown>;
    if (Object.entries(next).every(([k, v]) => sameValue(fields[k], v))) return l;
    changed = true;
    return next;
  });
  return changed ? touch(doc, layers) : doc;
}

export function removeLayer(doc: Doc, id: string): Doc {
  const layers = doc.layers.filter((l) => l.id !== id);
  return layers.length === doc.layers.length ? doc : touch(doc, layers);
}

/** Move a layer up (+1) or down (-1) the stack; stays put at either end. */
export function moveLayer(doc: Doc, id: string, by: number): Doc {
  const i = doc.layers.findIndex((l) => l.id === id);
  if (i < 0) return doc;
  const j = Math.max(0, Math.min(doc.layers.length - 1, i + by));
  if (i === j) return doc;
  const layers = doc.layers.slice();
  const [l] = layers.splice(i, 1);
  layers.splice(j, 0, l);
  return touch(doc, layers);
}

/** A copy just above the original, nudged so it can be seen. */
export function duplicateLayer(doc: Doc, id: string, newId: string): Doc {
  const i = doc.layers.findIndex((l) => l.id === id);
  if (i < 0) return doc;
  const l = doc.layers[i];
  const step = isBackground(l) ? 0 : Math.max(doc.w, doc.h) * 0.03;
  const copy: Layer = { ...l, id: newId, adjust: { ...l.adjust }, look: l.look ? { ...l.look } : null, x: l.x + step, y: l.y + step };
  const layers = doc.layers.slice();
  layers.splice(i + 1, 0, copy);
  return touch(doc, layers);
}

// --- Crop ------------------------------------------------------------------------------

export function cropRect(doc: Pick<Doc, 'w' | 'h' | 'crop'>): Rect {
  return doc.crop ?? { x: 0, y: 0, w: doc.w, h: doc.h };
}

const MIN_CROP = 16;

/** Keep a crop inside the canvas and not vanishingly small. */
export function clampCrop(doc: Pick<Doc, 'w' | 'h'>, r: Rect): Rect {
  const w = Math.max(Math.min(MIN_CROP, doc.w), Math.min(doc.w, r.w));
  const h = Math.max(Math.min(MIN_CROP, doc.h), Math.min(doc.h, r.h));
  const x = Math.max(0, Math.min(doc.w - w, r.x));
  const y = Math.max(0, Math.min(doc.h - h, r.y));
  return { x, y, w, h };
}

export function setCrop(doc: Doc, r: Rect | null): Doc {
  if (!r) return doc.crop ? { ...doc, crop: null, updatedAt: Date.now() } : doc;
  const c = clampCrop(doc, r);
  const whole = c.x < 0.5 && c.y < 0.5 && c.w > doc.w - 0.5 && c.h > doc.h - 0.5;
  return { ...doc, crop: whole ? null : c, updatedAt: Date.now() };
}

export const MAX_CANVAS = 8000;

/**
 * Make the canvas exactly `w` by `h`, about the middle of what is kept now. It can end up
 * larger than before (more room round the picture) or smaller; no layer is changed, only moved
 * to where the new corner is.
 */
export function resizeCanvas(doc: Doc, w: number, h: number): Doc {
  const box = cropRect(doc);
  const nw = Math.max(MIN_CROP, Math.min(MAX_CANVAS, Math.round(w)));
  const nh = Math.max(MIN_CROP, Math.min(MAX_CANVAS, Math.round(h)));
  if (!doc.crop && nw === doc.w && nh === doc.h) return doc;
  const dx = Math.round(box.x + box.w / 2 - nw / 2);
  const dy = Math.round(box.y + box.h / 2 - nh / 2);
  return fitBackgrounds({ ...doc, w: nw, h: nh, crop: null, sized: true, layers: doc.layers.map((l) => ({ ...l, x: l.x - dx, y: l.y - dy })), updatedAt: Date.now() });
}

/** The largest crop of a given shape (width / height) that fits, centred on the current one. */
export function cropToAspect(doc: Pick<Doc, 'w' | 'h' | 'crop'>, aspect: number): Rect {
  const cur = cropRect(doc);
  const cx = cur.x + cur.w / 2;
  const cy = cur.y + cur.h / 2;
  let w = doc.w;
  let h = w / aspect;
  if (h > doc.h) {
    h = doc.h;
    w = h * aspect;
  }
  return clampCrop(doc, { x: cx - w / 2, y: cy - h / 2, w, h });
}

export type CropHandle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw' | 'move';

/**
 * Drag a crop handle by (dx, dy) from where the crop started. With an aspect, the shape is
 * kept and the opposite corner (or the middle of the opposite edge) stays where it is.
 */
export function dragCrop(doc: Pick<Doc, 'w' | 'h'>, start: Rect, handle: CropHandle, dx: number, dy: number, aspect: number | null): Rect {
  if (handle === 'move') {
    return clampCrop(doc, { ...start, x: start.x + dx, y: start.y + dy });
  }
  let l = start.x;
  let t = start.y;
  let r = start.x + start.w;
  let b = start.y + start.h;
  const min = Math.min(MIN_CROP, doc.w, doc.h);
  if (handle.includes('w')) l = Math.max(0, Math.min(r - min, l + dx));
  if (handle.includes('e')) r = Math.min(doc.w, Math.max(l + min, r + dx));
  if (handle.includes('n')) t = Math.max(0, Math.min(b - min, t + dy));
  if (handle.includes('s')) b = Math.min(doc.h, Math.max(t + min, b + dy));
  if (aspect) {
    // The fixed point: the opposite corner, or the centre of the side that is not moving.
    const ax = handle.includes('w') ? start.x + start.w : handle.includes('e') ? start.x : start.x + start.w / 2;
    const ay = handle.includes('n') ? start.y + start.h : handle.includes('s') ? start.y : start.y + start.h / 2;
    let w = r - l;
    let h = b - t;
    if (handle === 'n' || handle === 's') w = h * aspect;
    else if (handle === 'e' || handle === 'w') h = w / aspect;
    else if (w / h > aspect) w = h * aspect;
    else h = w / aspect;
    // Room around the fixed point, so the shape survives the canvas edge.
    const roomW = handle.includes('w') ? ax : handle.includes('e') ? doc.w - ax : 2 * Math.min(ax, doc.w - ax);
    const roomH = handle.includes('n') ? ay : handle.includes('s') ? doc.h - ay : 2 * Math.min(ay, doc.h - ay);
    const k = Math.min(1, roomW / w, roomH / h);
    w *= k;
    h *= k;
    l = handle.includes('w') ? ax - w : handle.includes('e') ? ax : ax - w / 2;
    t = handle.includes('n') ? ay - h : handle.includes('s') ? ay : ay - h / 2;
    return { x: l, y: t, w, h };
  }
  return { x: l, y: t, w: r - l, h: b - t };
}

// --- What a project needs kept ------------------------------------------------------------

/** Every stored picture this project points at. */
export function usedAssets(doc: Doc): Set<string> {
  const ids = new Set<string>();
  for (const l of doc.layers) {
    ids.add(l.src);
    if (l.mask) ids.add(l.mask);
    if (l.fxMask) ids.add(l.fxMask);
    // What Crop's Reset would bring back, while it still can.
    const u = l.uncropped;
    if (u && u.of === l.src) {
      ids.add(u.src);
      if (u.mask) ids.add(u.mask);
      if (u.fxMask) ids.add(u.fxMask);
    }
    // What Warp starts from again, and what its Reset brings back.
    const w = liveUnwarped(l);
    if (w) {
      ids.add(w.src);
      if (w.mask) ids.add(w.mask);
      if (w.fxMask) ids.add(w.fxMask);
    }
  }
  return ids;
}

export function isPlain(a: Adjust): boolean {
  return ADJUST_KEYS.every((k) => !a[k]);
}

/** Everything that decides a layer's own pixels (not where it sits or how it blends). */
export function pixelKey(l: Layer): string {
  const look = l.look && l.look.amount > 0 ? `${l.look.id}:${l.look.amount}` : '';
  const adj = isPlain(l.adjust) ? '' : ADJUST_KEYS.map((k) => l.adjust[k]).join(',');
  return [l.src, l.mask ?? '', l.mask ? l.feather : 0, adj || look ? (l.fxMask ?? '') : '', adj, look].join('|');
}

/** True when a layer is just its picture: nothing cut, nothing adjusted. */
export function isUntouched(l: Layer): boolean {
  return !l.mask && isPlain(l.adjust) && !(l.look && l.look.amount > 0);
}

// --- Reading a saved project -----------------------------------------------------------------

const BLENDS: BlendMode[] = ['normal', 'multiply', 'screen', 'overlay', 'soft-light', 'hard-light', 'darken', 'lighten', 'difference', 'color', 'luminosity'];
const num = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const str = (v: unknown, fallback: string): string => (typeof v === 'string' ? v : fallback);

function readDrawn(l: Record<string, unknown>): { text?: TextSpec; shape?: ShapeSpec; color?: string } {
  const t = l.text && typeof l.text === 'object' ? (l.text as Record<string, unknown>) : null;
  const s = l.shape && typeof l.shape === 'object' ? (l.shape as Record<string, unknown>) : null;
  const border = (from: Record<string, unknown>): { border?: BorderSpec } => {
    const b = from.border && typeof from.border === 'object' ? (from.border as Record<string, unknown>) : null;
    const width = b ? Math.min(MAX_BORDER, num(b.width, 0)) : 0;
    return b && width > 0 ? { border: { color: str(b.color, '#111113'), width } } : {};
  };
  if (l.kind === 'text' && t) {
    const align = t.align === 'left' || t.align === 'right' ? t.align : 'center';
    return { text: { content: str(t.content, 'Text'), font: str(t.font, 'poppins'), color: str(t.color, '#ffffff'), align, ...border(t) } };
  }
  if (l.kind === 'shape' && s) return { shape: { type: SHAPES.includes(s.type as ShapeType) ? (s.type as ShapeType) : 'rect', color: str(s.color, '#ffffff'), ...border(s) } };
  if (l.kind === 'background') return { color: str(l.color, '#ffffff') };
  return {};
}

function readUncropped(l: Record<string, unknown>): { uncropped?: Uncropped } {
  const u = l.uncropped && typeof l.uncropped === 'object' ? (l.uncropped as Record<string, unknown>) : null;
  if (!u || u.of !== l.src || typeof u.src !== 'string' || !(num(u.w, 0) >= 1 && num(u.h, 0) >= 1)) return {};
  const kind = u.kind === 'logo' || u.kind === 'text' || u.kind === 'shape' ? u.kind : 'photo';
  return {
    uncropped: {
      of: u.of as string,
      src: u.src,
      w: num(u.w, 1),
      h: num(u.h, 1),
      mask: typeof u.mask === 'string' ? u.mask : null,
      fxMask: typeof u.fxMask === 'string' ? u.fxMask : null,
      feather: Math.max(0, num(u.feather, 0)),
      x: num(u.x, 0),
      y: num(u.y, 0),
      kind,
      ...readDrawn({ ...u, kind }),
    },
  };
}

function readUnwarped(l: Record<string, unknown>): { unwarped?: Unwarped } {
  const u = l.unwarped && typeof l.unwarped === 'object' ? (l.unwarped as Record<string, unknown>) : null;
  const of = warpedOf({ src: l.src as string, mask: typeof l.mask === 'string' ? l.mask : null, fxMask: typeof l.fxMask === 'string' ? l.fxMask : null });
  if (!u || u.of !== of || typeof u.src !== 'string' || !(num(u.w, 0) >= 1 && num(u.h, 0) >= 1) || !Array.isArray(u.grid) || u.grid.length !== 9) return {};
  const grid = (u.grid as unknown[]).map((p) => (p && typeof p === 'object' ? { x: num((p as Record<string, unknown>).x, NaN), y: num((p as Record<string, unknown>).y, NaN) } : { x: NaN, y: NaN }));
  if (grid.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y))) return {};
  const kind = u.kind === 'logo' || u.kind === 'text' || u.kind === 'shape' ? u.kind : 'photo';
  return {
    unwarped: {
      of,
      src: u.src,
      w: num(u.w, 1),
      h: num(u.h, 1),
      mask: typeof u.mask === 'string' ? u.mask : null,
      fxMask: typeof u.fxMask === 'string' ? u.fxMask : null,
      feather: Math.max(0, num(u.feather, 0)),
      x: num(u.x, 0),
      y: num(u.y, 0),
      kind,
      ...readDrawn({ ...u, kind }),
      grid,
    },
  };
}

/**
 * Turn everything as one about the middle of what is kept, to `angle` degrees from where the
 * picture started (Straighten). The angle is remembered so a slider can show it.
 */
export function straighten(doc: Doc, angle: number): Doc {
  const by = ((angle - (doc.angle ?? 0)) * Math.PI) / 180;
  if (!by) return doc;
  const box = cropRect(doc);
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  const cos = Math.cos(by);
  const sin = Math.sin(by);
  const layers = doc.layers.map((l) => (isBackground(l) ? l : { ...l, x: cx + (l.x - cx) * cos - (l.y - cy) * sin, y: cy + (l.x - cx) * sin + (l.y - cy) * cos, rot: l.rot + by }));
  return { ...doc, angle, layers, updatedAt: Date.now() };
}

/** Make whatever was stored safe to use, or null when it is not a project at all. */
export function normalizeDoc(raw: unknown): Doc | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !Array.isArray(r.layers)) return null;
  const w = Math.max(1, Math.round(num(r.w, 0)));
  const h = Math.max(1, Math.round(num(r.h, 0)));
  if (!(w > 1 && h > 1)) return null;
  const layers: Layer[] = [];
  for (const item of r.layers as unknown[]) {
    if (!item || typeof item !== 'object') continue;
    const l = item as Record<string, unknown>;
    if (typeof l.id !== 'string' || typeof l.src !== 'string') continue;
    const lw = num(l.w, 0);
    const lh = num(l.h, 0);
    if (!(lw >= 1 && lh >= 1)) continue;
    const a = (l.adjust && typeof l.adjust === 'object' ? l.adjust : {}) as Record<string, unknown>;
    const adjust = { ...NO_ADJUST };
    for (const k of ADJUST_KEYS) adjust[k] = Math.max(-100, Math.min(100, num(a[k], 0)));
    const look = l.look && typeof l.look === 'object' ? (l.look as Record<string, unknown>) : null;
    layers.push({
      id: l.id,
      name: str(l.name, 'Photo'),
      kind: l.kind === 'logo' || l.kind === 'text' || l.kind === 'shape' || l.kind === 'background' ? l.kind : 'photo',
      ...readDrawn(l),
      src: l.src,
      w: lw,
      h: lh,
      mask: typeof l.mask === 'string' ? l.mask : null,
      feather: Math.max(0, num(l.feather, 0)),
      fxMask: typeof l.fxMask === 'string' ? l.fxMask : null,
      x: num(l.x, w / 2),
      y: num(l.y, h / 2),
      scale: Math.max(0.005, num(l.scale, 1)),
      rot: num(l.rot, 0),
      flipX: l.flipX === true,
      flipY: l.flipY === true,
      opacity: Math.max(0, Math.min(1, num(l.opacity, 1))),
      blend: BLENDS.includes(l.blend as BlendMode) ? (l.blend as BlendMode) : 'normal',
      hidden: l.hidden === true,
      adjust,
      look: look && typeof look.id === 'string' ? { id: look.id, amount: Math.max(0, Math.min(1, num(look.amount, 1))) } : null,
      ...readUncropped(l),
      ...readUnwarped(l),
    });
  }
  const c = r.crop && typeof r.crop === 'object' ? (r.crop as Record<string, unknown>) : null;
  const crop = c ? clampCrop({ w, h }, { x: num(c.x, 0), y: num(c.y, 0), w: num(c.w, w), h: num(c.h, h) }) : null;
  const now = Date.now();
  const angle = Math.max(-45, Math.min(45, num(r.angle, 0)));
  return fitBackgrounds({
    v: 1,
    id: r.id,
    name: str(r.name, 'Untitled'),
    w,
    h,
    crop,
    ...(angle ? { angle } : null),
    ...(r.sized === true ? { sized: true } : null),
    layers,
    createdAt: num(r.createdAt, now),
    updatedAt: num(r.updatedAt, now),
  });
}

/** The size a picture is brought in at: no longer than `cap` on its long side. */
export function workingSize(w: number, h: number, cap: number): { w: number; h: number } {
  const k = Math.min(1, cap / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}
