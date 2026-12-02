/**
 * Generative tools, the editor's side. Desktop app only: the models (5 to 10 GB each) run in a
 * program that ships with the app (see `desktop/src/generative.js`), and this file talks to it
 * through the app's side door. A browser never loads any of it.
 *
 * Everything a model does here is one of two jobs: make a picture from words, or change a
 * picture by words. Filling, expanding and cutting out by text are the second kind with the
 * picture prepared first (the area to fill is marked on it) and the answer used in part (only
 * the marked pixels, or only its transparency).
 */
import { mix } from '../state/store';
import { nativeGet, nativePost } from './desktop';
import { ExtrasError, type ExtrasErrorCode } from './errors';
import { cropFor, holeBounds, pasteFill, prepareFill, type Rect } from './fill';

export type GenCan = 'generate' | 'edit' | 'fill' | 'cutout';

export interface GenModel {
  id: string;
  name: string;
  by: string;
  gives: string;
  licence: string;
  licenceUrl: string;
  /** True for a model whose licence limits what it may be used for (shown before downloading). */
  restricted: boolean;
  can: GenCan[];
  steps: number;
  fixedSteps: boolean;
  cfg: number;
  /** All its files for the current settings are on the disk. */
  installed: boolean;
  /** Bytes of it on the disk, and bytes still to download for the current settings. */
  bytes: number;
  size: number;
  need: number;
  downloading?: number;
  error?: string;
}

export interface GenSettings {
  precision: 'q4' | 'q8' | 'full';
  encoder: 'q4' | 'q8';
  memory: 'fit' | 'card' | 'encoder-cpu' | 'cpu';
  maxVram: number;
  threads: number;
  perModel: Record<string, { steps?: number; cfg?: number }>;
  size: number;
  extra: string;
}

export interface GenStatus {
  /** False when this build of the app came without the runner. */
  runner: boolean;
  folder: string;
  settings: GenSettings;
  defaults: GenSettings;
  busy: boolean;
  /** Bytes of files on the disk that no installed model uses at the current settings. */
  spare: number;
  models: GenModel[];
}

export interface GenProgress {
  running: boolean;
  stage?: 'loading' | 'steps' | 'finishing';
  fraction?: number;
  seconds?: number;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export const genStatus = (): Promise<GenStatus> => nativeGet<GenStatus>('gen');
export const genRemove = (id: string): Promise<unknown> => nativePost(`gen/remove?id=${encodeURIComponent(id)}`);
export const genTidy = (): Promise<unknown> => nativePost('gen/tidy');

/** The job this page has running (or is about to send), and whether Stop was pressed for the work in hand. */
let ticket = '';
let stopAsked = false;

/** Call when a piece of work starts (one press of Generate, Fill, Cut out), so an old Stop does not end it. */
export function genFresh(): void {
  stopAsked = false;
}

/**
 * Stop the work in hand. Safe at any moment: before the job is sent it is never sent; while it
 * is on its way the app is told its ticket and refuses it; while it runs it is ended.
 */
export function genStop(): Promise<unknown> {
  stopAsked = true;
  return ticket ? nativePost(`gen/stop?job=${ticket}`) : Promise.resolve();
}
export const genOpenLog = (): Promise<unknown> => nativePost('gen/log');

async function failure(res: Response): Promise<never> {
  let code: ExtrasErrorCode = 'failed';
  let message = `The desktop app answered ${res.status}.`;
  try {
    const data = (await res.json()) as { code?: ExtrasErrorCode; error?: string };
    if (data.code) code = data.code;
    if (data.error) message = data.error;
  } catch {
    /* not JSON */
  }
  throw new ExtrasError(code, message);
}

export async function genSetSettings(change: Partial<GenSettings>): Promise<GenStatus> {
  const res = await fetch('/_native/gen/settings', { method: 'POST', body: JSON.stringify(change), headers: { 'content-type': 'application/json' }, cache: 'no-store' });
  if (!res.ok) await failure(res);
  return (await res.json()) as GenStatus;
}

/** Download a model's missing files. Resolves when it is installed; abort `signal` to stop (it carries on later). */
export async function genInstall(id: string, onProgress?: (fraction: number) => void, signal?: AbortSignal): Promise<void> {
  const q = `id=${encodeURIComponent(id)}`;
  const stop = (): void => void nativePost(`gen/cancel?${q}`).catch(() => undefined);
  if (signal?.aborted) throw new ExtrasError('cancelled', 'Download stopped.');
  signal?.addEventListener('abort', stop, { once: true });
  try {
    await nativePost(`gen/install?${q}`);
    for (;;) {
      const m = (await genStatus()).models.find((x) => x.id === id);
      if (m?.installed && m.downloading === undefined) break;
      if (m?.downloading === undefined) {
        if (signal?.aborted) throw new ExtrasError('cancelled', 'Download stopped.');
        throw new ExtrasError('download-failed', m?.error ?? 'Download failed. Try again; it carries on where it stopped.');
      }
      onProgress?.(m.downloading);
      await sleep(400);
    }
    onProgress?.(1);
  } finally {
    signal?.removeEventListener('abort', stop);
  }
}

interface Job {
  kind: 'generate' | 'edit';
  prompt: string;
  width: number;
  height: number;
  seed?: number;
}

/** Run one job and return the PNG the model made. `onProgress` hears how it is going, about twice a second. */
export async function genRun(model: string, job: Job, refs: Blob[], onProgress?: (p: GenProgress) => void): Promise<Blob> {
  const stopped = (): ExtrasError => new ExtrasError('cancelled', 'Stopped.');
  if (stopAsked) throw stopped();
  const mine = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  ticket = mine;
  const parts = await Promise.all(refs.map((b) => b.arrayBuffer()));
  const head = new TextEncoder().encode(JSON.stringify({ ...job, refs: parts.map((p) => p.byteLength) }));
  const body = new Uint8Array(4 + head.length + parts.reduce((n, p) => n + p.byteLength, 0));
  new DataView(body.buffer).setUint32(0, head.length, true);
  body.set(head, 4);
  let at = 4 + head.length;
  for (const p of parts) {
    body.set(new Uint8Array(p), at);
    at += p.byteLength;
  }
  let done = false;
  void (async () => {
    while (!done) {
      await sleep(500);
      if (done) break;
      const p = await nativeGet<GenProgress>('gen/progress').catch(() => null);
      if (p?.running && !done) onProgress?.(p);
    }
  })();
  try {
    if (stopAsked) throw stopped();
    const res = await fetch(`/_native/gen/run?id=${encodeURIComponent(model)}&job=${mine}`, { method: 'POST', body, cache: 'no-store' });
    if (!res.ok) await failure(res);
    return await res.blob();
  } finally {
    done = true;
    if (ticket === mine) ticket = '';
  }
}

// --- Which model ------------------------------------------------------------------------------

/**
 * The model a job should use: the one chosen for the current quality (Quick or High quality)
 * when it is installed and can do the job, else any installed one that can.
 */
export async function modelFor(can: GenCan): Promise<GenModel> {
  const s = mix();
  const status = await genStatus();
  if (!status.runner) throw new ExtrasError('failed', 'This build of the app has no generative runner.');
  const able = status.models.filter((m) => m.installed && m.can.includes(can));
  const wanted = s.genQuality === 'best' ? s.genBest : s.genQuick;
  const pick = able.find((m) => m.id === wanted) ?? able[0];
  if (pick) return pick;
  if (can === 'cutout') throw new ExtrasError('not-installed', 'Cutting out by text needs Qwen-Image 2.1. Download it in Settings › Generative.');
  throw new ExtrasError('not-installed', 'Download a generative model in Settings › Generative first.');
}

// --- Pictures in and out ----------------------------------------------------------------------

function canvasOf(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

const pngOf = (c: HTMLCanvasElement): Promise<Blob> =>
  new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new ExtrasError('failed', 'Could not prepare the picture.'))), 'image/png'));

