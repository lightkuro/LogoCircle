/** What the interface can do. Each of these reads and changes the store. */
import * as H from '../core/history';
import {
  MAX_CANVAS,
  NO_ADJUST,
  addLayer,
  apply as applyMat,
  cropRect,
  cropToAspect,
  duplicateLayer,
  getLayer,
  isBackground,
  keepSeen,
  layerCorners,
  layerMatrix,
  makeLayer,
  moveLayer,
  newDoc,
  patchLayer,
  removeLayer,
  resizeCanvas,
  setCrop,
  straighten,
  uid,
  usedAssets,
  liveUnwarped,
  warpedOf,
  type Doc,
  type Layer,
  type Uncropped,
  type Unwarped,
  type LayerSource,
  type Rect,
  type ShapeSpec,
  type TextSpec,
} from '../core/model';
import { warmUp } from '../ai/client';
import { exportImage, forget, warmPixels } from '../pixels/client';
import { assetInfo, clearAssets, createAsset, ensureAsset, getCanvas, makeCanvas, onAssetReady, persistAssets, squeeze, type AssetKind } from './assets';
import { clipboardImage, comfortableLayers, importLogo, importPhoto, pickPhotos } from './importers';
import { backgroundSource, redrawBackground, redrawShape, redrawText, shapeSource, textSource } from './drawn';
import { drawThumb } from './render';
import { deleteProject, getCurrent, listProjects, loadProject, renameProject, saveProject, setCurrent } from './storage';
import { FRESH_FLAG, takeFlag } from '@/ui/crashFlags';
import { restGrid, sameGrid, warpBounds, warpMap } from '@/geom/warp';
import { warpPixels } from '../core/warp';
import { canUndoHere, currentDoc, mix, selectedLayer, useMix, type Tool } from './store';
import { onSurfaceReady, pruneSurfaces } from './surfaces';

const set = useMix.setState;

// --- Messages ---------------------------------------------------------------------------

let noticeSeq = 0;
let noticeTimer: ReturnType<typeof setTimeout> | undefined;

/** A short message at the top, gone after a few seconds. */
export function notify(text: string, action?: { label: string; run: () => void }): void {
  const id = ++noticeSeq;
  clearTimeout(noticeTimer);
  set({ notice: { id, text, action } });
  noticeTimer = setTimeout(() => mix().notice?.id === id && set({ notice: null }), action ? 7000 : 4000);
}

export const dismissNotice = (): void => set({ notice: null });

// --- Saving -------------------------------------------------------------------------------

let saveTimer: ReturnType<typeof setTimeout> | undefined;
let saving: Promise<void> = Promise.resolve();
let unsaved = false;
let saveWarned = false;

function thumbBlob(doc: Doc): Promise<Blob | null> {
  if (doc.layers.length === 0) return Promise.resolve(null);
  const { canvas } = drawThumb(doc, 360);
  // On white, so see-through parts do not come out black in a JPEG.
  const g = canvas.getContext('2d')!;
  g.globalCompositeOperation = 'destination-over';
  g.fillStyle = '#fff';
  g.fillRect(0, 0, canvas.width, canvas.height);
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.82));
}

/** Save the open project now (the autosave calls this a moment after every change). */
export function saveNow(): Promise<void> {
  clearTimeout(saveTimer);
  if (!unsaved) return saving;
  unsaved = false;
  const doc = currentDoc();
  if (!doc) return saving;
  saving = saving
    .then(async () => {
      const used = usedAssets(doc);
      await Promise.all([...used].map((id) => ensureAsset(id)));
      await persistAssets(used);
      await saveProject(doc, await thumbBlob(doc), [...used]);
      set({ projects: await listProjects() });
    })
    .catch(() => {
      if (!saveWarned) notify('Could not save. This device may be out of space.');
      saveWarned = true;
    });
  return saving;
}

function scheduleSave(): void {
  unsaved = true;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void saveNow(), 700);
}

// --- History --------------------------------------------------------------------------------

function apply(hist: H.History<Doc>, save = true): void {
  const s = mix();
  const doc = hist.present;
  const sel = s.sel === null || doc.layers.some((l) => l.id === s.sel) ? s.sel : (doc.layers[doc.layers.length - 1]?.id ?? null);
  set({ hist, sel, ...(doc.layers.length === 0 ? { tool: null } : {}) });
  if (save) scheduleSave();
}

/** Free what the change left behind: canvases of pictures no longer shown, and anything undo cannot reach. */
function tidy(): void {
  const hist = mix().hist;
  if (!hist) return;
  squeeze(usedAssets(hist.present));
  pruneSurfaces(new Set(hist.present.layers.map((l) => l.id)));
  const reach = new Set<string>();
  for (const d of H.reachable(hist)) for (const id of usedAssets(d)) reach.add(id);
  forget(reach);
}

/** One undo step. */
export function commit(next: Doc): void {
  const hist = mix().hist;
  if (!hist) return;
  apply(H.commit(hist, next));
  tidy();
}

/** Show a change while a slider or a drag is going; `release` makes it one undo step. */
export function preview(next: Doc): void {
  const hist = mix().hist;
  if (hist) apply(H.preview(hist, next), false);
}

export function release(): void {
  const hist = mix().hist;
  if (hist?.held) apply(H.release(hist));
}

