/**
 * Undo and redo, as plain data.
 *
 * `commit` is one step. A slider or a drag instead calls `hold` once, `preview` as often as it
 * likes and `release` at the end, so the whole gesture is one step; `cancel` drops it.
 */
export interface History<T> {
  past: T[];
  present: T;
  future: T[];
  /** What the present was when a live edit began. */
  held: T | null;
}

export const LIMIT = 40;

export function start<T>(present: T): History<T> {
  return { past: [], present, future: [], held: null };
}

const push = <T>(past: T[], item: T, limit: number): T[] => (past.length >= limit ? [...past.slice(past.length - limit + 1), item] : [...past, item]);

export function commit<T>(h: History<T>, next: T, limit = LIMIT): History<T> {
  // A commit in the middle of a live edit ends it: the step starts from where the edit began.
  const from = h.held ?? h.present;
  if (next === from) return h.held ? { ...h, present: next, held: null } : h;
  return { past: push(h.past, from, limit), present: next, future: [], held: null };
}

export function hold<T>(h: History<T>): History<T> {
  return h.held ? h : { ...h, held: h.present };
}

export function preview<T>(h: History<T>, next: T): History<T> {
  return { ...h, present: next, held: h.held ?? h.present };
}

export function release<T>(h: History<T>, limit = LIMIT): History<T> {
  if (!h.held) return h;
  if (h.held === h.present) return { ...h, held: null };
  return { past: push(h.past, h.held, limit), present: h.present, future: [], held: null };
}

export function cancel<T>(h: History<T>): History<T> {
  return h.held ? { ...h, present: h.held, held: null } : h;
}

export function undo<T>(h: History<T>): History<T> {
  const base = cancel(h);
  if (base.past.length === 0) return base;
  const prev = base.past[base.past.length - 1];
  return { past: base.past.slice(0, -1), present: prev, future: [base.present, ...base.future], held: null };
}

export function redo<T>(h: History<T>): History<T> {
  const base = cancel(h);
  if (base.future.length === 0) return base;
  const [next, ...rest] = base.future;
  return { past: [...base.past, base.present], present: next, future: rest, held: null };
}

export const canUndo = <T>(h: History<T>): boolean => h.past.length > 0 || (h.held !== null && h.held !== h.present);
export const canRedo = <T>(h: History<T>): boolean => h.future.length > 0;

/** Everything still reachable by undo or redo. */
export function reachable<T>(h: History<T>): T[] {
  return [...h.past, h.present, ...h.future, ...(h.held ? [h.held] : [])];
}
