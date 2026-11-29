import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import { canvasOf, ctx2d, imageOf, maskOf } from './bitmaps';
import { apply, invert, layerCorners, layerMatrix, toLayer } from './geom';
import { copyMask, filled, isFull, stamp, strokeTo, type Box, type Mask } from './mask';
import { cropProject, updateLayer, type Layer, type Project, type Rect } from './model';
import { alphaCanvas, drawPicture, writeAlpha } from './render';
import { fill, setMask, smartCut } from './ops';
import { cancel, commit, mix, preview, settle, useMix, type View } from './store';

/** Red over what a cut-out hides and what Fill will remove; blue where adjustments are painted. */
const RED: [number, number, number] = [236, 62, 52];
const BLUE: [number, number, number] = [56, 132, 255];

interface Live {
  layerId: string;
  which: 'mask' | 'adjustMask' | 'hole';
  mask: Mask;
  add: boolean;
  hardness: number;
  tint: HTMLCanvasElement;
  rgb: [number, number, number];
  invert: boolean;
  strength: number;
  last: { x: number; y: number } | null;
}

type Gesture =
  | { kind: 'pan'; sx: number; sy: number; view: View; moved: boolean }
  | { kind: 'drag'; id: string; sx: number; sy: number; ox: number; oy: number; moved: boolean }
  | { kind: 'paint' }
  | { kind: 'smart'; id: string; points: { x: number; y: number }[]; screen: { x: number; y: number }[] }
  | { kind: 'pinch'; d0: number; cx: number; cy: number; view: View }
  | { kind: 'handle'; id: string; mode: 'scale' | 'rotate'; cx: number; cy: number; d0: number; a0: number; scale: number; rotation: number }
  | { kind: 'crop'; part: string; sx: number; sy: number; rect: Rect };

const tints = new Map<string, HTMLCanvasElement>();
function tintOf(id: string, rgb: [number, number, number], inv: boolean, strength: number): HTMLCanvasElement | undefined {
  const key = `${id}|${rgb}|${inv}|${strength}`;
  let c = tints.get(key);
  if (!c) {
    const m = maskOf(id);
    if (!m) return undefined;
    c = alphaCanvas(m, rgb, inv, strength);
    tints.set(key, c);
    if (tints.size > 8) tints.delete(tints.keys().next().value!);
  }
  return c;
}

let checker: CanvasPattern | null = null;
function checkerPattern(g: CanvasRenderingContext2D, dark: boolean): CanvasPattern | null {
  if (checker) return checker;
  const c = canvasOf(16, 16);
  const cg = ctx2d(c);
  cg.fillStyle = dark ? '#2a2a2e' : '#ffffff';
  cg.fillRect(0, 0, 16, 16);
  cg.fillStyle = dark ? '#36363b' : '#e6e6ea';
  cg.fillRect(0, 0, 8, 8);
  cg.fillRect(8, 8, 8, 8);
  checker = g.createPattern(c, 'repeat');
  return checker;
}

/** Does the layer show at canvas point (x, y)? Transparent parts of logos and cut-outs don't count. */
function hits(l: Layer, x: number, y: number): boolean {
  if (l.hidden) return false;
  const p = toLayer(l, x, y);
  if (!p) return false;
  const px = Math.floor(p.x);
  const py = Math.floor(p.y);
  if (l.mask) {
    const m = maskOf(l.mask);
    if (m && m.data[py * m.w + px] < 40) return false;
  }
  if (l.kind === 'logo') {
    const img = imageOf(l.src);
    if (img && ctx2d(img).getImageData(px, py, 1, 1).data[3] < 40) return false;
  }
  return true;
}

export function topAt(p: Project, x: number, y: number): Layer | undefined {
  for (let i = p.layers.length - 1; i >= 0; i--) if (hits(p.layers[i], x, y)) return p.layers[i];
  return undefined;
}

