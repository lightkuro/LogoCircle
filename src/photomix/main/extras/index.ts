/**
 * Extras: optional tools for PhotoCircle Mix that people download if they want them.
 *
 * This file is all the editor needs. It lists the packs, downloads them into the browser's
 * storage, says what is installed, and runs the tools. Nothing here fetches a model or the
 * runtime until a pack is installed, and nothing starts the runtime's worker until a tool is
 * used. Photos never leave the device: a tool gets its pixels through a worker on this page.
 *
 * Downloads come from this site when the build put the files here (see
 * `scripts/fetch-extras.mjs`), and otherwise from the pinned source. Either way every part is
 * checked against its pinned size and SHA-256 before it is kept.
 *
 * In the desktop app the same calls go to the app instead (see `desktop.ts`): it keeps the
 * files in a folder on the computer and runs the models natively, so nothing here touches the
 * browser's storage or the browser runtime.
 */
import { checkBytes } from './checksum';
import { DESKTOP, nativePacks, nativePost, type NativePack } from './desktop';
import { ExtrasError } from './errors';
import { PACKS, RUNTIME, VARIANTS, allFiles, packFiles, runtimeFiles, type Pack, type PackId, type Variant } from './packs';
import { EMPTY_MANIFEST, allLocal, outsideHost, parseManifest, partSource, planParts, type Manifest, type Part, type PinnedFile } from './parts';
import { clearStore, deleteFile, dropLeftovers, hasPart, isWhole, openStore, peekStore, putPart, storedBytes, storedKeys } from './store';
import { runFill, runSubject, stopRuntime } from './client';

export { DESKTOP, PACKS, RUNTIME, ExtrasError };
export { applyUpdate, cancelUpdate, checkUpdate, nativeInfo, startUpdate, updateStatus, type NativeInfo, type UpdateCheck, type UpdateStatus } from './desktop';
export type { Pack, PackId, Variant };
export type { ExtrasErrorCode } from './errors';
export { backend, lastRun, nativeGpu, releaseExtras, setBackend, setNativeGpu, type Backend } from './client';
export type { RunInfo } from './runtime.worker';

/** Where the build puts the files, and its list of them. */
const BASE = '/photomix/extras/';
const MANIFEST_URL = `${BASE}manifest.json`;
/** Parts downloaded at once. */
const PARALLEL = 3;
/** Tries per part before a download gives up. */
const TRIES = 3;

export interface PackState {
  /** True when the tool can be used: all its files and a runtime are stored. */
  installed: boolean;
  /** Bytes of this pack stored now. More than 0 and not installed means a part-finished download, which carries on where it stopped. */
  bytes: number;
}

// --- Change notices ---------------------------------------------------------------------------

const listeners = new Set<() => void>();
const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('photomix-extras');
if (channel) channel.onmessage = () => listeners.forEach((fn) => fn());

function changed(): void {
  listeners.forEach((fn) => fn());
  channel?.postMessage('changed');
}