export function cancelLive(): void {
  const hist = mix().hist;
  if (hist?.held) apply(H.cancel(hist), false);
}

/**
 * Undo, as the buttons and Ctrl+Z mean it. In a tool it takes back what was done in this stay,
 * one thing at a time, and no further. Outside a tool a whole stay in a tool is one step.
 */
export function undo(): void {
  const s = mix();
  const hist = s.hist;
  if (!hist || !canUndoHere(s)) return;
  // A slider still being dragged: letting go of it is the undo.
  if (s.tool && hist.held !== null && hist.held !== hist.present) return apply(H.cancel(hist));
  const from = hist.held ?? hist.present;
  let next = H.undo(hist);
  const span = s.tool ? undefined : s.spans.find((sp) => sp.end === from && hist.past.includes(sp.start));
  if (span) while (next.present !== span.start && next.past.length > 0) next = H.undo(next);
  apply(next);
  tidy();
}

/** One step back, whatever the tool: the plain Undo. At the start of a stay in a tool it puts the tool down first. */
export function undoOne(): void {
  const s = mix();
  if (!s.hist || s.hist.past.length === 0) return;
  if (s.tool && (s.hist.held ?? s.hist.present) === s.toolStart) setTool(null);
  const hist = mix().hist;
  if (!hist) return;
  apply(H.undo(hist));
  tidy();
}

export function redo(): void {
  const s = mix();
  const hist = s.hist;
  if (!hist || !H.canRedo(hist)) return;
  const from = hist.held ?? hist.present;
  let next = H.redo(hist);
  // Outside a tool, a stay in a tool comes back whole, as it went.
  const span = s.tool ? undefined : s.spans.find((sp) => sp.start === from && hist.future.includes(sp.end));
  if (span) while (next.present !== span.end && next.future.length > 0) next = H.redo(next);
  apply(next);
  tidy();
}

// --- Layers -----------------------------------------------------------------------------------

/** Pick a layer. A crop being drawn on another layer is dropped, and so is a tool a background has no use for. */
export function select(id: string | null): void {
  const s = mix();
  if (id === s.sel) return set({ sel: id });
  const l = getLayer(currentDoc(), id);
  if (s.tool && l && isBackground(l) && !backgroundTool(s.tool)) setTool(null);
  set({ sel: id, layerCrop: null, warpGrid: null, moveAnywhere: false });
}

/** Change the selected layer (or the one named). `live` is for sliders and drags. */
export function editLayer(patch: Partial<Layer>, opts: { live?: boolean; id?: string } = {}): void {
  const doc = currentDoc();
  const id = opts.id ?? mix().sel;
  if (!doc || !id) return;
  const next = patchLayer(doc, id, patch);
  if (opts.live) preview(next);
  else commit(next);
}

export function deleteLayer(id = mix().sel): void {
  const doc = currentDoc();
  if (doc && id) commit(removeLayer(doc, id));
}

export function copyLayer(id = mix().sel): void {
  const doc = currentDoc();
  if (!doc || !id) return;
  const copy = uid('l');
  commit(duplicateLayer(doc, id, copy));
  set({ sel: copy });
  warnIfMany(doc.layers.length, doc.layers.length + 1);
}

export function reorderLayer(by: number, id = mix().sel): void {
  const doc = currentDoc();
  if (doc && id) commit(moveLayer(doc, id, by));
}

/** The most pixels a merged layer is given on its long side. */
const MERGE_SIDE = 4096;

/**
 * Merge: ask which layer the picked one should be merged with. The screen dims and the layers
 * wait to be chosen (`mergeWith`). With only two layers there is nothing to choose.
 */
export function startMerge(id = mix().sel): void {
  const doc = currentDoc();
  if (!doc || !id || doc.layers.length < 2 || !getLayer(doc, id)) return;
  if (mix().tool) setTool(null);
  if (doc.layers.length === 2) return void mergeLayers(id, doc.layers.find((l) => l.id !== id)!.id);
  set({ sel: id, merging: id });
}

/** The layer chosen to merge with, or null to call it off. */
export function mergeWith(other: string | null): void {
  const from = mix().merging;
  set({ merging: null });
  if (from && other && other !== from) void mergeLayers(from, other);
}

/**
 * Make two layers one picture, as they look now. What each was made of (words, a cut-out,
 * adjustments) is baked in. The new layer takes the place of `into`, the layer that was picked
 * to merge with. Undo brings both back.
 */