/** A copy of `source` no larger than the size the models work at. */
function shrunk(source: CanvasImageSource & { width: number; height: number }, max: number): HTMLCanvasElement {
  const k = Math.min(1, max / Math.max(source.width, source.height));
  const c = canvasOf(source.width * k, source.height * k);
  const g = c.getContext('2d')!;
  g.imageSmoothingQuality = 'high';
  g.drawImage(source, 0, 0, c.width, c.height);
  return c;
}

/** The model's answer drawn at a given size. */
async function drawn(answer: Blob, w: number, h: number): Promise<HTMLCanvasElement> {
  const bitmap = await createImageBitmap(answer);
  const c = canvasOf(w, h);
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.imageSmoothingQuality = 'high';
  g.drawImage(bitmap, 0, 0, c.width, c.height);
  bitmap.close();
  return c;
}

export type Report = (p: GenProgress) => void;

/** A new picture from words. `shape` is width over height. */
export async function generatePicture(prompt: string, shape: number, onProgress?: Report): Promise<Blob> {
  const model = await modelFor('generate');
  const { size } = (await genStatus()).settings;
  const width = shape >= 1 ? size : Math.round(size * shape);
  const height = shape >= 1 ? Math.round(size / shape) : size;
  return genRun(model.id, { kind: 'generate', prompt, width, height }, [], onProgress);
}

/** A picture changed by words. The answer comes back at the picture's own size. */
export async function editPicture(source: HTMLCanvasElement, prompt: string, onProgress?: Report): Promise<HTMLCanvasElement> {
  const model = await modelFor('edit');
  const ref = shrunk(source, (await genStatus()).settings.size);
  const answer = await genRun(model.id, { kind: 'edit', prompt, width: ref.width, height: ref.height }, [await pngOf(ref)], onProgress);
  return drawn(answer, source.width, source.height);
}

/** What a model is told when asked to fill. Each model was tried with both ways of showing the area; see generative-smoke in CI. */
export const FILL_WORDS = {
  remove: 'Remove everything inside the red marked area and fill it with the background that belongs there, matching the surroundings. Remove the red marking.',
  add: (what: string): string => `Inside the red marked area, put: ${what}. Keep everything else the same. Remove the red marking.`,
  expand: 'Extend the picture into the flat grey areas, continuing the scene naturally. Keep everything else the same.',
  expandWith: (what: string): string => `Extend the picture into the flat grey areas with: ${what}. Keep everything else the same.`,
};