export function Stage() {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const picture = useRef<HTMLCanvasElement | null>(null);
  const live = useRef<Live | null>(null);
  const gesture = useRef<Gesture | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const space = useRef(false);
  const frame = useRef(0);
  const dirtyPicture = useRef(true);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
  const [path, setPath] = useState<{ x: number; y: number }[] | null>(null);

  const project = useMix((s) => s.project);
  const tool = useMix((s) => s.tool);
  const selected = useMix((s) => s.selected);
  const view = useMix((s) => s.view);
  const draft = useMix((s) => s.draft);
  const tick = useMix((s) => s.tick);
  const brush = useMix((s) => s.brush);
  const cutMode = useMix((s) => s.cutMode);
  const paint = useMix((s) => s.paint);
  const crop = useMix((s) => s.crop);
  const fitReq = useMix((s) => s.fit);
  const busy = useMix((s) => s.busy);

  const layer = project?.layers.find((l) => l.id === selected);
  const brushTool = (tool === 'cut' && cutMode === 'brush') || (tool === 'adjust' && paint) || tool === 'fill';

  // --- size and fit ----------------------------------------------------------
  useLayoutEffect(() => {
    const el = wrap.current!;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  const fit = useCallback(() => {
    const p = mix().project;
    const el = wrap.current;
    if (!p || !el || !el.clientWidth) return;
    const W = el.clientWidth;
    const H = el.clientHeight;
    // keep clear of the floating bars
    const top = (document.querySelector('.pma-top')?.getBoundingClientRect().bottom ?? 60) + 12;
    const bottom = H - (document.querySelector('.pma-bottom')?.getBoundingClientRect().top ?? H - 120) + 12;
    const right = W - (document.querySelector('.pma-layers')?.getBoundingClientRect().left ?? W - 70) + 10;
    const left = 16;
    const aw = Math.max(80, W - left - right);
    const ah = Math.max(80, H - top - bottom);
    const zoom = Math.min(aw / p.width, ah / p.height, 4);
    useMix.setState({ view: { zoom, x: left + (aw - p.width * zoom) / 2, y: top + (ah - p.height * zoom) / 2 }, viewMoved: false });
  }, []);

  const projectSize = project ? `${project.width}x${project.height}` : '';
  useEffect(() => {
    // after the bars have laid out
    const t = requestAnimationFrame(fit);
    return () => cancelAnimationFrame(t);
  }, [fitReq, projectSize, size.w, size.h, fit]);
  // a tool's options take more or less room: follow, unless the view was moved by hand
  useEffect(() => {
    if (mix().viewMoved) return;
    const t = requestAnimationFrame(() => requestAnimationFrame(fit));
    return () => cancelAnimationFrame(t);
  }, [tool, cutMode, paint, fit]);

  // --- drawing ---------------------------------------------------------------
  const draw = useCallback(() => {
    frame.current = 0;
    const c = canvas.current;
    const s = mix();
    const p = s.project;
    if (!c || !p) return;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const W = c.clientWidth;
    const H = c.clientHeight;
    if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) {
      c.width = Math.round(W * dpr);
      c.height = Math.round(H * dpr);
    }
    if (dirtyPicture.current || !picture.current || picture.current.width !== p.width || picture.current.height !== p.height) {
      if (!picture.current || picture.current.width !== p.width || picture.current.height !== p.height) picture.current = canvasOf(p.width, p.height);
      drawPicture(ctx2d(picture.current), p, { draft: s.draft, uncut: s.tool === 'cut' ? s.selected : null });
      dirtyPicture.current = false;
    }
    const g = c.getContext('2d')!;
    const v = s.view;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    g.save();
    g.translate(v.x, v.y);
    g.scale(v.zoom, v.zoom);
    const dark = document.documentElement.dataset.theme === 'dark' || (document.documentElement.dataset.theme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
    const pat = checkerPattern(g, dark);
    if (pat) {
      pat.setTransform(new DOMMatrix().scale(1 / v.zoom));
      g.fillStyle = pat;
      g.fillRect(0, 0, p.width, p.height);
    }
    g.imageSmoothingEnabled = v.zoom < 3;
    g.imageSmoothingQuality = 'high';
    g.drawImage(picture.current!, 0, 0);
    // what the current tool paints, over the layer it works on
    const l = p.layers.find((x) => x.id === s.selected);
    let tint: HTMLCanvasElement | undefined;
    if (l && live.current?.layerId === l.id) tint = live.current.tint;
    else if (l && s.tool === 'cut' && l.mask) tint = tintOf(l.mask, RED, true, 0.5);
    else if (l && s.tool === 'adjust' && s.paint && l.adjustMask) tint = tintOf(l.adjustMask, BLUE, false, 0.35);
    if (l && tint) {
      const m = layerMatrix(l);
      g.save();
      g.beginPath();
      g.rect(0, 0, p.width, p.height);
      g.clip();
      g.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
      g.drawImage(tint, 0, 0, l.w, l.h);
      g.restore();
    }
    g.restore();
    // outside the canvas: dim what sticks out
    g.fillStyle = dark ? 'rgba(17,17,19,0.55)' : 'rgba(236,236,239,0.6)';
    g.beginPath();
    g.rect(0, 0, W, H);
    g.rect(v.x, v.y, p.width * v.zoom, p.height * v.zoom);
    g.fill('evenodd');
  }, []);

  const requestDraw = useCallback(
    (pictureToo = false) => {
      if (pictureToo) dirtyPicture.current = true;
      if (!frame.current) frame.current = requestAnimationFrame(draw);
    },
    [draw],
  );

  useEffect(() => requestDraw(true), [project, tool, selected, draft, tick, requestDraw]);
  useEffect(() => requestDraw(false), [view, size, paint, requestDraw]);
  useEffect(() => {
    const m = matchMedia('(prefers-color-scheme: dark)');
    const on = (): void => {
      checker = null;
      requestDraw();
    };
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, [requestDraw]);

  // --- coordinates -----------------------------------------------------------
  const local = (e: { clientX: number; clientY: number }): { x: number; y: number } => {
    const r = wrap.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const toCanvas = (s: { x: number; y: number }): { x: number; y: number } => {
    const v = mix().view;
    return { x: (s.x - v.x) / v.zoom, y: (s.y - v.y) / v.zoom };
  };
  const toScreen = (c: { x: number; y: number }): { x: number; y: number } => {
    const v = mix().view;
    return { x: v.x + c.x * v.zoom, y: v.y + c.y * v.zoom };
  };
  const toImage = (l: Layer, s: { x: number; y: number }): { x: number; y: number } => {
    const c = toCanvas(s);
    return apply(invert(layerMatrix(l)), c.x, c.y);
  };

  // --- painting ----------------------------------------------------------------
  function startPaint(l: Layer, at: { x: number; y: number }): void {
    const s = mix();
    let base: Mask;
    let add = true;
    let which: Live['which'];
    let rgb = RED;
    let inv = false;
    let strength = 0.5;
    let hardness = 0.6;
    if (s.tool === 'cut') {
      which = 'mask';
      add = s.cutKeep;
      const m = l.mask ? maskOf(l.mask) : undefined;
      base = m ? copyMask(m) : filled(l.w, l.h, add ? 0 : 255);
      inv = true;
    } else if (s.tool === 'adjust') {
      which = 'adjustMask';
      add = s.paintAdd;
      const m = l.adjustMask ? maskOf(l.adjustMask) : undefined;
      base = m ? copyMask(m) : filled(l.w, l.h, 0);
      rgb = BLUE;
      strength = 0.35;
      hardness = 0.25;
    } else {
      which = 'hole';
      base = filled(l.w, l.h, 0);
      strength = 0.55;
      hardness = 0.85;
    }
    const tint = alphaCanvas(base, rgb, inv, strength);
    live.current = { layerId: l.id, which, mask: base, add, hardness, tint, rgb, invert: inv, strength, last: null };
    gesture.current = { kind: 'paint' };
    paintTo(l, at);
  }

  function paintTo(l: Layer, at: { x: number; y: number }): void {
    const L = live.current;
    if (!L) return;
    const p = toImage(l, at);
    const r = Math.max(1, mix().brush / (mix().view.zoom * l.scale));
    const box: Box = L.last ? strokeTo(L.mask, L.last, p, r, L.hardness, L.add) : stamp(L.mask, p.x, p.y, r, L.hardness, L.add);
    L.last = p;
    if (box.x1 < box.x0 || box.y1 < box.y0) return;
    const w = box.x1 - box.x0 + 1;
    const h = box.y1 - box.y0 + 1;
    const g = ctx2d(L.tint);
    const img = g.createImageData(w, h);
    writeAlpha(img.data, L.mask, box.x0, box.y0, box.x1 + 1, box.y1 + 1, L.rgb, L.invert, L.strength);
    g.putImageData(img, box.x0, box.y0);
    requestDraw();
  }

  function endPaint(): void {
    const L = live.current;
    const s = mix();
    const p = s.project;
    const l = p?.layers.find((x) => x.id === L?.layerId);
    if (!L || !p || !l) {
      live.current = null;
      return;
    }
    if (L.which === 'hole') {
      void fill(l.id, L.mask).finally(() => {
        if (live.current === L) live.current = null;
        requestDraw();
      });
      return;
    }
    live.current = null;
    setMask(p, l, L.which, L.which === 'mask' && isFull(L.mask) ? null : L.mask);
  }

  function abortOneFinger(): void {
    const g = gesture.current;
    if (!g) return;
    if (g.kind === 'paint') live.current = null;
    if (g.kind === 'drag' || g.kind === 'handle' || g.kind === 'crop') cancel();
    if (g.kind === 'smart') setPath(null);
    gesture.current = null;
    requestDraw(true);
  }

  // --- pointers ----------------------------------------------------------------
  function onDown(e: RPointerEvent<HTMLDivElement>): void {
    if (e.button === 2) return;
    const s = mix();
    const p = s.project;
    if (!p || s.busy) return;
    wrap.current!.setPointerCapture(e.pointerId);
    const at = local(e);
    pointers.current.set(e.pointerId, at);
    if (pointers.current.size === 2) {
      abortOneFinger();
      const [a, b] = [...pointers.current.values()];
      gesture.current = { kind: 'pinch', d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, view: s.view };
      return;
    }
    if (pointers.current.size > 2) return;
    const pan = (): void => void (gesture.current = { kind: 'pan', sx: at.x, sy: at.y, view: s.view, moved: false });
    if (e.button === 1 || space.current) return pan();
    const c = toCanvas(at);
    const l = s.project?.layers.find((x) => x.id === s.selected);
    if (s.tool === 'crop' && s.crop) {
      const r = s.crop.rect;
      if (c.x >= r.x && c.y >= r.y && c.x <= r.x + r.w && c.y <= r.y + r.h) {
        gesture.current = { kind: 'crop', part: 'move', sx: c.x, sy: c.y, rect: r };
        return;
      }
      return pan();
    }
    if (s.tool === 'move') {
      const hit = topAt(p, c.x, c.y);
      // the selected layer keeps the drag when it is under the finger, even behind another
      const target = l && hits(l, c.x, c.y) ? l : hit;
      if (target) {
        useMix.setState({ selected: target.id });
        gesture.current = { kind: 'drag', id: target.id, sx: c.x, sy: c.y, ox: target.x, oy: target.y, moved: false };
        return;
      }
      return pan();
    }
    if (l && !l.hidden && brushTool) return startPaint(l, at);
    if (l && !l.hidden && s.tool === 'cut' && s.cutMode === 'smart') {
      gesture.current = { kind: 'smart', id: l.id, points: [toImage(l, at)], screen: [at] };
      setPath([at]);
      return;
    }
    pan();
  }

  function onMove(e: RPointerEvent<HTMLDivElement>): void {
    const at = local(e);
    if (brushTool && e.pointerType === 'mouse') setCursor(at);
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, at);
    const g = gesture.current;
    const s = mix();
    const p = s.project;
    if (!g || !p) return;
    if (g.kind === 'pinch') {
      const [a, b] = [...pointers.current.values()];
      if (!b) return;
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const cx = (a.x + b.x) / 2;
      const cy = (a.y + b.y) / 2;
      const zoom = Math.max(0.05, Math.min(16, (g.view.zoom * d) / g.d0));
      // the canvas point under the starting centre follows the fingers
      const px = (g.cx - g.view.x) / g.view.zoom;
      const py = (g.cy - g.view.y) / g.view.zoom;
      useMix.setState({ view: { zoom, x: cx - px * zoom, y: cy - py * zoom }, viewMoved: true });
      return;
    }
    if (g.kind === 'pan') {
      if (Math.hypot(at.x - g.sx, at.y - g.sy) > 4) g.moved = true;
      if (g.moved) useMix.setState({ view: { ...g.view, x: g.view.x + at.x - g.sx, y: g.view.y + at.y - g.sy }, viewMoved: true });
      return;
    }
    if (g.kind === 'drag') {
      const c = toCanvas(at);
      if (!g.moved && Math.hypot((c.x - g.sx) * s.view.zoom, (c.y - g.sy) * s.view.zoom) < 4) return;
      g.moved = true;
      preview(updateLayer(p, g.id, { x: Math.round(g.ox + c.x - g.sx), y: Math.round(g.oy + c.y - g.sy) }));
      return;
    }
    if (g.kind === 'paint') {
      const l = p.layers.find((x) => x.id === live.current?.layerId);
      if (l) paintTo(l, at);
      if (e.pointerType !== 'mouse') setCursor(at);
      return;
    }
    if (g.kind === 'smart') {
      const l = p.layers.find((x) => x.id === g.id);
      if (!l) return;
      const last = g.screen[g.screen.length - 1];
      if (Math.hypot(at.x - last.x, at.y - last.y) < 3) return;
      g.points.push(toImage(l, at));
      g.screen.push(at);
      setPath([...g.screen]);
      return;
    }
    if (g.kind === 'handle') {
      const d = Math.hypot(at.x - g.cx, at.y - g.cy);
      const a = Math.atan2(at.y - g.cy, at.x - g.cx);
      if (g.mode === 'scale') preview(updateLayer(p, g.id, { scale: Math.max(0.02, (g.scale * d) / g.d0) }));
      else {
        let rot = g.rotation + a - g.a0;
        // settle on straight angles
        const q = Math.round(rot / (Math.PI / 2)) * (Math.PI / 2);
        if (Math.abs(rot - q) < (3 * Math.PI) / 180) rot = q;
        preview(updateLayer(p, g.id, { rotation: rot }));
      }
      return;
    }
    if (g.kind === 'crop' && s.crop) {
      const c = toCanvas(at);
      useMix.setState({ crop: { ...s.crop, rect: dragCrop(g.rect, g.part, c.x - g.sx, c.y - g.sy, s.crop.aspect, p) } });
    }
  }

  function onUp(e: RPointerEvent<HTMLDivElement>): void {
    if (!pointers.current.delete(e.pointerId)) return;
    if (e.pointerType !== 'mouse') setCursor(null);
    const g = gesture.current;
    if (pointers.current.size > 0) {
      // one finger of a pinch lifted: wait for the other
      if (g?.kind === 'pinch') gesture.current = null;
      return;
    }
    gesture.current = null;
    if (!g) return;
    const s = mix();
    if (g.kind === 'drag' || g.kind === 'handle') settle();
    else if (g.kind === 'paint') endPaint();
    else if (g.kind === 'smart') {
      setPath(null);
      void smartCut(g.id, g.points, s.cutKeep);
    } else if (g.kind === 'pan' && !g.moved && s.project && s.tool !== 'crop') {
      // a tap: pick the layer under it
      const c = toCanvas(local(e));
      const hit = topAt(s.project, c.x, c.y);
      if (hit) useMix.setState({ selected: hit.id });
    }
  }

  function onWheel(e: WheelEvent): void {
    e.preventDefault();
    const s = mix();
    const at = local(e);
    const mouseWheel = e.deltaMode === 1 || (Math.abs(e.deltaY) >= 50 && e.deltaX === 0 && Number.isInteger(e.deltaY));
    if (e.ctrlKey || e.metaKey || mouseWheel) {
      const k = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : e.deltaMode === 1 ? 0.05 : 0.0015));
      const zoom = Math.max(0.05, Math.min(16, s.view.zoom * k));
      const px = (at.x - s.view.x) / s.view.zoom;
      const py = (at.y - s.view.y) / s.view.zoom;
      useMix.setState({ view: { zoom, x: at.x - px * zoom, y: at.y - py * zoom }, viewMoved: true });
    } else useMix.setState({ view: { ...s.view, x: s.view.x - e.deltaX, y: s.view.y - e.deltaY }, viewMoved: true });
  }

  useEffect(() => {
    const el = wrap.current!;
    el.addEventListener('wheel', onWheel, { passive: false });
    const down = (e: KeyboardEvent): void => {
      if (e.code === 'Space' && !(e.target instanceof HTMLInputElement)) space.current = true;
    };
    const up = (e: KeyboardEvent): void => {
      if (e.code === 'Space') space.current = false;
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      el.removeEventListener('wheel', onWheel);
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function startHandle(e: RPointerEvent, mode: 'scale' | 'rotate'): void {
    e.stopPropagation();
    const l = layer;
    if (!l) return;
    wrap.current!.setPointerCapture(e.pointerId);
    const at = local(e);
    pointers.current.set(e.pointerId, at);
    const c = toScreen({ x: l.x, y: l.y });
    gesture.current = { kind: 'handle', id: l.id, mode, cx: c.x, cy: c.y, d0: Math.hypot(at.x - c.x, at.y - c.y) || 1, a0: Math.atan2(at.y - c.y, at.x - c.x), scale: l.scale, rotation: l.rotation };
  }

  function startCropHandle(e: RPointerEvent, part: string): void {
    e.stopPropagation();
    const s = mix();
    if (!s.crop) return;
    wrap.current!.setPointerCapture(e.pointerId);
    const at = local(e);
    pointers.current.set(e.pointerId, at);
    const c = toCanvas(at);
    gesture.current = { kind: 'crop', part, sx: c.x, sy: c.y, rect: s.crop.rect };
  }

  // --- overlays ----------------------------------------------------------------
  const showFrame = layer && !layer.hidden && (tool === 'move' || tool === 'blend') && !busy;
  const corners = showFrame ? layerCorners(layer).map(toScreen) : null;
  const topMid = corners ? { x: (corners[0].x + corners[1].x) / 2, y: (corners[0].y + corners[1].y) / 2 } : null;
  const centre = layer ? toScreen({ x: layer.x, y: layer.y }) : null;
  let knob: { x: number; y: number } | null = null;
  if (topMid && centre) {
    const dx = topMid.x - centre.x;
    const dy = topMid.y - centre.y;
    const d = Math.hypot(dx, dy) || 1;
    knob = { x: topMid.x + (dx / d) * 28, y: topMid.y + (dy / d) * 28 };
  }
  const cropRect = tool === 'crop' && crop ? { ...toScreen(crop.rect), w: crop.rect.w * view.zoom, h: crop.rect.h * view.zoom } : null;
  void tick;

  return (
    <div
      ref={wrap}
      className="pma-stage"
      data-tool={tool}
      data-brush={brushTool || undefined}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={(e) => {
        pointers.current.delete(e.pointerId);
        abortOneFinger();
      }}
      onPointerLeave={(e) => e.pointerType === 'mouse' && setCursor(null)}
      onDoubleClick={() => tool !== 'crop' && fit()}
      onContextMenu={(e) => e.preventDefault()}
    >
      <canvas ref={canvas} className="pma-canvas" aria-label="Picture" />
      <svg className="pma-overlay" width={size.w} height={size.h}>
        {corners && (
          <>
            <polygon className="pma-frame" points={corners.map((c) => `${c.x},${c.y}`).join(' ')} />
            {tool === 'move' && knob && topMid && (
              <>
                <line className="pma-frame" x1={topMid.x} y1={topMid.y} x2={knob.x} y2={knob.y} />
                <circle className="pma-handle" data-kind="rotate" cx={knob.x} cy={knob.y} r={9} onPointerDown={(e) => startHandle(e, 'rotate')} />
              </>
            )}
            {tool === 'move' && corners.map((c, i) => <circle key={i} className="pma-handle" cx={c.x} cy={c.y} r={8} onPointerDown={(e) => startHandle(e, 'scale')} />)}
          </>
        )}
        {cropRect && (
          <>
            <path className="pma-crop-dim" fillRule="evenodd" d={`M0 0H${size.w}V${size.h}H0Z M${cropRect.x} ${cropRect.y}h${cropRect.w}v${cropRect.h}h${-cropRect.w}Z`} />
            <rect className="pma-crop" x={cropRect.x} y={cropRect.y} width={cropRect.w} height={cropRect.h} />
            {[1, 2].map((i) => (
              <g key={i} className="pma-crop-third">
                <line x1={cropRect.x + (cropRect.w * i) / 3} y1={cropRect.y} x2={cropRect.x + (cropRect.w * i) / 3} y2={cropRect.y + cropRect.h} />
                <line x1={cropRect.x} y1={cropRect.y + (cropRect.h * i) / 3} x2={cropRect.x + cropRect.w} y2={cropRect.y + (cropRect.h * i) / 3} />
              </g>
            ))}
            {CROP_PARTS.filter((part) => !crop?.aspect || part.length === 2).map((part) => {
              const x = cropRect.x + (part.includes('w') ? 0 : part.includes('e') ? cropRect.w : cropRect.w / 2);
              const y = cropRect.y + (part.includes('n') ? 0 : part.includes('s') ? cropRect.h : cropRect.h / 2);
              return <circle key={part} className="pma-handle" data-part={part} cx={x} cy={y} r={part.length === 2 ? 9 : 7} onPointerDown={(e) => startCropHandle(e, part)} />;
            })}
          </>
        )}
        {path && path.length > 0 && (
          <>
            <polyline className="pma-path-halo" points={path.map((q) => `${q.x},${q.y}`).join(' ')} />
            <polyline className="pma-path" points={path.map((q) => `${q.x},${q.y}`).join(' ')} />
            <circle className="pma-path-dot" cx={path[0].x} cy={path[0].y} r={5} />
          </>
        )}
        {brushTool && cursor && <circle className="pma-cursor" cx={cursor.x} cy={cursor.y} r={brush} />}
      </svg>
    </div>
  );
}

const CROP_PARTS = ['nw', 'ne', 'se', 'sw', 'n', 'e', 's', 'w'];

/** Move or resize the crop box by (dx, dy) canvas pixels, kept inside the canvas. */
export function dragCrop(r: Rect, part: string, dx: number, dy: number, aspect: number | null, p: Pick<Project, 'width' | 'height'>): Rect {
  const min = 16;
  if (part === 'move') {
    return { ...r, x: Math.max(0, Math.min(p.width - r.w, r.x + dx)), y: Math.max(0, Math.min(p.height - r.h, r.y + dy)) };
  }
  let x0 = r.x;
  let y0 = r.y;
  let x1 = r.x + r.w;
  let y1 = r.y + r.h;
  if (part.includes('w')) x0 = Math.max(0, Math.min(x1 - min, x0 + dx));
  if (part.includes('e')) x1 = Math.min(p.width, Math.max(x0 + min, x1 + dx));
  if (part.includes('n')) y0 = Math.max(0, Math.min(y1 - min, y0 + dy));
  if (part.includes('s')) y1 = Math.min(p.height, Math.max(y0 + min, y1 + dy));
  if (aspect) {
    // corners only: the width leads, the height follows, both kept on the canvas
    let w = x1 - x0;
    let h = w / aspect;
    const maxH = part.includes('n') ? r.y + r.h : p.height - r.y;
    if (h > maxH) {
      h = maxH;
      w = h * aspect;
    }
    if (part.includes('w')) x0 = x1 - w;
    else x1 = x0 + w;
    if (part.includes('n')) y0 = r.y + r.h - h;
    else y1 = y0 + h;
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Apply the crop box. */
export function applyCrop(): void {
  const s = mix();
  if (!s.project || !s.crop) return;
  commit(cropProject(s.project, s.crop.rect));
  useMix.setState({ crop: null, tool: 'move' });
}