export async function mergeLayers(a: string, into: string): Promise<void> {
  const doc = currentDoc();
  if (!doc) return;
  const [low, high] = [doc.layers.findIndex((l) => l.id === a), doc.layers.findIndex((l) => l.id === into)].sort((x, y) => x - y);
  if (low < 0 || low === high) return;
  const ids = [doc.layers[low].id, doc.layers[high].id];
  const pair = [doc.layers[low], doc.layers[high]].map((l) => ({ ...l, hidden: false }));
  // A background reaches past the canvas on every side: what is merged with it is the canvas.
  const pts = pair.some(isBackground)
    ? [
        { x: 0, y: 0 },
        { x: doc.w, y: doc.h },
      ]
    : pair.flatMap(layerCorners);
  const x0 = Math.floor(Math.min(...pts.map((p) => p.x)));
  const y0 = Math.floor(Math.min(...pts.map((p) => p.y)));
  const w = Math.max(1, Math.ceil(Math.max(...pts.map((p) => p.x))) - x0);
  const h = Math.max(1, Math.ceil(Math.max(...pts.map((p) => p.y))) - y0);
  // As sharp as the sharper of the two, within what a canvas can hold.
  const k = Math.min(MERGE_SIDE / Math.max(w, h), Math.max(0.25, Math.min(4, Math.max(...pair.map((l) => 1 / l.scale)))));
  const sub: Doc = { ...doc, w, h, crop: null, layers: pair.map((l) => ({ ...l, x: l.x - x0, y: l.y - y0 })) };
  await withBusy('Merging…', async () => {
    try {
      const { blob } = await exportImage(sub, k, 'png', 1);
      const bitmap = await createImageBitmap(blob);
      const canvas = makeCanvas(bitmap.width, bitmap.height);
      canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
      bitmap.close();
      const now = currentDoc();
      // Something changed while it was being made: leave things as they are.
      if (!now || now.layers[low]?.id !== ids[0] || now.layers[high]?.id !== ids[1]) return;
      const keep = now.layers.findIndex((l) => l.id === into);
      const base = now.layers[keep];
      const merged: Layer = {
        id: base.id,
        name: base.name,
        kind: 'photo',
        src: createAsset('image', canvas),
        w: canvas.width,
        h: canvas.height,
        mask: null,
        feather: 0,
        fxMask: null,
        x: x0 + w / 2,
        y: y0 + h / 2,
        scale: w / canvas.width,
        rot: 0,
        flipX: false,
        flipY: false,
        opacity: 1,
        blend: 'normal',
        hidden: base.hidden,
        adjust: { ...NO_ADJUST },
        look: null,
      };
      commit({ ...now, layers: now.layers.flatMap((l, i) => (i === keep ? [merged] : i === low || i === high ? [] : [l])), updatedAt: Date.now() });
      set({ sel: merged.id });
    } catch {
      notify('Those two could not be merged.');
    }
  });
}

/**
 * Crop the picked layer to the box drawn on it (Crop). The layer's picture, cut-out and
 * brushed looks are all trimmed to the box, and it stays where it was. Text and shapes become
 * plain pictures: drawing them again would bring the whole thing back.
 */
export async function cropLayer(): Promise<void> {
  const s = mix();
  const l = getLayer(currentDoc(), s.sel);
  const r = s.layerCrop;
  if (r) set({ layerCrop: null });
  if (!l || !r) return;
  const x = Math.max(0, Math.min(l.w - 1, Math.round(r.x)));
  const y = Math.max(0, Math.min(l.h - 1, Math.round(r.y)));
  const w = Math.max(1, Math.min(l.w - x, Math.round(r.w)));
  const h = Math.max(1, Math.min(l.h - y, Math.round(r.h)));
  if (x === 0 && y === 0 && w === l.w && h === l.h) return;
  const part = async (id: string | null, kind: AssetKind): Promise<string | null> => {
    const from = id ? await ensureAsset(id) : undefined;
    if (!id || !from) return null;
    const kx = from.width / l.w;
    const ky = from.height / l.h;
    const out = makeCanvas(Math.max(1, Math.round(w * kx)), Math.max(1, Math.round(h * ky)));
    out.getContext('2d')!.drawImage(from, -Math.round(x * kx), -Math.round(y * ky));
    return createAsset(kind, out, assetInfo(id)?.opaque);
  };
  const src = await part(l.src, 'image');
  const mask = await part(l.mask, 'mask');
  const fxMask = await part(l.fxMask, 'mask');
  const now = getLayer(currentDoc(), l.id);
  if (!src || !now || now.src !== l.src) return;
  const c = applyMat(layerMatrix(now), x + w / 2, y + h / 2);
  const drawn = now.kind === 'text' || now.kind === 'shape';
  // What the layer was before its first crop is kept, so Reset can bring all of it back.
  const before = now.uncropped?.of === now.src ? now.uncropped : undefined;
  const uncropped: Uncropped = before
    ? { ...before, of: src, x: before.x + x, y: before.y + y }
    : { of: src, src: now.src, w: now.w, h: now.h, mask: now.mask, fxMask: now.fxMask, feather: now.feather, x, y, kind: now.kind, text: now.text, shape: now.shape };
  editLayer({ src, w, h, mask, fxMask, x: c.x, y: c.y, uncropped, ...(drawn ? { kind: 'photo' as const, text: undefined, shape: undefined } : null) }, { id: l.id });
}

/** Crop's Apply: make the crop that is drawn, and put the tool down. Nothing else makes it. */
export async function applyCropBox(): Promise<void> {
  if (mix().tool !== 'crop') return;
  await cropLayer();
  if (mix().tool === 'crop') setTool(null);
}

// --- Warp -------------------------------------------------------------------------------------------

/**
 * What Warp works from. A layer warped before is warped again from how it was before (so a warp
 * can be changed without losing sharpness): `layer` stands for that, with its own size, and
 * (ox, oy) is where its corner sits in the layer's own pixels. `grid` is where the points start.
 */
export interface WarpBase {
  layer: Layer;
  ox: number;
  oy: number;
  grid: { x: number; y: number }[];
  again: Unwarped | null;
}