/**
 * Fill the marked part of a photo with what the words ask for (or, with no words, with what
 * belongs behind it). `hole` has one byte per pixel; above 127 means fill. Only the marked
 * pixels, and a thin seam around them, change. With `expand` the marks are the empty edges of
 * a picture made larger, and the whole picture is shown to the model.
 */
export async function fillByWords(image: ImageData, hole: Uint8Array | Uint8ClampedArray, what: string, onProgress?: Report, expand = false): Promise<{ data: ImageData; x: number; y: number }> {
  const { width: w, height: h } = image;
  const bounds = holeBounds(hole, w, h);
  if (!bounds) throw new ExtrasError('nothing-marked', 'Nothing is marked to fill.');
  const model = await modelFor('fill');
  const crop: Rect = expand ? { x: 0, y: 0, w, h } : cropFor(bounds, w, h);
  const rgba = new Uint8ClampedArray(image.data);
  const job = prepareFill(rgba, hole, w, crop);
  if (!job) throw new ExtrasError('nothing-marked', 'Nothing is marked to fill.');

  // The piece of the photo the model sees, with the area to fill shown on it.
  const piece = canvasOf(crop.w, crop.h);
  const pg = piece.getContext('2d', { willReadFrequently: true })!;
  pg.putImageData(image, -crop.x, -crop.y);
  const shown = pg.getImageData(0, 0, crop.w, crop.h);
  for (let i = 0; i < job.made.length; i++) {
    if (!job.made[i]) continue;
    const p = i * 4;
    if (expand) {
      shown.data[p] = shown.data[p + 1] = shown.data[p + 2] = 128;
    } else {
      // Red, part see-through, so the model still sees what it is asked to take away.
      shown.data[p] = Math.round(shown.data[p] * 0.45 + 255 * 0.55);
      shown.data[p + 1] = Math.round(shown.data[p + 1] * 0.45);
      shown.data[p + 2] = Math.round(shown.data[p + 2] * 0.45);
    }
    shown.data[p + 3] = 255;
  }
  pg.putImageData(shown, 0, 0);
  const ref = shrunk(piece, (await genStatus()).settings.size);
  const words = what.trim();
  const prompt = expand ? (words ? FILL_WORDS.expandWith(words) : FILL_WORDS.expand) : words ? FILL_WORDS.add(words) : FILL_WORDS.remove;
  const answer = await genRun(model.id, { kind: 'edit', prompt, width: ref.width, height: ref.height }, [await pngOf(ref)], onProgress);

  // Only the marked pixels are taken from the answer, with the same soft seam Smart fill uses.
  const back = await drawn(answer, crop.w, crop.h);
  const px = back.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, crop.w, crop.h).data;
  const n = crop.w * crop.h;
  const planes = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) planes[c * n + i] = px[i * 4 + c];
  pasteFill(rgba, w, job, planes, crop.w, crop.h);
  const { changed } = job;
  const out = new Uint8ClampedArray(changed.w * changed.h * 4);
  for (let y = 0; y < changed.h; y++) {
    const from = ((changed.y + y) * w + changed.x) * 4;
    out.set(rgba.subarray(from, from + changed.w * 4), y * changed.w * 4);
  }
  return { data: new ImageData(out, changed.w, changed.h), x: changed.x, y: changed.y };
}

/** How Qwen-Image is asked for a picture with a see-through background (its makers' wording). */
export const CUTOUT_WORDS = (what: string): string => `This is an RGBA image with transparency. Extract ${what} from the photograph. The image has alpha channel and the background is transparent.`;

/**
 * Cut out by words: the model returns the photo with everything but `what` see-through, and
 * only that transparency is used, as a mask over the photo's own pixels.
 */
export async function cutoutByWords(image: ImageData, what: string, onProgress?: Report): Promise<{ mask: Uint8Array; w: number; h: number }> {
  const model = await modelFor('cutout');
  const { width: w, height: h } = image;
  const full = canvasOf(w, h);
  full.getContext('2d')!.putImageData(image, 0, 0);
  const ref = shrunk(full, (await genStatus()).settings.size);
  const answer = await genRun(model.id, { kind: 'edit', prompt: CUTOUT_WORDS(what.trim() || 'the main subject'), width: ref.width, height: ref.height }, [await pngOf(ref)], onProgress);
  const back = await drawn(answer, w, h);
  const px = back.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, w, h).data;
  const mask = new Uint8Array(w * h);
  let clear = 0;
  let solid = 0;
  for (let i = 0; i < mask.length; i++) {
    const a = px[i * 4 + 3];
    mask[i] = a;
    if (a < 16) clear++;
    else if (a > 240) solid++;
  }
  if (clear < mask.length * 0.01) throw new ExtrasError('no-subject', 'The model kept the whole photo. Say what to keep in other words.');
  if (solid < mask.length * 0.002) throw new ExtrasError('no-subject', 'Nothing like that was found in this photo.');
  return { mask, w, h };
}
