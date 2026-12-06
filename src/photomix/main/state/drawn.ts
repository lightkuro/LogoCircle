/**
 * Text and shape layers. Each is drawn into a picture like any photo, so everything else
 * (cut out, looks, blending, saving) treats it the same; what it was drawn from stays on the
 * layer, so the words, font, shape and color can be changed later and it is drawn again.
 */
import type { BorderSpec, LayerSource, ShapeSpec, ShapeType, TextSpec } from '../core/model';
import { MAX_BORDER, uid } from '../core/model';
import { createAsset, makeCanvas } from './assets';

/** Letters are drawn this tall; the layer's own scale then sizes them on the picture. */
const FONT_PX = 200;
const MAX_SIDE = 4096;

export const SWATCHES = ['#ffffff', '#111113', '#e5484d', '#f59e0b', '#facc15', '#22c55e', '#0ea5e9', '#6366f1', '#ec4899'];

export const SHAPE_NAMES: Record<ShapeType, string> = { rect: 'Rectangle', round: 'Rounded', ellipse: 'Circle', triangle: 'Triangle', star: 'Star', heart: 'Heart', arrow: 'Arrow', line: 'Line' };

export interface FontChoice {
  id: string;
  name: string;
  /** The CSS family, usable once `ready` has resolved. */
  family: string;
  ready: Promise<string>;
}

/** LogoCircle's most used fonts, each fetched only when it is first shown or used. */
export async function fontChoices(): Promise<FontChoice[]> {
  const [{ FONTS }, { cssFamily, cssFontReady }] = await Promise.all([import('@/text/fonts'), import('@/text/load')]);
  return FONTS.filter((f) => f.popular).map((f) => ({ id: f.id, name: f.name, family: cssFamily(f), ready: cssFontReady(f) }));
}

async function familyOf(id: string): Promise<string> {
  try {
    const { fontDef, cssFontReady } = await import('@/text/load');
    const def = fontDef(id) ?? fontDef('poppins');
    return def ? await cssFontReady(def) : 'system-ui';
  } catch {
    return 'system-ui';
  }
}

const borderWidth = (b: BorderSpec | undefined): number => (b && b.width > 0 ? Math.min(MAX_BORDER, b.width) : 0);

/** The words as a picture, in their font and color, on nothing. */
export function drawText(spec: TextSpec, family: string): HTMLCanvasElement {
  const lines = (spec.content.trim() ? spec.content : 'Text').split('\n').slice(0, 20);
  const probe = makeCanvas(8, 8).getContext('2d')!;
  let px = FONT_PX;
  const font = (): string => `${px}px "${family}", system-ui, sans-serif`;
  probe.font = font();
  let widest = Math.max(1, ...lines.map((l) => probe.measureText(l || ' ').width));
  const lineH = (): number => px * 1.18;
  // Long lines are drawn smaller rather than on a picture too big to hold.
  const fit = Math.min(1, (MAX_SIDE - px) / widest, (MAX_SIDE - px) / (lines.length * lineH()));
  if (fit < 1) {
    px = Math.max(24, Math.floor(px * fit));
    probe.font = font();
    widest = Math.max(1, ...lines.map((l) => probe.measureText(l || ' ').width));
  }
  // Room all round for tails, accents and slanted letters that reach past their own width.
  const edge = borderWidth(spec.border);
  const pad = Math.ceil(px * 0.28 + edge);
  const c = makeCanvas(widest + pad * 2, lines.length * lineH() + pad * 2);
  const g = c.getContext('2d')!;
  g.font = font();
  g.fillStyle = spec.color || '#000';
  g.textBaseline = 'alphabetic';
  g.textAlign = spec.align;
  const x = spec.align === 'left' ? pad : spec.align === 'right' ? c.width - pad : c.width / 2;
  const each = (draw: (line: string, lx: number, ly: number) => void): void => lines.forEach((line, i) => draw(line, x, pad + lineH() * i + px * 0.9));
  // The border goes down first, twice as wide, and the letters cover its inner half: it only ever grows outwards.
  if (edge && spec.border) {
    g.strokeStyle = spec.border.color;
    g.lineWidth = edge * 2;
    g.lineJoin = 'round';
    each((line, lx, ly) => g.strokeText(line, lx, ly));
  }
  // No color: the letters clear the border's inner half instead, leaving only the outline.
  if (!spec.color) g.globalCompositeOperation = 'destination-out';
  each((line, lx, ly) => g.fillText(line, lx, ly));
  return c;
}

