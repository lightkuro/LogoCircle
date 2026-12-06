/**
 * The canvas: draws the project and turns fingers and the mouse into moves, brush strokes,
 * cut-outs and crops. One finger (or the left button) works; two fingers always pan and zoom,
 * and undo whatever the first finger had begun.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { apply as applyMat, cropRect, dragCrop, insideLayer, isBackground, layerCorners, layerMatrix, toLayer, uid, type CropHandle, type Doc, type Layer, type Mat, type Rect } from '../core/model';
import { refineMask } from '../core/filters';
import { cutOut } from '../ai/client';
import { fill } from '../pixels/client';
import { alphaCanvas, assetInfo, copyCanvas, createAsset, getCanvas, getProxy, makeCanvas } from '../state/assets';
import { applyCrop, cancelLive, editLayer, notify, preview, release, select, sideways } from '../state/actions';
import { applyShape, clearMarks, commitSession, invert, openSession, readMarks, strokeEnd, strokeFlush, strokeMove, strokeStart, syncSession, type PaintKind, type Session } from '../state/paint';
import { fillProvider } from '../state/extra';
import { openStageMenu } from './menus';
import { drawLayers, drawMatrix } from '../state/render';
import { currentDoc, mix, selectedLayer, useMix, type MixState, type View } from '../state/store';
import { drawableFor } from '../state/surfaces';
import { mul, patchLayer } from '../core/model';
import { resizeCursorAt, ROTATE_CURSOR } from '@/ui/cursors';
import { isWarpCorner, moveWarpPoint, warpLines, warpMap } from '@/geom/warp';
import { triangleMatrix } from '../core/warp';
import { canvasOp } from '../core/blend';
import { warpBase, warpGridOf, type WarpBase } from '../state/actions';

type Pt = { x: number; y: number };

type Gesture =
  | { kind: 'pan'; sx: number; sy: number; view0: View; moved: boolean; menu: boolean }
  | { kind: 'pinch'; d0: number; mx: number; my: number; view0: View }
  | { kind: 'tap'; sx: number; sy: number; hit: string | null }
  | { kind: 'move'; layer0: Layer; p0: Pt; sx: number; sy: number; started: boolean }
  | { kind: 'scale'; layer0: Layer; c: Pt; d0: number }
  | { kind: 'rotate'; layer0: Layer; c: Pt; a0: number }
  | { kind: 'crop'; handle: CropHandle; rect0: Rect; p0: Pt }
  | { kind: 'lcrop'; handle: CropHandle; layer: Layer; rect0: Rect; before: Rect | null; p0: Pt }
  | { kind: 'warp'; index: number; grid0: Pt[]; p0: Pt; base: WarpBase }
  | { kind: 'paint'; mode: PaintMode; erase: boolean; last: Pt; pts: Pt[]; screen: Pt[]; sx: number; sy: number; moved: boolean };

type PaintMode = 'brush' | 'smart' | 'lasso' | 'fill' | 'fillsmart' | 'fx';

/**
 * A shape drawn over the picture so it is plain what is about to change, or just did: what Smart
 * found (green to keep, red to remove), or where Fill worked. `pending` waits for Apply; the
 * rest fade away.
 */
interface Found {
  kind: 'cut' | 'fill';
  layerId: string;
  shape: HTMLCanvasElement;
  erase: boolean;
  pending: boolean;
  at: number;
}

interface Runtime {
  pointers: Map<number, Pt>;
  gesture: Gesture | null;
  session: Session | null;
  temp: HTMLCanvasElement | null;
  found: Found | null;
  raf: number;
  space: boolean;
  lastTap: { t: number; x: number; y: number } | null;
  size: { w: number; h: number };
  /** Counts down to the menu while a finger rests on the picture. */
  hold: ReturnType<typeof setTimeout> | undefined;
}

interface Overlay {
  /** Where the pointer is, for the brush ring. */
  cursor: Pt | null;
  /** The scribble of a Smart cut-out in progress, in screen pixels. */
  trail: Pt[];
  /** Guide lines shown while a layer snaps to the middle. */
  snapX: boolean;
  snapY: boolean;
}

const SLOP_TOUCH = 8;
const SLOP_MOUSE = 3;
const MODEL_SIDE = 1024;
const FLASH_MS = 900;
const KEEP_RGB = '34, 197, 94';
const REMOVE_RGB = '229, 72, 77';

/** What the rest of the interface can ask of the canvas. */
export const stageApi: {
  fit: () => void;
  zoomBy: (f: number) => void;
  /** Show the picture at its real size (one photo pixel per screen pixel). */
  actualSize: () => void;
  invertCut: () => void;
  /** Review first: go ahead with what is shown, or drop it. */
  applyPending: () => void;
  discardPending: () => void;
  /** Auto: find the subject of the selected layer with no pointing. */
  autoCut: () => void;
  /** Cut out with whatever `find` returns for the photo (a mask), the way Auto does. */
  cutWith: (find: (image: ImageData) => Promise<{ mask: Uint8Array; w: number; h: number }>) => void;
  /** Pull the cut-out's edge onto the nearest edge in the photo. */
  snapEdges: () => void;
} = {
  fit: () => undefined,
  zoomBy: () => undefined,
  actualSize: () => undefined,
  invertCut: () => undefined,
  applyPending: () => undefined,
  discardPending: () => undefined,
  autoCut: () => undefined,
  cutWith: () => undefined,
  snapEdges: () => undefined,
};

/** A better subject finder, when one has been installed (see Settings). */
export const autoProvider: { find: ((image: ImageData) => Promise<{ mask: Uint8Array; w: number; h: number }>) | null } = { find: null };

/** Points on a thing inside a loop drawn around it (0 to 1 across the photo): two rings partway in, then the middle. */
export function lassoHint(poly: Pt[]): Pt[] {
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    const cross = p.x * q.y - q.x * p.y;
    a += cross;
    cx += (p.x + q.x) * cross;
    cy += (p.y + q.y) * cross;
  }
  if (Math.abs(a) < 1e-9) {
    cx = poly.reduce((t, p) => t + p.x, 0) / poly.length;
    cy = poly.reduce((t, p) => t + p.y, 0) / poly.length;
  } else {
    cx /= 3 * a;
    cy /= 3 * a;
  }
  const inside = (x: number, y: number): boolean => {
    let hit = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const p = poly[i];
      const q = poly[j];
      if (p.y > y !== q.y > y && x < ((q.x - p.x) * (y - p.y)) / (q.y - p.y) + p.x) hit = !hit;
    }
    return hit;
  };
  const ring = (t: number, n: number): Pt[] => {
    const out: Pt[] = [];
    for (let k = 0; k < n; k++) {
      const p = poly[Math.floor((k * poly.length) / n)];
      const x = cx + (p.x - cx) * t;
      const y = cy + (p.y - cy) * t;
      if (inside(x, y)) out.push({ x, y });
    }
    return out;
  };
  const pts = [...ring(0.55, 14), ...ring(0.28, 8)];
  if (inside(cx, cy) || pts.length === 0) pts.push({ x: cx, y: cy });
  return pts.map((p) => ({ x: Math.min(1, Math.max(0, p.x)), y: Math.min(1, Math.max(0, p.y)) }));
}

/** How much of a shape's canvas is filled, 0 to 1 (read from a small copy). */
function coverage(shape: HTMLCanvasElement): number {
  const c = makeCanvas(96, 96);
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(shape, 0, 0, 96, 96);
  const d = g.getImageData(0, 0, 96, 96).data;
  let n = 0;
  for (let i = 3; i < d.length; i += 4) if (d[i] > 127) n++;
  return n / (96 * 96);
}

function paintMode(s: MixState): PaintMode | null {
  if (s.tool === 'cut') return s.cutMode;
  if (s.tool === 'fill') return s.fillMode === 'smart' ? 'fillsmart' : 'fill';
  if ((s.tool === 'looks' || s.tool === 'adjust') && s.paintFx) return 'fx';
  return null;
}
const kindOf = (mode: PaintMode | null): PaintKind | null =>
  mode === 'brush' || mode === 'smart' || mode === 'lasso' ? 'mask' : mode === 'fill' || mode === 'fillsmart' ? 'fill' : mode === 'fx' ? 'fxMask' : null;
const finds = (mode: PaintMode | null): boolean => mode === 'smart' || mode === 'lasso' || mode === 'fillsmart';

/** Is there something of this layer at this point of the canvas (not a cut-away or see-through part)? */
function solidAt(layer: Layer, x: number, y: number): boolean {
  if (!insideLayer(layer, x, y)) return false;
  const p = toLayer(layer, x, y);
  const u = Math.min(0.999, Math.max(0, p.x / layer.w));
  const v = Math.min(0.999, Math.max(0, p.y / layer.h));
  if (layer.mask) {
    const m = getProxy(layer.mask, { w: layer.w, h: layer.h });
    if (m && m.data[Math.floor(v * m.h) * m.w + Math.floor(u * m.w)] < 24) return false;
  }
  if (!assetInfo(layer.src)?.opaque) {
    const s = getProxy(layer.src);
    if (s && s.data[(Math.floor(v * s.h) * s.w + Math.floor(u * s.w)) * 4 + 3] < 24) return false;
  }
  return true;
}

