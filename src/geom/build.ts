import type { Chain, Edge, Pt } from './types';
import { arcEdge, cubicEdge, ellipseEdge, lineEdge } from './carrier';

/** Closed polygon through the given points. */
export function polygonChain(pts: Pt[]): Chain {
  const edges: Edge[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    if (a.x === b.x && a.y === b.y) continue;
    edges.push(lineEdge(a.x, a.y, b.x, b.y));
  }
  return { edges, closed: true };
}

export function ellipseChain(cx: number, cy: number, rx: number, ry: number, rot = 0): Chain {
  return { edges: [ellipseEdge(cx, cy, rx, ry, rot)], closed: true };
}

/** Rectangle centred on (cx, cy), optionally rotated and with rounded corners. */
export function rectChain(cx: number, cy: number, w: number, h: number, rot = 0, radius = 0, smooth = false): Chain {
  const hw = w / 2;
  const hh = h / 2;
  const cr = Math.cos(rot);
  const sr = Math.sin(rot);
  const P = (x: number, y: number): Pt => ({ x: cx + x * cr - y * sr, y: cy + x * sr + y * cr });
  const r = Math.max(0, Math.min(radius, hw, hh));
  if (r < 1e-6) return polygonChain([P(-hw, -hh), P(hw, -hh), P(hw, hh), P(-hw, hh)]);
  if (smooth) return roundedPolygonChain([P(-hw, -hh), P(hw, -hh), P(hw, hh), P(-hw, hh)], [r, r, r, r], true);
  const edges: Edge[] = [];
  // Clockwise on screen, starting on the top edge. Corner arcs are circles, so
  // the rectangle's rotation simply offsets their angles.
  const corners: [number, number, number][] = [
    [hw - r, -hh + r, -Math.PI / 2],
    [hw - r, hh - r, 0],
    [-hw + r, hh - r, Math.PI / 2],
    [-hw + r, -hh + r, Math.PI],
  ];
  const sides: [Pt, Pt][] = [
    [P(-hw + r, -hh), P(hw - r, -hh)],
    [P(hw, -hh + r), P(hw, hh - r)],
    [P(hw - r, hh), P(-hw + r, hh)],
    [P(-hw, hh - r), P(-hw, -hh + r)],
  ];
  for (let i = 0; i < 4; i++) {
    const [a, b] = sides[i]!;
    if (Math.hypot(b.x - a.x, b.y - a.y) > 1e-9) edges.push(lineEdge(a.x, a.y, b.x, b.y));
    const [ox, oy, a0] = corners[i]!;
    const c = P(ox, oy);
    edges.push(arcEdge(c.x, c.y, r, a0 + rot, a0 + rot + Math.PI / 2));
  }
  return { edges, closed: true };
}

export function lineChain(x0: number, y0: number, x1: number, y1: number): Chain {
  return { edges: [lineEdge(x0, y0, x1, y1)], closed: false };
}

/** The outline of a thick line with round caps (a "stadium"). */
/** A thick straight line with square ends that stop at the line's ends. */
export function barChain(x0: number, y0: number, x1: number, y1: number, width: number): Chain {
  const r = width / 2;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy);
  if (len < 1e-9) return capsuleChain(x0, y0, x1, y1, width);
  const nx = (-dy / len) * r;
  const ny = (dx / len) * r;
  return {
    closed: true,
    edges: [lineEdge(x0 - nx, y0 - ny, x1 - nx, y1 - ny), lineEdge(x1 - nx, y1 - ny, x1 + nx, y1 + ny), lineEdge(x1 + nx, y1 + ny, x0 + nx, y0 + ny), lineEdge(x0 + nx, y0 + ny, x0 - nx, y0 - ny)],
  };
}

export function capsuleChain(x0: number, y0: number, x1: number, y1: number, width: number): Chain {
  const r = width / 2;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy);
  if (len < 1e-9) return ellipseChain(x0, y0, r, r);
  const a = Math.atan2(dy, dx);
  const nx = (-dy / len) * r;
  const ny = (dx / len) * r;
  return {
    closed: true,
    edges: [
      lineEdge(x0 - nx, y0 - ny, x1 - nx, y1 - ny),
      arcEdge(x1, y1, r, a - Math.PI / 2, a + Math.PI / 2),
      lineEdge(x1 + nx, y1 + ny, x0 + nx, y0 + ny),
      arcEdge(x0, y0, r, a + Math.PI / 2, a + (3 * Math.PI) / 2),
    ],
  };
}

