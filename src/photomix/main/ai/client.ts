/**
 * Talks to the cut-out model. It lives in a worker; if the worker cannot run it (some
 * browsers cannot give a worker the graphics it needs) it runs on the page instead.
 */
import type { MaskResult, Point } from './engine';
import type { SegReply, SegRequest } from './segment.worker';

type Engine = typeof import('./engine');
type Send = SegRequest extends infer R ? (R extends { id: number } ? Omit<R, 'id'> : never) : never;

let worker: Worker | null = null;
let local: Engine | null = null;
let ready: Promise<void> | null = null;
let seq = 0;
const waiting = new Map<number, { resolve: (r: SegReply & { ok: true }) => void; reject: (e: Error) => void }>();
let sentKey: string | null = null;

function call(msg: Send, transfer: Transferable[] = []): Promise<SegReply & { ok: true }> {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    waiting.set(id, { resolve, reject });
    worker!.postMessage({ ...msg, id }, transfer);
  });
}

function startWorker(): Promise<void> {
  worker = new Worker(new URL('./segment.worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (e: MessageEvent<SegReply>) => {
    const w = waiting.get(e.data.id);
    if (!w) return;
    waiting.delete(e.data.id);
    if (e.data.ok) w.resolve(e.data);
    else w.reject(new Error(e.data.error));
  };
  worker.onerror = () => {
    for (const w of waiting.values()) w.reject(new Error('worker-failed'));
    waiting.clear();
  };
  return call({ type: 'load' }).then(() => undefined);
}

/** Fetch and start the model. Safe to call often; resolves when a cut-out can be made. */
export function warmUp(): Promise<void> {
  ready ??= startWorker().catch(async () => {
    // On the page instead.
    worker?.terminate();
    worker = null;
    sentKey = null;
    local = await import('./engine');
    await local.load();
  });
  ready.catch(() => (ready = null));
  return ready;
}

/**
 * Find the thing at `points` (0 to 1 across the photo). `key` names the photo, and `image`
 * is asked for only when the model has not seen that photo yet.
 */
export async function cutOut(key: string, image: () => ImageData, points: Point[] | 'auto'): Promise<MaskResult> {
  await warmUp();
  if (local) {
    if (!local.hasImage(key)) local.setImage(key, image());
    return points === 'auto' ? local.autoSubject(key) : local.segment(key, points);
  }
  if (sentKey !== key) {
    await call({ type: 'image', key, image: image() });
    sentKey = key;
  }
  const r = await call(points === 'auto' ? { type: 'auto', key } : { type: 'segment', key, points });
  return { mask: r.mask!, w: r.w!, h: r.h! };
}
