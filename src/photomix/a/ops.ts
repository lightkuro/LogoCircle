import { toast } from 'sonner';
import { loadDoc } from '@/store/persist';
import { docToSvg } from '@/export/svg';
import { blobToCanvas, canvasOf, ctx2d, imageOf, maskOf, persistBlob, putImage, putMask, toBlob } from './bitmaps';
import { boundsAbove, combine, featherMask, filled, grayOf, guidedFilter, resizeFloat, type Mask } from './mask';
import { addLayer, newLayer, newProject, uid, updateLayer, type Layer, type Project } from './model';
import { alphaCanvas, baseOf, renderPicture } from './render';
import { segment, loadSegmenter, type Hint } from './segment';
import { commit, mix, open, useMix } from './store';
import type { FillRequest } from './fill.worker';

/** Photos are worked on at most this many pixels on their long side. */
export const MAX_SIDE = 2048;

const nameOf = (file: File): string => file.name.replace(/\.[a-z0-9]+$/i, '').slice(0, 40) || 'Photo';

/** Add photos as layers. The first photo of a new mix sets the canvas size. */
export async function addPhotos(files: File[]): Promise<void> {
  const images = files.filter((f) => f.type.startsWith('image/') || /\.(jpe?g|png|webp|gif|avif|heic|bmp)$/i.test(f.name));
  if (!images.length) return;
  for (const file of images) {
    let canvas: HTMLCanvasElement;
    try {
      canvas = await blobToCanvas(file, MAX_SIDE);
    } catch {
      toast(`Could not open ${file.name}`, { description: 'Try a JPG or PNG photo.' });
      continue;
    }
    const alpha = /png|webp|gif|avif/.test(file.type);
    const type = alpha ? 'image/png' : 'image/jpeg';
    const id = uid('i');
    putImage(id, canvas, type);
    // small enough and already compressed: store the file as it is, else the resized copy
    const blob = canvas.width * canvas.height < 2.5e6 && file.size < 4e6 && !alpha ? file : await toBlob(canvas, type, 0.92);
    void persistBlob(id, blob).catch(() => {});
    place({ kind: 'photo', name: nameOf(file), src: id, w: canvas.width, h: canvas.height });
  }
}

function place(init: { kind: Layer['kind']; name: string; src: string; w: number; h: number }): void {
  let p = mix().project;
  const first = !p || !p.layers.length;
  if (!p) {
    p = newProject(init.w, init.h);
    open(p);
  } else if (first) p = { ...p, width: init.w, height: init.h };
  const layer = newLayer(p, init, first ? 1 : 0.8);
  if (first) {
    // the first photo fills the canvas exactly
    open(addLayer(p, layer));
    useMix.setState({ selected: layer.id });
    return;
  }
  commit(addLayer(p, layer));
  useMix.setState({ selected: layer.id, tool: 'move' });
}

/** Put a LogoCircle logo into the picture. */
export async function addLogo(docId: string): Promise<void> {
  const doc = await loadDoc(docId);
  if (!doc) return;
  const svg = docToSvg(doc, { crop: 'content', background: false, size: 1600 });
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    const k = Math.min(1, 1600 / Math.max(img.naturalWidth || 1600, img.naturalHeight || 1600));
    const c = canvasOf((img.naturalWidth || 1600) * k, (img.naturalHeight || 1600) * k);
    ctx2d(c).drawImage(img, 0, 0, c.width, c.height);
    const id = uid('i');
    putImage(id, c, 'image/png');
    if (!mix().project) open(newProject(1600, 1200));
    place({ kind: 'logo', name: doc.name || 'Logo', src: id, w: c.width, h: c.height });
  } finally {
    URL.revokeObjectURL(url);
  }
}

// --- smart cut-out ------------------------------------------------------------

/** The model sees at most this size; the result is scaled back up and snapped to the photo's edges. */
const SEG_SIDE = 1024;
const segInput = new Map<string, { key: string; canvas: HTMLCanvasElement }>();

function inputFor(l: Layer): HTMLCanvasElement | undefined {
  const src = baseOf(l);
  if (!src) return undefined;
  const key = `${l.src}|${l.patches.map((p) => p.id).join(',')}`;
  const hit = segInput.get(l.id);
  if (hit?.key === key) return hit.canvas;
  const k = Math.min(1, SEG_SIDE / Math.max(l.w, l.h));
  const c = canvasOf(l.w * k, l.h * k);
  const g = ctx2d(c);
  g.imageSmoothingQuality = 'high';
  g.drawImage(src, 0, 0, c.width, c.height);
  segInput.set(l.id, { key, canvas: c });
  return c;
}

