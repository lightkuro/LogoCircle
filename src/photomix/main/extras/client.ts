/** The page's side of the runtime worker. The worker is started by the first tool call, not before. */
import { DESKTOP } from './desktop';
import { ExtrasError } from './errors';
import type { PackId } from './packs';
import type { RunInfo, RuntimeReply, RuntimeRequest } from './runtime.worker';

type Send = RuntimeRequest extends infer R ? (R extends { id: number } ? Omit<R, 'id'> : never) : never;
type Done = Extract<RuntimeReply, { ok: true }>;

/** `auto`: WebGPU where it works, WebAssembly otherwise. `wasm`: always WebAssembly, for devices whose WebGPU misbehaves. */
export type Backend = 'auto' | 'wasm';
const BACKEND_KEY = 'pm.extras.backend';

export function backend(): Backend {
  try {
    return localStorage.getItem(BACKEND_KEY) === 'wasm' ? 'wasm' : 'auto';
  } catch {
    return 'auto';
  }
}

/** Choose what the tools run on. Kept for the next visit. */
export function setBackend(value: Backend): void {
  try {
    if (value === 'wasm') localStorage.setItem(BACKEND_KEY, 'wasm');
    else localStorage.removeItem(BACKEND_KEY);
  } catch {
    /* not kept: private window */
  }
}

const GPU_KEY = 'pm.extras.gpu';

/** Desktop app: true when the tools should try the graphics card before the processor. Off unless turned on. */
export function nativeGpu(): boolean {
  try {
    return localStorage.getItem(GPU_KEY) === '1';
  } catch {
    return false;
  }
}

/** Desktop app: choose whether the tools try the graphics card. Kept for next time. */
export function setNativeGpu(on: boolean): void {
  try {
    if (on) localStorage.setItem(GPU_KEY, '1');
    else localStorage.removeItem(GPU_KEY);
  } catch {
    /* not kept */
  }
}

/** In a browser: WebAssembly only when asked. In the desktop app: the processor only unless the graphics card was turned on. */
const plainOnly = (): boolean => (DESKTOP ? !nativeGpu() : backend() === 'wasm');

/** The worker is stopped after this long without a job: that is the only way its memory (a gigabyte or more) goes back. */
const IDLE_MS = 120_000;

let worker: Worker | null = null;
let idle: ReturnType<typeof setTimeout> | undefined;
let seq = 0;
const waiting = new Map<number, { resolve: (r: Done) => void; reject: (e: Error) => void; progress?: (fraction: number) => void; timer?: ReturnType<typeof setInterval> }>();
let last: RunInfo | null = null;

/** What ran the most recent tool call (WebGPU or WebAssembly, threads, timings), or null before the first. */
export function lastRun(): RunInfo | null {
  return last;
}

function restAfterWork(): void {
  clearTimeout(idle);
  if (worker && waiting.size === 0) idle = setTimeout(() => waiting.size === 0 && stopWorker(), IDLE_MS);
}

function stopWorker(): void {
  clearTimeout(idle);
  worker?.terminate();
  worker = null;
}

function settle(id: number): void {
  const w = waiting.get(id);
  if (w?.timer) clearInterval(w.timer);
  waiting.delete(id);
  restAfterWork();
}

function failAll(message: string): void {
  for (const [id, w] of [...waiting]) {
    settle(id);
    w.reject(new ExtrasError('failed', message));
  }
}

function start(): Worker {
  if (worker) return worker;
  const made = new Worker(new URL('./runtime.worker.ts', import.meta.url), { type: 'module', name: 'photomix-extras' });
  made.onmessage = (e: MessageEvent<RuntimeReply>) => {
    const msg = e.data;
    const w = waiting.get(msg.id);
    if (!w) return;
    if ('progress' in msg) {
      // The model cannot say how far it is, so the bar eases towards the next mark over the time it took last time.
      if (w.timer) clearInterval(w.timer);
      const { progress: from, to, ms } = msg;
      const t0 = performance.now();
      w.progress?.(from);
      w.timer = setInterval(() => w.progress?.(from + (to - from) * (1 - Math.exp((-2.2 * (performance.now() - t0)) / Math.max(1, ms)))), 150);
      return;
    }
    settle(msg.id);
    if (msg.ok) w.resolve(msg);
    else w.reject(new ExtrasError(msg.code, msg.error));
  };
  made.onerror = () => {
    // Out of memory, most likely. A new worker starts with the next call.
    if (worker === made) stopWorker();
    else made.terminate();
    failAll('The tool stopped unexpectedly (out of memory?). Try again, or try a smaller photo.');
  };
  worker = made;
  return made;
}

function call(msg: Send, progress?: (fraction: number) => void): Promise<Done> {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    clearTimeout(idle);
    waiting.set(id, { resolve, reject, progress });
    // No transfer list: the caller's pixels are copied, never taken.
    start().postMessage({ ...msg, id });
  });
}

export async function runSubject(image: ImageData, onProgress?: (fraction: number) => void, pack: PackId = 'select-subject'): Promise<{ mask: Uint8Array; w: number; h: number }> {
  const r = await call({ type: 'subject', pack, w: image.width, h: image.height, rgba: image.data.buffer as ArrayBuffer, wasmOnly: plainOnly() }, onProgress);
  if (r.type !== 'mask') throw new ExtrasError('failed', 'Unexpected reply.');
  last = r.info;
  onProgress?.(1);
  return { mask: new Uint8Array(r.mask), w: r.w, h: r.h };
}

export async function runFill(image: ImageData, hole: Uint8Array | Uint8ClampedArray, onProgress?: (fraction: number) => void): Promise<{ data: ImageData; x: number; y: number }> {
  const marks = hole.buffer.slice(hole.byteOffset, hole.byteOffset + hole.byteLength) as ArrayBuffer;
  const r = await call({ type: 'fill', w: image.width, h: image.height, rgba: image.data.buffer as ArrayBuffer, hole: marks, wasmOnly: plainOnly() }, onProgress);
  if (r.type !== 'region') throw new ExtrasError('failed', 'Unexpected reply.');
  last = r.info;
  onProgress?.(1);
  return { data: new ImageData(new Uint8ClampedArray(r.data), r.w, r.h), x: r.x, y: r.y };
}

/**
 * Give the tools' memory back now rather than after two idle minutes (the next call starts
 * them again). Waits for a running job first. Does nothing when no tool has run.
 */
export function releaseExtras(): void {
  if (waiting.size === 0) stopWorker();
}

/** Stop the worker outright, for when its files are being deleted. */
export function stopRuntime(): void {
  stopWorker();
  failAll('The tool was removed.');
}
