/** The packs and the runtime, as pinned in packs.json (which `scripts/fetch-extras.mjs` reads too). */
import pins from './packs.json';
import type { PinnedFile } from './parts';

import { DESKTOP } from './desktop';

export type PackId = 'select-subject' | 'smart-fill' | 'subject-fine' | 'subject-ben3';
/** What a pack does: find the subject of a photo, or fill marked parts of it. */
export type PackTool = 'subject' | 'fill';

/** One optional tool. */
export interface Pack {
  id: PackId;
  tool: PackTool;
  /** Short name, as on its button. */
  name: string;
  /** One plain line on what it gives. */
  gives: string;
  /** Size of its own download in bytes (the shared runtime comes on top, once). */
  bytes: number;
  /** Licence of the model, as an SPDX name. */
  licence: string;
  /** Who made the model. */
  from: string;
  /** The model's home page. */
  link: string;
  /** Set when the tool cannot run without it. None of today's packs needs WebGPU: each also runs on WebAssembly, slower. */
  needs?: 'webgpu';
  /** Gigabytes of free memory the tool takes while it runs, when that is a lot. */
  memoryGb?: number;
  /** Set on packs that only the desktop app can run: too large, or too hungry for memory, for a browser. */
  desktopOnly?: boolean;
}

interface PinnedPack extends Omit<Pack, 'bytes'> {
  files: PinnedFile[];
}

/** Packs every browser can run. `scripts/fetch-extras.mjs` puts these, and only these, on the site. */
const webPacks = pins.packs as PinnedPack[];
/**
 * What the desktop app does differently: a pack with a browser pack's id takes its place (a
 * larger, better file of the same model), any other is a tool only the app has. These files
 * come from the pinned source and are never on the site.
 */
const desktopPacks = pins.desktop as PinnedPack[];
const pinned: PinnedPack[] = DESKTOP
  ? [...webPacks.map((p) => desktopPacks.find((d) => d.id === p.id) ?? p), ...desktopPacks.filter((d) => !webPacks.some((p) => p.id === d.id)).map((p) => ({ ...p, desktopOnly: true }))]
  : webPacks;
const sum = (files: PinnedFile[]): number => files.reduce((n, f) => n + f.bytes, 0);

/** The packs this app can run: all of them in the desktop app, the browser ones on the web. */
export const PACKS: Pack[] = pinned.map(({ files, ...pack }) => ({ ...pack, bytes: sum(files) }));

/** The files of one pack. */
export function packFiles(id: string): PinnedFile[] {
  const pack = pinned.find((p) => p.id === id);
  if (!pack) throw new Error(`unknown pack ${id}`);
  return pack.files;
}

/**
 * The runtime that runs every pack (ONNX Runtime Web), in two builds. A device downloads one:
 * `webgpu` where the browser offers WebGPU (it can also run on WebAssembly), `wasm` elsewhere.
 */
export type Variant = 'webgpu' | 'wasm';
export const VARIANTS: Variant[] = ['webgpu', 'wasm'];

export const RUNTIME = {
  name: 'ONNX Runtime Web',
  version: pins.runtime.version,
  licence: pins.runtime.licence,
  bytes: { wasm: sum(pins.runtime.variants.wasm), webgpu: sum(pins.runtime.variants.webgpu) } as Record<Variant, number>,
};

/** The files of one build of the runtime: its script first, then its WebAssembly. */
export function runtimeFiles(variant: Variant): PinnedFile[] {
  return pins.runtime.variants[variant];
}

/** Every pinned file a browser may hold, for telling current downloads from left-overs. */
export function allFiles(): PinnedFile[] {
  return [...VARIANTS.flatMap(runtimeFiles), ...webPacks.flatMap((p) => p.files)];
}
