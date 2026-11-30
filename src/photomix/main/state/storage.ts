/**
 * What is kept in the browser: projects, their pictures and a small preview of each.
 * Its own database, so nothing here touches LogoCircle's logos.
 */
import { createStore, del, delMany, get, set } from 'idb-keyval';
import { normalizeDoc, type Doc } from '../core/model';

const db = createStore('photocircle-mix', 'kv');

export interface ProjectMeta {
  id: string;
  name: string;
  updatedAt: number;
  w: number;
  h: number;
  layers: number;
  thumb: Blob | null;
}

export interface StoredAsset {
  kind: 'image' | 'mask';
  w: number;
  h: number;
  /** No see-through pixels (so it can be stored as a JPEG). */
  opaque: boolean;
  blob: Blob;
}

const INDEX = 'index';
const CURRENT = 'current';
const docKey = (id: string): string => `doc:${id}`;
const listKey = (id: string): string => `assets:${id}`;
const assetKey = (id: string): string => `asset:${id}`;

export async function listProjects(): Promise<ProjectMeta[]> {
  const list = ((await get(INDEX, db)) as ProjectMeta[] | undefined) ?? [];
  return list.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function loadProject(id: string): Promise<Doc | null> {
  return normalizeDoc(await get(docKey(id), db));
}

/** Save a project. `assets` are the pictures it uses now; ones it used before and no longer does are removed. */
export async function saveProject(doc: Doc, thumb: Blob | null, assets: string[]): Promise<void> {
  await set(docKey(doc.id), doc, db);
  const before = ((await get(listKey(doc.id), db)) as string[] | undefined) ?? [];
  await set(listKey(doc.id), assets, db);
  const keep = new Set(assets);
  const gone = before.filter((a) => !keep.has(a));
  if (gone.length) await delMany(gone.map(assetKey), db);
  const list = ((await get(INDEX, db)) as ProjectMeta[] | undefined) ?? [];
  const meta: ProjectMeta = { id: doc.id, name: doc.name, updatedAt: doc.updatedAt, w: doc.w, h: doc.h, layers: doc.layers.length, thumb };
  const i = list.findIndex((m) => m.id === doc.id);
  if (i >= 0) list[i] = meta;
  else list.push(meta);
  await set(INDEX, list, db);
}

export async function deleteProject(id: string): Promise<void> {
  const assets = ((await get(listKey(id), db)) as string[] | undefined) ?? [];
  await delMany([docKey(id), listKey(id), ...assets.map(assetKey)], db);
  const list = ((await get(INDEX, db)) as ProjectMeta[] | undefined) ?? [];
  await set(
    INDEX,
    list.filter((m) => m.id !== id),
    db,
  );
  if ((await get(CURRENT, db)) === id) await del(CURRENT, db);
}

export async function renameProject(id: string, name: string): Promise<void> {
  const list = ((await get(INDEX, db)) as ProjectMeta[] | undefined) ?? [];
  const m = list.find((x) => x.id === id);
  if (m) {
    m.name = name;
    await set(INDEX, list, db);
  }
  const doc = await loadProject(id);
  if (doc) await set(docKey(id), { ...doc, name }, db);
}

export const getStoredAsset = async (id: string): Promise<StoredAsset | undefined> => (await get(assetKey(id), db)) as StoredAsset | undefined;
export const putStoredAsset = (id: string, a: StoredAsset): Promise<void> => set(assetKey(id), a, db);

/** The project that was open last, to come back to after a reload. */
export const getCurrent = async (): Promise<string | null> => ((await get(CURRENT, db)) as string | undefined) ?? null;
export const setCurrent = (id: string | null): Promise<void> => (id ? set(CURRENT, id, db) : del(CURRENT, db));