/** Call `fn` whenever a pack is installed or removed, in this tab or another. Returns a function that stops it. */
export function onPacksChanged(fn: () => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

// --- What is stored ---------------------------------------------------------------------------

function findPack(id: string): Pack {
  const pack = PACKS.find((p) => p.id === id);
  if (!pack) throw new ExtrasError('unknown-pack', `No tool called "${id}".`);
  return pack;
}

/** The build of the runtime that is stored whole, if any; WebGPU first. */
function storedVariant(keys: Set<string>): Variant | null {
  return VARIANTS.find((v) => runtimeFiles(v).every((f) => isWhole(keys, f))) ?? null;
}

/** What is installed, per pack id. Reads the browser's storage; fetches nothing. */
export async function packStatus(): Promise<Record<string, PackState>> {
  const out: Record<string, PackState> = {};
  if (DESKTOP) {
    const native = await nativePacks();
    for (const pack of PACKS) out[pack.id] = { installed: !!native[pack.id]?.installed, bytes: native[pack.id]?.bytes ?? 0 };
    return out;
  }
  const cache = await peekStore();
  const keys = await storedKeys(cache);
  if (cache) await dropLeftovers(cache, keys, allFiles()).catch(() => undefined);
  const runtime = storedVariant(keys) !== null;
  for (const pack of PACKS) {
    const files = packFiles(pack.id);
    out[pack.id] = { installed: runtime && files.every((f) => isWhole(keys, f)), bytes: files.reduce((n, f) => n + storedBytes(keys, f), 0) };
  }
  return out;
}

export interface SpaceUsed {
  /** Everything extras keep on this device, in bytes. */
  total: number;
  /** The part of `total` that is the runtime all packs share. */
  runtime: number;
  /** True when the browser promised not to clear this site's storage on its own. */
  persistent: boolean;
}

/** Space the downloads take on this device. */
export async function spaceUsed(): Promise<SpaceUsed> {
  if (DESKTOP) {
    const native = await nativePacks();
    // A folder on the computer: nothing clears it but Remove.
    return { total: Object.values(native).reduce((n, p) => n + p.bytes, 0), runtime: 0, persistent: true };
  }
  const keys = await storedKeys(await peekStore());
  const runtime = VARIANTS.flatMap(runtimeFiles).reduce((n, f) => n + storedBytes(keys, f), 0);
  const packs = PACKS.flatMap((p) => packFiles(p.id)).reduce((n, f) => n + storedBytes(keys, f), 0);
  let persistent = false;
  try {
    persistent = (await navigator.storage?.persisted?.()) ?? false;
  } catch {
    /* not known */
  }
  return { total: runtime + packs, runtime, persistent };
}

// --- Where a download comes from --------------------------------------------------------------

let manifest: Promise<Manifest> | null = null;

/** The build's list of files on this site. A site without one holds nothing; that is not an error. */
function loadManifest(): Promise<Manifest> {
  manifest ??= fetch(MANIFEST_URL, { cache: 'no-cache' })
    .then((r) => (r.ok ? r.json() : null))
    .then(parseManifest)
    .catch(() => {
      manifest = null;
      return EMPTY_MANIFEST;
    });
  return manifest;
}

async function hasWebGpu(): Promise<boolean> {
  try {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter: () => Promise<unknown> } }).gpu;
    return !!gpu && !!(await gpu.requestAdapter());
  } catch {
    return false;
  }
}

/** The build of the runtime this device should download: the one it already has, else by what the browser offers. */
async function wantedVariant(keys: Set<string>): Promise<Variant> {
  return storedVariant(keys) ?? ((await hasWebGpu()) ? 'webgpu' : 'wasm');
}

export interface DownloadPlan {
  /** Bytes still to download for this pack, the runtime included when it is not stored yet. */
  bytes: number;
  /** The part of `bytes` that is the shared runtime (0 once any pack is installed). */
  runtime: number;
  /** Null when everything comes from this site; otherwise the host the model comes from. */
  outside: string | null;
  /** False when the runtime is neither stored nor on this site, so the pack cannot be installed. */
  available: boolean;
  /** False when this browser offers no WebGPU, so the tool runs on WebAssembly, which is slower. */
  webgpu: boolean;
}

/** What installing a pack would download, and from where. Fetches only the site's small list of files. */
export async function downloadPlan(id: string): Promise<DownloadPlan> {
  const pack = findPack(id);
  if (DESKTOP) {
    const stored = (await nativePacks())[id]?.bytes ?? 0;
    const url = packFiles(id)[0]?.url;
    // The runtime is part of the app, and the files come straight from the pinned source.
    return { bytes: Math.max(0, pack.bytes - stored), runtime: 0, outside: url ? new URL(url).host : null, available: true, webgpu: true };
  }
  const m = await loadManifest();
  const keys = await storedKeys(await peekStore());
  const variant = await wantedVariant(keys);
  const rt = runtimeFiles(variant);
  const files = packFiles(id);
  const left = (fs: PinnedFile[]): number => fs.reduce((n, f) => n + f.bytes - storedBytes(keys, f), 0);
  const needed = files.filter((f) => !isWhole(keys, f));
  return {
    bytes: left(rt) + left(files),
    runtime: left(rt),
    outside: outsideHost(needed, m),
    // The runtime is only ever taken from this site.
    available: rt.every((f) => isWhole(keys, f)) || allLocal(rt, m),
    webgpu: variant === 'webgpu' && (await hasWebGpu()),
  };
}

// --- Installing -------------------------------------------------------------------------------

const cancelled = (): ExtrasError => new ExtrasError('cancelled', 'Download stopped.');