export function warpBase(l: Layer): WarpBase {
  const u = liveUnwarped(l);
  if (u) return { layer: { ...l, id: `${l.id}~unwarped`, src: u.src, w: u.w, h: u.h, mask: u.mask, fxMask: u.fxMask }, ox: -u.x, oy: -u.y, grid: u.grid, again: u };
  return { layer: l, ox: 0, oy: 0, grid: restGrid((u, v) => ({ x: u * l.w, y: v * l.h })), again: null };
}

/** The grid as it is now: dragged, or where it starts. */
export const warpGridOf = (l: Layer, base = warpBase(l)): { x: number; y: number }[] => mix().warpGrid ?? base.grid;

/** Is the grid flat (the layer as it was before any warp)? */
const flat = (base: WarpBase, grid: { x: number; y: number }[]): boolean =>
  sameGrid(
    grid,
    restGrid((u, v) => ({ x: u * base.layer.w, y: v * base.layer.h })),
    1e-3,
  );

/** The most pixels a warped picture may have (a strong bulge can make it much larger than the layer). */
const MAX_WARP_PIXELS = 40e6;

/** Warp's Apply: redraw the layer through the grid. The layer before stays with it, so Warp can change it again or Reset it. */
export async function applyWarp(): Promise<void> {
  const s = mix();
  const l = getLayer(currentDoc(), s.sel);
  const grid = s.warpGrid;
  if (grid) set({ warpGrid: null });
  if (!l || !grid) return;
  const base = warpBase(l);
  if (flat(base, grid)) return base.again ? unwarpLayer(l.id) : undefined;
  const b = base.layer;
  const f = warpMap(grid);
  const box = warpBounds(grid, 48);
  if (!(box.w >= 1 && box.h >= 1)) return;
  // Each picture (the photo and its masks) keeps its own sharpness.
  const part = async (id: string | null, kind: AssetKind): Promise<string | null> => {
    const from = id ? await ensureAsset(id) : undefined;
    if (!id || !from) return null;
    const kx = from.width / b.w;
    const ky = from.height / b.h;
    const fit = Math.min(1, Math.sqrt(MAX_WARP_PIXELS / Math.max(1, box.w * kx * box.h * ky)));
    const ow = Math.max(1, Math.round(box.w * kx * fit));
    const oh = Math.max(1, Math.round(box.h * ky * fit));
    const sx = ow / box.w;
    const sy = oh / box.h;
    const img = from.getContext('2d')!.getImageData(0, 0, from.width, from.height);
    // Let the busy note show before the work holds up the page.
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
    const data = warpPixels(
      { data: img.data, w: img.width, h: img.height },
      (u, v) => {
        const p = f(u, v);
        return { x: (p.x - box.x) * sx, y: (p.y - box.y) * sy };
      },
      ow,
      oh,
    );
    const out = makeCanvas(ow, oh);
    out.getContext('2d')!.putImageData(new ImageData(data, ow, oh), 0, 0);
    return createAsset(kind, out, false);
  };
  const made = await withBusy('Warping…', async () => ({ src: await part(b.src, 'image'), mask: await part(b.mask, 'mask'), fxMask: await part(b.fxMask, 'mask') }));
  const now = getLayer(currentDoc(), l.id);
  if (!made?.src || !now || warpedOf(now) !== warpedOf(l)) return;
  // The new picture's middle, from the base's pixels to the layer's, then onto the canvas.
  const c = applyMat(layerMatrix(now), box.x + box.w / 2 + base.ox, box.y + box.h / 2 + base.oy);
  const from = base.again ?? { src: b.src, w: b.w, h: b.h, mask: b.mask, fxMask: b.fxMask, feather: b.feather, kind: b.kind, text: b.text, shape: b.shape };
  const unwarped: Unwarped = { ...from, of: warpedOf({ src: made.src, mask: made.mask, fxMask: made.fxMask }), x: box.x, y: box.y, grid };
  const drawn = now.kind === 'text' || now.kind === 'shape';
  editLayer(
    {
      src: made.src,
      w: box.w,
      h: box.h,
      mask: made.mask,
      fxMask: made.fxMask,
      x: c.x,
      y: c.y,
      unwarped,
      // What Crop's Reset would bring back is gone: Warp's Reset comes first.
      uncropped: undefined,
      ...(drawn ? { kind: 'photo' as const, text: undefined, shape: undefined } : null),
    },
    { id: l.id },
  );
}

/** Warp's Apply, and put the tool down. */
export async function applyWarpGrid(): Promise<void> {
  if (mix().tool !== 'warp') return;
  await applyWarp();
  if (mix().tool === 'warp') setTool(null);
}

/** Has this layer been warped (so Reset can bring it back flat)? */
export const wasWarped = (l: Layer | undefined): boolean => !!l && !!liveUnwarped(l);

/** Warp's Reset: the layer as it was before it was warped, where it was. */
export function unwarpLayer(id = mix().sel): void {
  const l = getLayer(currentDoc(), id);
  set({ warpGrid: null });
  const u = l && liveUnwarped(l);
  if (!l || !u) return;
  const c = applyMat(layerMatrix(l), u.w / 2 - u.x, u.h / 2 - u.y);
  editLayer({ src: u.src, w: u.w, h: u.h, mask: u.mask, fxMask: u.fxMask, x: c.x, y: c.y, kind: u.kind, text: u.text, shape: u.shape, unwarped: undefined }, { id: l.id });
}

