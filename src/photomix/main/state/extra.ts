/** Match colors (a cut-out takes on the tone of what is under it) and project files. */
import * as H from '../core/history';
import { NO_ADJUST, cropRect, getLayer, normalizeDoc, uid, usedAssets, type Doc, type Layer } from '../core/model';
import { fill, forget } from '../pixels/client';
import { closeProject, commit, editLayer, notify, renameOpen } from './actions';
import { assetInfo, clearAssets, copyCanvas, createAsset, ensureAsset, getBlob, getCanvas, makeCanvas } from './assets';
import { drawLayers } from './render';
import { currentDoc, mix, useMix } from './store';
import { pruneSurfaces } from './surfaces';

interface Tone {
  r: number;
  g: number;
  b: number;
  luma: number;
  spread: number;
  color: number;
  count: number;
}

/** Average color, brightness, contrast (spread) and colorfulness of the solid pixels. */
export function toneOf(px: Uint8ClampedArray): Tone {
  let r = 0;
  let g = 0;
  let b = 0;
  let l1 = 0;
  let l2 = 0;
  let color = 0;
  let n = 0;
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] < 128) continue;
    const l = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
    r += px[i];
    g += px[i + 1];
    b += px[i + 2];
    l1 += l;
    l2 += l * l;
    color += Math.max(px[i], px[i + 1], px[i + 2]) - Math.min(px[i], px[i + 1], px[i + 2]);
    n++;
  }
  if (n === 0) return { r: 0, g: 0, b: 0, luma: 0, spread: 0, color: 0, count: 0 };
  const luma = l1 / n;
  return { r: r / n, g: g / n, b: b / n, luma, spread: Math.sqrt(Math.max(0, l2 / n - luma * luma)), color: color / n, count: n };
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/**
 * Slider settings that take a layer most of the way to the tone of what is around it. They
 * stop short on purpose: a full match looks flat, and the sliders are there to finish by eye.
 */
export function matchSettings(own: Tone, around: Tone): { exposure: number; contrast: number; saturation: number; warmth: number } {
  const exposure = (Math.log2((around.luma + 4) / (own.luma + 4)) / 1.5) * 100 * 0.7;
  const contrast = (Math.log2((around.spread + 8) / (own.spread + 8)) / 1.2) * 100 * 0.5;
  const saturation = ((around.color + 8) / (own.color + 8) - 1) * 100 * 0.6;
  // Warmth trades red against blue: solve for the setting that brings red:blue to the background's.
  const q = (around.r + 8) / (around.b + 8) / ((own.r + 8) / (own.b + 8));
  const warmth = ((q - 1) / (0.22 * (q + 1))) * 100 * 0.7;
  return {
    exposure: Math.round(clamp(exposure, -60, 60)),
    contrast: Math.round(clamp(contrast, -40, 40)),
    saturation: Math.round(clamp(saturation, -60, 40)),
    warmth: Math.round(clamp(warmth, -60, 60)),
  };
}

const SIDE = 220;

function sample(doc: Doc, layers: Layer[]): Uint8ClampedArray {
  const box = cropRect(doc);
  const k = SIDE / Math.max(box.w, box.h);
  const c = makeCanvas(box.w * k, box.h * k);
  const g = c.getContext('2d', { willReadFrequently: true })!;
  drawLayers(g, { ...doc, layers }, [k, 0, 0, k, -box.x * k, -box.y * k]);
  return g.getImageData(0, 0, c.width, c.height).data;
}

/** Set a layer's exposure, contrast, saturation and warmth so it sits better on the layers under it. */
export function matchColors(id = mix().sel): void {
  const doc = currentDoc();
  const l = getLayer(doc, id);
  if (!doc || !l) return;
  const at = doc.layers.indexOf(l);
  const under = doc.layers.slice(0, at).filter((x) => !x.hidden);
  if (under.length === 0) return notify('Nothing under this layer to match.');
  const own = toneOf(sample(doc, [{ ...l, adjust: { ...NO_ADJUST }, look: null, opacity: 1, blend: 'normal', hidden: false }]));
  const around = toneOf(sample(doc, under));
  if (own.count < 20 || around.count < 20) return notify('Not enough of the picture to match.');
  editLayer({ adjust: { ...l.adjust, ...matchSettings(own, around) } }, { id: l.id });
}

