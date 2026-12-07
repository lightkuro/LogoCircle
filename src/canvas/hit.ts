import { apply, det, distToPolyline, invert, polygonArea, windingOfPolygon, type Pt } from '@/geom';
import type { Doc, Group, Guide } from '@/model/types';
import { guidePoints, isClosedGuide } from '@/model/guides';
import { refCorners, shapePolygons } from '@/model/ops';

function inPolys(p: Pt, polys: Pt[][]): boolean {
  let w = 0;
  for (const poly of polys) w += windingOfPolygon(p, poly);
  return w !== 0;
}

/** A word's letters, each as a box in the word's own frame (before it was moved, turned or resized), and the box around them all. */
interface WordBox {
  letters: { id: string; x0: number; y0: number; x1: number; y1: number }[];
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
// A word's group is replaced whenever its letters move or are retyped, so the group itself is the key.
const wordBoxes = new WeakMap<Group, WordBox | null>();

function wordBox(doc: Doc, id: string, group: Group): WordBox | null {
  const known = wordBoxes.get(group);
  if (known !== undefined) return known;
  let box: WordBox | null = null;
  const m = group.text!.m;
  if (Math.abs(det(m)) > 1e-12) {
    const inv = invert(m);
    box = { letters: [], x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    for (const s of doc.shapes) {
      if (s.group !== id || s.hidden || s.locked) continue;
      const l = { id: s.id, x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
      for (const poly of shapePolygons(s))
        for (const pt of poly) {
          const q = apply(inv, pt);
          l.x0 = Math.min(l.x0, q.x);
          l.y0 = Math.min(l.y0, q.y);
          l.x1 = Math.max(l.x1, q.x);
          l.y1 = Math.max(l.y1, q.y);
        }
      if (l.x0 > l.x1) continue;
      box.letters.push(l);
      box.x0 = Math.min(box.x0, l.x0);
      box.y0 = Math.min(box.y0, l.y0);
      box.x1 = Math.max(box.x1, l.x1);
      box.y1 = Math.max(box.y1, l.y1);
    }
    if (!box.letters.length) box = null;
  }
  wordBoxes.set(group, box);
  return box;
}

/**
 * Words still as typed are picked by the box around them, so a tap between
 * letters, inside an O or beside a thin l still lands on the word. For each
 * such word whose box holds the point: the letter nearest to it.
 */
function wordsAt(doc: Doc, p: Pt, tol: number): Map<string, string> {
  const out = new Map<string, string>();
  for (const [id, group] of Object.entries(doc.groups)) {
    if (!group.text?.pristine) continue;
    const box = wordBox(doc, id, group);
    if (!box) continue;
    const m = group.text.m;
    const pad = (tol * 0.6) / (Math.sqrt(Math.abs(det(m))) || 1);
    const q = apply(invert(m), p);
    if (q.x < box.x0 - pad || q.x > box.x1 + pad || q.y < box.y0 - pad || q.y > box.y1 + pad) continue;
    let best = box.letters[0]!;
    let bestD = Infinity;
    for (const l of box.letters) {
      const d = Math.hypot(Math.max(l.x0 - q.x, 0, q.x - l.x1), Math.max(l.y0 - q.y, 0, q.y - l.y1));
      if (d < bestD) {
        bestD = d;
        best = l;
      }
    }
    out.set(id, best.id);
  }
  return out;
}

/**
 * Everything under a point, best candidate first:
 *   1. outlines (of the given, visible ones) passing within `tol` (closest first),
 *   2. shapes containing the point (topmost first); a word still as typed counts
 *      wherever the box around it holds the point,
 *   3. the smallest closed guide containing the point,
 *   4. unlocked photos containing the point.
 */
export function hitItems(doc: Doc, p: Pt, tol: number, guides: Guide[]): string[] {
  const out: string[] = [];
  const showGuides = guides.length > 0;

  if (showGuides) {
    const near: { id: string; d: number }[] = [];
    for (const g of guides) {
      if (g.hidden || g.locked) continue;
      let best = Infinity;
      const polys = guidePoints(g);
      guideEach: for (const pts of polys) {
        const d = distToPolyline(p, pts, false);
        if (d < best) best = d;
        if (pts.length > 2) {
          // closing segment
          const d2 = distToPolyline(p, [pts[pts.length - 1]!, pts[0]!], false);
          if (isClosedGuide(g) && d2 < best) best = d2;
        }
        if (best === 0) break guideEach;
      }
      if (best <= tol) near.push({ id: g.id, d: best });
    }
    near.sort((a, b) => a.d - b.d);
    for (const n of near) out.push(n.id);
  }

  const words = wordsAt(doc, p, tol);
  const under: string[] = [];
  for (let i = doc.shapes.length - 1; i >= 0; i--) {
    const s = doc.shapes[i]!;
    if (s.hidden || s.locked) continue;
    if (inPolys(p, shapePolygons(s))) {
      under.push(s.id);
      // a letter itself was hit: the word needs no help
      if (s.group) words.delete(s.group);
    }
  }
  if (words.size) {
    // a word hit only by its box takes its place among the shapes: where its topmost letter is
    const hit = new Set(under);
    const done = new Set<string>();
    for (let i = doc.shapes.length - 1; i >= 0; i--) {
      const s = doc.shapes[i]!;
      if (hit.has(s.id)) out.push(s.id);
      else if (s.group && words.has(s.group) && !done.has(s.group) && !s.hidden && !s.locked) {
        done.add(s.group);
        out.push(words.get(s.group)!);
      }
    }
  } else out.push(...under);

  if (showGuides) {
    const inside: { id: string; area: number }[] = [];
    for (const g of guides) {
      if (g.hidden || g.locked || out.includes(g.id) || !isClosedGuide(g)) continue;
      const polys = guidePoints(g);
      if (inPolys(p, polys)) inside.push({ id: g.id, area: Math.abs(polys.reduce((a, q) => a + polygonArea(q), 0)) });
    }
    inside.sort((a, b) => a.area - b.area);
    for (const n of inside) out.push(n.id);
  }

  for (let i = doc.refs.length - 1; i >= 0; i--) {
    const r = doc.refs[i]!;
    if (r.hidden || r.locked) continue;
    if (windingOfPolygon(p, refCorners(r)) !== 0) out.push(r.id);
  }
  return out;
}