/** Load what Warp starts from, so it can be shown at once. */
function prepareWarp(): void {
  const l = selectedLayer(mix());
  const u = l && liveUnwarped(l);
  if (u) for (const id of [u.src, u.mask, u.fxMask]) if (id) void ensureAsset(id);
}

/** Can Crop's Reset bring back more of this layer than it has now? */
export const wasCropped = (l: Layer | undefined): boolean => !!l?.uncropped && l.uncropped.of === l.src;

/** Crop's Reset: the layer whole again, as it was before it was ever cropped, where it was. */
export function uncropLayer(id = mix().sel): void {
  const l = getLayer(currentDoc(), id);
  set({ layerCrop: null, cropAspect: null });
  if (!l || !wasCropped(l)) return;
  const u = l.uncropped!;
  // The whole picture's middle, measured from the corner of the part that is showing.
  const c = applyMat(layerMatrix(l), u.w / 2 - u.x, u.h / 2 - u.y);
  editLayer({ src: u.src, w: u.w, h: u.h, mask: u.mask, fxMask: u.fxMask, feather: u.feather, x: c.x, y: c.y, kind: u.kind, text: u.text, shape: u.shape, uncropped: undefined }, { id: l.id });
}

export function flipLayer(axis: 'x' | 'y', id = mix().sel): void {
  const l = getLayer(currentDoc(), id);
  if (l) editLayer(axis === 'x' ? { flipX: !l.flipX } : { flipY: !l.flipY }, { id: l.id });
}

/** A quarter turn clockwise. */
export function turnLayer(id = mix().sel): void {
  const l = getLayer(currentDoc(), id);
  if (l) editLayer({ rot: l.rot + Math.PI / 2 }, { id: l.id });
}

/** Put a layer back in the middle, as large as fits. */
export function fitLayer(id = mix().sel): void {
  const doc = currentDoc();
  const l = getLayer(doc, id);
  if (!doc || !l) return;
  const box = cropRect(doc);
  editLayer({ x: box.x + box.w / 2, y: box.y + box.h / 2, rot: 0, scale: Math.min(box.w / l.w, box.h / l.h) }, { id: l.id });
}

// --- Bringing pictures in -------------------------------------------------------------------------

async function withBusy<T>(text: string, work: () => Promise<T>): Promise<T | undefined> {
  set({ busy: { text } });
  try {
    return await work();
  } finally {
    set({ busy: null });
  }
}

function place(sources: LayerSource[]): void {
  const s = mix();
  let doc = currentDoc();
  if (sources.length === 0) return;
  if (!doc || s.screen !== 'editor') {
    // A new project, the size of its first photo.
    const first = sources[0];
    doc = newDoc(uid('p'), first.name, first.w, first.h);
    for (const src of sources) doc = addLayer(doc, makeLayer(doc, src));
    pruneSurfaces(new Set(doc.layers.map((l) => l.id)));
    forget(usedAssets(doc));
    set({ screen: 'editor', hist: H.start(doc), sel: doc.layers[doc.layers.length - 1].id, tool: null, fitted: true, sheet: null, pending: null, paintFx: false });
    squeeze(usedAssets(doc));
    void setCurrent(doc.id);
    scheduleSave();
    return;
  }
  let next = doc;
  // An emptied project takes the size of the next photo.
  if (next.layers.length === 0 && !next.sized) next = { ...next, w: sources[0].w, h: sources[0].h, crop: null };
  for (const src of sources) next = addLayer(next, makeLayer(next, src));
  commit(next);
  set({ sel: next.layers[next.layers.length - 1].id, sheet: null });
  if (next.layers.length > 1) tipOnce('move', 'Drag it into place. Pull a corner to resize.');
  warnIfMany(doc.layers.length, next.layers.length);
}

/** No limit on layers, only a word of warning the moment a mix grows past what stays quick. */
function warnIfMany(before: number, after: number): void {
  const many = comfortableLayers();
  if (before <= many && after > many) notify(`${after} layers. More layers can slow this device down.`);
}

/** A tip shown the first time something comes up on this device, and never again. */
function tipOnce(key: string, text: string): void {
  try {
    if (localStorage.getItem(`pcm.tip.${key}`)) return;
    localStorage.setItem(`pcm.tip.${key}`, '1');
  } catch {
    return;
  }
  notify(text);
}

/** Add photos: to the open project, or as a new one from the home screen. */
export async function addPhotos(files: Blob[]): Promise<void> {
  if (files.length === 0) return;
  await withBusy(files.length > 1 ? 'Opening photos…' : 'Opening photo…', async () => {
    const sources: LayerSource[] = [];
    let failed = 0;
    for (const f of files) {
      try {
        sources.push(await importPhoto(f, f instanceof File ? f.name : undefined));
      } catch {
        failed++;
      }
    }
    if (failed) notify(failed === files.length ? 'That file is not a photo this browser can open.' : 'Some files could not be opened.');
    place(sources);
  });
}

// --- Generative (desktop app) ----------------------------------------------------------------------

/** Stop was pressed for the work in hand (it may come before the generative code has even loaded). */
let stopAsked = false;