// --- Project files --------------------------------------------------------------------------------

const MARK = 'photocircle-mix';

interface FileAsset {
  kind: 'image' | 'mask';
  w: number;
  h: number;
  opaque: boolean;
  /** A data: URL of the encoded picture. */
  data: string;
}

const toDataUrl = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as string);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });

/** Everything in the open mix, in one file: layers, cut-outs, settings and the photos themselves. */
export async function saveProjectFile(): Promise<void> {
  const doc = currentDoc();
  if (!doc) return;
  useMix.setState({ busy: { text: 'Making the project file…' } });
  try {
    const assets: Record<string, FileAsset> = {};
    for (const id of usedAssets(doc)) {
      await ensureAsset(id);
      const info = assetInfo(id);
      if (!info) continue;
      assets[id] = { kind: info.kind, w: info.w, h: info.h, opaque: info.opaque, data: await toDataUrl(await getBlob(id)) };
    }
    const blob = new Blob([JSON.stringify({ app: MARK, v: 1, doc, assets })], { type: 'application/json' });
    const name =
      (doc.name || 'mix')
        .replace(/[^\w\- ]+/g, '')
        .trim()
        .replace(/\s+/g, '-')
        .toLowerCase() || 'mix';
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${name}.pcmix.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    notify('Project file saved to your downloads.');
  } catch {
    notify('Could not make the project file.');
  } finally {
    useMix.setState({ busy: null });
  }
}

/** Open a project file as a new mix (the open one is saved and closed first). */
export async function openProjectFile(file: Blob): Promise<boolean> {
  useMix.setState({ busy: { text: 'Opening the project file…' } });
  try {
    const raw = JSON.parse(await file.text()) as { app?: string; doc?: unknown; assets?: Record<string, FileAsset> };
    const parsed = raw.app === MARK ? normalizeDoc(raw.doc) : null;
    if (!parsed || !raw.assets) {
      notify('That is not a PhotoCircle Mix project file.');
      return false;
    }
    if (mix().hist) await closeProject();
    clearAssets();
    pruneSurfaces(new Set());
    forget(new Set());
    for (const [id, a] of Object.entries(raw.assets)) {
      const bmp = await createImageBitmap(await (await fetch(a.data)).blob());
      const c = makeCanvas(bmp.width, bmp.height);
      c.getContext('2d')!.drawImage(bmp, 0, 0);
      bmp.close();
      createAsset(a.kind === 'mask' ? 'mask' : 'image', c, a.opaque === true, id);
    }
    // A copy of its own: opening a file never overwrites a mix already saved here.
    const doc: Doc = { ...parsed, id: uid('p'), updatedAt: Date.now() };
    useMix.setState({ screen: 'editor', hist: H.start(doc), sel: doc.layers[doc.layers.length - 1]?.id ?? null, tool: null, fitted: true, sheet: null, pending: null, paintFx: false });
    renameOpen(doc.name);
    return true;
  } catch {
    notify('Could not open that file.');
    return false;
  } finally {
    useMix.setState({ busy: null });
  }
}

export function chooseProjectFile(): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.json,application/json';
  input.style.cssText = 'position:fixed;left:-9999px;opacity:0';
  input.onchange = () => {
    const f = input.files?.[0];
    input.remove();
    if (f) void openProjectFile(f);
  };
  document.body.appendChild(input);
  input.click();
}

// --- Expand ------------------------------------------------------------------------------------------

/** A better filler, when one has been installed and chosen (see Settings). Takes the picture and one byte per pixel (above 127 = fill). */
type Filler = (image: ImageData, hole: Uint8Array) => Promise<{ data: ImageData; x: number; y: number }>;
export const fillProvider: { fill: Filler | null; expand: Filler | null } = { fill: null, expand: null };

const EXPAND_LIMIT = 4096;

