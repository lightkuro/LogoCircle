/**
 * The canvas: draws the project and turns fingers and the mouse into moves, brush strokes,
 * cut-outs and crops. One finger (or the left button) works; two fingers always pan and zoom,
 * and undo whatever the first finger had begun.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { cropRect, dragCrop, insideLayer, layerCorners, toLayer, uid, type CropHandle, type Doc, type Layer, type Mat, type Rect } from '../core/model';
import { cutOut } from '../ai/client';
import { fill } from '../pixels/client';
import { assetInfo, copyCanvas, createAsset, getCanvas, getProxy, makeCanvas } from '../state/assets';
import { applyCrop, cancelLive, editLayer, notify, preview, release, select } from '../state/actions';
import { applyShape, clearMarks, commitSession, invert, openSession, stroke, syncSession, takeMarks, type PaintKind, type Session } from '../state/paint';
import { drawLayers, drawMatrix } from '../state/render';
import { currentDoc, mix, selectedLayer, useMix, type MixState, type View } from '../state/store';
import { drawableFor } from '../state/surfaces';
import { patchLayer } from '../core/model';

type Pt = { x: number; y: number };

type Gesture =
  | { kind: 'pan'; sx: number; sy: number; view0: View }
  | { kind: 'pinch'; d0: number; mx: number; my: number; view0: View }
  | { kind: 'tap'; sx: number; sy: number; hit: string | null }
  | { kind: 'move'; layer0: Layer; p0: Pt; sx: number; sy: number; started: boolean }
  | { kind: 'scale'; layer0: Layer; c: Pt; d0: number }
  | { kind: 'rotate'; layer0: Layer; c: Pt; a0: number }
  | { kind: 'crop'; handle: CropHandle; rect0: Rect; p0: Pt }
  | { kind: 'paint'; mode: 'brush' | 'smart' | 'fill' | 'fx'; erase: boolean; last: Pt; pts: Pt[]; screen: Pt[]; sx: number; sy: number; moved: boolean };

interface Runtime {
  pointers: Map<number, Pt>;
  gesture: Gesture | null;
  session: Session | null;
  temp: HTMLCanvasElement | null;
  raf: number;
  space: boolean;
  lastTap: { t: number; x: number; y: number } | null;
  size: { w: number; h: number };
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

/** What the rest of the interface can ask of the canvas. */
export const stageApi: { fit: () => void; zoomBy: (f: number) => void; invertCut: () => void } = { fit: () => undefined, zoomBy: () => undefined, invertCut: () => undefined };

function paintMode(s: MixState): 'brush' | 'smart' | 'fill' | 'fx' | null {
  if (s.tool === 'cut') return s.cutMode;
  if (s.tool === 'fill') return 'fill';
  if ((s.tool === 'looks' || s.tool === 'adjust') && s.paintFx) return 'fx';
  return null;
}
const kindOf = (mode: ReturnType<typeof paintMode>): PaintKind | null => (mode === 'brush' || mode === 'smart' ? 'mask' : mode === 'fill' ? 'fill' : mode === 'fx' ? 'fxMask' : null);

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

function hitLayer(doc: Doc, x: number, y: number): string | null {
  for (let i = doc.layers.length - 1; i >= 0; i--) {
    const l = doc.layers[i];
    if (!l.hidden && l.opacity > 0.02 && solidAt(l, x, y)) return l.id;
  }
  return null;
}

