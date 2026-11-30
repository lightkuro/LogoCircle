/**
 * How a pack's files are cut into parts, where each part comes from, and how parts are put
 * back together. No browser APIs here, so all of it can be tested.
 *
 * A file over 24 MiB is cut into 8 MiB parts: the site's host takes no file over 25 MiB, and
 * a broken download then only repeats one small part. `scripts/fetch-extras.mjs` cuts the
 * same way when it puts the files on this site.
 */

/** Files larger than this are cut into parts. */
export const SPLIT_OVER = 24 * 1024 * 1024;
/** Size of each part of a cut file (the last one is whatever is left). */
export const PART_BYTES = 8 * 1024 * 1024;

/** One file of a pack, pinned: where it comes from, how big it is, and what it must hash to. */
export interface PinnedFile {
  /** Name on this site and in error messages. */
  name: string;
  /** The exact source: a URL with a commit hash or version in it. Missing for files that only this site serves. */
  url?: string;
  bytes: number;
  sha256: string;
  /** SHA-256 of each part, in order. One entry for a file that is not cut. */
  parts: string[];
}

export interface Part {
  index: number;
  /** First byte of this part in the whole file. */
  start: number;
  bytes: number;
  sha256: string;
}

/** What `scripts/fetch-extras.mjs` writes: which files this site holds, as part paths under /photomix/extras/. */
export interface Manifest {
  v: 1;
  files: Record<string, string[]>;
}

export const EMPTY_MANIFEST: Manifest = { v: 1, files: {} };

/** Sizes of the parts a file of `bytes` is cut into. */
export function partSizes(bytes: number): number[] {
  if (!Number.isInteger(bytes) || bytes < 0) throw new Error('bad size');
  if (bytes <= SPLIT_OVER) return [bytes];
  const sizes: number[] = [];
  for (let at = 0; at < bytes; at += PART_BYTES) sizes.push(Math.min(PART_BYTES, bytes - at));
  return sizes;
}

/** The parts of a pinned file. Throws when the pin does not list one hash per part. */
export function planParts(file: PinnedFile): Part[] {
  const sizes = partSizes(file.bytes);
  if (sizes.length !== file.parts.length) throw new Error(`${file.name}: ${file.parts.length} part hashes pinned, ${sizes.length} needed`);
  let start = 0;
  return sizes.map((bytes, index) => {
    const part = { index, start, bytes, sha256: file.parts[index] };
    start += bytes;
    return part;
  });
}

/** Name of a part on this site, under the pack's folder. The hash in it changes when the file does. */
export function partPath(folder: string, file: PinnedFile, index: number): string {
  return `${folder}/${file.name}.${file.sha256.slice(0, 12)}.p${String(index).padStart(2, '0')}`;
}

/** The `Range` header that asks a source for one part. */
export function rangeHeader(part: Part): string {
  return `bytes=${part.start}-${part.start + part.bytes - 1}`;
}

/** Read what the build wrote. Anything unexpected counts as "this site holds nothing". */
export function parseManifest(json: unknown): Manifest {
  if (!json || typeof json !== 'object') return EMPTY_MANIFEST;
  const m = json as { v?: unknown; files?: unknown };
  if (m.v !== 1 || !m.files || typeof m.files !== 'object') return EMPTY_MANIFEST;
  const files: Record<string, string[]> = {};
  for (const [sha, paths] of Object.entries(m.files as Record<string, unknown>)) {
    if (!/^[0-9a-f]{64}$/.test(sha) || !Array.isArray(paths)) continue;
    // A path stays inside /photomix/extras/: no scheme, no "..", no leading slash.
    if (!paths.every((p) => typeof p === 'string' && /^[\w.-]+(\/[\w.-]+)*$/.test(p) && !p.split('/').includes('..'))) continue;
    files[sha] = paths as string[];
  }
  return { v: 1, files };
}

export interface PartSource {
  url: string;
  /** Set when the part is a slice of a larger file at `url`. */
  range?: string;
  /** True when the part comes from this site. */
  local: boolean;
}

/**
 * Where to get one part: this site when the manifest lists the whole file, otherwise the pinned
 * source, asked for just that slice. Null when neither has it.
 */
export function partSource(file: PinnedFile, part: Part, manifest: Manifest, base: string): PartSource | null {
  const local = manifest.files[file.sha256];
  if (local && local.length === file.parts.length) return { url: base + local[part.index], local: true };
  if (!file.url) return null;
  // A file that is not cut is fetched whole, without a Range header.
  return file.parts.length === 1 ? { url: file.url, local: false } : { url: file.url, range: rangeHeader(part), local: false };
}

/** True when this site holds every one of these files. */
export function allLocal(files: PinnedFile[], manifest: Manifest): boolean {
  return files.every((f) => manifest.files[f.sha256]?.length === f.parts.length);
}

/** The host a download would come from when it is not this site, or null when it is. */
export function outsideHost(files: PinnedFile[], manifest: Manifest): string | null {
  for (const f of files) {
    if (manifest.files[f.sha256]?.length === f.parts.length) continue;
    if (!f.url) continue;
    try {
      return new URL(f.url).host;
    } catch {
      /* not a URL: nothing to name */
    }
  }
  return null;
}

/** Puts parts back into one file, one at a time, so only one part is held besides the result. */
export function joiner(bytes: number): { add: (chunk: ArrayLike<number>) => void; done: () => Uint8Array } {
  const out = new Uint8Array(bytes);
  let at = 0;
  return {
    add(chunk) {
      if (at + chunk.length > bytes) throw new Error(`joined more than the expected ${bytes} bytes`);
      out.set(chunk, at);
      at += chunk.length;
    },
    done() {
      if (at !== bytes) throw new Error(`joined ${at} bytes, expected ${bytes}`);
      return out;
    },
  };
}

/** Put parts back into one file. Throws when the total is not what was pinned. */
export function joinParts(chunks: ArrayLike<number>[], bytes: number): Uint8Array {
  const j = joiner(bytes);
  for (const c of chunks) j.add(c);
  return j.done();
}
