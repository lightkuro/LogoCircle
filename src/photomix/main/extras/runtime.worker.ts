/// <reference lib="webworker" />
/**
 * Runs the packs' models, off the page so it stays responsive.
 *
 * The runtime is ONNX Runtime Web. Its script and WebAssembly are not part of the app's
 * bundle: they are downloaded with the first pack, checked against their pinned SHA-256, kept
 * in the browser's storage and started from there. So this worker costs nothing until a tool
 * is used, and an installed tool works offline.
 *
 * One model is held at a time; the page stops this worker when it has been idle for a while,
 * which is what gives the memory back. A model runs on WebGPU where the browser offers it and the WebGPU
 * build was downloaded, and on WebAssembly otherwise (with threads when the page is
 * cross-origin isolated, on one thread when it is not).
 */
import type { InferenceSession, Tensor, TensorConstructor, Env } from 'onnxruntime-web';
import { ExtrasError, errorToData, type ExtrasErrorCode } from './errors';
import { FILL_SIZE, cropFor, pasteFill, planRegions, prepareFill, union, type Rect } from './fill';
import { VARIANTS, packFiles, runtimeFiles, type Variant } from './packs';
import { isWhole, openStore, readFile, storedKeys } from './store';
import { SUBJECT_SIZE, subjectInput, subjectMask } from './subject';

export type Tool = 'subject' | 'fill';

export type RuntimeRequest =
  | { id: number; type: 'subject'; w: number; h: number; rgba: ArrayBuffer; wasmOnly: boolean }
  | { id: number; type: 'fill'; w: number; h: number; rgba: ArrayBuffer; hole: ArrayBuffer; wasmOnly: boolean };

/** What ran the last job. */
export interface RunInfo {
  backend: 'webgpu' | 'wasm';
  threads: number;
  /** Milliseconds spent starting the runtime and loading the model (0 when both were ready). */
  loadMs: number;
  /** Milliseconds the model itself ran. */
  runMs: number;
}

export type RuntimeReply =
  /** Progress moves from `progress` towards `to` over about `ms` milliseconds. */
  | { id: number; progress: number; to: number; ms: number }
  | { id: number; ok: true; type: 'mask'; mask: ArrayBuffer; w: number; h: number; info: RunInfo }
  | { id: number; ok: true; type: 'region'; data: ArrayBuffer; x: number; y: number; w: number; h: number; info: RunInfo }
  | { id: number; ok: false; code: ExtrasErrorCode; error: string };

interface Ort {
  env: Env;
  InferenceSession: { create(model: Uint8Array, options?: InferenceSession.SessionOptions): Promise<InferenceSession> };
  Tensor: TensorConstructor;
}

const MODEL: Record<Tool, { pack: string; options: InferenceSession.SessionOptions }> = {
  subject: { pack: 'select-subject', options: {} },
  // The fill model stores its weights as small integers; this turns them back into floats once, at load.
  fill: { pack: 'smart-fill', options: { extra: { session: { disable_quant_qdq: '1' } } } },
};
/** First guesses at how long a model takes to load and to run, in milliseconds, until it has been timed here. */
const GUESS: Record<Tool, { load: number; run: Record<'webgpu' | 'wasm', number> }> = {
  subject: { load: 1500, run: { webgpu: 1500, wasm: 9000 } },
  fill: { load: 9000, run: { webgpu: 2500, wasm: 12000 } },
};

const scope = self as unknown as DedicatedWorkerGlobalScope;
const threads = scope.crossOriginIsolated ? Math.max(1, Math.min(4, navigator.hardwareConcurrency || 1)) : 1;

let ort: Ort | null = null;
let variant: Variant | null = null;
/** Set when WebGPU failed here once: WebAssembly from then on. */
let gpuBroken = false;
let held: { tool: Tool; backend: 'webgpu' | 'wasm'; session: InferenceSession } | null = null;
const timed: Partial<Record<string, number>> = {};

