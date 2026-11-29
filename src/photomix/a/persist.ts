import { del, get, set } from 'idb-keyval';
import { bitmapsOf, type Project } from './model';
import { db, ensure, forget, persist, prune } from './bitmaps';
import { forgetLayers, thumbnail } from './render';
import { mix, open, reachable, useMix } from './store';

/** Projects ("mixes") saved in this browser. */
export interface MixMeta {
  id: string;
  name: string;
  updatedAt: number;
  thumb: string;
}

const INDEX = 'index';
const CURRENT = 'current';
const projectKey = (id: string): string => `project:${id}`;
/** The bitmaps a project has written, so they can be cleaned up. */
const ownedKey = (id: string): string => `owned:${id}`;

export async function listMixes(): Promise<MixMeta[]> {
  const list = ((await get(INDEX, db)) as MixMeta[] | undefined) ?? [];
  return list.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function saveProject(p: Project): Promise<void> {
  const need = bitmapsOf(p);
  await persist(need);
  await set(projectKey(p.id), p, db);
  // bitmaps no longer used by this project or its undo history are deleted
  const owned = new Set(((await get(ownedKey(p.id), db)) as string[] | undefined) ?? []);
  const live = new Set<string>();
  for (const q of reachable()) if (q.id === p.id) for (const id of bitmapsOf(q)) live.add(id);
  const gone = [...owned].filter((id) => !need.has(id) && !live.has(id));
  if (gone.length) await forget(gone);
  // kept in memory for undo, but not stored: they are written again if they come back
  const unstore = [...owned].filter((id) => !need.has(id) && live.has(id));
  if (unstore.length) await forget(unstore, true);
  await set(ownedKey(p.id), [...need], db);
  const list = ((await get(INDEX, db)) as MixMeta[] | undefined) ?? [];
  const meta: MixMeta = { id: p.id, name: p.name, updatedAt: p.updatedAt, thumb: p.layers.length ? thumbnail(p) : '' };
  const i = list.findIndex((m) => m.id === p.id);
  if (i >= 0) list[i] = meta;
  else list.push(meta);
  await set(INDEX, list, db);
  await set(CURRENT, p.id, db);
}

export async function loadProject(id: string): Promise<Project | undefined> {
  const p = (await get(projectKey(id), db)) as Project | undefined;
  if (!p) return undefined;
  await ensure(bitmapsOf(p));
  return p;
}

export async function loadCurrent(): Promise<Project | undefined> {
  const id = (await get(CURRENT, db)) as string | undefined;
  return id ? loadProject(id) : undefined;
}

export async function deleteMix(id: string): Promise<void> {
  const owned = ((await get(ownedKey(id), db)) as string[] | undefined) ?? [];
  await forget(owned);
  await del(projectKey(id), db);
  await del(ownedKey(id), db);
  const list = ((await get(INDEX, db)) as MixMeta[] | undefined) ?? [];
  await set(
    INDEX,
    list.filter((m) => m.id !== id),
    db,
  );
  if ((await get(CURRENT, db)) === id) await del(CURRENT, db);
}

/** Switch to another project: the current one is saved first. */
export async function switchTo(p: Project | null): Promise<void> {
  await saveNow();
  open(p);
  const keep = new Set<string>();
  for (const q of reachable()) for (const id of bitmapsOf(q)) keep.add(id);
  prune(keep);
  forgetLayers(new Set(p?.layers.map((l) => l.id) ?? []));
  if (p) await set(CURRENT, p.id, db);
  else await del(CURRENT, db);
}

let timer: ReturnType<typeof setTimeout> | undefined;
let saving: Promise<void> = Promise.resolve();

export function saveNow(): Promise<void> {
  clearTimeout(timer);
  const p = mix().project;
  if (!p || !p.layers.length) return saving;
  saving = saving
    .then(() => saveProject(p))
    .catch(() => {
      /* storage full or unavailable: keep working in memory */
    });
  return saving;
}

/** Save shortly after every change, and when the page is hidden. */
export function startAutosave(): () => void {
  const unsub = useMix.subscribe((s, prev) => {
    if (s.project === prev.project || !s.project || s.from) return;
    clearTimeout(timer);
    timer = setTimeout(() => void saveNow(), 700);
  });
  const onHide = (): void => {
    if (document.visibilityState === 'hidden') void saveNow();
  };
  document.addEventListener('visibilitychange', onHide);
  window.addEventListener('pagehide', onHide);
  return () => {
    unsub();
    document.removeEventListener('visibilitychange', onHide);
    window.removeEventListener('pagehide', onHide);
  };
}