/** Fetch one part, check it, and return its bytes. `onBytes` hears of every chunk (and of bytes taken back before a retry). */
async function fetchPart(file: PinnedFile, part: Part, m: Manifest, signal: AbortSignal, onBytes: (delta: number) => void): Promise<Uint8Array> {
  const source = partSource(file, part, m, BASE);
  if (!source) throw new ExtrasError('download-failed', 'This site does not carry the runtime for extras. Try again after its next update.');
  let lastError: unknown = null;
  for (let attempt = 0; attempt < TRIES; attempt++) {
    let got = 0;
    try {
      const res = await fetch(source.url, {
        signal,
        // Checked by hash and kept in Cache Storage, so the HTTP cache would only store it twice.
        cache: 'no-store',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        headers: source.range ? { Range: source.range } : undefined,
      });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      if (source.range && res.status !== 206) throw new Error('source sent the whole file instead of one part');
      const bytes = new Uint8Array(part.bytes);
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (got + value.byteLength > part.bytes) {
          void reader.cancel();
          throw new ExtrasError('checksum', `${file.name}: larger than expected.`);
        }
        bytes.set(value, got);
        got += value.byteLength;
        onBytes(value.byteLength);
      }
      const wrong = await checkBytes(got === part.bytes ? bytes : bytes.subarray(0, got), part);
      if (wrong) throw new ExtrasError('checksum', `${file.name}: download damaged (${wrong} does not match). Try again.`);
      return bytes;
    } catch (e) {
      onBytes(-got);
      if (signal.aborted) throw cancelled();
      lastError = e;
      // A file that is not what was pinned will not get better by asking again from a source that is not this site.
      if (e instanceof ExtrasError && !source.local) break;
      await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
    }
  }
  if (lastError instanceof ExtrasError) throw lastError;
  throw new ExtrasError('download-failed', navigator.onLine === false ? 'No connection. Download carries on when you try again.' : 'Download failed. Try again; it carries on where it stopped.');
}

interface Running {
  done: Promise<void>;
  stop: AbortController;
  progress: Set<(fraction: number) => void>;
}
const running = new Map<string, Running>();

