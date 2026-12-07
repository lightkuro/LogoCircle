/**
 * Words for what is selected, for the small label at the top of the screen:
 * is it an outline, a colored shape, a word, a photo, a group, or a mix?
 */
import type { Doc, Fill, Guide, Shape } from '@/model/types';
import { resolveFill } from '@/model/doc';
import { guideWidth } from '@/model/guides';

export type SelectionKind = 'outline' | 'shape' | 'text' | 'photo' | 'group' | 'mixed';

export interface Described {
  kind: SelectionKind;
  /** What it is: "Outline", "Colored shape", "3 outlines", "4 selected". */
  title: string;
  /** A little more: which outline, which color, what the text says, what a mix is made of. */
  detail?: string;
  /** The color of a lone colored shape. */
  swatch?: string;
}

const near = (a: number, b: number): boolean => Math.abs(a - b) <= Math.max(Math.abs(a), Math.abs(b)) * 0.02 + 1e-6;

/** A star: an even number of points, alternately far from and near the middle. */
function isStar(pts: { x: number; y: number }[]): boolean {
  const n = pts.length;
  if (n < 8 || n % 2) return false;
  const cx = pts.reduce((s, p) => s + p.x, 0) / n;
  const cy = pts.reduce((s, p) => s + p.y, 0) / n;
  const r = pts.map((p) => Math.hypot(p.x - cx, p.y - cy));
  const outer = r.filter((_, i) => i % 2 === 0);
  const inner = r.filter((_, i) => i % 2 === 1);
  const [hi, lo] = Math.min(...outer) > Math.max(...inner) ? [outer, inner] : [inner, outer];
  return Math.min(...hi) > Math.max(...lo) * 1.15;
}

/** What kind of outline this is, in the words of the tools that make them. */
export function guideName(g: Guide): string {
  switch (g.type) {
    case 'ellipse':
      return near(g.rx, g.ry) ? 'Circle' : 'Oval';
    case 'rect':
      return near(g.w, g.h) ? 'Square' : 'Rectangle';
    case 'line':
      return g.cut ? 'Cut line' : 'Line';
    case 'poly':
      return g.pts.length === 3 ? 'Triangle' : isStar(g.pts) ? 'Star' : 'Polygon';
    case 'curve':
      return g.closed ? 'Closed curve' : 'Curve';
    case 'path':
      return 'Path';
    case 'edges':
      return 'Outline piece';
  }
}

const quote = (s: string): string => {
  const t = s.replace(/\s+/g, ' ').trim();
  return `“${t.length > 24 ? `${t.slice(0, 22).trimEnd()}…` : t}”`;
};

const colorName = (fill: Fill | null): string | undefined => (typeof fill === 'number' ? `Color ${fill + 1}` : typeof fill === 'string' ? fill.toUpperCase() : undefined);

const NOUNS: Record<Exclude<SelectionKind, 'mixed'>, [string, string]> = {
  outline: ['outline', 'outlines'],
  shape: ['colored shape', 'colored shapes'],
  text: ['text', 'texts'],
  group: ['group', 'groups'],
  photo: ['photo', 'photos'],
};
const ORDER: Exclude<SelectionKind, 'mixed'>[] = ['text', 'shape', 'outline', 'group', 'photo'];

const counted = (n: number, kind: Exclude<SelectionKind, 'mixed'>): string => `${n} ${NOUNS[kind][n === 1 ? 0 : 1]}`;

/** How many of each kind, most telling first: "2 outlines, 1 colored shape". */
function tally(counts: Partial<Record<Exclude<SelectionKind, 'mixed'>, number>>): string {
  return ORDER.filter((k) => counts[k])
    .map((k) => counted(counts[k]!, k))
    .join(', ');
}