/** The selected layer's handles, in screen pixels. */
function handlesOf(layer: Layer, view: View): { corners: Pt[]; centre: Pt; rotate: Pt } {
  const corners = layerCorners(layer).map((p) => ({ x: p.x * view.k + view.x, y: p.y * view.k + view.y }));
  const centre = { x: layer.x * view.k + view.x, y: layer.y * view.k + view.y };
  const top = { x: (corners[0].x + corners[1].x) / 2, y: (corners[0].y + corners[1].y) / 2 };
  const len = Math.hypot(top.x - centre.x, top.y - centre.y) || 1;
  return { corners, centre, rotate: { x: top.x + ((top.x - centre.x) / len) * 30, y: top.y + ((top.y - centre.y) / len) * 30 } };
}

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
  const rt = useRef<Runtime>({ pointers: new Map(), gesture: null, session: null, temp: null, raf: 0, space: false, lastTap: null, size: { w: 0, h: 0 } }).current;
  const [overlay, setOverlay] = useState<Overlay>({ cursor: null, trail: [], snapX: false, snapY: false });
  const [, setFrame] = useState(0);

  const doc = useMix((s) => s.hist?.present ?? null);
  const view = useMix((s) => s.view);
  const tool = useMix((s) => s.tool);
  const sel = useMix((s) => s.sel);
  const brush = useMix((s) => s.brush);
  const mode = useMix(paintMode);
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
    else if (rt.gesture?.kind !== 'paint' && !s.busy) syncSession(cur, l);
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
    if (!d) return;
    const v = s.view;
    const box = s.tool === 'crop' ? { x: 0, y: 0, w: d.w, h: d.h } : cropRect(d);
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
    if (s.tool === 'cut' && l && sess) drawCut(ctx, l, sess, toCanvas, cw, ch, !!s.hist?.held);
    else {
      drawLayers(ctx, d, toCanvas);
      if (l && sess && sess.dirty && sess.kind !== 'mask') {
        // Brush marks, tinted, until the stroke is done.
        const t = tempCanvas(cw, ch);
        t.fillStyle = sess.kind === 'fill' ? 'rgba(229, 72, 77, 0.6)' : 'rgba(255, 255, 255, 0.5)';
        t.fillRect(0, 0, cw, ch);
        t.globalCompositeOperation = 'destination-in';
        setT(t, drawMatrix(toCanvas, l, sess.work));
        t.drawImage(sess.work, 0, 0);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(rt.temp!, 0, 0);
      }
    }
    ctx.restore();
  };

  /** Cut-out view: the layer on its own, what is kept at full strength and the rest as a ghost to bring back. */
  const drawCut = (ctx: CanvasRenderingContext2D, l: Layer, sess: Session, toCanvas: Mat, cw: number, ch: number, sliding: boolean): void => {
    const src = getCanvas(l.src);
    if (!src) return;
    const m = drawMatrix(toCanvas, l, src);
    setT(ctx, m);
    if (l.mask === null && !sess.dirty && !sess.primed) {
      ctx.drawImage(src, 0, 0);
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
    let top = (document.querySelector('.pmb-top')?.getBoundingClientRect().bottom ?? r.top) - r.top + 14;
    // A tool's hint sits under the top bar on narrow screens: the picture starts below it.
    const hint = document.querySelector('.pmb-msg [data-hint]')?.getBoundingClientRect();
    if (hint) top = Math.max(top, hint.bottom - r.top + 10);
    const bottomEl = document.querySelector('.pmb-bottom')?.getBoundingClientRect();
    const bottom = (bottomEl ? r.bottom - bottomEl.top : 0) + 14;
    const strip = document.querySelector('.pmb-strip')?.getBoundingClientRect();
    const right = strip && strip.height > 0 ? r.right - strip.left + 12 : 14;
    return { top, bottom, left: 14, right, w: r.width, h: r.height };
  };

  const fit = (): void => {
    const d = currentDoc();
    if (!d || !root.current) return;
    const i = insets();
    const box = mix().tool === 'crop' ? { x: 0, y: 0, w: d.w, h: d.h } : cropRect(d);
    const aw = Math.max(60, i.w - i.left - i.right);
    const ah = Math.max(60, i.h - i.top - i.bottom);
    const k = Math.min(aw / box.w, ah / box.h);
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
  stageApi.invertCut = () => {
    const s = mix();
    const l = selectedLayer(s);
    const sess = ensureSession();
    if (!l || !sess || sess.kind !== 'mask' || s.busy) return;
    invert(sess);
    editLayer({ mask: commitSession(sess) });
  };

  // Keep the picture fitted while nothing has moved it by hand: on open, when panels change size, when the crop changes.
  const fitKey = doc ? `${doc.id}|${doc.w}x${doc.h}|${tool === 'crop' ? 'all' : JSON.stringify(doc.crop)}|${tool}|${mode}|${doc.layers.length === 0}` : '';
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
    const bottom = document.querySelector('.pmb-bottom');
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
    }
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

  const onPointerDown = (e: React.PointerEvent): void => {
    const s = mix();
    const d = currentDoc();
    if (!d) return;
    const p = local(e);
    root.current!.setPointerCapture(e.pointerId);
    rt.pointers.set(e.pointerId, p);
    const touch = e.pointerType !== 'mouse';
    if (rt.pointers.size === 2) return startPinch();
    if (rt.pointers.size > 2) return;
    const pan = (): void => void (rt.gesture = { kind: 'pan', sx: p.x, sy: p.y, view0: s.view });
    if (e.button === 1 || e.button === 2 || rt.space || s.busy) return pan();
    const q = toDoc(p, s.view);
    const l = selectedLayer(s);

    if (s.tool === 'crop') {
      const handle = hitCrop(p, d, s.view, touch);
      if (!handle) return pan();
      rt.gesture = { kind: 'crop', handle, rect0: cropRect(d), p0: q };
      return;
    }

    const pm = paintMode(s);
    if (pm && l && !l.hidden) {
      const sess = ensureSession();
      if (!sess) return;
      const lp = toLayer(l, q.x, q.y);
      const erase = pm === 'fill' ? false : pm === 'fx' ? s.fxOp === 'remove' : s.cutOp === 'remove';
      rt.gesture = { kind: 'paint', mode: pm, erase, last: lp, pts: [{ x: lp.x / l.w, y: lp.y / l.h }], screen: [p], sx: p.x, sy: p.y, moved: false };
      if (pm !== 'smart') {
        stroke(sess, lp, lp, s.brush / (s.view.k * l.scale), erase);
        requestDraw();
      } else setOverlay((o) => ({ ...o, trail: [p] }));
      setOverlay((o) => ({ ...o, cursor: p }));
      return;
    }

    // Moving things about.
    if (l && !l.hidden) {
      const h = handlesOf(l, s.view);
      const reach = touch ? 24 : 12;
      if (Math.hypot(p.x - h.rotate.x, p.y - h.rotate.y) < reach) {
        rt.gesture = { kind: 'rotate', layer0: l, c: { x: l.x, y: l.y }, a0: Math.atan2(q.y - l.y, q.x - l.x) };
        return;
      }
      if (h.corners.some((c) => Math.hypot(p.x - c.x, p.y - c.y) < reach)) {
        rt.gesture = { kind: 'scale', layer0: l, c: { x: l.x, y: l.y }, d0: Math.hypot(q.x - l.x, q.y - l.y) || 1 };
        return;
      }
    }
    const hit = hitLayer(d, q.x, q.y);
    if (l && !l.hidden && (hit === l.id || (hit === null && insideLayer(l, q.x, q.y)))) {
      rt.gesture = { kind: 'move', layer0: l, p0: q, sx: p.x, sy: p.y, started: false };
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
    if (!touch && paintMode(s) && paintMode(s) !== 'smart') setOverlay((o) => ({ ...o, cursor: p }));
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
      if (Math.hypot(p.x - g.sx, p.y - g.sy) < 1) return;
      useMix.setState({ view: { ...g.view0, x: g.view0.x + p.x - g.sx, y: g.view0.y + p.y - g.sy }, fitted: false });
      return;
    }
    if (g.kind === 'tap') {
      if (Math.hypot(p.x - g.sx, p.y - g.sy) < slop) return;
      // A drag that began on another layer picks it up; on nothing, it moves the view.
      const target = g.hit ? d.layers.find((x) => x.id === g.hit) : undefined;
      if (target && !paintMode(s) && s.tool !== 'crop') {
        select(target.id);
        rt.gesture = { kind: 'move', layer0: target, p0: toDoc({ x: g.sx, y: g.sy }, s.view), sx: g.sx, sy: g.sy, started: true };
      } else rt.gesture = { kind: 'pan', sx: g.sx, sy: g.sy, view0: s.view };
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
        if (g.mode === 'smart') {
          if (g.moved) {
            g.pts.push({ x: lp.x / l.w, y: lp.y / l.h });
            g.screen.push(sp);
          }
        } else stroke(sess, g.last, lp, s.brush / (s.view.k * l.scale), g.erase);
        g.last = lp;
      }
      if (g.mode === 'smart') {
        if (g.moved) setOverlay((o) => ({ ...o, trail: g.screen.slice() }));
      } else requestDraw();
      setOverlay((o) => ({ ...o, cursor: p }));
    }
  };

  /** Find the thing under a tap or scribble and add it to (or take it from) the cut-out. */
  const smartCut = async (l: Layer, points: Pt[], erase: boolean): Promise<void> => {
    const src = getCanvas(l.src);
    if (!src) return;
    const waiting = mix().ai !== 'ready';
    useMix.setState({ busy: { text: waiting ? 'Getting Smart cut-out ready…' : 'Finding the edges…' } });
    try {
      const inside = points.filter((q) => q.x >= 0 && q.y >= 0 && q.x <= 1 && q.y <= 1);
      if (inside.length === 0) return;
      // At most a few dozen points of a scribble are needed.
      const stepBy = Math.max(1, Math.ceil(inside.length / 48));
      const picked = inside.filter((_, i) => i % stepBy === 0);
      const image = (): ImageData => {
        const k = Math.min(1, MODEL_SIDE / Math.max(src.width, src.height));
        const c = makeCanvas(src.width * k, src.height * k);
        const g = c.getContext('2d', { willReadFrequently: true })!;
        g.imageSmoothingQuality = 'high';
        g.drawImage(src, 0, 0, c.width, c.height);
        return g.getImageData(0, 0, c.width, c.height);
      };
      const result = await cutOut(l.src, image, picked);
      useMix.setState({ ai: 'ready' });
      let area = 0;
      for (let i = 0; i < result.mask.length; i++) if (result.mask[i] > 127) area++;
      const now = selectedLayer();
      const sess = rt.session;
      if (!now || now.id !== l.id || !sess || sess.kind !== 'mask' || mix().tool !== 'cut') return;
      if (area < result.mask.length * 0.0004) {
        notify('Nothing found there. Try another spot, or use Brush.');
        return;
      }
      applyShape(sess, result.mask, result.w, result.h, erase);
      editLayer({ mask: commitSession(sess) }, { id: l.id });
    } catch {
      useMix.setState({ ai: 'failed', cutMode: 'brush' });
      notify('Smart cut-out could not run here. The brush still works.');
    } finally {
      useMix.setState({ busy: null });
    }
  };

  /** Fill what was brushed with texture from around it. */
  const runFill = async (l: Layer, marks: Uint8ClampedArray): Promise<void> => {
    const src = getCanvas(l.src);
    if (!src) return;
    useMix.setState({ busy: { text: 'Filling…', progress: 0 } });
    try {
      const dst = uid('i');
      const region = await fill(l.src, dst, marks, (progress) => useMix.setState({ busy: { text: 'Filling…', progress } }));
      if (!region) return;
      const next = copyCanvas(src);
      next.getContext('2d')!.putImageData(region.data, region.x, region.y);
      createAsset('image', next, assetInfo(l.src)?.opaque ?? false, dst);
      editLayer({ src: dst }, { id: l.id });
    } catch {
      notify('Fill did not work that time. Try a smaller area.');
    } finally {
      useMix.setState({ busy: null });
    }
  };

  const onPointerUp = (e: React.PointerEvent): void => {
    const p = local(e);
    const had = rt.pointers.delete(e.pointerId);
    if (root.current?.hasPointerCapture(e.pointerId)) root.current.releasePointerCapture(e.pointerId);
    const g = rt.gesture;
    if (!had || !g) return;
    if (g.kind === 'pinch') {
      // One finger left: it carries on as a pan, so lifting one finger does not jump.
      const rest = [...rt.pointers.values()][0];
      rt.gesture = rest ? { kind: 'pan', sx: rest.x, sy: rest.y, view0: mix().view } : null;
      return;
    }
    rt.gesture = null;
    const s = mix();
    const cancelled = e.type === 'pointercancel';
    if (g.kind === 'tap' || (g.kind === 'move' && !g.started)) {
      if (cancelled) return;
      const hit = g.kind === 'tap' ? g.hit : g.layer0.id;
      const now = performance.now();
      const twice = rt.lastTap && now - rt.lastTap.t < 320 && Math.hypot(p.x - rt.lastTap.x, p.y - rt.lastTap.y) < 28;
      rt.lastTap = { t: now, x: p.x, y: p.y };
      // A double tap puts a moved or zoomed picture back in view (taps mean something else while cutting out).
      if (twice && (!hit || !s.fitted) && paintMode(s) !== 'smart') return fit();
      if (!paintMode(s) && s.tool !== 'crop') select(hit);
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
      if (g.mode === 'smart') void smartCut(l, g.moved ? g.pts : g.pts.slice(0, 1), g.erase);
      else if (g.mode === 'brush') editLayer({ mask: commitSession(sess) }, { id: l.id });
      else if (g.mode === 'fx') editLayer({ fxMask: commitSession(sess) }, { id: l.id });
      else void runFill(l, takeMarks(sess));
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
    setOverlay((o) => (o.cursor || o.trail.length ? { ...o, cursor: null, trail: [] } : o));
    setFrame((f) => f + 1);
  }, [mode, sel]); // eslint-disable-line react-hooks/exhaustive-deps

  // --- What is drawn over the picture -----------------------------------------------------------

  const showBox = layer && !layer.hidden && !mode && tool !== 'crop';
  const h = showBox ? handlesOf(layer, view) : null;
  const crop = doc && tool === 'crop' ? cropRect(doc) : null;
  const cx = crop ? { x: crop.x * view.k + view.x, y: crop.y * view.k + view.y, w: crop.w * view.k, h: crop.h * view.k } : null;
  const full = doc && tool === 'crop' ? { x: view.x, y: view.y, w: doc.w * view.k, h: doc.h * view.k } : null;
  const box = doc ? cropRect(doc) : null;

  return (
    <div
      ref={root}
      className="pmb-stage"
      data-paint={mode ?? undefined}
      data-busy={busy || undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onPointerLeave={() => setOverlay((o) => (o.cursor && !rt.gesture ? { ...o, cursor: null } : o))}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div ref={checker} className="pmb-checker" />
      <canvas ref={canvasRef} className="pmb-canvas" />
      <svg className="pmb-overlay" aria-hidden>
        {box && (overlay.snapX || overlay.snapY) && (
          <g className="pmb-snap">
            {overlay.snapX && <line x1={(box.x + box.w / 2) * view.k + view.x} x2={(box.x + box.w / 2) * view.k + view.x} y1={box.y * view.k + view.y} y2={(box.y + box.h) * view.k + view.y} />}
            {overlay.snapY && <line y1={(box.y + box.h / 2) * view.k + view.y} y2={(box.y + box.h / 2) * view.k + view.y} x1={box.x * view.k + view.x} x2={(box.x + box.w) * view.k + view.x} />}
          </g>
        )}
        {h && (
          <g className="pmb-select">
            <polygon className="pmb-halo" points={h.corners.map((c) => `${c.x},${c.y}`).join(' ')} />
            <polygon className="pmb-line" points={h.corners.map((c) => `${c.x},${c.y}`).join(' ')} />
            <line className="pmb-halo" x1={(h.corners[0].x + h.corners[1].x) / 2} y1={(h.corners[0].y + h.corners[1].y) / 2} x2={h.rotate.x} y2={h.rotate.y} />
            <line className="pmb-line" x1={(h.corners[0].x + h.corners[1].x) / 2} y1={(h.corners[0].y + h.corners[1].y) / 2} x2={h.rotate.x} y2={h.rotate.y} />
            {h.corners.map((c, i) => (
              <circle key={i} className="pmb-handle" cx={c.x} cy={c.y} r={6.5} />
            ))}
            <circle className="pmb-handle" cx={h.rotate.x} cy={h.rotate.y} r={6.5} />
          </g>
        )}
        {cx && full && (
          <g className="pmb-crop">
            <path className="pmb-crop-dim" fillRule="evenodd" d={`M${full.x},${full.y}h${full.w}v${full.h}h${-full.w}zM${cx.x},${cx.y}h${cx.w}v${cx.h}h${-cx.w}z`} />
            {[1, 2].map((i) => (
              <g key={i} className="pmb-crop-third">
                <line x1={cx.x + (cx.w * i) / 3} x2={cx.x + (cx.w * i) / 3} y1={cx.y} y2={cx.y + cx.h} />
                <line y1={cx.y + (cx.h * i) / 3} y2={cx.y + (cx.h * i) / 3} x1={cx.x} x2={cx.x + cx.w} />
              </g>
            ))}
            <rect className="pmb-halo" x={cx.x} y={cx.y} width={cx.w} height={cx.h} />
            <rect className="pmb-line" x={cx.x} y={cx.y} width={cx.w} height={cx.h} />
            {CROP_HANDLES.map((c) => (
              <circle key={c.id} className="pmb-handle" cx={cx.x + cx.w * c.fx} cy={cx.y + cx.h * c.fy} r={c.id.length === 2 ? 6.5 : 5} />
            ))}
          </g>
        )}
        {overlay.trail.length > 1 && (
          <g className="pmb-trail">
            <polyline className="pmb-halo" points={overlay.trail.map((p) => `${p.x},${p.y}`).join(' ')} />
            <polyline className="pmb-line" points={overlay.trail.map((p) => `${p.x},${p.y}`).join(' ')} />
          </g>
        )}
        {overlay.cursor && mode && mode !== 'smart' && (
          <g className="pmb-ring">
            <circle className="pmb-halo" cx={overlay.cursor.x} cy={overlay.cursor.y} r={brush / 2} />
            <circle className="pmb-line" cx={overlay.cursor.x} cy={overlay.cursor.y} r={brush / 2} />
          </g>
        )}
      </svg>
    </div>
  );
}
