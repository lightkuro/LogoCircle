/**
 * Photo Mix A: a picture is a stack of layers over a transparent canvas.
 *
 * Pixels live outside the project (see bitmaps.ts), referenced by id. A bitmap is never changed
 * in place: an edit makes a new one, so every project state in the undo history stays valid.
 */

export type BlendMode = 'source-over' | 'multiply' | 'screen' | 'overlay' | 'soft-light' | 'darken' | 'lighten' | 'difference' | 'color' | 'luminosity';

export const BLENDS: { value: BlendMode; label: string }[] = [
  { value: 'source-over', label: 'Normal' },
  { value: 'multiply', label: 'Multiply' },
  { value: 'screen', label: 'Screen' },
  { value: 'overlay', label: 'Overlay' },
  { value: 'soft-light', label: 'Soft light' },
  { value: 'darken', label: 'Darken' },
  { value: 'lighten', label: 'Lighten' },
  { value: 'difference', label: 'Difference' },
  { value: 'color', label: 'Color' },
  { value: 'luminosity', label: 'Luminosity' },
];

/** Each from -100 to 100; 0 changes nothing. */
export interface Adjust {
  exposure: number;
  contrast: number;
  highlights: number;
  shadows: number;
  saturation: number;
  warmth: number;
}
export type AdjustKey = keyof Adjust;

export const ADJUST_KEYS: { key: AdjustKey; label: string }[] = [
  { key: 'exposure', label: 'Exposure' },
  { key: 'contrast', label: 'Contrast' },
  { key: 'highlights', label: 'Highlights' },
  { key: 'shadows', label: 'Shadows' },
  { key: 'saturation', label: 'Saturation' },
  { key: 'warmth', label: 'Warmth' },
];

export const NO_ADJUST: Adjust = { exposure: 0, contrast: 0, highlights: 0, shadows: 0, saturation: 0, warmth: 0 };

/** A removed object: the filled pixels, painted over the photo at (x, y) in layer pixels. */
export interface Patch {
  id: string;
  x: number;
  y: number;
}

export interface Layer {
  id: string;
  kind: 'photo' | 'logo';
  name: string;
  /** The image, `w` × `h` pixels. */
  src: string;
  w: number;
  h: number;
  /** Objects removed with Fill, oldest first. */
  patches: Patch[];
  /** Cut-out: how much of each pixel shows (a mask the size of the image). Null shows all of it. */
  mask: string | null;
  /** Softens the cut-out edge, in image pixels. */
  feather: number;
  look: string;
  /** How strongly the look applies, 0 to 100. */
  lookAmount: number;
  adjust: Adjust;
  /** Where the look and adjustments apply (painted). Null is everywhere. */
  adjustMask: string | null;
  /** Centre on the canvas, in canvas pixels. */
  x: number;
  y: number;
  scale: number;
  /** Radians, clockwise. */
  rotation: number;
  flipX: boolean;
  flipY: boolean;
  opacity: number;
  blend: BlendMode;
  hidden: boolean;
}

export interface Project {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  /** The canvas the picture is made on, and exported at. */
  width: number;
  height: number;
  /** Bottom first. */
  layers: Layer[];
}

let counter = 0;
export const uid = (prefix: string): string => `${prefix}${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export function newProject(width: number, height: number, name = 'Untitled mix'): Project {
  const now = Date.now();
  return { id: uid('p'), name, createdAt: now, updatedAt: now, width, height, layers: [] };
}

/** A new layer, centred on the canvas and scaled to fit inside `fill` of it. */
export function newLayer(project: Pick<Project, 'width' | 'height'>, init: { kind: Layer['kind']; name: string; src: string; w: number; h: number }, fill = 1): Layer {
  const scale = Math.min(1, (project.width * fill) / init.w, (project.height * fill) / init.h);
  return {
    id: uid('l'),
    ...init,
    patches: [],
    mask: null,
    feather: 0,
    look: 'none',
    lookAmount: 100,
    adjust: { ...NO_ADJUST },
    adjustMask: null,
    x: project.width / 2,
    y: project.height / 2,
    scale,
    rotation: 0,
    flipX: false,
    flipY: false,
    opacity: 1,
    blend: 'source-over',
    hidden: false,
  };
}

const touch = (p: Project, layers: Layer[]): Project => ({ ...p, layers, updatedAt: Date.now() });

export function addLayer(p: Project, layer: Layer): Project {
  return touch(p, [...p.layers, layer]);
}

export function updateLayer(p: Project, id: string, change: Partial<Layer>): Project {
  return touch(
    p,
    p.layers.map((l) => (l.id === id ? { ...l, ...change } : l)),
  );
}

export function removeLayer(p: Project, id: string): Project {
  return touch(
    p,
    p.layers.filter((l) => l.id !== id),
  );
}

/** Up (towards the top) by +1, down by -1. */
export function moveLayer(p: Project, id: string, by: 1 | -1): Project {
  const i = p.layers.findIndex((l) => l.id === id);
  const j = i + by;
  if (i < 0 || j < 0 || j >= p.layers.length) return p;
  const layers = p.layers.slice();
  [layers[i], layers[j]] = [layers[j], layers[i]];
  return touch(p, layers);
}

/** A copy just above the original, nudged so it can be seen. Pixels are shared: they never change. */
export function duplicateLayer(p: Project, id: string): { project: Project; id: string } {
  const i = p.layers.findIndex((l) => l.id === id);
  if (i < 0) return { project: p, id };
  const nudge = Math.max(12, Math.round(Math.min(p.width, p.height) * 0.03));
  const copy: Layer = { ...p.layers[i], id: uid('l'), x: p.layers[i].x + nudge, y: p.layers[i].y + nudge };
  const layers = p.layers.slice();
  layers.splice(i + 1, 0, copy);
  return { project: touch(p, layers), id: copy.id };
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Crop the canvas to `r` (canvas pixels). Layers keep their place in the picture. */
export function cropProject(p: Project, r: Rect): Project {
  const x = Math.round(r.x);
  const y = Math.round(r.y);
  const w = Math.max(1, Math.round(r.w));
  const h = Math.max(1, Math.round(r.h));
  return {
    ...p,
    width: w,
    height: h,
    updatedAt: Date.now(),
    layers: p.layers.map((l) => ({ ...l, x: l.x - x, y: l.y - y })),
  };
}

export const isNoAdjust = (a: Adjust): boolean => ADJUST_KEYS.every(({ key }) => a[key] === 0);

/** True when the look and adjustments leave the pixels as they are. */
export const isPlain = (l: Pick<Layer, 'look' | 'lookAmount' | 'adjust'>): boolean => (l.look === 'none' || l.lookAmount === 0) && isNoAdjust(l.adjust);

/** Every bitmap a project needs. */
export function bitmapsOf(p: Project): Set<string> {
  const ids = new Set<string>();
  for (const l of p.layers) {
    ids.add(l.src);
    for (const patch of l.patches) ids.add(patch.id);
    if (l.mask) ids.add(l.mask);
    if (l.adjustMask) ids.add(l.adjustMask);
  }
  return ids;
}