/** Every layer with something at this point, the one on top first. A background is never in the way: it is picked from the list. */
function hitLayers(doc: Doc, x: number, y: number): string[] {
  const out: string[] = [];
  for (let i = doc.layers.length - 1; i >= 0; i--) {
    const l = doc.layers[i];
    if (!l.hidden && !isBackground(l) && l.opacity > 0.02 && solidAt(l, x, y)) out.push(l.id);
  }
  return out;
}
const hitLayer = (doc: Doc, x: number, y: number): string | null => hitLayers(doc, x, y)[0] ?? null;

/** The selected layer's handles, in screen pixels. */
function handlesOf(layer: Layer, view: View): { corners: Pt[]; centre: Pt; rotate: Pt } {
  const corners = layerCorners(layer).map((p) => ({ x: p.x * view.k + view.x, y: p.y * view.k + view.y }));
  const centre = { x: layer.x * view.k + view.x, y: layer.y * view.k + view.y };
  const top = { x: (corners[0].x + corners[1].x) / 2, y: (corners[0].y + corners[1].y) / 2 };
  const len = Math.hypot(top.x - centre.x, top.y - centre.y) || 1;
  return { corners, centre, rotate: { x: top.x + ((top.x - centre.x) / len) * 30, y: top.y + ((top.y - centre.y) / len) * 30 } };
}

/** Crop and Canvas size put a box on the picture; nothing else is picked or moved while one is up. */
const boxTool = (tool: string | null): boolean => tool === 'crop' || tool === 'canvas' || tool === 'warp';

/** Warp: from the pixels of what is warped to the layer's own (see WarpBase), then by `m`. */
const warpMatrix = (m: Mat, l: Layer, base: WarpBase): Mat => mul(m, mul(layerMatrix(l), [1, 0, 0, 1, base.ox, base.oy]));

/** Warp's nine points on the screen. */
function warpHandles(l: Layer, base: WarpBase, grid: Pt[], view: View): Pt[] {
  const m = warpMatrix([view.k, 0, 0, view.k, view.x, view.y], l, base);
  return grid.map((p) => applyMat(m, p.x, p.y));
}

/** The box Crop has on a layer, in the layer's own pixels. */
const layerBox = (l: Layer, r: Rect | null): Rect => r ?? { x: 0, y: 0, w: l.w, h: l.h };

const CROP_HANDLES: { id: CropHandle; fx: number; fy: number }[] = [
  { id: 'nw', fx: 0, fy: 0 },
  { id: 'n', fx: 0.5, fy: 0 },
  { id: 'ne', fx: 1, fy: 0 },
  { id: 'e', fx: 1, fy: 0.5 },
  { id: 'se', fx: 1, fy: 1 },
  { id: 's', fx: 0.5, fy: 1 },
  { id: 'sw', fx: 0, fy: 1 },
  { id: 'w', fx: 0, fy: 0.5 },
];

