/** The packs and the runtime, as pinned in packs.json (which `scripts/fetch-extras.mjs` reads too). */
import pins from './packs.json';
import type { PinnedFile } from './parts';

export type PackId = 'select-subject' | 'smart-fill';

/** One optional tool. */
export interface Pack {
  id: PackId;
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
}

interface PinnedPack extends Omit<Pack, 'bytes'> {
  files: PinnedFile[];
}

const pinned = pins.packs as PinnedPack[];
const sum = (files: PinnedFile[]): number => files.reduce((n, f) => n + f.bytes, 0);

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

/** Every pinned file, for telling current downloads from left-overs. */
export function allFiles(): PinnedFile[] {
  return [...VARIANTS.flatMap(runtimeFiles), ...pinned.flatMap((p) => p.files)];
}