/** Stops the generative work in hand, whatever stage it has reached. */
const stopGen = (): void => {
  stopAsked = true;
  void import('../extras/gen').then((g) => g.genStop()).catch(() => undefined);
};

/** Call when a piece of generative work starts, so a Stop pressed for earlier work does not end this one. */
export async function genStart(): Promise<typeof import('../extras/gen')> {
  stopAsked = false;
  const g = await import('../extras/gen');
  g.genFresh();
  // (Stop pressed while that was loading.)
  if (stopAsked) void g.genStop();
  return g;
}

/**
 * What to show while a model works: `what` with a bar once it is stepping, and a Stop button
 * throughout. Returns the function that hears the model's progress.
 */
export function genReport(what: string): (p: { stage?: string; fraction?: number }) => void {
  return (p) => {
    if (!mix().busy) return;
    const text = p.stage === 'loading' ? 'Loading the model…' : p.stage === 'finishing' ? 'Finishing…' : what;
    set({ busy: { text, progress: p.stage === 'steps' ? p.fraction : undefined, stop: stopGen } });
  };
}

/** Run a generative job with the busy line and a Stop button; a failure is said in its own words. */
async function withGen(work: (g: typeof import('../extras/gen')) => Promise<void>): Promise<void> {
  if (mix().busy) return;
  set({ busy: { text: 'Starting…', stop: stopGen } });
  try {
    await work(await genStart());
  } catch (err) {
    if ((err as { code?: string }).code !== 'cancelled')
      notify(err instanceof Error && (err as { code?: string }).code ? err.message : 'That did not work. The log in Settings › Generative › Advanced says why.');
  } finally {
    set({ busy: null });
  }
}

/** Make a picture from words and add it as a layer. `shape` is width over height. */
export function genNewPicture(words: string, shape: number): Promise<void> {
  return withGen(async (g) => {
    const blob = await g.generatePicture(words, shape, genReport('Making the picture…'));
    const name = words.trim().split(/\s+/).slice(0, 4).join(' ').slice(0, 40) || 'Generated';
    set({ busy: null });
    await addPhotos([new File([blob], `${name}.png`, { type: 'image/png' })]);
  });
}

/** Redraw a photo layer as the words ask. One undo step. */
export function genEditLayer(id: string, words: string): Promise<void> {
  return withGen(async (g) => {
    const layer = currentDoc()?.layers.find((l) => l.id === id);
    const src = layer && getCanvas(layer.src);
    if (!layer || !src || layer.kind !== 'photo') return notify('Pick a photo layer first.');
    const next = await g.editPicture(src, words, genReport('Changing the layer…'));
    const dst = uid('i');
    createAsset('image', next, assetInfo(layer.src)?.opaque ?? false, dst);
    editLayer({ src: dst }, { id });
  });
}

export async function choosePhotos(): Promise<void> {
  await addPhotos(await pickPhotos());
}

export async function pastePhoto(): Promise<void> {
  try {
    const blob = await clipboardImage();
    if (blob) await addPhotos([blob]);
    else notify('No picture to paste. Copy one first.');
  } catch {
    notify('Could not read the clipboard. Try Ctrl+V or ⌘V.');
  }
}

export async function addLogo(id: string): Promise<void> {
  await withBusy('Adding logo…', async () => {
    try {
      place([await importLogo(id)]);
    } catch {
      notify('Could not add that logo.');
    }
  });
}

// --- Text and shapes ---------------------------------------------------------------------------------

/** The first thing in a new mix needs a canvas to sit on. */
function ensureCanvas(): void {
  if (mix().screen === 'editor' && currentDoc()) return;
  const doc = newDoc(uid('p'), 'Untitled', 1600, 1200);
  set({ screen: 'editor', hist: H.start(doc), sel: null, tool: null, fitted: true, sheet: null, pending: null, paintFx: false });
  void setCurrent(doc.id);
}

function placeDrawn(source: Awaited<ReturnType<typeof textSource>>): void {
  ensureCanvas();
  const doc = currentDoc();
  if (!doc) return;
  // On an empty canvas it must not become the canvas: makeLayer sizes "first" layers to fill it.
  const layer = makeLayer(doc.layers.length ? doc : { ...doc, layers: [{} as Layer] }, source);
  const next = addLayer(doc, layer);
  commit(next);
  set({ sel: layer.id, sheet: null, tool: null });
  warnIfMany(doc.layers.length, next.layers.length);
}

export async function addText(): Promise<void> {
  const doc = currentDoc();
  // White on a photo reads more often than not; on an empty canvas, dark.
  const color = doc && doc.layers.length ? '#ffffff' : '#111113';
  placeDrawn(await textSource({ content: 'Your text', font: 'poppins', color, align: 'center' }));
}

export function addShape(type: ShapeSpec['type'] = 'rect'): void {
  placeDrawn(shapeSource({ type, color: '#ffffff' }));
}

/** A background: one color over the whole canvas, under everything else. Picked, so its color can be chosen. */
export function addBackground(color = '#ffffff'): void {
  ensureCanvas();
  const doc = currentDoc();
  if (!doc) return;
  const layer = makeLayer(doc, backgroundSource(color));
  const next = addLayer(doc, layer, 0);
  commit(next);
  set({ sel: layer.id, sheet: null, tool: null });
  warnIfMany(doc.layers.length, next.layers.length);
}

