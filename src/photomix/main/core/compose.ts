/**
 * Puts the layers together into the final picture, in plain arithmetic, so a full-size save
 * can run in a worker (no canvas needed) and be tested without a browser.
 */
import { blendOver } from './blend';
import { cropRect, invert, layerMatrix, mul, type BlendMode, type Doc, type Layer, type Mat } from './model';

export interface Pixels {
  data: Uint8ClampedArray;
  w: number;
  h: number;
}

export interface Sprite extends Pixels {
  /** From the sprite's pixels to the output's. */
  matrix: Mat;
  opacity: number;
  blend: BlendMode;
}

/** Half the size, averaging with alpha taken into account (clear pixels do not darken edges). */
export function halve(p: Pixels): Pixels {
  const w = Math.max(1, Math.ceil(p.w / 2));
  const h = Math.max(1, Math.ceil(p.h / 2));
  const out = new Uint8ClampedArray(w * h * 4);
  const src = p.data;
  for (let y = 0; y < h; y++) {
    const y0 = y * 2;
    const y1 = Math.min(p.h - 1, y0 + 1);
    for (let x = 0; x < w; x++) {
      const x0 = x * 2;
      const x1 = Math.min(p.w - 1, x0 + 1);
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let k = 0; k < 4; k++) {
        const i = ((k < 2 ? y0 : y1) * p.w + (k % 2 ? x1 : x0)) * 4;
        const al = src[i + 3];
        r += src[i] * al;
        g += src[i + 1] * al;
        b += src[i + 2] * al;
        a += al;
      }
      const o = (y * w + x) * 4;
      if (a > 0) {
        out[o] = r / a;
        out[o + 1] = g / a;
        out[o + 2] = b / a;
        out[o + 3] = a / 4;
      }
    }
  }
  return { data: out, w, h };
}

/** Draw sprites, bottom first, onto `out` (RGBA, not premultiplied, starts clear). */
export function composite(out: Uint8ClampedArray, W: number, H: number, sprites: Sprite[]): void {
  for (const sprite of sprites) {
    if (sprite.opacity <= 0) continue;
    let px: Pixels = sprite;
    let m = sprite.matrix;
    // Shrinking a lot: step down by halves first so detail is averaged, not skipped.
    let size = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
    while (size < 0.5 && px.w > 1 && px.h > 1) {
      px = halve(px);
      m = mul(m, [2, 0, 0, 2, 0, 0]);
      size *= 2;
    }
    drawSprite(out, W, H, px, m, sprite.opacity, sprite.blend);
  }
}