async function install(id: PackId, stop: AbortController, report: (fraction: number) => void): Promise<void> {
  const cache = await openStore();
  const keys = await storedKeys(cache);
  // Asked for when the first pack goes in, so the browser does not clear a large download when space runs low.
  if (!PACKS.some((p) => packFiles(p.id).every((f) => isWhole(keys, f)))) void navigator.storage?.persist?.().catch(() => false);
  const m = await loadManifest();
  // Progress is over the files still to finish: a new download starts at 0, a stopped one where it stopped.
  const files = [...runtimeFiles(await wantedVariant(keys)), ...packFiles(id)].filter((f) => !isWhole(keys, f));
  const total = files.reduce((n, f) => n + f.bytes, 0);
  let have = files.reduce((n, f) => n + storedBytes(keys, f), 0);
  const tick = (delta: number): void => {
    have += delta;
    report(total > 0 ? Math.max(0, Math.min(1, have / total)) : 1);
  };
  tick(0);
  const todo = files.flatMap((file) =>
    planParts(file)
      .filter((p) => !hasPart(keys, file, p.index))
      .map((part) => ({ file, part })),
  );
  let failure: unknown = null;
  const worker = async (): Promise<void> => {
    for (;;) {
      const job = todo.shift();
      if (!job || failure) return;
      try {
        if (stop.signal.aborted) throw cancelled();
        const bytes = await fetchPart(job.file, job.part, m, stop.signal, tick);
        await putPart(cache, job.file, job.part, bytes);
      } catch (e) {
        failure ??= e;
        stop.abort();
      }
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  if (failure) throw failure;
  report(1);
}

/**
 * Download a pack (and, the first time, the runtime) and keep it in the browser's storage.
 * Resolves when the tool is ready. Parts already stored are not fetched again, so a stopped or
 * failed download carries on. Abort `signal` to stop it; the promise then rejects with an
 * `ExtrasError` whose code is `cancelled`.
 */
export function installPack(id: string, onProgress?: (fraction: number) => void, signal?: AbortSignal): Promise<void> {
  const pack = findPack(id);
  if (DESKTOP) return installNative(pack.id, onProgress, signal).finally(changed);
  if (pack.needs === 'webgpu') {
    return hasWebGpu().then((ok) => {
      if (!ok) throw new ExtrasError('needs-webgpu', `${pack.name} needs WebGPU, which this browser does not offer.`);
      return startInstall(pack.id, onProgress, signal);
    });
  }
  return startInstall(pack.id, onProgress, signal);
}

function startInstall(id: PackId, onProgress?: (fraction: number) => void, signal?: AbortSignal): Promise<void> {
  let run = running.get(id);
  if (!run) {
    const stop = new AbortController();
    const progress = new Set<(fraction: number) => void>();
    const done = install(id, stop, (f) => progress.forEach((fn) => fn(f))).finally(() => {
      running.delete(id);
      changed();
    });
    run = { done, stop, progress };
    running.set(id, run);
  }
  if (onProgress) run.progress.add(onProgress);
  const { stop } = run;
  if (signal?.aborted) stop.abort();
  else signal?.addEventListener('abort', () => stop.abort(), { once: true });
  return run.done;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** The desktop app downloads to its folder; this starts it and watches until the pack is whole or the download stops. */
async function installNative(id: PackId, onProgress?: (fraction: number) => void, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw cancelled();
  const q = `id=${encodeURIComponent(id)}`;
  const stop = (): void => void nativePost(`cancel?${q}`).catch(() => undefined);
  signal?.addEventListener('abort', stop, { once: true });
  try {
    await nativePost(`install?${q}`);
    for (;;) {
      const state: NativePack | undefined = (await nativePacks())[id];
      if (state?.installed) break;
      if (state?.downloading === undefined) {
        if (signal?.aborted) throw cancelled();
        throw new ExtrasError(state?.errorCode ?? 'download-failed', state?.error ?? 'Download failed. Try again; it carries on where it stopped.');
      }
      onProgress?.(state.downloading);
      await sleep(250);
    }
    onProgress?.(1);
  } finally {
    signal?.removeEventListener('abort', stop);
  }
}

/** Delete a pack from this device. The runtime goes too when no pack is left. */
export async function removePack(id: string): Promise<void> {
  findPack(id);
  if (DESKTOP) {
    await nativePost(`remove?id=${encodeURIComponent(id)}`);
    changed();
    return;
  }
  const run = running.get(id);
  if (run) {
    run.stop.abort();
    await run.done.catch(() => undefined);
  }
  const cache = await openStore();
  for (const f of packFiles(id)) await deleteFile(cache, f);
  const keys = await storedKeys(cache);
  const anyLeft = PACKS.some((p) => packFiles(p.id).some((f) => storedBytes(keys, f) > 0));
  if (!anyLeft && running.size === 0) {
    stopRuntime();
    await clearStore();
  }
  changed();
}

// --- The tools --------------------------------------------------------------------------------

async function mustBeInstalled(id: PackId): Promise<void> {
  const pack = findPack(id);
  if (!(await packStatus())[id].installed) throw new ExtrasError('not-installed', `${pack.name} is not downloaded. Download it in Settings.`);
}

/**
 * Find the main subject of a photo. The mask has one byte per pixel of `image`: 255 on the
 * subject, 0 off it, in between along a soft edge. Rejects with an `ExtrasError`:
 * `not-installed` when the pack is not downloaded, `no-subject` when nothing stands out.
 * `pack` picks the model; the fine one and BEN3 run in the desktop app only.
 */
export async function selectSubject(
  image: ImageData,
  onProgress?: (fraction: number) => void,
  pack: Extract<PackId, 'select-subject' | 'subject-fine' | 'subject-ben3'> = 'select-subject',
): Promise<{ mask: Uint8Array; w: number; h: number }> {
  await mustBeInstalled(pack);
  return runSubject(image, onProgress, pack);
}

/**
 * Fill the marked part of a photo with made-up surroundings. `hole` has one byte per pixel of
 * `image`; above 127 means fill. Resolves with the rectangle that changed, to be drawn at
 * `x`, `y`; pixels outside the marks (and a thin seam around them) are the photo's own.
 * Rejects with an `ExtrasError`: `not-installed`, or `nothing-marked` when `hole` is empty.
 */
export async function smartFill(image: ImageData, hole: Uint8Array | Uint8ClampedArray, onProgress?: (fraction: number) => void): Promise<{ data: ImageData; x: number; y: number }> {
  await mustBeInstalled('smart-fill');
  if (hole.length !== image.width * image.height) throw new ExtrasError('failed', 'The marks do not match the photo.');
  return runFill(image, hole, onProgress);
}