export function setBackgroundColor(id: string, color: string): void {
  const l = getLayer(currentDoc(), id);
  if (l && isBackground(l) && l.color !== color) editLayer({ ...redrawBackground(color), color }, { id });
}

/**
 * A new mix that does not start from a photo: a canvas `w` by `h`, with a background of `color`
 * (or nothing, to see through). The open mix is saved and left.
 */
export async function newBlankMix(w: number, h: number, color: string | null): Promise<void> {
  if (mix().hist) await closeProject();
  let doc: Doc = { ...newDoc(uid('p'), 'Untitled', clampSide(w), clampSide(h)), sized: true };
  if (color) doc = addLayer(doc, makeLayer(doc, backgroundSource(color)), 0);
  pruneSurfaces(new Set(doc.layers.map((l) => l.id)));
  forget(usedAssets(doc));
  set({ screen: 'editor', hist: H.start(doc), sel: null, tool: null, fitted: true, sheet: null, pending: null, paintFx: false });
  squeeze(usedAssets(doc));
  void setCurrent(doc.id);
  scheduleSave();
}

const clampSide = (v: number): number => Math.max(16, Math.min(MAX_CANVAS, Math.round(v) || 16));

let drawing = 0;

/** The latest text change still being drawn. */
let textWork: Promise<void> = Promise.resolve();

/** Change a text layer's words, font, color, alignment or border. `live` while typing or sliding; `releaseText` then makes it one undo step. */
export function editText(id: string, change: Partial<TextSpec>, live = false): Promise<void> {
  textWork = drawTextChange(id, change, live);
  return textWork;
}

/** `release`, once the text's picture has been drawn: a slider lets go before its last change has landed. */
export const releaseText = (): void => void textWork.then(release);

async function drawTextChange(id: string, change: Partial<TextSpec>, live: boolean): Promise<void> {
  const l = getLayer(currentDoc(), id);
  if (!l?.text) return;
  const text = keepSeen(l.text, { ...l.text, ...change }, l.scale);
  const turn = ++drawing;
  const drawn = await redrawText(text);
  // Typing fast: only the latest drawing counts.
  if (turn !== drawing) return;
  // The words are a new picture of a new size, so a cut-out or brushed look made for the old one no longer fits.
  editLayer({ ...drawn, text, mask: null, fxMask: null, feather: 0 }, { id, live });
}

export function editShape(id: string, change: Partial<ShapeSpec>, live = false): void {
  const l = getLayer(currentDoc(), id);
  if (!l?.shape) return;
  const shape = keepSeen(l.shape, { ...l.shape, ...change }, l.scale);
  const drawn = redrawShape(shape);
  const resized = drawn.w !== l.w || drawn.h !== l.h;
  editLayer({ ...drawn, shape, ...(resized ? { mask: null, fxMask: null, feather: 0 } : null) }, { id, live });
}

/** Straighten: turn the whole picture to `angle` degrees. */
export function straightenTo(angle: number, live = false): void {
  const doc = currentDoc();
  if (!doc) return;
  const from = live ? (mix().hist!.held ?? doc) : doc;
  const next = straighten(live ? { ...from, angle: from.angle ?? 0 } : doc, angle);
  if (live) preview(next);
  else commit(next);
}

// --- Tools -------------------------------------------------------------------------------------------

/** Fetch and start the cut-out model, once. */
export function prepareAi(): void {
  const { ai } = mix();
  if (ai === 'loading' || ai === 'ready') return;
  set({ ai: 'loading' });
  warmUp().then(
    () => set({ ai: 'ready' }),
    () => {
      set({ ai: 'failed', cutMode: 'brush' });
      notify('Smart cut-out could not start here. The brush still works.');
    },
  );
}

/** Move from anywhere, for the layer given (picked first): on, a drag anywhere moves it; again, off. */
export function moveFromAnywhere(id: string): void {
  const s = mix();
  const l = getLayer(currentDoc(), id);
  if (!l || isBackground(l)) return;
  const on = !(s.moveAnywhere && s.sel === id);
  if (s.tool) setTool(null);
  select(id);
  set(on ? { moveAnywhere: true, moveMode: 'move', lastMove: 'move' } : { moveAnywhere: false });
}

/** The tools a background can be used with: one color has nothing to cut, fill or crop. */
export const backgroundTool = (tool: Tool): boolean => tool !== 'cut' && tool !== 'fill' && tool !== 'crop' && tool !== 'warp';

export function setTool(tool: Tool | null): void {
  const s = mix();
  // Adjust and Looks are two pages of one tool: going from one to the other is not "the same again".
  const next = tool === s.tool ? null : tool;
  if (next && next !== 'canvas' && next !== 'gen' && !s.sel) return;
  if (next && !backgroundTool(next) && isBackground(getLayer(currentDoc(), s.sel) ?? { kind: 'photo' })) return;
  cancelLive();
  // Cut starts with the layer on its own, as it always has; the other tools start with everything in view.
  set({ tool: next, paintFx: false, pending: null, layerCrop: null, warpGrid: null, cropAspect: null, toolPan: false, moveAnywhere: false, solo: next === 'cut' });
  if (next === 'cut' && s.cutMode === 'smart') prepareAi();
  if (next === 'warp') prepareWarp();
  if (next === 'fill' || next === 'looks' || next === 'adjust') warmPixels();
}