/**
 * A smooth curve through the given points (Catmull-Rom, converted to cubic
 * beziers). Handles are shortened on uneven spacing so the curve never loops
 * back on itself between two points.
 */
export function splineChain(pts: Pt[], closed: boolean): Chain {
  const n = pts.length;
  if (n < 2) return { edges: [], closed: false };
  if (n === 2) return { edges: [lineEdge(pts[0]!.x, pts[0]!.y, pts[1]!.x, pts[1]!.y)], closed: false };
  const at = (i: number): Pt => {
    if (closed) return pts[((i % n) + n) % n]!;
    return pts[Math.max(0, Math.min(n - 1, i))]!;
  };
  const edges: Edge[] = [];
  const count = closed ? n : n - 1;
  for (let i = 0; i < count; i++) {
    const p0 = at(i - 1);
    const p1 = at(i);
    const p2 = at(i + 1);
    const p3 = at(i + 2);
    const d = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    if (d < 1e-9) continue;
    let t1x = (p2.x - p0.x) / 6;
    let t1y = (p2.y - p0.y) / 6;
    let t2x = (p3.x - p1.x) / 6;
    let t2y = (p3.y - p1.y) / 6;
    const cap = d * 0.45;
    const l1 = Math.hypot(t1x, t1y);
    const l2 = Math.hypot(t2x, t2y);
    if (l1 > cap) {
      t1x *= cap / l1;
      t1y *= cap / l1;
    }
    if (l2 > cap) {
      t2x *= cap / l2;
      t2y *= cap / l2;
    }
    edges.push(cubicEdge(p1.x, p1.y, p1.x + t1x, p1.y + t1y, p2.x - t2x, p2.y - t2y, p2.x, p2.y));
  }
  return { edges, closed };
}

/** Regular polygon or star, as points. `inner` < 1 makes a star with that inner radius ratio. */
export function regularPoints(cx: number, cy: number, r: number, sides: number, rot = 0, inner = 1): Pt[] {
  const pts: Pt[] = [];
  const star = inner < 1;
  const count = star ? sides * 2 : sides;
  for (let i = 0; i < count; i++) {
    const a = rot - Math.PI / 2 + (i * Math.PI * 2) / count;
    const rr = star && i % 2 === 1 ? r * inner : r;
    pts.push({ x: cx + Math.cos(a) * rr, y: cy + Math.sin(a) * rr });
  }
  return pts;
}

/** How much of a smooth corner's turn is eased, the rest staying a circle: 0.6 is close to the corners of iOS icons. */
const SMOOTHING = 0.6;

/**
 * Closed polygon whose corners may be rounded. `radii[i]` rounds the corner at
 * `pts[i]`; the rounding is an exact circular arc tangent to both sides, and is
 * held back to half of the shorter side so neighbouring corners never collide.
 *
 * `smooth` makes each rounding a G2 corner instead. The middle of the corner is
 * still the circle of that radius, but it no longer starts where the straight
 * side ends: a short curve on each side eases into it, with no bend at all
 * where it leaves the side and exactly the circle's bend where it meets the
 * circle. So the bend never jumps (with a plain arc it jumps from nothing to
 * 1/r, which the eye reads as a faint kink in a highlight). The corner is cut
 * exactly as deep as before; it only starts about a third further back along
 * each side (for a right angle), up to the same half-a-side limit.
 */
