/**
 * The desktop app's side door. In the desktop app the page is served from `app://`, and the
 * app answers requests under `/_native/` itself: it keeps the packs' files in a folder on the
 * computer and runs their models with the native ONNX Runtime, on every processor core and
 * without a browser's memory limit. A page in a browser never calls any of this.
 *
 * Plain `fetch` rather than a bridge object, so the tools' worker can use it too.
 */
import { ExtrasError, type ExtrasErrorCode } from './errors';

/** True in the desktop app (page and workers alike). */
export const DESKTOP = typeof location !== 'undefined' && location.protocol === 'app:';

const API = '/_native/';

/** About the app and the computer, for Settings. */
export interface NativeInfo {
  /** The desktop app's own version. */
  version: string;
  platform: string;
  /** Processor threads the models run on. */
  threads: number;
  /** Memory of the computer, in gigabytes. */
  memoryGb: number;
  /** Where the downloads are kept. */
  folder: string;
  /** What ran the last tool: `cpu`, or the graphics card's provider. Null before the first run. */
  lastRun: { pack: string; provider: string; loadMs: number; runMs: number } | null;
}

export interface NativePack {
  installed: boolean;
  /** Bytes stored now (a stopped download carries on from here). */
  bytes: number;
  /** 0 to 1 while a download runs. */
  downloading?: number;
  /** Why the last download stopped, ready to show. */
  error?: string;
  errorCode?: ExtrasErrorCode;
}

async function fail(res: Response): Promise<never> {
  let code: ExtrasErrorCode = 'failed';
  let message = `The desktop app answered ${res.status}.`;
  try {
    const data = (await res.json()) as { code?: ExtrasErrorCode; error?: string };
    if (data.code) code = data.code;
    if (data.error) message = data.error;
  } catch {
    /* not JSON: keep the plain message */
  }
  throw new ExtrasError(code, message);
}

export async function nativeGet<T>(path: string): Promise<T> {
  const res = await fetch(API + path, { cache: 'no-store' });
  if (!res.ok) await fail(res);
  return (await res.json()) as T;
}

export async function nativePost<T = unknown>(path: string): Promise<T> {
  const res = await fetch(API + path, { method: 'POST', cache: 'no-store' });
  if (!res.ok) await fail(res);
  return (await res.json()) as T;
}

export const nativeInfo = (): Promise<NativeInfo> => nativeGet<NativeInfo>('info');
export const nativePacks = (): Promise<Record<string, NativePack>> => nativeGet<Record<string, NativePack>>('packs');

/** What Check for updates found. */
export interface UpdateCheck {
  current: string;
  /** The newest published version, or null when none is published. */
  latest: string | null;
  newer: boolean;
  /** Size of the installer for this system, in bytes (0 when there is none). */
  bytes: number;
  /** The release's page on GitHub. */
  page: string | null;
  /** False when the newer release has no installer for this system. */
  installer: boolean;
}

/** Where the update's download stands. */
export interface UpdateStatus {
  downloading?: number;
  ready?: boolean;
  name?: string;
  error?: string;
}

export const checkUpdate = (): Promise<UpdateCheck> => nativeGet<UpdateCheck>('update');
export const updateStatus = (): Promise<UpdateStatus> => nativeGet<UpdateStatus>('update/status');
export const startUpdate = (): Promise<unknown> => nativePost('update/start');
export const cancelUpdate = (): Promise<unknown> => nativePost('update/cancel');
/** Start the downloaded installer. `next` says, in words, what happens now. */
export const applyUpdate = (): Promise<{ next: string; quits: boolean }> => nativePost<{ next: string; quits: boolean }>('update/apply');

/** One input of a model: its name (empty for "the first one"), its shape and its numbers. */
export interface NativeFeed {
  name: string;
  dims: number[];
  data: Float32Array;
}

/** What the app says about a run. */
export interface NativeRunInfo {
  /** What ran the model: `cpu`, or the graphics card's provider (`dml`, `webgpu`). */
  provider: string;
  threads: number;
  loadMs: number;
  runMs: number;
  dims: number[];
}

/**
 * Run a pack's model in the desktop app and return its first output.
 * The request is a small JSON header (its length first, as four bytes) followed by the inputs'
 * numbers; the answer is the output's numbers, with the details in a header.
 */
export async function nativeRun(pack: string, feeds: NativeFeed[], gpu: boolean): Promise<{ data: Float32Array; info: NativeRunInfo }> {
  const head = new TextEncoder().encode(JSON.stringify({ feeds: feeds.map((f) => ({ name: f.name, dims: f.dims, length: f.data.length })) }));
  const pad = (4 - (head.length % 4)) % 4;
  const body = new Uint8Array(4 + head.length + pad + feeds.reduce((n, f) => n + f.data.byteLength, 0));
  new DataView(body.buffer).setUint32(0, head.length + pad, true);
  body.set(head, 4);
  // Spaces after the JSON keep the numbers on a four-byte boundary.
  body.fill(32, 4 + head.length, 4 + head.length + pad);
  let at = 4 + head.length + pad;
  for (const f of feeds) {
    body.set(new Uint8Array(f.data.buffer, f.data.byteOffset, f.data.byteLength), at);
    at += f.data.byteLength;
  }
  const res = await fetch(`${API}run?pack=${encodeURIComponent(pack)}&gpu=${gpu ? 1 : 0}`, { method: 'POST', body, cache: 'no-store' });
  if (!res.ok) await fail(res);
  const info = JSON.parse(res.headers.get('x-run-info') ?? '{}') as NativeRunInfo;
  return { data: new Float32Array(await res.arrayBuffer()), info };
}
