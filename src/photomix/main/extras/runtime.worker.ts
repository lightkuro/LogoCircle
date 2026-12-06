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
 *
 * In the desktop app none of that is loaded: the model runs in the app itself (see
 * `desktop.ts`), and this worker only prepares what goes in and uses what comes out.
 */
import type { InferenceSession, Tensor, TensorConstructor, Env } from 'onnxruntime-web';
import { DESKTOP, nativeRun, type NativeFeed } from './desktop';
import { ExtrasError, errorToData, type ExtrasErrorCode } from './errors';
import { FILL_SIZE, cropFor, pasteFill, planRegions, prepareFill, union, type Rect } from './fill';
import { VARIANTS, packFiles, runtimeFiles, type PackId, type Variant } from './packs';
import { isWhole, openStore, readFile, storedKeys } from './store';
import { SUBJECT_SIZE, subjectInput, subjectMask, type SubjectModel } from './subject';

export type Tool = 'subject' | 'fill';

export type RuntimeRequest =
  | { id: number; type: 'subject'; pack: PackId; w: number; h: number; rgba: ArrayBuffer; wasmOnly: boolean }
  | { id: number; type: 'fill'; w: number; h: number; rgba: ArrayBuffer; hole: ArrayBuffer; wasmOnly: boolean };