async function gpuWorks(): Promise<boolean> {
  try {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter: () => Promise<unknown> } }).gpu;
    return !!gpu && !!(await gpu.requestAdapter());
  } catch {
    return false;
  }
}

async function startRuntime(): Promise<Ort> {
  if (ort) return ort;
  const cache = await openStore();
  const keys = await storedKeys(cache);
  const stored = VARIANTS.find((v) => runtimeFiles(v).every((f) => isWhole(keys, f)));
  if (!stored) throw new ExtrasError('not-installed', 'Download is incomplete. Download it again in Settings.');
  const [script, binary] = runtimeFiles(stored);
  const code = await readFile(cache, script);
  const wasm = await readFile(cache, binary);
  // The script was checked against its pinned SHA-256 when it was downloaded.
  const url = URL.createObjectURL(new Blob([code as BlobPart], { type: 'text/javascript' }));
  const mod = (await import(/* @vite-ignore */ url)) as Ort;
  mod.env.wasm.wasmBinary = wasm.buffer as ArrayBuffer;
  mod.env.wasm.numThreads = threads;
  mod.env.wasm.proxy = false;
  mod.env.logLevel = 'error';
  variant = stored;
  ort = mod;
  return mod;
}

async function release(): Promise<void> {
  const h = held;
  held = null;
  await h?.session.release().catch(() => undefined);
}

async function sessionFor(tool: Tool, wasmOnly: boolean): Promise<NonNullable<typeof held>> {
  const rt = await startRuntime();
  const backend = variant === 'webgpu' && !wasmOnly && !gpuBroken && (await gpuWorks()) ? 'webgpu' : 'wasm';
  if (held && held.tool === tool && held.backend === backend) return held;
  await release();
  const cache = await openStore();
  const model = await readFile(cache, packFiles(MODEL[tool].pack)[0]);
  const create = (ep: 'webgpu' | 'wasm'): Promise<InferenceSession> => rt.InferenceSession.create(model, { ...MODEL[tool].options, executionProviders: [ep], graphOptimizationLevel: 'all' });
  if (backend === 'webgpu') {
    try {
      held = { tool, backend, session: await create('webgpu') };
      return held;
    } catch {
      gpuBroken = true;
    }
  }
  held = { tool, backend: 'wasm', session: await create('wasm') };
  return held;
}

function allFinite(data: Float32Array): boolean {
  for (let i = 0; i < data.length; i += 997) if (!Number.isFinite(data[i])) return false;
  return true;
}

/** Run the held model; if WebGPU fails or answers with nonsense, once more on WebAssembly. */
async function run(tool: Tool, wasmOnly: boolean, feeds: (rt: Ort, s: InferenceSession) => Record<string, Tensor>, info: RunInfo): Promise<Float32Array> {
  for (;;) {
    const t0 = performance.now();
    const h = await sessionFor(tool, wasmOnly);
    info.loadMs += performance.now() - t0;
    info.backend = h.backend;
    info.threads = h.backend === 'wasm' ? threads : 1;
    try {
      const t1 = performance.now();
      const out = await h.session.run(feeds(ort as Ort, h.session), [h.session.outputNames[0]]);
      const data = out[h.session.outputNames[0]].data as Float32Array;
      const ms = performance.now() - t1;
      if (!allFinite(data)) throw new Error('the model answered with numbers that are not numbers');
      info.runMs += ms;
      timed[`${tool}/${h.backend}`] = ms;
      return data;
    } catch (e) {
      if (h.backend !== 'webgpu') throw e;
      gpuBroken = true;
    }
  }
}

function expect(tool: Tool, wasmOnly: boolean): { load: number; run: number } {
  const backend = variant === 'webgpu' && !wasmOnly && !gpuBroken ? 'webgpu' : 'wasm';
  const ready = held?.tool === tool;
  return { load: ready ? 0 : GUESS[tool].load + (ort ? 0 : 800), run: timed[`${tool}/${backend}`] ?? GUESS[tool].run[backend] * (backend === 'wasm' && threads === 1 ? 2.5 : 1) };
}

type Result = Extract<RuntimeReply, { ok: true }>;