/** A shape as a picture. */
export function drawShape(spec: ShapeSpec): HTMLCanvasElement {
  const wide = spec.type === 'line' || spec.type === 'arrow';
  const w = 800;
  const h = spec.type === 'line' ? 64 : wide ? 360 : spec.type === 'rect' || spec.type === 'round' ? 560 : 800;
  const edge = borderWidth(spec.border);
  const c = makeCanvas(w + edge * 2, h + edge * 2);
  const g = c.getContext('2d')!;
  g.translate(edge, edge);
  g.fillStyle = spec.color || '#000';
  g.beginPath();
  switch (spec.type) {
    case 'rect':
      g.rect(0, 0, w, h);
      break;
    case 'round':
      g.roundRect(0, 0, w, h, 90);
      break;
    case 'ellipse':
      g.ellipse(w / 2, h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
      break;
    case 'triangle':
      g.moveTo(w / 2, h * 0.07);
      g.lineTo(w, h * 0.93);
      g.lineTo(0, h * 0.93);
      g.closePath();
      break;
    case 'star':
      for (let i = 0; i < 10; i++) {
        const r = i % 2 ? w * 0.2 : w / 2;
        const a = (i / 10) * Math.PI * 2 - Math.PI / 2;
        g.lineTo(w / 2 + Math.cos(a) * r, h * 0.525 + Math.sin(a) * r);
      }
      g.closePath();
      break;
    case 'heart':
      g.moveTo(w / 2, h * 0.92);
      g.bezierCurveTo(w * -0.12, h * 0.52, w * 0.1, h * 0.02, w / 2, h * 0.3);
      g.bezierCurveTo(w * 0.9, h * 0.02, w * 1.12, h * 0.52, w / 2, h * 0.92);
      g.closePath();
      break;
    case 'arrow':
      g.moveTo(0, h * 0.34);
      g.lineTo(w * 0.6, h * 0.34);
      g.lineTo(w * 0.6, 0);
      g.lineTo(w, h / 2);
      g.lineTo(w * 0.6, h);
      g.lineTo(w * 0.6, h * 0.66);
      g.lineTo(0, h * 0.66);
      g.closePath();
      break;
    case 'line':
      g.roundRect(0, 0, w, h, h / 2);
      break;
  }
  if (edge && spec.border) {
    g.strokeStyle = spec.border.color;
    g.lineWidth = edge * 2;
    g.lineJoin = 'round';
    g.stroke();
  }
  // No color: the shape clears the border's inner half instead, leaving only the outline.
  if (!spec.color) g.globalCompositeOperation = 'destination-out';
  g.fill();
  return c;
}

const firstWords = (s: string): string => s.trim().split('\n')[0].slice(0, 24) || 'Text';

/** A new text layer's picture and what it was drawn from. */
export async function textSource(spec: TextSpec): Promise<LayerSource> {
  const canvas = drawText(spec, await familyOf(spec.font));
  return { id: uid('l'), name: firstWords(spec.content), kind: 'text', src: createAsset('image', canvas), w: canvas.width, h: canvas.height, text: spec };
}

export function shapeSource(spec: ShapeSpec): LayerSource {
  const canvas = drawShape(spec);
  return { id: uid('l'), name: SHAPE_NAMES[spec.type], kind: 'shape', src: createAsset('image', canvas), w: canvas.width, h: canvas.height, shape: spec };
}

/** The same text layer drawn again after a change: a new picture, its size, and a name from its words. */
export async function redrawText(spec: TextSpec): Promise<{ src: string; w: number; h: number; name: string }> {
  const canvas = drawText(spec, await familyOf(spec.font));
  return { src: createAsset('image', canvas), w: canvas.width, h: canvas.height, name: firstWords(spec.content) };
}

/** A background's picture: a small square of its color, which the layer stretches over the whole canvas. */
const BACK_SIDE = 64;

function drawBackground(color: string): HTMLCanvasElement {
  const c = makeCanvas(BACK_SIDE, BACK_SIDE);
  const g = c.getContext('2d')!;
  g.fillStyle = color;
  g.fillRect(0, 0, BACK_SIDE, BACK_SIDE);
  return c;
}

export function backgroundSource(color: string): LayerSource {
  return { id: uid('l'), name: 'Background', kind: 'background', src: createAsset('image', drawBackground(color), true), w: BACK_SIDE, h: BACK_SIDE, color };
}

export function redrawBackground(color: string): { src: string; w: number; h: number } {
  return { src: createAsset('image', drawBackground(color), true), w: BACK_SIDE, h: BACK_SIDE };
}

export function redrawShape(spec: ShapeSpec): { src: string; w: number; h: number; name: string } {
  const canvas = drawShape(spec);
  return { src: createAsset('image', canvas), w: canvas.width, h: canvas.height, name: SHAPE_NAMES[spec.type] };
}