/** Get the smart cut-out ready, showing progress the first time. */
export async function prepareSmart(): Promise<boolean> {
  let shown = false;
  const timer = setTimeout(() => {
    shown = true;
    useMix.setState({ busy: { label: 'Getting the smart cut-out ready', progress: 0 } });
  }, 150);
  try {
    await loadSegmenter((f) => {
      if (shown) useMix.setState({ busy: { label: 'Getting the smart cut-out ready', progress: f } });
    });
    return true;
  } catch {
    toast('The smart cut-out could not start here', { description: 'Use the brush instead.' });
    useMix.setState({ cutMode: 'brush' });
    return false;
  } finally {
    clearTimeout(timer);
    useMix.setState({ busy: null });
  }
}

/** Keep (or take away) the thing under `points` (image pixels). */
export async function smartCut(layerId: string, points: { x: number; y: number }[], keep: boolean): Promise<void> {
  const p = mix().project;
  const l = p?.layers.find((x) => x.id === layerId);
  if (!p || !l || !points.length) return;
  const input = inputFor(l);
  if (!input) return;
  if (!(await prepareSmart())) return;
  useMix.setState({ busy: { label: keep ? 'Finding it' : 'Taking it away' } });
  try {
    const kx = input.width / l.w;
    const ky = input.height / l.h;
    const norm = points.map((q) => ({ x: Math.max(0, Math.min(1, (q.x * kx) / input.width)), y: Math.max(0, Math.min(1, (q.y * ky) / input.height)) }));
    const length = points.slice(1).reduce((s, q, i) => s + Math.hypot(q.x - points[i].x, q.y - points[i].y), 0);
    const hint: Hint = length < Math.max(l.w, l.h) * 0.02 ? { point: norm[0] } : { scribble: thin(norm, 48) };
    const conf = await segment(input, hint);
    // snap the edge to the photo at the model's size, sharpen a little, then scale up
    const iw = input.width;
    const ih = input.height;
    const gray = grayOf(ctx2d(input).getImageData(0, 0, iw, ih).data, iw, ih);
    const refined = guidedFilter(gray, conf, iw, ih, 2, 2e-3);
    for (let i = 0; i < refined.length; i++) {
      const t = Math.max(0, Math.min(1, (refined[i] - 0.25) / 0.5));
      refined[i] = t * t * (3 - 2 * t);
    }
    const up = iw === l.w && ih === l.h ? refined : resizeFloat(refined, iw, ih, l.w, l.h);
    const now = mix().project;
    const cur = now?.layers.find((x) => x.id === layerId);
    if (!now || !cur) return;
    const before = cur.mask ? maskOf(cur.mask) : undefined;
    // nothing cut yet: keeping starts from nothing, taking away starts from everything
    const start = before ?? filled(l.w, l.h, keep ? 0 : 255);
    const next = combine(start, up, keep);
    if (!boundsAbove(next, 8)) {
      toast('Nothing would be left', { description: 'Tap on the thing to keep instead.' });
      return;
    }
    setMask(now, cur, 'mask', next);
  } catch (err) {
    toast('The cut-out did not work there', { description: String((err as Error).message ?? err) });
  } finally {
    useMix.setState({ busy: null });
  }
}

const thin = <T>(a: T[], n: number): T[] => (a.length <= n ? a : Array.from({ length: n }, (_, i) => a[Math.round((i * (a.length - 1)) / (n - 1))]));

/** Store a new mask for a layer: one undo step. */
export function setMask(p: Project, l: Layer, which: 'mask' | 'adjustMask', m: Mask | null): void {
  if (!m) {
    commit(updateLayer(p, l.id, { [which]: null }));
    return;
  }
  const id = uid('m');
  putMask(id, m);
  commit(updateLayer(p, l.id, { [which]: id }));
}

// --- fill ---------------------------------------------------------------------

let worker: Worker | null = null;
let seq = 0;

function fillInWorker(req: Omit<FillRequest, 'id'>): Promise<Uint8ClampedArray> {
  worker ??= new Worker(new URL('./fill.worker.ts', import.meta.url), { type: 'module' });
  const id = ++seq;
  const w = worker;
  return new Promise((resolve, reject) => {
    const on = (e: MessageEvent<{ id: number; rgba?: Uint8ClampedArray; error?: string }>): void => {
      if (e.data.id !== id) return;
      w.removeEventListener('message', on);
      if (e.data.rgba) resolve(e.data.rgba);
      else reject(new Error(e.data.error ?? 'Fill failed'));
    };
    w.addEventListener('message', on);
    w.postMessage({ id, ...req }, [req.rgba.buffer, req.hole.buffer]);
  });
}

/** Fill works on at most this many pixels on a side; bigger areas are filled smaller and scaled up. */
const FILL_SIDE = 720;