/**
 * Expand: make a photo bigger on every side by `amount` (0.05 to 0.5 of its size) and fill the
 * new edges from what is already there. The canvas grows with it, and everything keeps its place.
 */
export async function expandPicture(amount: number, id = mix().sel): Promise<void> {
  const doc = currentDoc();
  const l = getLayer(doc, id);
  const src = l && getCanvas(l.src);
  if (!doc || !l || !src) return;
  if (l.kind !== 'photo') return notify('Pick a photo layer to expand.');
  let mx = Math.round(l.w * amount);
  let my = Math.round(l.h * amount);
  const room = Math.min((EXPAND_LIMIT - l.w) / 2, (EXPAND_LIMIT - l.h) / 2);
  if (room < 8) return notify('This photo is already as big as it can get here.');
  if (mx > room || my > room) {
    const k = room / Math.max(mx, my);
    mx = Math.floor(mx * k);
    my = Math.floor(my * k);
  }
  const w = l.w + mx * 2;
  const h = l.h + my * 2;
  useMix.setState({ busy: { text: 'Expanding…', progress: 0 } });
  try {
    const big = makeCanvas(w, h);
    const g = big.getContext('2d', { willReadFrequently: true })!;
    // The new edges start as the photo stretched to the new size: solid (a filler changes color, never
    // see-through-ness), and a fair first guess. The photo itself then sits in the middle, untouched.
    g.drawImage(src, 0, 0, w, h);
    g.drawImage(src, mx, my);
    const hole = new Uint8ClampedArray(w * h).fill(255);
    for (let y = my; y < my + l.h; y++) hole.fill(0, y * w + mx, y * w + mx + l.w);
    let region: { data: ImageData; x: number; y: number } | null;
    const dst = uid('i');
    if (fillProvider.expand) region = await fillProvider.expand(g.getImageData(0, 0, w, h), Uint8Array.from(hole));
    else {
      // The built-in filler works from a stored picture: the bigger, still empty one goes in first.
      const tmp = createAsset('image', copyCanvas(big), false);
      region = await fill(tmp, dst, hole, (progress) => useMix.setState({ busy: { text: 'Expanding…', progress } }));
    }
    if (!region) return notify('Nothing to expand.');
    g.putImageData(region.data, region.x, region.y);
    // Whatever the filler did, the photo itself is put back exactly.
    g.drawImage(src, mx, my);
    createAsset('image', big, assetInfo(l.src)?.opaque ?? false, dst);
    // A cut-out or a brushed look keeps its place: the new edges count as kept, and untouched by the look.
    const grow = (maskId: string | null, kept: boolean): string | null => {
      const m = maskId ? getCanvas(maskId) : undefined;
      if (!m) return null;
      const c = makeCanvas(w, h);
      const cg = c.getContext('2d')!;
      if (kept) {
        cg.fillStyle = '#fff';
        cg.fillRect(0, 0, w, h);
        cg.clearRect(mx, my, l.w, l.h);
      }
      cg.drawImage(m, mx, my, l.w, l.h);
      return createAsset('mask', c);
    };
    const now = currentDoc();
    const cur = getLayer(now, l.id);
    if (!now || !cur) return;
    // The canvas grows by what the photo gained on screen, and every layer moves in by the same.
    const dx = Math.round(mx * cur.scale);
    const dy = Math.round(my * cur.scale);
    const layers = now.layers.map((x) => {
      const moved = { ...x, x: x.x + dx, y: x.y + dy };
      return x.id === cur.id ? { ...moved, src: dst, w, h, mask: grow(cur.mask, true), fxMask: grow(cur.fxMask, false) } : moved;
    });
    commit({ ...now, w: now.w + dx * 2, h: now.h + dy * 2, crop: null, layers, updatedAt: Date.now() });
    useMix.setState({ fitted: true });
  } catch (err) {
    // A downloaded tool says what went wrong in words fit to show.
    notify((err as { code?: string }).code ? (err as Error).message : 'Could not expand that far. Try a smaller amount.');
  } finally {
    useMix.setState({ busy: null });
  }
}