export function applyCrop(r: Rect | null, live = false): void {
  const doc = currentDoc();
  if (!doc) return;
  const next = setCrop(doc, r);
  if (live) preview(next);
  else commit(next);
}

export function setCropAspect(aspect: number | null): void {
  const s = mix();
  const doc = currentDoc();
  set({ cropAspect: aspect });
  if (!doc || !aspect) return;
  if (s.tool !== 'crop') return commit(setCrop(doc, cropToAspect(doc, aspect)));
  // On a layer: the largest box of that shape, as the shape looks on the picture (a layer on its side swaps width and height).
  const l = getLayer(doc, s.sel);
  if (l) set({ layerCrop: cropToAspect({ w: l.w, h: l.h, crop: s.layerCrop }, sideways(l) ? 1 / aspect : aspect) });
}

/** True when a layer is turned nearer a quarter than upright, so its width runs up the picture. */
export const sideways = (l: Pick<Layer, 'rot'>): boolean => Math.abs(Math.sin(l.rot)) > Math.SQRT1_2;

/** Canvas size: make the whole picture exactly this many pixels. */
export function setCanvasSize(w: number, h: number): void {
  const doc = currentDoc();
  if (!doc || !(w >= 1 && h >= 1)) return;
  set({ cropAspect: null });
  commit(resizeCanvas(doc, w, h));
}

// --- Projects ------------------------------------------------------------------------------------------

export async function openProject(id: string): Promise<boolean> {
  await saveNow();
  const doc = await loadProject(id);
  if (!doc) {
    notify('That mix could not be opened.');
    return false;
  }
  clearAssets();
  pruneSurfaces(new Set());
  forget(new Set());
  set({ screen: 'editor', hist: H.start(doc), sel: doc.layers[doc.layers.length - 1]?.id ?? null, tool: null, fitted: true, sheet: null, paintFx: false, pending: null });
  void setCurrent(id);
  for (const a of usedAssets(doc)) void ensureAsset(a);
  return true;
}

/** Close the open mix (saved first) and go to the first screen. */
export async function closeProject(): Promise<void> {
  cancelLive();
  await saveNow();
  set({ screen: 'start', hist: null, sel: null, tool: null, sheet: null, pending: null, projects: await listProjects() });
  clearAssets();
  pruneSurfaces(new Set());
  forget(new Set());
  void setCurrent(null);
}

/** My mixes. The open mix stays open underneath, so Back returns to it. */
export async function showLibrary(): Promise<void> {
  cancelLive();
  set({ tool: null, sheet: null, pending: null, paintFx: false });
  await saveNow();
  set({ screen: 'library', projects: await listProjects() });
}

/** Back from My mixes: to the mix that was open, or to the first screen. */
export function leaveLibrary(): void {
  set({ screen: mix().hist ? 'editor' : 'start', sheet: null });
}

export function renameOpen(name: string): void {
  const hist = mix().hist;
  if (!hist) return;
  // A name is not something to undo: it changes in place.
  const rename = (d: Doc): Doc => ({ ...d, name });
  set({ hist: { ...hist, present: rename(hist.present), held: hist.held ? rename(hist.held) : null } });
  scheduleSave();
}

export async function renameListed(id: string, name: string): Promise<void> {
  await renameProject(id, name.trim() || 'Untitled');
  set({ projects: await listProjects() });
}

const pendingDeletes = new Map<string, ReturnType<typeof setTimeout>>();

/** Remove a project from the list. It is really deleted a few seconds later, unless undone. */
export function removeProject(id: string): void {
  if (currentDoc()?.id === id) {
    // The open mix is the one going: nothing to come back to.
    set({ hist: null, sel: null, tool: null });
    clearAssets();
    pruneSurfaces(new Set());
    forget(new Set());
    void setCurrent(null);
  }
  set({ projects: mix().projects.filter((p) => p.id !== id) });
  const finish = (): void => {
    pendingDeletes.delete(id);
    void deleteProject(id);
  };
  pendingDeletes.set(id, setTimeout(finish, 7000));
  notify('Mix deleted.', {
    label: 'Undo',
    run: () => {
      clearTimeout(pendingDeletes.get(id));
      pendingDeletes.delete(id);
      void listProjects().then((projects) => set({ projects: projects.filter((p) => !pendingDeletes.has(p.id)) }));
      dismissNotice();
    },
  });
}

let started = false;

/** Read what is stored and go to the project that was open last, or to the list. */
export async function boot(): Promise<void> {
  if (started) return;
  started = true;
  const bump = (): void => set({ tick: mix().tick + 1 });
  onAssetReady(bump);
  onSurfaceReady(bump);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void saveNow();
  });
  window.addEventListener('pagehide', () => void saveNow());
  try {
    const [projects, current] = await Promise.all([listProjects(), getCurrent()]);
    set({ projects });
    // After a crash, "Go to the start screen" starts without reopening the mix that was open.
    if (takeFlag(FRESH_FLAG)) await setCurrent(null);
    else if (current && projects.some((p) => p.id === current) && (await openProject(current))) return;
  } catch {
    notify('This browser is not letting the page store anything, so mixes will not be kept.');
  }
  if (mix().screen === 'loading') set({ screen: 'start' });
}
