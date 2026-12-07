import type { Font, PathCommand } from 'opentype.js';
import { cubicEdge, lineEdge, transformRings, type Edge, type Mat, type Ring } from '@/geom';
import { normalizeRings } from '@/engine';
import type { EdgesGuide, Fill, Group, Shape, TextInfo } from '@/model/types';
import { borderStroke } from '@/model/border';
import { uid } from '@/model/ids';
import { loadFont } from './load';
import { shape } from './gsub';
import type { TextStyle } from './styles';
import { breakLines, fitSize, lineWidth, LEADING, type Align, type Piece } from './wrap';

/** Turn one glyph's drawing commands into closed rings. */
function commandsToRings(cmds: PathCommand[]): Ring[] {
  const rings: Ring[] = [];
  let ring: Edge[] = [];
  let sx = 0;
  let sy = 0;
  let x = 0;
  let y = 0;
  const close = (): void => {
    if (ring.length) {
      if (Math.hypot(x - sx, y - sy) > 1e-6) ring.push(lineEdge(x, y, sx, sy));
      if (ring.length >= 2 || ring[0]?.c.k !== 'L') rings.push(ring);
    }
    ring = [];
  };
  for (const c of cmds) {
    switch (c.type) {
      case 'M':
        close();
        sx = x = c.x;
        sy = y = c.y;
        break;
      case 'L':
        if (Math.hypot(c.x - x, c.y - y) > 1e-6) ring.push(lineEdge(x, y, c.x, c.y));
        x = c.x;
        y = c.y;
        break;
      case 'Q': {
        // Degree-elevate the quadratic so everything downstream deals with cubics only.
        const x1 = x + (2 / 3) * (c.x1 - x);
        const y1 = y + (2 / 3) * (c.y1 - y);
        const x2 = c.x + (2 / 3) * (c.x1 - c.x);
        const y2 = c.y + (2 / 3) * (c.y1 - c.y);
        ring.push(cubicEdge(x, y, x1, y1, x2, y2, c.x, c.y));
        x = c.x;
        y = c.y;
        break;
      }
      case 'C':
        ring.push(cubicEdge(x, y, c.x1, c.y1, c.x2, c.y2, c.x, c.y));
        x = c.x;
        y = c.y;
        break;
      case 'Z':
        close();
        x = sx;
        y = sy;
        break;
    }
  }
  close();
  return rings;
}

export interface Glyph {
  char: string;
  rings: Ring[];
}

export interface Layout {
  glyphs: Glyph[];
  /** Width of the widest line, and the vertical extent of one line, used for centring. */
  width: number;
  ascent: number;
  descent: number;
  /** Where the block's left edge is: 0 for text set from the left, minus half its width when centred, minus its width from the right. */
  left: number;
  /** How many lines, and how far apart their baselines are. */
  lines: number;
  lineHeight: number;
  /** Characters none of the font's files could draw. */
  missing: string[];
}

/** How a text is set as a block: where lines break, how they line up, and how far apart they are. */
export interface Block {
  /** Lines break to stay within this width (absent: only where typed). */
  wrap?: number;
  /** Absent: from the left, as text always was. */
  align?: Align;
  /** Line height as a multiple of the size. */
  leading?: number;
}

function fontFor(fonts: Font[], ch: string): Font | null {
  for (const f of fonts) if (f.charToGlyphIndex(ch) > 0) return f;
  return null;
}

/** The word split into runs that one font draws, so features apply within each. */
function runs(fonts: Font[], chars: string[]): { font: Font; text: string }[] {
  const out: { font: Font; text: string }[] = [];
  for (const ch of chars) {
    const font = fontFor(fonts, ch) ?? fonts[0]!;
    const last = out[out.length - 1];
    if (last && last.font === font) last.text += ch;
    else out.push({ font, text: ch });
  }
  return out;
}

/** A glyph ready to be placed: which one, of which font, for which letters. */
interface Item extends Piece {
  font: Font;
  index: number;
  chars: string;
}

export interface Measured {
  /** One list of glyphs for each typed line, measured for letters one unit tall. */
  paras: Item[][];
  ascent: number;
  descent: number;
  missing: string[];
}

/** Shape the text and measure every glyph, for letters one unit tall. Nothing is drawn yet. */
export async function measureText(value: string, fontId: string, spacing: number, style?: TextStyle): Promise<Measured> {
  const fonts = await loadFont(fontId, style);
  const primary = fonts[0]!;
  const features = style?.features ?? [];
  const missing: string[] = [];
  const paras = value.split('\n').map((line) => {
    const out: Item[] = [];
    for (const run of runs(fonts, [...line])) {
      const font = run.font;
      const unit = 1 / font.unitsPerEm;
      const items = shape(font, run.text, features);
      for (let i = 0; i < items.length; i++) {
        const item = items[i]!;
        const glyph = font.glyphs.get(item.index);
        if (/^\s+$/.test(item.chars)) {
          out.push({ font, index: item.index, chars: item.chars, adv: (glyph.advanceWidth ?? font.unitsPerEm * 0.3) * unit + spacing, kern: 0, space: true });
          continue;
        }
        if (item.index === 0) for (const ch of item.chars) if (!missing.includes(ch)) missing.push(ch);
        const next = items[i + 1];
        out.push({
          font,
          index: item.index,
          chars: item.chars,
          adv: (glyph.advanceWidth ?? 0) * unit + spacing,
          kern: next ? font.getKerningValue(item.index, next.index) * unit : 0,
          space: false,
        });
      }
    }
    return out;
  });
  return { paras, ascent: primary.ascender / primary.unitsPerEm, descent: primary.descender / primary.unitsPerEm, missing };
}

