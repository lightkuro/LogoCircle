import type { Doc, Link, Seed } from './types';

/**
 * What a logo looks like, as text: two logos with the same outlines, fills,
 * words, photos, colors, background and frame get the same key, whatever
 * their ids, name or dates. Ids become their order of first appearance, and
 * lists kept in id order are sorted again after that.
 */
export function designKey(doc: Doc): string {
  const index = new Map<string, string>();
  const note = (id: string): void => void (id && !index.has(id) && index.set(id, `@${index.size}`));
  doc.guides.forEach((g) => note(g.id));
  doc.trimmed?.forEach((g) => note(g.id));
  doc.shapes.forEach((s) => note(s.id));
  Object.keys(doc.groups).forEach(note);
  doc.refs.forEach((r) => note(r.id));
  // "<guide id>#<chain>" keys rename their id part
  const rename = (s: string): string => {
    const cut = s.indexOf('#');
    const id = cut < 0 ? s : s.slice(0, cut);
    const to = index.get(id);
    return to === undefined ? s : to + s.slice(id.length);
  };
  const seed = (s: Seed): Seed => ({
    in: s.in.map(rename).sort(),
    sides: Object.fromEntries(
      Object.entries(s.sides)
        .map(([k, v]) => [rename(k), v] as const)
        .sort((a, b) => (a[0] < b[0] ? -1 : 1)),
    ),
  });
  const link = (l: Link): Link =>
    'area' in l
      ? { area: rename(l.area) }
      : {
          guides: l.guides.map(rename).sort(),
          seeds: l.seeds
            .map(seed)
            .map((s) => [JSON.stringify(s), s] as const)
            .sort((a, b) => (a[0] < b[0] ? -1 : 1))
            .map((p) => p[1]),
        };
  return JSON.stringify(
    {
      guides: doc.guides,
      trimmed: doc.trimmed?.length ? doc.trimmed : undefined,
      shapes: doc.shapes.map((s) => (s.from ? { ...s, from: link(s.from) } : s)),
      groups: Object.fromEntries(Object.entries(doc.groups).map(([k, g]) => [rename(k), g])),
      refs: doc.refs,
      palette: doc.palette,
      paper: doc.paper,
      artboard: { x: doc.artboard.x ?? 0, y: doc.artboard.y ?? 0, w: doc.artboard.w, h: doc.artboard.h },
    },
    (_key, value: unknown) => (typeof value === 'string' ? rename(value) : value),
  );
}