function drawSprite(out: Uint8ClampedArray, W: number, H: number, px: Pixels, m: Mat, opacity: number, blend: BlendMode): void {
  const { data, w, h } = px;
  const inv = invert(m);
  // Where the sprite lands.
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [cx, cy] of [
    [0, 0],
    [w, 0],
    [w, h],
    [0, h],
  ]) {
    const x = m[0] * cx + m[2] * cy + m[4];
    const y = m[1] * cx + m[3] * cy + m[5];
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  const x0 = Math.max(0, Math.floor(minX) - 1);
  const y0 = Math.max(0, Math.floor(minY) - 1);
  const x1 = Math.min(W, Math.ceil(maxX) + 1);
  const y1 = Math.min(H, Math.ceil(maxY) + 1);
  // How much of the source one output pixel spans, to fade the sprite's own edge over one output pixel.
  const su = Math.abs(inv[0]) + Math.abs(inv[2]) || 1;
  const sv = Math.abs(inv[1]) + Math.abs(inv[3]) || 1;
  for (let Y = y0; Y < y1; Y++) {
    // Source position of this row's first pixel centre, then a constant step per pixel.
    let u = inv[0] * (x0 + 0.5) + inv[2] * (Y + 0.5) + inv[4];
    let v = inv[1] * (x0 + 0.5) + inv[3] * (Y + 0.5) + inv[5];
    let o = (Y * W + x0) * 4;
    for (let X = x0; X < x1; X++, o += 4, u += inv[0], v += inv[1]) {
      const cu = Math.min(1, u / su + 0.5, (w - u) / su + 0.5);
      const cv = Math.min(1, v / sv + 0.5, (h - v) / sv + 0.5);
      if (cu <= 0 || cv <= 0) continue;
      // Four neighbours, weighted. Past the edge the last row or column repeats.
      const fu = u - 0.5;
      const fv = v - 0.5;
      const fx = Math.floor(fu);
      const fy = Math.floor(fv);
      const tx = fu - fx;
      const ty = fv - fy;
      const xa = fx < 0 ? 0 : fx >= w ? w - 1 : fx;
      const xb = fx + 1 < 0 ? 0 : fx + 1 >= w ? w - 1 : fx + 1;
      const ya = (fy < 0 ? 0 : fy >= h ? h - 1 : fy) * w;
      const yb = (fy + 1 < 0 ? 0 : fy + 1 >= h ? h - 1 : fy + 1) * w;
      const i00 = (ya + xa) * 4;
      const i10 = (ya + xb) * 4;
      const i01 = (yb + xa) * 4;
      const i11 = (yb + xb) * 4;
      const w00 = (1 - tx) * (1 - ty) * data[i00 + 3];
      const w10 = tx * (1 - ty) * data[i10 + 3];
      const w01 = (1 - tx) * ty * data[i01 + 3];
      const w11 = tx * ty * data[i11 + 3];
      const a = w00 + w10 + w01 + w11;
      if (a < 0.25) continue;
      const r = (data[i00] * w00 + data[i10] * w10 + data[i01] * w01 + data[i11] * w11) / a;
      const g = (data[i00 + 1] * w00 + data[i10 + 1] * w10 + data[i01 + 1] * w01 + data[i11 + 1] * w11) / a;
      const b = (data[i00 + 2] * w00 + data[i10 + 2] * w10 + data[i01 + 2] * w01 + data[i11 + 2] * w11) / a;
      blendOver(out, o, r, g, b, (a / 255) * cu * cv * opacity, blend);
    }
  }
}

/** Replace transparency with a solid colour (for formats that have none). */
export function flatten(data: Uint8ClampedArray, r: number, g: number, b: number): void {
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3] / 255;
    data[i] = data[i] * a + r * (1 - a);
    data[i + 1] = data[i + 1] * a + g * (1 - a);
    data[i + 2] = data[i + 2] * a + b * (1 - a);
    data[i + 3] = 255;
  }
}

export function outputSize(doc: Pick<Doc, 'w' | 'h' | 'crop'>, scale: number): { w: number; h: number } {
  const crop = cropRect(doc);
  return { w: Math.max(1, Math.round(crop.w * scale)), h: Math.max(1, Math.round(crop.h * scale)) };
}

/**
 * The whole project as pixels. `pixelsOf` gives each layer's finished pixels (cut out and
 * adjusted); hidden layers and layers without pixels are skipped.
 */
export function renderDoc(doc: Doc, pixelsOf: (layer: Layer) => Pixels | undefined, scale = 1, background: [number, number, number] | null = null): Pixels {
  const { w, h } = outputSize(doc, scale);
  const crop = cropRect(doc);
  // Keep the picture's exact shape even after rounding to whole pixels.
  const sx = w / crop.w;
  const sy = h / crop.h;
  const out = new Uint8ClampedArray(w * h * 4);
  const sprites: Sprite[] = [];
  for (const layer of doc.layers) {
    if (layer.hidden || layer.opacity <= 0) continue;
    const px = pixelsOf(layer);
    if (!px) continue;
    const toOut: Mat = [sx, 0, 0, sy, -crop.x * sx, -crop.y * sy];
    const matrix = mul(mul(toOut, layerMatrix(layer)), [layer.w / px.w, 0, 0, layer.h / px.h, 0, 0]);
    sprites.push({ ...px, matrix, opacity: layer.opacity, blend: layer.blend });
  }
  composite(out, w, h, sprites);
  if (background) flatten(out, background[0], background[1], background[2]);
  return { data: out, w, h };
}