/** The biggest size up to `max` at which measured text fits a room `width` by `height`. */
export function fitMeasured(measured: Measured, spacing: number, room: { max: number; width: number; height: number; wrap: boolean; leading?: number }): number {
  return fitSize(measured.paras, spacing, { ...room, min: Math.min(room.max, 12), leading: room.leading ?? LEADING, ascent: measured.ascent, descent: measured.descent });
}

/**
 * Set measured text at a size. Each glyph becomes its own set of rings so
 * letters can later be moved one at a time; a ligature is one glyph for
 * several letters, and a spacer glyph that draws nothing gives its letters to
 * the next one. The first line's baseline is y = 0, starting at x = 0 (or
 * centred on it, or ending at it: see Layout.left).
 */
export function setText(measured: Measured, size: number, spacing: number, block: Block = {}): Layout {
  const { lines } = breakLines(measured.paras, block.wrap !== undefined && block.wrap > 0 ? block.wrap / size : undefined, spacing);
  const lineHeight = (block.leading ?? LEADING) * size;
  const widths = lines.map((l) => lineWidth(measured.paras[l.para]!, l.a, l.b, spacing) * size);
  const width = Math.max(0, ...widths);
  const align = block.align ?? 'left';
  const left = align === 'center' ? -width / 2 : align === 'right' ? -width : 0;
  const glyphs: Glyph[] = [];
  lines.forEach((l, n) => {
    const items = measured.paras[l.para]!;
    let x = left + (align === 'center' ? (width - widths[n]!) / 2 : align === 'right' ? width - widths[n]! : 0);
    const y = n * lineHeight;
    let pending = '';
    for (let i = l.a; i < l.b; i++) {
      const item = items[i]!;
      if (!item.space) {
        let rings = commandsToRings(item.font.glyphs.get(item.index).getPath(x, y, size).commands);
        if (rings.length) {
          try {
            // Many fonts build letters from overlapping pieces; merge them so cuts are clean.
            const clean = normalizeRings(rings);
            if (clean.length) rings = clean;
          } catch {
            /* keep the raw outline */
          }
          glyphs.push({ char: pending + item.chars, rings });
          pending = '';
        } else pending += item.chars;
      }
      x += (item.adv + item.kern) * size;
    }
  });
  return { glyphs, width, left, ascent: measured.ascent * size, descent: measured.descent * size, lines: lines.length, lineHeight, missing: measured.missing };
}

/** Lay text out on a baseline starting at the origin: measured, broken into lines and set. */
export async function layoutText(value: string, fontId: string, size: number, spacing: number, style?: TextStyle, block?: Block): Promise<Layout> {
  return setText(await measureText(value, fontId, spacing, style), size, spacing, block);
}

/** The shapes (one per letter) and the group for a word, placed by `m`. */
export function textShapes(layout: Layout, info: Omit<TextInfo, 'pristine' | 'm'>, m: Mat, groupId = uid('w')): { shapes: Shape[]; group: Group } {
  const b = info.border && info.border.width > 0 ? info.border : null;
  const fill: Fill | null = b?.hollow ? null : info.fill;
  const stroke = b ? borderStroke(b) : undefined;
  const shapes: Shape[] = layout.glyphs.map((g) => ({
    id: uid('s'),
    rings: transformRings(g.rings, m),
    fill,
    ...(stroke ? { stroke } : null),
    group: groupId,
    name: g.char,
  }));
  const group: Group = { id: groupId, kind: 'text', name: info.value.replace(/\s+/g, ' '), text: { ...info, m, pristine: true } };
  return { shapes, group };
}

/**
 * The word as outlines instead of letters: one closed outline for each line of
 * each letter (an O is two), grouped as the word, to color in, cut or thicken
 * like any drawn outline.
 */
export function textOutlines(layout: Layout, value: string, m: Mat, groupId = uid('w')): { guides: EdgesGuide[]; group: Group } {
  const guides: EdgesGuide[] = layout.glyphs.flatMap((g) =>
    transformRings(g.rings, m).map((edges) => ({ id: uid('g'), type: 'edges' as const, edges, closed: true, width: 0, group: groupId, name: g.char })),
  );
  return { guides, group: { id: groupId, kind: 'group', name: value.replace(/\s+/g, ' '), letters: true } };
}