export function Stage() {
  const root = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const checker = useRef<HTMLDivElement>(null);
  const rt = useRef<Runtime>({ pointers: new Map(), gesture: null, session: null, temp: null, found: null, raf: 0, space: false, lastTap: null, size: { w: 0, h: 0 }, hold: undefined }).current;
  const [overlay, setOverlay] = useState<Overlay>({ cursor: null, trail: [], snapX: false, snapY: false });
  const [, setFrame] = useState(0);

  const doc = useMix((s) => s.hist?.present ?? null);
  const view = useMix((s) => s.view);
  const tool = useMix((s) => s.tool);
  const sel = useMix((s) => s.sel);
  const brush = useMix((s) => s.brush);
  const soft = useMix((s) => s.soft);
  const moveMode = useMix((s) => s.moveMode);
  const layerCrop = useMix((s) => s.layerCrop);
  const warpGrid = useMix((s) => s.warpGrid);
  const toolPan = useMix((s) => s.toolPan);
  const cutOp = useMix((s) => s.cutOp);
  const pendingKind = useMix((s) => s.pending);
  const mode = useMix(paintMode);
  const sideOpen = useMix((s) => s.sideOpen);
  const busy = useMix((s) => !!s.busy);
  const layer = doc?.layers.find((l) => l.id === sel);

  // --- Drawing ---------------------------------------------------------------------------

  const ensureSession = (): Session | null => {
    const s = mix();
    const l = selectedLayer(s);
    const kind = kindOf(paintMode(s));
    if (!kind || !l) return (rt.session = null);
    const cur = rt.session;
    if (!cur || cur.kind !== kind || cur.layerId !== l.id || cur.work.width !== l.w || cur.work.height !== l.h) rt.session = openSession(kind, l);
    // Fill's marks are nobody's copy: they stay until they are used or cleared.
    else if (cur.kind !== 'fill' && rt.gesture?.kind !== 'paint' && !s.busy) syncSession(cur, l);
    return rt.session;
  };

  const tempCanvas = (w: number, h: number): CanvasRenderingContext2D => {
    if (!rt.temp || rt.temp.width !== w || rt.temp.height !== h) rt.temp = makeCanvas(w, h);
    const t = rt.temp.getContext('2d')!;
    t.setTransform(1, 0, 0, 1, 0, 0);
    t.globalCompositeOperation = 'source-over';
    t.globalAlpha = 1;
    t.clearRect(0, 0, w, h);
    return t;
  };

  const setT = (ctx: CanvasRenderingContext2D, m: Mat): void => ctx.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);

  /**
   * Warp, while it is changed: the picture cut into small triangles, each stretched into place
   * (Apply then redraws it properly, pixel by pixel). Drawn on a canvas of its own first so the
   * layer's opacity and blend apply once to the whole.
   */
  const drawWarped = (ctx: CanvasRenderingContext2D, l: Layer, toCanvas: Mat, cw: number, ch: number, alone: boolean): void => {
    const base = warpBase(l);
    const pic = drawableFor(base.layer);
    if (!pic) return;
    const f = warpMap(warpGridOf(l, base));
    const m = warpMatrix(toCanvas, l, base);
    const n = 16;
    const dst: Pt[] = [];
    const src: Pt[] = [];
    for (let j = 0; j <= n; j++)
      for (let i = 0; i <= n; i++) {
        const p = f(i / n, j / n);
        dst.push(applyMat(m, p.x, p.y));
        src.push({ x: (i / n) * pic.canvas.width, y: (j / n) * pic.canvas.height });
      }
    const t = tempCanvas(cw, ch);
    const piece = (a: number, b: number, c: number): void => {
      const tm = triangleMatrix(src[a], src[b], src[c], dst[a], dst[b], dst[c]);
      if (!tm) return;
      // A little larger than the triangle, so neighbours overlap instead of leaving a hairline.
      const mx = (dst[a].x + dst[b].x + dst[c].x) / 3;
      const my = (dst[a].y + dst[b].y + dst[c].y) / 3;
      t.save();
      t.setTransform(1, 0, 0, 1, 0, 0);
      t.beginPath();
      for (const k of [a, b, c]) {
        const dx = dst[k].x - mx;
        const dy = dst[k].y - my;
        const grow = 1 + 0.8 / (Math.hypot(dx, dy) || 1);
        t.lineTo(mx + dx * grow, my + dy * grow);
      }
      t.closePath();
      t.clip();
      setT(t, tm);
      t.drawImage(pic.canvas, 0, 0);
      t.restore();
    };
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++) {
        const a = j * (n + 1) + i;
        piece(a, a + 1, a + n + 2);
        piece(a, a + n + 2, a + n + 1);
      }
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = l.opacity;
    ctx.globalCompositeOperation = alone ? 'source-over' : canvasOp(l.blend);
    ctx.drawImage(rt.temp!, 0, 0);
    ctx.restore();
  };

  const draw = (): void => {
    rt.raf = 0;
    const el = canvasRef.current;
    const host = root.current;
    if (!el || !host) return;
    const s = mix();
    const d = currentDoc();
    const dpr = window.devicePixelRatio || 1;
    const cw = Math.max(1, Math.round(host.clientWidth * dpr));
    const ch = Math.max(1, Math.round(host.clientHeight * dpr));
    if (el.width !== cw || el.height !== ch) {
      el.width = cw;
      el.height = ch;
    }
    const ctx = el.getContext('2d')!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, cw, ch);
    const sess = ensureSession();
    if (sess) strokeFlush(sess);
    if (!d) return;
    const v = s.view;
    const box = s.tool === 'canvas' ? { x: 0, y: 0, w: d.w, h: d.h } : cropRect(d);
    if (checker.current) {
      const st = checker.current.style;
      st.display = d.layers.length ? 'block' : 'none';
      st.transform = `translate(${v.x + box.x * v.k}px, ${v.y + box.y * v.k}px)`;
      st.width = `${box.w * v.k}px`;
      st.height = `${box.h * v.k}px`;
    }
    const toCanvas: Mat = [v.k * dpr, 0, 0, v.k * dpr, v.x * dpr, v.y * dpr];
    ctx.save();
    ctx.beginPath();
    ctx.rect((v.x + box.x * v.k) * dpr, (v.y + box.y * v.k) * dpr, box.w * v.k * dpr, box.h * v.k * dpr);
    ctx.clip();
    ctx.imageSmoothingQuality = 'high';
    const l = selectedLayer(s);
    // In a tool the picked layer can be shown on its own, on the checkerboard.
    const alone = s.solo && !!s.tool && s.tool !== 'canvas' && !!l;
    if (s.tool === 'warp' && l && !l.hidden) {
      // The layer as it will be: drawn bent, between the layers under and over it.
      const at = d.layers.indexOf(l);
      if (!alone) drawLayers(ctx, { ...d, layers: d.layers.slice(0, at) }, toCanvas);
      drawWarped(ctx, l, toCanvas, cw, ch, alone);
      if (!alone) drawLayers(ctx, { ...d, layers: d.layers.slice(at + 1) }, toCanvas);
    } else if (s.tool === 'cut' && l && sess) {
      // With the rest in view, what is under the layer shows round it; what is over it would hide the work.
      if (!alone) drawLayers(ctx, { ...d, layers: d.layers.slice(0, d.layers.indexOf(l)) }, toCanvas);
      drawCut(ctx, l, sess, toCanvas, cw, ch, !!s.hist?.held, s.cutView);
    } else {
      drawLayers(ctx, alone ? { ...d, layers: [{ ...l, blend: 'normal' }] } : d, toCanvas);
      if (l && sess && sess.dirty && sess.kind !== 'mask') {
        // Brush marks, tinted: what Fill will work on, or where a look is being brushed.
        const t = tempCanvas(cw, ch);
        t.fillStyle = sess.kind === 'fill' ? `rgba(${REMOVE_RGB}, 0.62)` : 'rgba(56, 132, 255, 0.5)';
        t.fillRect(0, 0, cw, ch);
        t.globalCompositeOperation = 'destination-in';
        setT(t, drawMatrix(toCanvas, l, sess.work));
        t.drawImage(sess.work, 0, 0);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(rt.temp!, 0, 0);
        if (sess.kind === 'fill') outline(ctx, l, sess.work, toCanvas, cw, ch, dpr, '#fff', 0.95);
      }
    }
    // What was found, or what just changed.
    const f = rt.found;
    if (f && l && f.layerId === l.id) {
      const age = performance.now() - f.at;
      const strength = f.pending ? 1 : 1 - age / FLASH_MS;
      if (strength <= 0) rt.found = null;
      else {
        const rgb = f.kind === 'fill' ? '255, 255, 255' : f.erase ? REMOVE_RGB : KEEP_RGB;
        if (f.kind === 'cut') {
          const t = tempCanvas(cw, ch);
          setT(t, drawMatrix(toCanvas, l, f.shape));
          t.drawImage(f.shape, 0, 0);
          t.setTransform(1, 0, 0, 1, 0, 0);
          t.globalCompositeOperation = 'source-in';
          t.fillStyle = `rgb(${rgb})`;
          t.fillRect(0, 0, cw, ch);
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.globalAlpha = 0.42 * strength;
          ctx.drawImage(rt.temp!, 0, 0);
          ctx.globalAlpha = 1;
        }
        outline(ctx, l, f.shape, toCanvas, cw, ch, dpr, f.kind === 'fill' ? '#fff' : `rgb(${rgb})`, strength);
        if (!f.pending) requestDraw();
      }
    }
    ctx.restore();
  };

  /** A line around a shape (a canvas whose alpha is the shape), drawn in the layer's place. */
  const outline = (ctx: CanvasRenderingContext2D, l: Layer, shape: HTMLCanvasElement, toCanvas: Mat, cw: number, ch: number, dpr: number, color: string, alpha: number): void => {
    const m = drawMatrix(toCanvas, l, shape);
    const t = tempCanvas(cw, ch);
    const o = 1.75 * dpr;
    for (const [dx, dy] of [
      [o, 0],
      [-o, 0],
      [0, o],
      [0, -o],
    ]) {
      t.setTransform(m[0], m[1], m[2], m[3], m[4] + dx, m[5] + dy);
      t.drawImage(shape, 0, 0);
    }
    t.globalCompositeOperation = 'destination-out';
    setT(t, m);
    t.drawImage(shape, 0, 0);
    t.setTransform(1, 0, 0, 1, 0, 0);
    t.globalCompositeOperation = 'source-in';
    t.fillStyle = color;
    t.fillRect(0, 0, cw, ch);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
    ctx.drawImage(rt.temp!, 0, 0);
    ctx.globalAlpha = 1;
  };

  /**
   * Cut-out view: the layer on its own. What is taken away either shows red over the photo, or
   * fades back to a ghost with what is kept at full strength.
   */
  const drawCut = (ctx: CanvasRenderingContext2D, l: Layer, sess: Session, toCanvas: Mat, cw: number, ch: number, sliding: boolean, how: 'red' | 'faded'): void => {
    const src = getCanvas(l.src);
    if (!src) return;
    const m = drawMatrix(toCanvas, l, src);
    setT(ctx, m);
    if (l.mask === null && !sess.dirty && !sess.primed) {
      ctx.drawImage(src, 0, 0);
      return;
    }
    if (how === 'red') {
      ctx.drawImage(src, 0, 0);
      const t = tempCanvas(cw, ch);
      setT(t, m);
      t.fillStyle = `rgba(${REMOVE_RGB}, 0.6)`;
      t.fillRect(0, 0, src.width, src.height);
      t.globalCompositeOperation = 'destination-out';
      setT(t, drawMatrix(toCanvas, l, sess.work));
      t.drawImage(sess.work, 0, 0);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(rt.temp!, 0, 0);
      return;
    }
    ctx.globalAlpha = 0.28;
    ctx.drawImage(src, 0, 0);
    ctx.globalAlpha = 1;
    const ready = drawableFor(l);
    const painting = sess.dirty || rt.gesture?.kind === 'paint';
    if (ready && !painting && (ready.exact || sliding)) {
      setT(ctx, drawMatrix(toCanvas, l, ready.canvas));
      ctx.drawImage(ready.canvas, 0, 0);
      return;
    }
    // Live: the photo, kept where the working mask is.
    const t = tempCanvas(cw, ch);
    setT(t, m);
    t.drawImage(src, 0, 0);
    t.globalCompositeOperation = 'destination-in';
    setT(t, drawMatrix(toCanvas, l, sess.work));
    t.drawImage(sess.work, 0, 0);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(rt.temp!, 0, 0);
  };

  const requestDraw = (): void => {
    if (!rt.raf) rt.raf = requestAnimationFrame(draw);
  };

  // --- The view --------------------------------------------------------------------------

  const insets = (): { top: number; bottom: number; left: number; right: number; w: number; h: number } => {
    const host = root.current!;
    const r = host.getBoundingClientRect();
    let top = (document.querySelector('.pmm-top')?.getBoundingClientRect().bottom ?? r.top) - r.top + 14;
    // A tool's hint sits under the top bar on narrow screens: the picture starts below it.
    const hint = document.querySelector('.pmm-msg [data-hint]')?.getBoundingClientRect();
    if (hint) top = Math.max(top, hint.bottom - r.top + 10);
    const strip = document.querySelector('.pmm-strip')?.getBoundingClientRect();
    const right = strip && strip.height > 0 ? r.right - strip.left + 12 : 14;
    // A phone on its side has no height to spare: a tool's panel stands at the left, and the picture
    // takes the room beside it, down to the bar of tools if that is showing.
    if (document.documentElement.dataset.layout === 'side') {
      const panel = document.querySelector('.pmm-bottom .pmm-panel')?.getBoundingClientRect();
      const dock = document.querySelector('.pmm-bottom .pmm-dock')?.getBoundingClientRect();
      return { top, bottom: (dock ? r.bottom - dock.top : 0) + 14, left: panel ? panel.right - r.left + 12 : 14, right, w: r.width, h: r.height };
    }
    const bottomEl = document.querySelector('.pmm-bottom')?.getBoundingClientRect();
    const bottom = (bottomEl ? r.bottom - bottomEl.top : 0) + 14;
    // A roomy screen keeps a column down the left for the panels, whether one is open or not, so
    // the picture never jumps aside when one opens.
    const side = document.querySelector('.pmm-sidebar')?.getBoundingClientRect();
    return { top, bottom, left: side ? side.right - r.left + 14 : 14, right, w: r.width, h: r.height };
  };

  const fit = (): void => {
    const d = currentDoc();
    if (!d || !root.current) return;
    const i = insets();
    const box = mix().tool === 'canvas' ? { x: 0, y: 0, w: d.w, h: d.h } : cropRect(d);
    const aw = Math.max(60, i.w - i.left - i.right);
    const ah = Math.max(60, i.h - i.top - i.bottom);
    // A tiny picture is not blown up until it is a blur.
    const k = Math.min(aw / box.w, ah / box.h, 3);
    useMix.setState({ view: { k, x: i.left + (aw - box.w * k) / 2 - box.x * k, y: i.top + (ah - box.h * k) / 2 - box.y * k }, fitted: true });
  };

  const zoomAt = (cx: number, cy: number, factor: number): void => {
    const v = mix().view;
    const d = currentDoc();
    if (!d) return;
    const min = Math.min(0.05, (40 / Math.max(d.w, d.h)) * 1);
    const k = Math.max(min, Math.min(32, v.k * factor));
    const f = k / v.k;
    useMix.setState({ view: { k, x: cx - (cx - v.x) * f, y: cy - (cy - v.y) * f }, fitted: false });
  };

  stageApi.fit = fit;
  stageApi.zoomBy = (f) => {
    const i = root.current ? insets() : null;
    if (i) zoomAt((i.left + i.w - i.right) / 2, (i.top + i.h - i.bottom) / 2, f);
  };
  stageApi.actualSize = () => {
    const i = root.current ? insets() : null;
    if (i) zoomAt((i.left + i.w - i.right) / 2, (i.top + i.h - i.bottom) / 2, 1 / mix().view.k);
  };
  stageApi.invertCut = () => {
    const s = mix();
    const l = selectedLayer(s);
    const sess = ensureSession();
    if (!l || !sess || sess.kind !== 'mask' || s.busy) return;
    dropFound();
    invert(sess);
    editLayer({ mask: commitSession(sess) });
  };
  stageApi.applyPending = () => {
    const s = mix();
    const l = selectedLayer(s);
    if (s.busy) return;
    if (s.pending === 'cut') {
      const f = rt.found;
      const sess = ensureSession();
      useMix.setState({ pending: null });
      if (!f || !f.pending || !l || f.layerId !== l.id || !sess || sess.kind !== 'mask') return void (rt.found = null);
      applyShape(sess, f.shape, f.erase);
      rt.found = { ...f, pending: false, at: performance.now() };
      editLayer({ mask: commitSession(sess) }, { id: l.id });
    } else if (s.pending === 'fill') {
      useMix.setState({ pending: null });
      if (l && rt.session?.kind === 'fill') void runFill(l, rt.session);
    }
  };
  stageApi.discardPending = () => dropFound();
  stageApi.autoCut = () => {
    const s = mix();
    const l = selectedLayer(s);
    if (!l || s.busy || s.tool !== 'cut' || !ensureSession()) return;
    dropFound();
    void smartCut(l, 'auto', false, s.cutOp === 'remove');
  };
  stageApi.cutWith = (find) => {
    const s = mix();
    const l = selectedLayer(s);
    if (!l || s.busy || s.tool !== 'cut' || !ensureSession()) return;
    dropFound();
    void smartCut(l, 'auto', false, s.cutOp === 'remove', find);
  };
  stageApi.snapEdges = () => {
    const s = mix();
    const l = selectedLayer(s);
    const sess = ensureSession();
    const src = l && getCanvas(l.src);
    if (!l || !l.mask || !src || !sess || sess.kind !== 'mask' || s.busy) return;
    dropFound();
    // At the size the cut-out model works at: fine enough for an edge, quick enough to do at once.
    const k = Math.min(1, MODEL_SIDE / Math.max(src.width, src.height));
    const w = Math.max(1, Math.round(src.width * k));
    const h = Math.max(1, Math.round(src.height * k));
    const c = makeCanvas(w, h);
    const g = c.getContext('2d', { willReadFrequently: true })!;
    g.imageSmoothingQuality = 'high';
    g.drawImage(sess.work, 0, 0, w, h);
    const alpha = g.getImageData(0, 0, w, h).data;
    const conf = new Float32Array(w * h);
    for (let p = 0, i = 3; p < conf.length; p++, i += 4) conf[p] = alpha[i] / 255;
    g.clearRect(0, 0, w, h);
    g.drawImage(src, 0, 0, w, h);
    const shape = alphaCanvas(refineMask(conf, g.getImageData(0, 0, w, h).data, w, h), w, h);
    sess.g.clearRect(0, 0, sess.work.width, sess.work.height);
    sess.primed = true;
    applyShape(sess, shape, false);
    rt.found = { kind: 'cut', layerId: l.id, shape, erase: false, pending: false, at: performance.now() };
    editLayer({ mask: commitSession(sess) }, { id: l.id });
  };

  /** Drop whatever is waiting for Apply. */
  const dropFound = (): void => {
    if (rt.found?.pending) rt.found = null;
    if (mix().pending === 'fill' && rt.session?.kind === 'fill') clearMarks(rt.session);
    if (mix().pending) useMix.setState({ pending: null });
    requestDraw();
  };

  // Keep the picture fitted while nothing has moved it by hand: on open, when panels change size, when the crop changes.
  const fitKey = doc ? `${doc.id}|${doc.w}x${doc.h}|${tool === 'canvas' ? 'all' : JSON.stringify(doc.crop)}|${tool}|${mode}|${doc.layers.length === 0}|${sideOpen}` : '';
  useLayoutEffect(() => {
    if (!fitKey) return;
    const id = requestAnimationFrame(() => mix().fitted && fit());
    return () => cancelAnimationFrame(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitKey]);

  useEffect(() => {
    const host = root.current;
    if (!host) return;
    const ro = new ResizeObserver(() => {
      if (mix().fitted) fit();
      requestDraw();
    });
    ro.observe(host);
    const bottom = document.querySelector('.pmm-bottom');
    if (bottom) ro.observe(bottom);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Redraw on anything that changes the picture.
  useEffect(() => useMix.subscribe(requestDraw), []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    requestDraw();
    return () => {
      cancelAnimationFrame(rt.raf);
      rt.raf = 0;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // --- Pointers ----------------------------------------------------------------------------

  const local = (e: { clientX: number; clientY: number }): Pt => {
    const r = root.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const toDoc = (p: Pt, v: View = mix().view): Pt => ({ x: (p.x - v.x) / v.k, y: (p.y - v.y) / v.k });

  /** Abandon whatever one finger had started (a second finger came down, or Esc). */
  const abandon = (): void => {
    const g = rt.gesture;
    rt.gesture = null;
    if (!g) return;
    if (g.kind === 'paint') {
      const l = selectedLayer();
      if (rt.session && l) syncSession(rt.session, l, true);
      setOverlay((o) => ({ ...o, trail: [] }));
    } else if (g.kind === 'move' || g.kind === 'scale' || g.kind === 'rotate' || g.kind === 'crop') {
      cancelLive();
      setOverlay((o) => ({ ...o, snapX: false, snapY: false }));
    } else if (g.kind === 'lcrop') useMix.setState({ layerCrop: g.before });
    requestDraw();
  };

  const startPinch = (): void => {
    abandon();
    const [a, b] = [...rt.pointers.values()];
    rt.gesture = { kind: 'pinch', d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, view0: mix().view };
  };

  const hitCrop = (p: Pt, d: Doc, v: View, touch: boolean): CropHandle | null => {
    const c = cropRect(d);
    const reach = touch ? 26 : 14;
    let best: CropHandle | null = null;
    let bestDist = reach;
    for (const h of CROP_HANDLES) {
      const hx = (c.x + c.w * h.fx) * v.k + v.x;
      const hy = (c.y + c.h * h.fy) * v.k + v.y;
      const dist = Math.hypot(p.x - hx, p.y - hy);
      if (dist < bestDist) {
        best = h.id;
        bestDist = dist;
      }
    }
    if (best) return best;
    const q = toDoc(p, v);
    return q.x >= c.x && q.y >= c.y && q.x <= c.x + c.w && q.y <= c.y + c.h ? 'move' : null;
  };

  /** The same, for the box Crop has on a layer: the layer may be turned, so the handles are found where they are drawn. */
  const hitLayerCrop = (p: Pt, l: Layer, r: Rect, v: View, touch: boolean): CropHandle | null => {
    const m = layerMatrix(l);
    let best: CropHandle | null = null;
    let bestDist = touch ? 26 : 14;
    for (const h of CROP_HANDLES) {
      const at = applyMat(m, r.x + r.w * h.fx, r.y + r.h * h.fy);
      const dist = Math.hypot(p.x - (at.x * v.k + v.x), p.y - (at.y * v.k + v.y));
      if (dist < bestDist) {
        best = h.id;
        bestDist = dist;
      }
    }
    if (best) return best;
    const q = toDoc(p, v);
    const own = toLayer(l, q.x, q.y);
    return own.x >= r.x && own.y >= r.y && own.x <= r.x + r.w && own.y <= r.y + r.h ? 'move' : null;
  };

  /** Where a crop or canvas box handle sits from the middle of its box, on screen (`m` turns the box with its layer). */
  const cropHandleCursor = (handle: CropHandle, r: Rect, m: Mat | null): string => {
    if (handle === 'move') return 'move';
    const c = CROP_HANDLES.find((h) => h.id === handle)!;
    const at = (x: number, y: number): Pt => (m ? applyMat(m, x, y) : { x, y });
    return resizeCursorAt(at(r.x + r.w * c.fx, r.y + r.h * c.fy), at(r.x + r.w / 2, r.y + r.h / 2));
  };

  /** The pointer for a mouse resting at `p`: what a drag from there would do. Empty leaves it to the stylesheet. */
  const hoverCursor = (p: Pt): string => {
    const s = mix();
    const d = currentDoc();
    if (!d || s.busy || rt.space || (s.tool && s.toolPan)) return '';
    const l = selectedLayer(s);
    if (s.tool === 'canvas') {
      const handle = hitCrop(p, d, s.view, false);
      return handle ? cropHandleCursor(handle, cropRect(d), null) : '';
    }
    if (s.tool === 'warp') {
      if (!l || l.hidden) return '';
      const base = warpBase(l);
      return warpHandles(l, base, warpGridOf(l, base), s.view).some((h) => Math.hypot(p.x - h.x, p.y - h.y) < 14) ? 'move' : '';
    }
    if (s.tool === 'crop') {
      if (!l || l.hidden) return '';
      const r = layerBox(l, s.layerCrop);
      const handle = hitLayerCrop(p, l, r, s.view, false);
      return handle ? cropHandleCursor(handle, r, layerMatrix(l)) : '';
    }
    if (paintMode(s) || s.moveMode !== 'move') return '';
    const movable = l && !l.hidden && !isBackground(l) ? l : null;
    const q = toDoc(p, s.view);
    if (movable) {
      const h = handlesOf(movable, s.view);
      if (Math.hypot(p.x - h.rotate.x, p.y - h.rotate.y) < 12) return ROTATE_CURSOR;
      const corner = h.corners.find((c) => Math.hypot(p.x - c.x, p.y - c.y) < 12);
      if (corner) return resizeCursorAt(corner, h.centre);
      const hit = hitLayer(d, q.x, q.y);
      if (s.moveAnywhere || hit === movable.id || (hit === null && insideLayer(movable, q.x, q.y))) return 'move';
    }
    return '';
  };

  const onPointerDown = (e: React.PointerEvent): void => {
    const s = mix();
    const d = currentDoc();
    if (!d) return;
    const p = local(e);
    root.current!.setPointerCapture(e.pointerId);
    rt.pointers.set(e.pointerId, p);
    const touch = e.pointerType !== 'mouse';
    if (rt.pointers.size === 2) {
      clearTimeout(rt.hold);
      return startPinch();
    }
    if (rt.pointers.size > 2) return;
    const pan = (menu = false): void => void (rt.gesture = { kind: 'pan', sx: p.x, sy: p.y, view0: s.view, moved: false, menu });
    // The right button drags the view; let go without dragging and it opens the menu.
    if (e.button === 2) return pan(!s.busy);
    if (e.button === 1 || rt.space || s.busy) return pan();
    // The Pan button, in a tool: one finger looks around, and the tool waits.
    if (s.tool && s.toolPan) return pan();
    const q = toDoc(p, s.view);
    const l = selectedLayer(s);

    if (s.tool === 'canvas') {
      const handle = hitCrop(p, d, s.view, touch);
      if (!handle) return pan();
      rt.gesture = { kind: 'crop', handle, rect0: cropRect(d), p0: q };
      return;
    }
    if (s.tool === 'warp') {
      if (!l || l.hidden) return pan();
      const base = warpBase(l);
      const grid0 = warpGridOf(l, base);
      const reach = touch ? 26 : 14;
      let index = -1;
      let best = reach;
      warpHandles(l, base, grid0, s.view).forEach((h, i) => {
        const dist = Math.hypot(p.x - h.x, p.y - h.y);
        // The middle points win ties: on a small layer they sit close to the corners.
        if (dist - (isWarpCorner(i) ? 0 : 2) < best) {
          best = dist - (isWarpCorner(i) ? 0 : 2);
          index = i;
        }
      });
      if (index < 0) return pan();
      const own = toLayer(l, q.x, q.y);
      rt.gesture = { kind: 'warp', index, grid0, p0: { x: own.x - base.ox, y: own.y - base.oy }, base };
      return;
    }
    if (s.tool === 'crop') {
      if (!l || l.hidden) return pan();
      const rect0 = layerBox(l, s.layerCrop);
      const handle = hitLayerCrop(p, l, rect0, s.view, touch);
      if (!handle) return pan();
      rt.gesture = { kind: 'lcrop', handle, layer: l, rect0, before: s.layerCrop, p0: toLayer(l, q.x, q.y) };
      return;
    }

    const pm = paintMode(s);
    if (pm && l && !l.hidden) {
      const sess = ensureSession();
      if (!sess) return;
      const lp = toLayer(l, q.x, q.y);
      const erase = pm === 'fill' || pm === 'fillsmart' ? s.pending === 'fill' && s.fillOp === 'remove' : pm === 'fx' ? s.fxOp === 'remove' : s.cutOp === 'remove';
      rt.gesture = { kind: 'paint', mode: pm, erase, last: lp, pts: [{ x: lp.x / l.w, y: lp.y / l.h }], screen: [p], sx: p.x, sy: p.y, moved: false };
      if (finds(pm)) {
        // A new go replaces what was waiting.
        if (rt.found) rt.found = null;
        // (Fill's marks wait as they are: Smart adds to them.)
        if (s.pending && pm !== 'fillsmart') useMix.setState({ pending: null });
        setOverlay((o) => ({ ...o, trail: [p] }));
      } else {
        if (rt.found && !rt.found.pending) rt.found = null;
        strokeStart(sess, lp, s.brush / (s.view.k * l.scale), erase, pm === 'fill' ? 0 : s.soft / 100);
      }
      requestDraw();
      setOverlay((o) => ({ ...o, cursor: p }));
      return;
    }

    // A finger that rests on the picture opens the menu a right-click opens with a mouse.
    if (touch) {
      const at = { x: e.clientX, y: e.clientY };
      clearTimeout(rt.hold);
      rt.hold = setTimeout(() => {
        const g = rt.gesture;
        const cur = [...rt.pointers.values()][0];
        // Still the same finger, still (about) where it came down, and not busy with a handle.
        if (!g || !(g.kind === 'pan' || g.kind === 'tap' || g.kind === 'move') || rt.pointers.size !== 1 || !cur || Math.hypot(cur.x - p.x, cur.y - p.y) > SLOP_TOUCH || mix().busy) return;
        if (g.kind === 'move' && g.started) cancelLive();
        rt.gesture = null;
        rt.pointers.clear();
        const now = currentDoc();
        const hit = now ? hitLayer(now, q.x, q.y) : null;
        if (hit && !boxTool(mix().tool) && !paintMode(mix())) select(hit);
        openStageMenu(at.x, at.y, hit, true);
      }, 520);
    }

    // Pan only looks around. Select picks layers and never moves them.
    if (s.moveMode === 'pan') return pan();
    if (s.moveMode === 'pick') {
      rt.gesture = { kind: 'tap', sx: p.x, sy: p.y, hit: hitLayer(d, q.x, q.y) };
      return;
    }

    // Moving things about. A background stays where it is: a drag on it looks around.
    const movable = l && !l.hidden && !isBackground(l) ? l : null;
    if (movable) {
      const h = handlesOf(movable, s.view);
      const reach = touch ? 24 : 12;
      if (Math.hypot(p.x - h.rotate.x, p.y - h.rotate.y) < reach) {
        rt.gesture = { kind: 'rotate', layer0: movable, c: { x: movable.x, y: movable.y }, a0: Math.atan2(q.y - movable.y, q.x - movable.x) };
        return;
      }
      if (h.corners.some((c) => Math.hypot(p.x - c.x, p.y - c.y) < reach)) {
        rt.gesture = { kind: 'scale', layer0: movable, c: { x: movable.x, y: movable.y }, d0: Math.hypot(q.x - movable.x, q.y - movable.y) || 1 };
        return;
      }
    }
    const hit = hitLayer(d, q.x, q.y);
    // Move from anywhere: the picked layer goes with any drag, wherever it starts.
    if (movable && (s.moveAnywhere || hit === movable.id || (hit === null && insideLayer(movable, q.x, q.y)))) {
      rt.gesture = { kind: 'move', layer0: movable, p0: q, sx: p.x, sy: p.y, started: false };
      return;
    }
    rt.gesture = { kind: 'tap', sx: p.x, sy: p.y, hit };
  };

  const onPointerMove = (e: React.PointerEvent): void => {
    const p = local(e);
    const touch = e.pointerType !== 'mouse';
    if (rt.pointers.has(e.pointerId)) rt.pointers.set(e.pointerId, p);
    const s = mix();
    const g = rt.gesture;
    if (!touch && paintMode(s) && paintMode(s) !== 'lasso') setOverlay((o) => ({ ...o, cursor: p }));
    // A resting mouse: the pointer shows what a drag would do. While dragging it keeps the one it started with.
    if (!g && !touch && root.current) root.current.style.cursor = hoverCursor(p);
    if (!g) return;
    const d = currentDoc();
    if (!d) return;
    const slop = touch ? SLOP_TOUCH : SLOP_MOUSE;

    if (g.kind === 'pinch') {
      if (rt.pointers.size < 2) return;
      const [a, b] = [...rt.pointers.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      const k = Math.max(0.02, Math.min(32, (g.view0.k * dist) / g.d0));
      const f = k / g.view0.k;
      useMix.setState({ view: { k, x: mx - (g.mx - g.view0.x) * f, y: my - (g.my - g.view0.y) * f }, fitted: false });
      return;
    }
    if (g.kind === 'pan') {
      if (!g.moved && Math.hypot(p.x - g.sx, p.y - g.sy) < (g.menu ? slop : 1)) return;
      g.moved = true;
      useMix.setState({ view: { ...g.view0, x: g.view0.x + p.x - g.sx, y: g.view0.y + p.y - g.sy }, fitted: false });
      return;
    }
    if (g.kind === 'tap') {
      if (Math.hypot(p.x - g.sx, p.y - g.sy) < slop) return;
      // Only what is already picked moves. A drag anywhere else looks around; a tap picks.
      rt.gesture = { kind: 'pan', sx: g.sx, sy: g.sy, view0: s.view, moved: true, menu: false };
      return;
    }
    const q = toDoc(p, s.view);
    if (g.kind === 'move') {
      if (!g.started && Math.hypot(p.x - g.sx, p.y - g.sy) < slop) return;
      g.started = true;
      let x = g.layer0.x + q.x - g.p0.x;
      let y = g.layer0.y + q.y - g.p0.y;
      // Settle on the middle of the picture when close to it.
      const box = cropRect(d);
      const near = 7 / s.view.k;
      const snapX = Math.abs(x - (box.x + box.w / 2)) < near;
      const snapY = Math.abs(y - (box.y + box.h / 2)) < near;
      if (snapX) x = box.x + box.w / 2;
      if (snapY) y = box.y + box.h / 2;
      setOverlay((o) => (o.snapX === snapX && o.snapY === snapY ? o : { ...o, snapX, snapY }));
      preview(patchLayer(mix().hist!.held ?? d, g.layer0.id, { x, y }));
      return;
    }
    if (g.kind === 'scale') {
      const f = Math.hypot(q.x - g.c.x, q.y - g.c.y) / g.d0;
      const min = 12 / Math.max(g.layer0.w, g.layer0.h);
      preview(patchLayer(mix().hist!.held ?? d, g.layer0.id, { scale: Math.max(min, Math.min(40, g.layer0.scale * f)) }));
      return;
    }
    if (g.kind === 'rotate') {
      let rot = g.layer0.rot + Math.atan2(q.y - g.c.y, q.x - g.c.x) - g.a0;
      const quarter = Math.round(rot / (Math.PI / 2)) * (Math.PI / 2);
      if (Math.abs(rot - quarter) < 0.045) rot = quarter;
      preview(patchLayer(mix().hist!.held ?? d, g.layer0.id, { rot }));
      return;
    }
    if (g.kind === 'crop') {
      applyCrop(dragCrop(d, g.rect0, g.handle, q.x - g.p0.x, q.y - g.p0.y, g.handle === 'move' ? null : s.cropAspect), true);
      return;
    }
    if (g.kind === 'warp') {
      const l = selectedLayer(s);
      if (!l) return;
      const own = toLayer(l, q.x, q.y);
      const from = g.grid0[g.index];
      const to = { x: from.x + own.x - g.base.ox - g.p0.x, y: from.y + own.y - g.base.oy - g.p0.y };
      useMix.setState({ warpGrid: moveWarpPoint(g.grid0, g.index, to) });
      requestDraw();
      return;
    }
    if (g.kind === 'lcrop') {
      const own = toLayer(g.layer, q.x, q.y);
      const aspect = g.handle === 'move' || !s.cropAspect ? null : sideways(g.layer) ? 1 / s.cropAspect : s.cropAspect;
      useMix.setState({ layerCrop: dragCrop(g.layer, g.rect0, g.handle, own.x - g.p0.x, own.y - g.p0.y, aspect) });
      return;
    }
    if (g.kind === 'paint') {
      const l = selectedLayer(s);
      const sess = rt.session;
      if (!l || !sess) return;
      if (!g.moved && Math.hypot(p.x - g.sx, p.y - g.sy) >= slop) g.moved = true;
      const events = e.nativeEvent.getCoalescedEvents?.() ?? [];
      const steps = events.length ? events.map((ev) => local(ev)) : [p];
      for (const sp of steps) {
        const dq = toDoc(sp, s.view);
        const lp = toLayer(l, dq.x, dq.y);
        if (finds(g.mode)) {
          if (g.moved) {
            g.pts.push({ x: lp.x / l.w, y: lp.y / l.h });
            g.screen.push(sp);
          }
        } else strokeMove(sess, g.last, lp, s.brush / (s.view.k * l.scale), g.erase);
        g.last = lp;
      }
      if (finds(g.mode)) {
        if (g.moved) setOverlay((o) => ({ ...o, trail: g.screen.slice() }));
      } else requestDraw();
      setOverlay((o) => ({ ...o, cursor: p }));
    }
  };

  /**
   * Find the thing that was pointed at, brushed over or circled. It is then added to (or taken
   * from) the cut-out, or with Review first, shown and left waiting for Apply.
   */
  const smartCut = async (l: Layer, drawn: Pt[] | 'auto', lasso: boolean, erase: boolean, finder: typeof autoProvider.find = null): Promise<void> => {
    const src = getCanvas(l.src);
    if (!src) return;
    const auto = drawn === 'auto';
    // Auto asks whichever tool is chosen in Settings; a caller can bring its own instead (cutting out by words).
    const find = auto ? (finder ?? autoProvider.find) : null;
    const waiting = mix().ai !== 'ready';
    useMix.setState({ busy: { text: auto ? 'Finding the subject…' : waiting ? 'Getting Smart cut-out ready…' : 'Finding the edges…' } });
    try {
      const inside = auto ? [] : drawn.filter((q) => q.x >= 0 && q.y >= 0 && q.x <= 1 && q.y <= 1);
      if (!auto && inside.length === 0) return;
      const loop = !auto && lasso && drawn.length >= 3 ? drawn : null;
      // At most a few dozen points are needed.
      const hint = loop ? lassoHint(loop) : inside;
      const stepBy = Math.max(1, Math.ceil(hint.length / 48));
      const picked = hint.filter((_, i) => i % stepBy === 0);
      const image = modelImage(src);
      let result: { mask: Uint8Array; w: number; h: number };
      try {
        result = find ? await find(image()) : await cutOut(l.src, image, auto ? 'auto' : picked);
      } catch (err) {
        if (auto && err instanceof Error && (/no-subject/.test(err.message) || (err as { code?: string }).code === 'no-subject')) {
          notify('No clear subject found. Click it with Smart brush instead.');
          return;
        }
        // A downloaded tool that failed says why; the built-in cut-out is not to blame.
        if ((err as { code?: string }).code) {
          notify((err as Error).message);
          return;
        }
        throw err;
      }
      if (!find) useMix.setState({ ai: 'ready' });
      const now = selectedLayer();
      const sess = rt.session;
      const s = mix();
      if (!now || now.id !== l.id || !sess || sess.kind !== 'mask' || s.tool !== 'cut') return;
      const shape = alphaCanvas(result.mask, result.w, result.h);
      if (loop) {
        // Nothing outside the loop counts.
        const g = shape.getContext('2d')!;
        g.globalCompositeOperation = 'destination-in';
        g.beginPath();
        loop.forEach((q, i) => (i ? g.lineTo(q.x * result.w, q.y * result.h) : g.moveTo(q.x * result.w, q.y * result.h)));
        g.closePath();
        g.fill();
        g.globalCompositeOperation = 'source-over';
      }
      if (coverage(shape) < 0.0004) {
        notify(loop ? 'Nothing found inside that. Try a loop closer around it, or Smart brush.' : 'Nothing found there. Try another spot, or use Brush.');
        return;
      }
      const found: Found = { kind: 'cut', layerId: l.id, shape, erase, pending: s.review, at: performance.now() };
      rt.found = found;
      if (s.review) useMix.setState({ pending: 'cut' });
      else {
        applyShape(sess, shape, erase);
        editLayer({ mask: commitSession(sess) }, { id: l.id });
      }
    } catch {
      useMix.setState({ ai: 'failed', cutMode: 'brush' });
      notify('Smart cut-out could not run here. The brush still works.');
    } finally {
      useMix.setState({ busy: null });
      requestDraw();
    }
  };

  /** Fill what was brushed with texture from around it. The marks stay in view until it is done. */
  /** The photo at the size the cut-out model works at. */
  const modelImage = (src: HTMLCanvasElement) => (): ImageData => {
    const k = Math.min(1, MODEL_SIDE / Math.max(src.width, src.height));
    const c = makeCanvas(src.width * k, src.height * k);
    const g = c.getContext('2d', { willReadFrequently: true })!;
    g.imageSmoothingQuality = 'high';
    g.drawImage(src, 0, 0, c.width, c.height);
    return g.getImageData(0, 0, c.width, c.height);
  };

  /**
   * Fill, Smart: find the thing that was tapped or brushed over and mark all of it, a little
   * past its edge so no rim is left behind. Then it is filled (or waits, when marks wait).
   */
  const smartMark = async (l: Layer, drawn: Pt[], erase: boolean): Promise<void> => {
    const src = getCanvas(l.src);
    if (!src) return;
    const inside = drawn.filter((q) => q.x >= 0 && q.y >= 0 && q.x <= 1 && q.y <= 1);
    if (inside.length === 0) return;
    useMix.setState({ busy: { text: mix().ai !== 'ready' ? 'Getting Smart ready…' : 'Finding the thing…' } });
    let fill = false;
    try {
      const stepBy = Math.max(1, Math.ceil(inside.length / 48));
      const result = await cutOut(
        l.src,
        modelImage(src),
        inside.filter((_, i) => i % stepBy === 0),
      );
      useMix.setState({ ai: 'ready' });
      const sess = rt.session;
      const s = mix();
      if (selectedLayer()?.id !== l.id || !sess || sess.kind !== 'fill' || s.tool !== 'fill') return;
      const found = alphaCanvas(result.mask, result.w, result.h);
      const share = coverage(found);
      if (share < 0.0004) return notify('Nothing found there. Try another spot, or use Brush.');
      if (share > 0.6 && !erase) return notify('That is most of the photo. Try another spot, or use Brush.');
      // Grown by drawing it a few times around itself.
      const shape = makeCanvas(found.width, found.height);
      const g = shape.getContext('2d')!;
      const r = Math.max(2, Math.round(Math.max(found.width, found.height) * 0.012));
      for (let a = 0; a < 12; a++) g.drawImage(found, Math.cos((a / 12) * Math.PI * 2) * r, Math.sin((a / 12) * Math.PI * 2) * r);
      g.drawImage(found, 0, 0);
      applyShape(sess, erase ? found : shape, erase);
      requestDraw();
      // Marks wait when asked to (Review first, a generative fill) or when some already do.
      if (s.review || (s.gen && s.genFill) || s.pending === 'fill') useMix.setState({ pending: 'fill' });
      else fill = true;
    } catch (err) {
      notify((err as { code?: string }).code ? (err as Error).message : 'Smart did not work that time. Try Brush.');
    } finally {
      if (!fill) useMix.setState({ busy: null });
    }
    if (fill && rt.session) void runFill(l, rt.session);
  };

  const runFill = async (l: Layer, sess: Session): Promise<void> => {
    const src = getCanvas(l.src);
    if (!src) return clearMarks(sess);
    const marks = readMarks(sess);
    if (!marks.some((v) => v > 127)) return clearMarks(sess);
    useMix.setState({ busy: { text: 'Filling…', progress: 0 } });
    try {
      const dst = uid('i');
      let region: { data: ImageData; x: number; y: number } | null;
      if (fillProvider.fill) {
        const c = copyCanvas(src);
        region = await fillProvider.fill(c.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, c.width, c.height), Uint8Array.from(marks));
      } else region = await fill(l.src, dst, marks, (progress) => useMix.setState({ busy: { text: 'Filling…', progress } }));
      if (!region) return;
      const next = copyCanvas(src);
      next.getContext('2d')!.putImageData(region.data, region.x, region.y);
      createAsset('image', next, assetInfo(l.src)?.opaque ?? false, dst);
      // A line around where it worked, for a moment.
      rt.found = { kind: 'fill', layerId: l.id, shape: copyCanvas(sess.work), erase: false, pending: false, at: performance.now() };
      editLayer({ src: dst }, { id: l.id });
    } catch (err) {
      notify((err as { code?: string }).code ? (err as Error).message : 'Fill did not work that time. Try a smaller area.');
    } finally {
      clearMarks(sess);
      useMix.setState({ busy: null });
      requestDraw();
    }
  };

  const onPointerUp = (e: React.PointerEvent): void => {
    clearTimeout(rt.hold);
    const p = local(e);
    const had = rt.pointers.delete(e.pointerId);
    if (root.current?.hasPointerCapture(e.pointerId)) root.current.releasePointerCapture(e.pointerId);
    const g = rt.gesture;
    if (!had || !g) return;
    if (g.kind === 'pinch') {
      // One finger left: it carries on as a pan, so lifting one finger does not jump.
      const rest = [...rt.pointers.values()][0];
      rt.gesture = rest ? { kind: 'pan', sx: rest.x, sy: rest.y, view0: mix().view, moved: true, menu: false } : null;
      return;
    }
    rt.gesture = null;
    const s = mix();
    const cancelled = e.type === 'pointercancel';
    if (g.kind === 'pan') {
      if (g.menu && !g.moved && !cancelled) {
        const d = currentDoc();
        const q = toDoc(p, s.view);
        const hit = d ? hitLayer(d, q.x, q.y) : null;
        // The menu is about what was clicked.
        if (hit && !paintMode(s) && !boxTool(s.tool)) select(hit);
        openStageMenu(e.clientX, e.clientY, hit);
      }
      return;
    }
    if (g.kind === 'tap' || (g.kind === 'move' && !g.started)) {
      if (cancelled) return;
      let hit = g.kind === 'tap' ? g.hit : g.layer0.id;
      const now = performance.now();
      const twice = rt.lastTap && now - rt.lastTap.t < 320 && Math.hypot(p.x - rt.lastTap.x, p.y - rt.lastTap.y) < 28;
      rt.lastTap = { t: now, x: p.x, y: p.y };
      const picking = s.moveMode === 'pick' && !paintMode(s) && !boxTool(s.tool);
      if (picking) {
        // Select: click again in the same place for the layer underneath.
        const d = currentDoc();
        const q = toDoc(p, s.view);
        const under = d ? hitLayers(d, q.x, q.y) : [];
        const at = s.sel ? under.indexOf(s.sel) : -1;
        hit = under.length ? under[(at + 1) % under.length] : null;
        return select(hit);
      }
      // A double tap puts a moved or zoomed picture back in view (taps mean something else while cutting out).
      if (twice && (!hit || !s.fitted) && !finds(paintMode(s))) return fit();
      if (!paintMode(s) && !boxTool(s.tool)) select(hit);
      return;
    }
    if (g.kind === 'move' || g.kind === 'scale' || g.kind === 'rotate' || g.kind === 'crop') {
      setOverlay((o) => ({ ...o, snapX: false, snapY: false }));
      if (cancelled) cancelLive();
      else release();
      return;
    }
    if (g.kind === 'paint') {
      const l = selectedLayer(s);
      const sess = rt.session;
      setOverlay((o) => ({ ...o, trail: [], cursor: e.pointerType === 'mouse' ? o.cursor : null }));
      if (!l || !sess) return;
      if (cancelled) {
        syncSession(sess, l, true);
        return requestDraw();
      }
      if (finds(g.mode)) {
        // A loop too small to be one is a tap.
        const xs = g.screen.map((q) => q.x);
        const ys = g.screen.map((q) => q.y);
        const loop = g.mode === 'lasso' && g.moved && Math.max(...xs) - Math.min(...xs) > 14 && Math.max(...ys) - Math.min(...ys) > 14;
        if (g.mode === 'fillsmart') void smartMark(l, g.moved ? g.pts : g.pts.slice(0, 1), g.erase);
        else void smartCut(l, g.moved ? g.pts : g.pts.slice(0, 1), loop, g.erase);
      } else if (g.mode === 'brush') editLayer({ mask: commitSession(sess) }, { id: l.id });
      else if (g.mode === 'fx') editLayer({ fxMask: commitSession(sess) }, { id: l.id });
      else {
        strokeEnd(sess);
        // Review first: the marks wait, and more can be added, until Fill is pressed.
        // A generative fill takes a while and may want words first: its marks always wait for the button.
        if (s.review || (s.gen && s.genFill)) useMix.setState({ pending: 'fill' });
        else void runFill(l, sess);
      }
      requestDraw();
    }
  };

  // The wheel zooms, towards the pointer.
  useEffect(() => {
    const host = root.current;
    if (!host) return;
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault();
      const p = local(e);
      const unit = e.deltaMode === 1 ? 32 : 1;
      zoomAt(p.x, p.y, Math.exp(-e.deltaY * unit * (e.ctrlKey ? 0.012 : 0.0018)));
    };
    host.addEventListener('wheel', onWheel, { passive: false });
    const key = (down: boolean) => (e: KeyboardEvent) => {
      if (e.code !== 'Space' || (e.target as HTMLElement | null)?.closest?.('input, textarea, button, [role="slider"]')) return;
      rt.space = down;
      host.dataset.pan = down ? 'true' : 'false';
      if (down) e.preventDefault();
    };
    const down = key(true);
    const up = key(false);
    const esc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && rt.gesture) abandon();
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('keydown', esc);
    return () => {
      host.removeEventListener('wheel', onWheel);
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('keydown', esc);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Leaving a brush tool with marks that were never used (Fill interrupted) leaves nothing behind.
  useEffect(() => {
    if (!mode && rt.session) {
      if (rt.session.kind === 'fill') clearMarks(rt.session);
      rt.session = null;
    }
    if (rt.session?.kind === 'fill' && !mix().pending && !mix().busy && rt.session.dirty) clearMarks(rt.session);
    rt.found = null;
    setOverlay((o) => (o.cursor || o.trail.length ? { ...o, cursor: null, trail: [] } : o));
    setFrame((f) => f + 1);
  }, [mode, sel]); // eslint-disable-line react-hooks/exhaustive-deps

  // A pointer chosen for what was under the mouse is out of date once the tool or the picked layer changes.
  useEffect(() => {
    if (root.current && !rt.gesture) root.current.style.cursor = '';
  }, [tool, mode, moveMode, toolPan, sel, busy]); // eslint-disable-line react-hooks/exhaustive-deps

  // Something else (a tool change, Undo, Esc) called off what was waiting for Apply.
  useEffect(() => {
    if (pendingKind) return;
    if (rt.found?.pending) rt.found = null;
    if (rt.session?.kind === 'fill' && rt.session.dirty && !mix().busy && rt.gesture?.kind !== 'paint') clearMarks(rt.session);
    requestDraw();
  }, [pendingKind]); // eslint-disable-line react-hooks/exhaustive-deps

  // --- What is drawn over the picture -----------------------------------------------------------

  const showBox = layer && !layer.hidden && !isBackground(layer) && !mode && !boxTool(tool);
  const h = showBox ? handlesOf(layer, view) : null;
  const handles = moveMode === 'move';
  const lasso = mode === 'lasso';
  const trailPoints = overlay.trail.map((p) => `${p.x},${p.y}`).join(' ');
  const crop = doc && tool === 'canvas' ? cropRect(doc) : null;
  const cx = crop ? { x: crop.x * view.k + view.x, y: crop.y * view.k + view.y, w: crop.w * view.k, h: crop.h * view.k } : null;
  const full = doc && tool === 'canvas' ? { x: view.x, y: view.y, w: doc.w * view.k, h: doc.h * view.k } : null;
  const box = doc ? cropRect(doc) : null;
  // Crop: the box on the picked layer, drawn where the layer is (it may be turned or flipped).
  const lc = (() => {
    if (tool !== 'crop' || !layer || layer.hidden) return null;
    const m = layerMatrix(layer);
    const r = layerBox(layer, layerCrop);
    const at = (x: number, y: number): Pt => {
      const p = applyMat(m, x, y);
      return { x: p.x * view.k + view.x, y: p.y * view.k + view.y };
    };
    const quad = (q: Rect): Pt[] => [at(q.x, q.y), at(q.x + q.w, q.y), at(q.x + q.w, q.y + q.h), at(q.x, q.y + q.h)];
    const path = (pts: Pt[]): string => `M${pts.map((p) => `${p.x},${p.y}`).join('L')}z`;
    const inner = quad(r);
    // Everything but the box is dimmed (the rest of the layer and the picture round it); a dashed
    // line shows where the whole layer is.
    return {
      dim: 'M-20000,-20000h40000v40000h-40000z' + path(inner),
      whole: path(quad({ x: 0, y: 0, w: layer.w, h: layer.h })),
      points: inner.map((p) => `${p.x},${p.y}`).join(' '),
      thirds: [1, 2].flatMap((i) => [
        [at(r.x + (r.w * i) / 3, r.y), at(r.x + (r.w * i) / 3, r.y + r.h)],
        [at(r.x, r.y + (r.h * i) / 3), at(r.x + r.w, r.y + (r.h * i) / 3)],
      ]),
      handles: CROP_HANDLES.map((c) => ({ id: c.id, ...at(r.x + r.w * c.fx, r.y + r.h * c.fy) })),
    };
  })();

  // Warp: the grid as it bends the layer, and its nine points.
  const wp = (() => {
    if (tool !== 'warp' || !layer || layer.hidden) return null;
    const base = warpBase(layer);
    const grid = warpGrid ?? base.grid;
    const m = warpMatrix([view.k, 0, 0, view.k, view.x, view.y], layer, base);
    const lines = warpLines(grid, 4, 28).map((line, i) => ({
      edge: Math.floor(i / 2) === 0 || Math.floor(i / 2) === 4,
      points: line
        .map((p) => applyMat(m, p.x, p.y))
        .map((p) => `${p.x},${p.y}`)
        .join(' '),
    }));
    return { lines, handles: grid.map((p) => applyMat(m, p.x, p.y)) };
  })();

  return (
    <div
      ref={root}
      className="pmm-stage"
      data-paint={mode ?? undefined}
      data-move={tool && toolPan ? 'pan' : !mode && !boxTool(tool) ? moveMode : undefined}
      data-op={mode === 'fill' || mode === 'fillsmart' ? 'remove' : mode === 'fx' ? undefined : cutOp}
      data-busy={busy || undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onPointerLeave={() => setOverlay((o) => (o.cursor && !rt.gesture ? { ...o, cursor: null } : o))}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div ref={checker} className="pmm-checker" />
      <canvas ref={canvasRef} className="pmm-canvas" />
      <svg className="pmm-overlay" aria-hidden>
        {box && (overlay.snapX || overlay.snapY) && (
          <g className="pmm-snap">
            {overlay.snapX && <line x1={(box.x + box.w / 2) * view.k + view.x} x2={(box.x + box.w / 2) * view.k + view.x} y1={box.y * view.k + view.y} y2={(box.y + box.h) * view.k + view.y} />}
            {overlay.snapY && <line y1={(box.y + box.h / 2) * view.k + view.y} y2={(box.y + box.h / 2) * view.k + view.y} x1={box.x * view.k + view.x} x2={(box.x + box.w) * view.k + view.x} />}
          </g>
        )}
        {h && (
          <g className="pmm-select">
            <polygon className="pmm-halo" points={h.corners.map((c) => `${c.x},${c.y}`).join(' ')} />
            <polygon className="pmm-line" points={h.corners.map((c) => `${c.x},${c.y}`).join(' ')} />
            {handles && (
              <>
                <line className="pmm-halo" x1={(h.corners[0].x + h.corners[1].x) / 2} y1={(h.corners[0].y + h.corners[1].y) / 2} x2={h.rotate.x} y2={h.rotate.y} />
                <line className="pmm-line" x1={(h.corners[0].x + h.corners[1].x) / 2} y1={(h.corners[0].y + h.corners[1].y) / 2} x2={h.rotate.x} y2={h.rotate.y} />
                {h.corners.map((c, i) => (
                  <circle key={i} className="pmm-handle" cx={c.x} cy={c.y} r={6.5} />
                ))}
                {/* The knob that turns: dark, with a turning arrow, so it cannot be taken for a corner. */}
                <g transform={`translate(${h.rotate.x} ${h.rotate.y})`}>
                  <circle className="pmm-turn" r={9.5} />
                  <path className="pmm-turn-glyph" d="M-3.6 -1.2A3.9 3.9 0 1 1 -2.6 2.9M-3.9 -4.1V-1H-0.8" />
                </g>
              </>
            )}
          </g>
        )}
        {cx && full && (
          <g className="pmm-crop">
            <path className="pmm-crop-dim" fillRule="evenodd" d={`M${full.x},${full.y}h${full.w}v${full.h}h${-full.w}zM${cx.x},${cx.y}h${cx.w}v${cx.h}h${-cx.w}z`} />
            {[1, 2].map((i) => (
              <g key={i} className="pmm-crop-third">
                <line x1={cx.x + (cx.w * i) / 3} x2={cx.x + (cx.w * i) / 3} y1={cx.y} y2={cx.y + cx.h} />
                <line y1={cx.y + (cx.h * i) / 3} y2={cx.y + (cx.h * i) / 3} x1={cx.x} x2={cx.x + cx.w} />
              </g>
            ))}
            <rect className="pmm-halo" x={cx.x} y={cx.y} width={cx.w} height={cx.h} />
            <rect className="pmm-line" x={cx.x} y={cx.y} width={cx.w} height={cx.h} />
            {CROP_HANDLES.map((c) => (
              <circle key={c.id} className="pmm-handle" cx={cx.x + cx.w * c.fx} cy={cx.y + cx.h * c.fy} r={c.id.length === 2 ? 6.5 : 5} />
            ))}
          </g>
        )}
        {lc && (
          <g className="pmm-crop" data-on="layer">
            <path className="pmm-crop-dim" fillRule="evenodd" d={lc.dim} />
            <path className="pmm-crop-whole" d={lc.whole} />
            <g className="pmm-crop-third">
              {lc.thirds.map(([a, b], i) => (
                <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y} />
              ))}
            </g>
            <polygon className="pmm-halo" points={lc.points} />
            <polygon className="pmm-line" points={lc.points} />
            {lc.handles.map((c) => (
              <circle key={c.id} className="pmm-handle" cx={c.x} cy={c.y} r={c.id.length === 2 ? 6.5 : 5} />
            ))}
          </g>
        )}
        {wp && (
          <g className="pmm-warp">
            {wp.lines
              .filter((l) => !l.edge)
              .map((l, i) => (
                <polyline key={i} className="pmm-warp-line" points={l.points} />
              ))}
            {wp.lines
              .filter((l) => l.edge)
              .map((l, i) => (
                <g key={i}>
                  <polyline className="pmm-halo" points={l.points} />
                  <polyline className="pmm-line" points={l.points} />
                </g>
              ))}
            {wp.handles.map((h, i) => (
              <circle key={i} className="pmm-handle" cx={h.x} cy={h.y} r={isWarpCorner(i) ? 6.5 : 5} />
            ))}
          </g>
        )}
        {/* Smart brush: a highlighter over the thing. Smart lasso: a loop around it. */}
        {overlay.trail.length > 1 && !lasso && (
          <g className="pmm-trail">
            {/* A band with a rim and no line down its middle: the rim is the band drawn wider, with the band itself cut out of it. */}
            <mask id="pmm-band-rim" maskUnits="userSpaceOnUse" x="-10000" y="-10000" width="20000" height="20000">
              <polyline points={trailPoints} fill="none" stroke="#fff" strokeWidth={brush + 3.5} strokeLinecap="round" strokeLinejoin="round" />
              <polyline points={trailPoints} fill="none" stroke="#000" strokeWidth={brush} strokeLinecap="round" strokeLinejoin="round" />
            </mask>
            <polyline className="pmm-trail-band" points={trailPoints} strokeWidth={brush} />
            <rect className="pmm-trail-rim" x="-10000" y="-10000" width="20000" height="20000" mask="url(#pmm-band-rim)" />
          </g>
        )}
        {overlay.trail.length > 1 && lasso && (
          <g className="pmm-loop">
            <polygon className="pmm-loop-fill" points={trailPoints} />
            <polygon className="pmm-halo" points={trailPoints} />
            <polygon className="pmm-line" points={trailPoints} />
          </g>
        )}
        {overlay.cursor && (mode === 'smart' || mode === 'fillsmart') && overlay.trail.length <= 1 && (
          <g className="pmm-ring" data-smart>
            <circle className="pmm-trail-band-dot" cx={overlay.cursor.x} cy={overlay.cursor.y} r={brush / 2} />
            <circle className="pmm-trail-rim-ring" cx={overlay.cursor.x} cy={overlay.cursor.y} r={brush / 2 + 0.9} />
          </g>
        )}
        {overlay.cursor && mode && !finds(mode) && (
          <g className="pmm-ring">
            <circle className="pmm-halo" cx={overlay.cursor.x} cy={overlay.cursor.y} r={brush / 2} />
            <circle className="pmm-line" cx={overlay.cursor.x} cy={overlay.cursor.y} r={brush / 2} />
            {/* A soft brush: full strength inside the inner ring, fading out to the outer one. */}
            {soft > 0 && mode !== 'fill' && <circle className="pmm-ring-core" cx={overlay.cursor.x} cy={overlay.cursor.y} r={Math.max(1, (brush / 2) * (1 - 0.5 * (soft / 100)))} />}
          </g>
        )}
      </svg>
    </div>
  );
}