export function roundedPolygonChain(pts: Pt[], radii?: number[], smooth = false): Chain {
  const n = pts.length;
  if (!radii || n < 3 || !radii.some((r) => r > 0)) return polygonChain(pts);
  // For each corner: where the straight side stops (entry) and resumes (exit), and the arc between.
  const entry: Pt[] = [];
  const exit: Pt[] = [];
  const arcs: (Edge[] | null)[] = [];
  for (let i = 0; i < n; i++) {
    const v = pts[i]!;
    const a = pts[(i - 1 + n) % n]!;
    const b = pts[(i + 1) % n]!;
    const la = Math.hypot(a.x - v.x, a.y - v.y);
    const lb = Math.hypot(b.x - v.x, b.y - v.y);
    let r = radii[i] ?? 0;
    if (r <= 0 || la < 1e-9 || lb < 1e-9) {
      entry.push(v);
      exit.push(v);
      arcs.push(null);
      continue;
    }
    const ux = (a.x - v.x) / la;
    const uy = (a.y - v.y) / la;
    const wx = (b.x - v.x) / lb;
    const wy = (b.y - v.y) / lb;
    const cos = Math.max(-1, Math.min(1, ux * wx + uy * wy));
    const tanHalf = Math.sqrt((1 - cos) / (1 + cos + 1e-12));
    if (!isFinite(tanHalf) || tanHalf < 1e-6 || tanHalf > 1e6) {
      entry.push(v);
      exit.push(v);
      arcs.push(null);
      continue;
    }
    const max = Math.min(la, lb) / 2;
    // Smooth: how much of the corner's turn each easing curve takes (the circle keeps the rest), as a tangent of
    // half that angle. Each curve is a cubic from the side (three points in a row on the side: no bend there) to
    // the circle, sized so its bend on arriving is the circle's own, 1/r.
    const ease = smooth ? Math.tan(((Math.PI - Math.acos(cos)) * SMOOTHING) / 4) : 0;
    const easeB = 0.75 * ease * (1 + ease * ease);
    // How far back along the side the corner starts, per unit of radius.
    const reach = 1 / tanHalf + (smooth ? 3 * easeB - ease : 0);
    if (r * reach > max) r = max / reach;
    const d = r / tanHalf;
    const p1 = { x: v.x + ux * d, y: v.y + uy * d };
    const p2 = { x: v.x + wx * d, y: v.y + wy * d };
    const bx = ux + wx;
    const by = uy + wy;
    const bl = Math.hypot(bx, by) || 1;
    const dist = Math.hypot(d, r);
    const cx = v.x + (bx / bl) * dist;
    const cy = v.y + (by / bl) * dist;
    const a1 = Math.atan2(p1.y - cy, p1.x - cx);
    let sweep = Math.atan2(p2.y - cy, p2.x - cx) - a1;
    if (sweep > Math.PI) sweep -= Math.PI * 2;
    if (sweep <= -Math.PI) sweep += Math.PI * 2;
    if (!smooth) {
      entry.push(p1);
      exit.push(p2);
      arcs.push([arcEdge(cx, cy, r, a1, a1 + sweep)]);
      continue;
    }
    // Where each easing curve starts on its side, its two control points on that side, and where it meets the circle.
    const start = r * reach;
    const near = d - r * ease;
    const far = start - 2 * r * easeB;
    const on = (k: number, dx: number, dy: number): Pt => ({ x: v.x + dx * k, y: v.y + dy * k });
    const turn = (sweep * SMOOTHING) / 2;
    const at = (ang: number): Pt => ({ x: cx + r * Math.cos(ang), y: cy + r * Math.sin(ang) });
    const s1 = on(start, ux, uy);
    const s2 = on(start, wx, wy);
    const m1 = at(a1 + turn);
    const m2 = at(a1 + sweep - turn);
    const c1 = on(far, ux, uy);
    const c2 = on(near, ux, uy);
    const c3 = on(near, wx, wy);
    const c4 = on(far, wx, wy);
    entry.push(s1);
    exit.push(s2);
    arcs.push([cubicEdge(s1.x, s1.y, c1.x, c1.y, c2.x, c2.y, m1.x, m1.y), arcEdge(cx, cy, r, a1 + turn, a1 + sweep - turn), cubicEdge(m2.x, m2.y, c3.x, c3.y, c4.x, c4.y, s2.x, s2.y)]);
  }
  const edges: Edge[] = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const from = exit[i]!;
    const to = entry[j]!;
    if (Math.hypot(to.x - from.x, to.y - from.y) > 1e-9) edges.push(lineEdge(from.x, from.y, to.x, to.y));
    const arc = arcs[j];
    if (arc) edges.push(...arc);
  }
  return { edges, closed: true };
}
