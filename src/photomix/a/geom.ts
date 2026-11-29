import type { Layer, Rect } from './model';

/** A 2D affine map: x' = a x + c y + e, y' = b x + d y + f (the canvas setTransform order). */
export type Affine = [number, number, number, number, number, number];

export const IDENTITY: Affine = [1, 0, 0, 1, 0, 0];

/** `m` after `n`: first n, then m. */
export function mul(m: Affine, n: Affine): Affine {
  return [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
}

export function invert(m: Affine): Affine {
  const det = m[0] * m[3] - m[1] * m[2] || 1e-12;
  const a = m[3] / det;
  const b = -m[1] / det;
  const c = -m[2] / det;
  const d = m[0] / det;
  return [a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])];
}

export function apply(m: Affine, x: number, y: number): { x: number; y: number } {
  return { x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] };
}

type Placed = Pick<Layer, 'x' | 'y' | 'w' | 'h' | 'scale' | 'rotation' | 'flipX' | 'flipY'>;

/** Image pixels → canvas pixels. */
export function layerMatrix(l: Placed): Affine {
  const cos = Math.cos(l.rotation);
  const sin = Math.sin(l.rotation);
  const sx = l.scale * (l.flipX ? -1 : 1);
  const sy = l.scale * (l.flipY ? -1 : 1);
  // translate(x, y) · rotate · scale(sx, sy) · translate(-w/2, -h/2)
  const a = cos * sx;
  const b = sin * sx;
  const c = -sin * sy;
  const d = cos * sy;
  return [a, b, c, d, l.x - (a * l.w) / 2 - (c * l.h) / 2, l.y - (b * l.w) / 2 - (d * l.h) / 2];
}

export function layerCorners(l: Placed): { x: number; y: number }[] {
  const m = layerMatrix(l);
  return [apply(m, 0, 0), apply(m, l.w, 0), apply(m, l.w, l.h), apply(m, 0, l.h)];
}

/** Canvas point → image pixel, or null outside the image. */
export function toLayer(l: Placed, x: number, y: number): { x: number; y: number } | null {
  const p = apply(invert(layerMatrix(l)), x, y);
  return p.x >= 0 && p.y >= 0 && p.x < l.w && p.y < l.h ? p : null;
}

export function boundsOf(points: { x: number; y: number }[]): Rect {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const p of points) {
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x);
    y1 = Math.max(y1, p.y);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** The largest rect of aspect `ratio` (w / h) centred in `box`. */
export function fitAspect(box: Rect, ratio: number): Rect {
  let w = box.w;
  let h = w / ratio;
  if (h > box.h) {
    h = box.h;
    w = h * ratio;
  }
  return { x: box.x + (box.w - w) / 2, y: box.y + (box.h - h) / 2, w, h };
}