async function subject(req: Extract<RuntimeRequest, { type: 'subject' }>): Promise<Result> {
  const { id, w, h } = req;
  const rgba = new Uint8ClampedArray(req.rgba);
  const info: RunInfo = { backend: 'wasm', threads, loadMs: 0, runMs: 0 };
  const guess = expect('subject', req.wasmOnly);
  scope.postMessage({ id, progress: 0, to: 0.9, ms: guess.load + guess.run + 300 } satisfies RuntimeReply);
  const input = subjectInput(rgba, w, h);
  const prob = await run('subject', req.wasmOnly, (rt, s) => ({ [s.inputNames[0]]: new rt.Tensor('float32', input, [1, 3, SUBJECT_SIZE, SUBJECT_SIZE]) }), info);
  scope.postMessage({ id, progress: 0.9, to: 1, ms: 400 } satisfies RuntimeReply);
  const mask = subjectMask(prob, rgba, w, h);
  if (!mask) throw new ExtrasError('no-subject', 'No clear subject found in this photo.');
  return { id, ok: true, type: 'mask', mask: mask.buffer as ArrayBuffer, w, h, info };
}

async function fill(req: Extract<RuntimeRequest, { type: 'fill' }>): Promise<Result> {
  const { id, w, h } = req;
  const rgba = new Uint8ClampedArray(req.rgba);
  const left = new Uint8Array(req.hole);
  const regions = planRegions(left, w, h);
  if (regions.length === 0) throw new ExtrasError('nothing-marked', 'Nothing is marked to fill.');
  const info: RunInfo = { backend: 'wasm', threads, loadMs: 0, runMs: 0 };
  let changed: Rect | null = null;
  const n = FILL_SIZE * FILL_SIZE;
  for (let i = 0; i < regions.length; i++) {
    const crop = cropFor(regions[i], w, h);
    // Earlier pieces may already have filled these marks.
    const job = prepareFill(rgba, left, w, crop);
    const guess = expect('fill', req.wasmOnly);
    scope.postMessage({ id, progress: i / regions.length, to: (i + 0.95) / regions.length, ms: guess.load + guess.run + 200 } satisfies RuntimeReply);
    if (!job) continue;
    const answer = await run(
      'fill',
      req.wasmOnly,
      (rt) => ({ image: new rt.Tensor('float32', job.image, [1, 3, FILL_SIZE, FILL_SIZE]), mask: new rt.Tensor('float32', job.mask, [1, 1, FILL_SIZE, FILL_SIZE]) }),
      info,
    );
    if (answer.length !== n * 3) throw new Error('the fill model answered with an unexpected size');
    pasteFill(rgba, w, job, answer);
    for (let y = crop.y; y < crop.y + crop.h; y++) left.fill(0, y * w + crop.x, y * w + crop.x + crop.w);
    changed = changed ? union(changed, job.changed) : job.changed;
  }
  if (!changed) throw new ExtrasError('nothing-marked', 'Nothing is marked to fill.');
  const out = new Uint8ClampedArray(changed.w * changed.h * 4);
  for (let y = 0; y < changed.h; y++) {
    const from = ((changed.y + y) * w + changed.x) * 4;
    out.set(rgba.subarray(from, from + changed.w * 4), y * changed.w * 4);
  }
  return { id, ok: true, type: 'region', data: out.buffer, x: changed.x, y: changed.y, w: changed.w, h: changed.h, info };
}

// One job at a time: the model and its memory are shared.
let queue: Promise<void> = Promise.resolve();

scope.onmessage = (e: MessageEvent<RuntimeRequest>) => {
  const req = e.data;
  queue = queue.then(async () => {
    try {
      const reply = req.type === 'subject' ? await subject(req) : await fill(req);
      scope.postMessage(reply, [reply.type === 'mask' ? reply.mask : reply.data]);
    } catch (err) {
      const { code, message } = errorToData(err);
      scope.postMessage({ id: req.id, ok: false, code, error: message } satisfies RuntimeReply);
    }
  });
};