/** Remove what `hole` (image pixels, non-zero = remove) covers on a layer. */
export async function fill(layerId: string, hole: Mask): Promise<void> {
  const p = mix().project;
  const l = p?.layers.find((x) => x.id === layerId);
  const src = l && baseOf(l);
  const box = boundsAbove(hole, 20);
  if (!p || !l || !src || !box) return;
  useMix.setState({ busy: { label: 'Filling' } });
  try {
    const bw = box.x1 - box.x0 + 1;
    const bh = box.y1 - box.y0 + 1;
    const margin = Math.round(Math.max(24, Math.min(420, Math.max(bw, bh) * 0.9)));
    const x0 = Math.max(0, box.x0 - margin);
    const y0 = Math.max(0, box.y0 - margin);
    const x1 = Math.min(l.w, box.x1 + 1 + margin);
    const y1 = Math.min(l.h, box.y1 + 1 + margin);
    const cw = x1 - x0;
    const ch = y1 - y0;
    const k = Math.min(1, FILL_SIDE / Math.max(cw, ch));
    const sw = Math.max(8, Math.round(cw * k));
    const sh = Math.max(8, Math.round(ch * k));
    // the area around it, at working size
    const work = canvasOf(sw, sh);
    const wg = ctx2d(work);
    wg.imageSmoothingQuality = 'high';
    wg.drawImage(src, x0, y0, cw, ch, 0, 0, sw, sh);
    const rgba = wg.getImageData(0, 0, sw, sh).data;
    // the hole at working size, grown a little so no edge of the object is left behind
    const holeSmall = new Uint8Array(sw * sh);
    const grow = Math.max(1, Math.round(2 * k + 1));
    for (let y = 0; y < sh; y++) {
      for (let x = 0; x < sw; x++) {
        const hx = Math.min(l.w - 1, x0 + Math.floor((x + 0.5) / k));
        const hy = Math.min(l.h - 1, y0 + Math.floor((y + 0.5) / k));
        if (hole.data[hy * l.w + hx] > 20) {
          for (let dy = -grow; dy <= grow; dy++)
            for (let dx = -grow; dx <= grow; dx++) {
              const xx = x + dx;
              const yy = y + dy;
              if (xx >= 0 && yy >= 0 && xx < sw && yy < sh) holeSmall[yy * sw + xx] = 1;
            }
        }
      }
    }
    const out = await fillInWorker({ rgba: new Uint8ClampedArray(rgba), w: sw, h: sh, hole: holeSmall.slice() });
    const filledSmall = canvasOf(sw, sh);
    ctx2d(filledSmall).putImageData(new ImageData(new Uint8ClampedArray(out), sw, sh), 0, 0);
    // back to full size, kept only inside the (softened) hole
    const patch = canvasOf(cw, ch);
    const pg = ctx2d(patch);
    pg.imageSmoothingQuality = 'high';
    pg.drawImage(filledSmall, 0, 0, cw, ch);
    // softened by a pixel or two so the fill blends in (done here: not every browser blurs canvases)
    const soft = featherMask({ w: sw, h: sh, data: Uint8Array.from(holeSmall, (v) => v * 255) }, 2);
    pg.globalCompositeOperation = 'destination-in';
    pg.drawImage(alphaCanvas(soft), 0, 0, cw, ch);
    pg.globalCompositeOperation = 'source-over';
    const id = uid('f');
    putImage(id, patch, 'image/png');
    const now = mix().project;
    const cur = now?.layers.find((x) => x.id === layerId);
    if (!now || !cur) return;
    commit(updateLayer(now, cur.id, { patches: [...cur.patches, { id, x: x0, y: y0 }] }));
  } catch (err) {
    toast('Fill did not work', { description: String((err as Error).message ?? err) });
  } finally {
    useMix.setState({ busy: null });
  }
}

// --- export -------------------------------------------------------------------

export async function exportPicture(format: 'png' | 'jpeg', scale: number): Promise<{ blob: Blob; name: string }> {
  const p = mix().project!;
  const c = renderPicture(p, scale, format === 'jpeg' ? '#ffffff' : undefined);
  const blob = await toBlob(c, `image/${format}`, 0.92);
  const base =
    (p.name || 'photo-mix')
      .replace(/[^\w\- ]+/g, '')
      .trim()
      .replace(/\s+/g, '-')
      .toLowerCase() || 'photo-mix';
  return { blob, name: `${base}.${format === 'jpeg' ? 'jpg' : 'png'}` };
}

export function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export async function share(blob: Blob, name: string): Promise<boolean> {
  const file = new File([blob], name, { type: blob.type });
  if (!navigator.canShare?.({ files: [file] })) return false;
  try {
    await navigator.share({ files: [file], title: name });
  } catch {
    /* cancelled */
  }
  return true;
}

export const hasImage = (id: string): boolean => !!imageOf(id);