/** One thing on its own: an outline, a colored shape or a photo. */
function describeItem(doc: Doc, item: { guide?: Guide; shape?: Shape; photo?: { locked: boolean } }): Described {
  if (item.guide) {
    const g = item.guide;
    const letter = g.group ? doc.groups[g.group] : undefined;
    const name = letter?.letters && g.name ? `Letter ${g.name}` : guideName(g);
    return { kind: 'outline', title: 'Outline', detail: guideWidth(g) > 0 ? `${name}, thick` : name };
  }
  if (item.shape) {
    const s = item.shape;
    const word = s.group ? doc.groups[s.group] : undefined;
    const color = s.fill === null ? (s.stroke ? 'Border only' : undefined) : colorName(s.fill);
    const from = word?.text ? `letter of ${quote(word.text.value.replace(/\s+/g, ' '))}` : undefined;
    const swatch = resolveFill(doc, s.fill ?? s.stroke?.color);
    return { kind: 'shape', title: 'Colored shape', detail: [color, from].filter(Boolean).join(', ') || undefined, swatch };
  }
  return { kind: 'photo', title: 'Photo', detail: item.photo?.locked ? 'Locked in place' : undefined };
}

/** Words for a selection, or null when nothing (that still exists) is selected. */
export function describeSelection(doc: Doc, ids: readonly string[]): Described | null {
  const sel = new Set(ids);
  const shapes = doc.shapes.filter((s) => sel.has(s.id));
  const guides = doc.guides.filter((g) => sel.has(g.id));
  const refs = doc.refs.filter((r) => sel.has(r.id));
  if (!shapes.length && !guides.length && !refs.length) return null;

  // Whole groups count as one thing each (a word, a group); the rest one by one.
  type Unit = { kind: Exclude<SelectionKind, 'mixed'>; one: () => Described };
  const units: Unit[] = [];
  const whole = new Set<string>();
  const partOf = new Set<string>();
  for (const it of [...shapes, ...guides]) {
    const gid = it.group;
    if (!gid || !doc.groups[gid] || whole.has(gid) || partOf.has(gid)) continue;
    const members = [...doc.shapes, ...doc.guides].filter((x) => x.group === gid);
    (members.every((m) => sel.has(m.id)) ? whole : partOf).add(gid);
  }
  for (const gid of whole) {
    const group = doc.groups[gid]!;
    const memberShapes = doc.shapes.filter((s) => s.group === gid);
    const memberGuides = doc.guides.filter((g) => g.group === gid);
    if (group.text) units.push({ kind: 'text', one: () => ({ kind: 'text', title: 'Text', detail: quote(group.text!.value) }) });
    else if (group.letters) units.push({ kind: 'outline', one: () => ({ kind: 'outline', title: 'Text outlines', detail: group.name ? quote(group.name) : undefined }) });
    else
      units.push({
        kind: 'group',
        one: () => ({ kind: 'group', title: 'Group', detail: tally({ shape: memberShapes.length, outline: memberGuides.length }) }),
      });
  }
  for (const s of shapes) if (!s.group || !whole.has(s.group)) units.push({ kind: 'shape', one: () => describeItem(doc, { shape: s }) });
  for (const g of guides) if (!g.group || !whole.has(g.group)) units.push({ kind: 'outline', one: () => describeItem(doc, { guide: g }) });
  for (const r of refs) units.push({ kind: 'photo', one: () => describeItem(doc, { photo: r }) });

  if (units.length === 1) return units[0]!.one();
  const counts: Partial<Record<Exclude<SelectionKind, 'mixed'>, number>> = {};
  for (const u of units) counts[u.kind] = (counts[u.kind] ?? 0) + 1;
  const kinds = Object.keys(counts) as Exclude<SelectionKind, 'mixed'>[];
  if (kinds.length === 1) {
    const text = counted(units.length, kinds[0]!);
    return { kind: kinds[0]!, title: text.charAt(0).toUpperCase() + text.slice(1) };
  }
  return { kind: 'mixed', title: `${units.length} selected`, detail: tally(counts) };
}