/** What ran the last job. */
export interface RunInfo {
  /** `native` in the desktop app. */
  backend: 'webgpu' | 'wasm' | 'native';
  /** Desktop app: what ran the model there (`cpu`, or the graphics card's provider). */
  provider?: string;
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

/** What each pack's model is, and first guesses at how long it takes to load and to run (milliseconds) until it has been timed here. */
const MODEL: Record<PackId, { options: InferenceSession.SessionOptions; subject?: SubjectModel; load: number; run: Record<'webgpu' | 'wasm' | 'native', number> }> = {
  'select-subject': { options: {}, subject: 'isnet', load: 1500, run: { webgpu: 1500, wasm: 9000, native: 1200 } },
  // The fill model stores its weights as small integers; this turns them back into floats once, at load.
  // (The desktop app runs the full-precision file of the same model and needs no option.)
  'smart-fill': { options: { extra: { session: { disable_quant_qdq: '1' } } }, load: 9000, run: { webgpu: 2500, wasm: 12000, native: 2500 } },
  'subject-fine': { options: {}, subject: 'birefnet', load: 4000, run: { webgpu: 3000, wasm: 60000, native: 11000 } },
  'subject-ben3': { options: {}, subject: 'ben3', load: 3000, run: { webgpu: 4000, wasm: 110000, native: 10000 } },
};

const scope = self as unknown as DedicatedWorkerGlobalScope;
const threads = scope.crossOriginIsolated ? Math.max(1, Math.min(4, navigator.hardwareConcurrency || 1)) : 1;

let ort: Ort | null = null;
let variant: Variant | null = null;
/** Set when WebGPU failed here once: WebAssembly from then on. */
let gpuBroken = false;
let held: { pack: PackId; backend: 'webgpu' | 'wasm'; session: InferenceSession } | null = null;
/** Desktop app: the pack whose model the app holds ready, as far as this worker knows. */
let nativeHeld: PackId | null = null;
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

async function sessionFor(pack: PackId, wasmOnly: boolean): Promise<NonNullable<typeof held>> {
  const rt = await startRuntime();
  const backend = variant === 'webgpu' && !wasmOnly && !gpuBroken && (await gpuWorks()) ? 'webgpu' : 'wasm';
  if (held && held.pack === pack && held.backend === backend) return held;
  await release();
  const cache = await openStore();
  const model = await readFile(cache, packFiles(pack)[0]);
  const create = (ep: 'webgpu' | 'wasm'): Promise<InferenceSession> => rt.InferenceSession.create(model, { ...MODEL[pack].options, executionProviders: [ep], graphOptimizationLevel: 'all' });
  if (backend === 'webgpu') {
    try {
      held = { pack, backend, session: await create('webgpu') };
      return held;
    } catch {
      gpuBroken = true;
    }
  }
  held = { pack, backend: 'wasm', session: await create('wasm') };
  return held;
}

/** What `feeds` needs to build a model's inputs. In the desktop app these stand in for the runtime's own. */
interface Feeder {
  Tensor: new (type: 'float32', data: Float32Array, dims: number[]) => unknown;
}
class PlainTensor {
  constructor(
    readonly type: 'float32',
    readonly data: Float32Array,
    readonly dims: number[],
  ) {}
}

function allFinite(data: Float32Array): boolean {
  for (let i = 0; i < data.length; i += 997) if (!Number.isFinite(data[i])) return false;
  return true;
}

/**
 * Run a pack's model; `feeds` builds its inputs, named by the model's own input names (the
 * first input may be named ''). In a browser: on the held session, and if WebGPU fails or
 * answers with nonsense, once more on WebAssembly. In the desktop app: in the app, which falls
 * back from the graphics card to the processor by itself.
 */
async function run(pack: PackId, wasmOnly: boolean, feeds: (rt: Feeder, first: string) => Record<string, unknown>, info: RunInfo): Promise<Float32Array> {
  if (DESKTOP) {
    const list: NativeFeed[] = Object.entries(feeds({ Tensor: PlainTensor }, '')).map(([name, t]) => ({ name, dims: (t as PlainTensor).dims, data: (t as PlainTensor).data }));
    const { data, info: ran } = await nativeRun(pack, list, !wasmOnly);
    if (!allFinite(data)) throw new Error('the model answered with numbers that are not numbers');
    info.backend = 'native';
    info.provider = ran.provider;
    info.threads = ran.threads;
    info.loadMs += ran.loadMs;
    info.runMs += ran.runMs;
    timed[`${pack}/native`] = ran.runMs;
    nativeHeld = pack;
    return data;
  }
  for (;;) {
    const t0 = performance.now();
    const h = await sessionFor(pack, wasmOnly);
    info.loadMs += performance.now() - t0;
    info.backend = h.backend;
    info.threads = h.backend === 'wasm' ? threads : 1;
    try {
      const t1 = performance.now();
      const out = await h.session.run(feeds(ort as Ort, h.session.inputNames[0]) as Record<string, Tensor>, [h.session.outputNames[0]]);
      const data = out[h.session.outputNames[0]].data as Float32Array;
      const ms = performance.now() - t1;
      if (!allFinite(data)) throw new Error('the model answered with numbers that are not numbers');
      info.runMs += ms;
      timed[`${pack}/${h.backend}`] = ms;
      return data;
    } catch (e) {
      if (h.backend !== 'webgpu') throw e;
      gpuBroken = true;
    }
  }
}

function expect(pack: PackId, wasmOnly: boolean): { load: number; run: number } {
  const guess = MODEL[pack];
  if (DESKTOP) return { load: nativeHeld === pack ? 0 : guess.load, run: timed[`${pack}/native`] ?? guess.run.native };
  const backend = variant === 'webgpu' && !wasmOnly && !gpuBroken ? 'webgpu' : 'wasm';
  const ready = held?.pack === pack;
  return { load: ready ? 0 : guess.load + (ort ? 0 : 800), run: timed[`${pack}/${backend}`] ?? guess.run[backend] * (backend === 'wasm' && threads === 1 ? 2.5 : 1) };
}

type Result = Extract<RuntimeReply, { ok: true }>;

async function subject(req: Extract<RuntimeRequest, { type: 'subject' }>): Promise<Result> {
  const { id, w, h } = req;
  const rgba = new Uint8ClampedArray(req.rgba);
  const info: RunInfo = { backend: 'wasm', threads, loadMs: 0, runMs: 0 };
  const model = MODEL[req.pack].subject;
  if (!model) throw new ExtrasError('unknown-pack', 'That tool does not find subjects.');
  const guess = expect(req.pack, req.wasmOnly);
  scope.postMessage({ id, progress: 0, to: 0.9, ms: guess.load + guess.run + 300 } satisfies RuntimeReply);
  const input = subjectInput(rgba, w, h, model);
  const prob = await run(req.pack, req.wasmOnly, (rt, first) => ({ [first]: new rt.Tensor('float32', input, [1, 3, SUBJECT_SIZE, SUBJECT_SIZE]) }), info);
  scope.postMessage({ id, progress: 0.9, to: 1, ms: 400 } satisfies RuntimeReply);
  const mask = subjectMask(prob, rgba, w, h, model);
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
    const guess = expect('smart-fill', req.wasmOnly);
    scope.postMessage({ id, progress: i / regions.length, to: (i + 0.95) / regions.length, ms: guess.load + guess.run + 200 } satisfies RuntimeReply);
    if (!job) continue;
    const answer = await run(
      'smart-fill',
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
