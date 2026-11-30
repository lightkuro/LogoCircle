/**
 * Where downloaded packs are kept: Cache Storage, one entry per part.
 *
 * Cache Storage rather than the origin private file system because it works the same on the
 * page and in workers in every browser this app supports, needs no file handles or locks, and
 * holds exactly what was fetched: a part is a Response of at most 24 MiB, so nothing large is
 * ever written in one go and a download carries on from the last whole part. A part is stored
 * only after its size and SHA-256 were checked, under a key made of the file's hash, so a
 * pack is "installed" exactly when all its parts are there, and a changed pin never reuses
 * old bytes.
 */
import { joiner, planParts, type Part, type PinnedFile } from './parts';
import { ExtrasError } from './errors';

const CACHE = 'photomix-extras-v1';
const PREFIX = '/_photomix-extras/';

const keyOf = (sha256: string, index: number): string => `${PREFIX}${sha256}/${index}`;

export function openStore(): Promise<Cache> {
  if (typeof caches === 'undefined') throw new ExtrasError('no-storage', 'This browser cannot keep downloads (private window?).');
  return caches.open(CACHE);
}

/** The store if there is one; looking never creates it. */
export async function peekStore(): Promise<Cache | null> {
  try {
    if (typeof caches === 'undefined' || !(await caches.has(CACHE))) return null;
    return await caches.open(CACHE);
  } catch {
    return null;
  }
}

/** Keys of all stored parts, as `sha256/index`. Nothing when there is no store. */
export async function storedKeys(cache: Cache | null): Promise<Set<string>> {
  const keys = new Set<string>();
  if (!cache) return keys;
  for (const req of await cache.keys()) {
    const at = req.url.indexOf(PREFIX);
    if (at >= 0) keys.add(req.url.slice(at + PREFIX.length));
  }
  return keys;
}

export const hasPart = (keys: Set<string>, file: PinnedFile, index: number): boolean => keys.has(`${file.sha256}/${index}`);

/** Bytes of this file that are stored. */
export function storedBytes(keys: Set<string>, file: PinnedFile): number {
  let n = 0;
  for (const p of planParts(file)) if (hasPart(keys, file, p.index)) n += p.bytes;
  return n;
}

export const isWhole = (keys: Set<string>, file: PinnedFile): boolean => file.parts.every((_, i) => hasPart(keys, file, i));

export async function putPart(cache: Cache, file: PinnedFile, part: Part, bytes: Uint8Array): Promise<void> {
  try {
    await cache.put(keyOf(file.sha256, part.index), new Response(bytes as BodyInit, { headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(bytes.byteLength) } }));
  } catch (e) {
    if (e instanceof DOMException && e.name === 'QuotaExceededError') throw new ExtrasError('storage-full', 'Not enough storage space on this device.');
    throw e;
  }
}

export async function deleteFile(cache: Cache, file: PinnedFile): Promise<void> {
  await Promise.all(file.parts.map((_, i) => cache.delete(keyOf(file.sha256, i))));
}

/** Delete stored parts that belong to no current file (left by an older version). */
export async function dropLeftovers(cache: Cache, keys: Set<string>, current: PinnedFile[]): Promise<void> {
  const known = new Set(current.map((f) => f.sha256));
  for (const key of [...keys]) {
    if (known.has(key.split('/')[0])) continue;
    await cache.delete(PREFIX + key);
    keys.delete(key);
  }
}

/** A whole stored file, parts joined. Throws when a part is missing. */
export async function readFile(cache: Cache, file: PinnedFile): Promise<Uint8Array> {
  const whole = joiner(file.bytes);
  for (const part of planParts(file)) {
    const res = await cache.match(keyOf(file.sha256, part.index));
    if (!res) throw new ExtrasError('not-installed', 'Download is incomplete. Download it again in Settings.');
    whole.add(new Uint8Array(await res.arrayBuffer()));
  }
  return whole.done();
}

export async function clearStore(): Promise<void> {
  if (typeof caches !== 'undefined') await caches.delete(CACHE);
}
