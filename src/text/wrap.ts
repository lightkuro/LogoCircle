/**
 * Breaking text into lines and sizing it to fit, on plain numbers: every
 * width here is for letters one unit tall, so the same answer scales to any
 * size.
 */

/** One glyph: how far it moves the pen (letter spacing included), its kerning with the next, and whether it is a space. */
export interface Piece {
  adv: number;
  kern: number;
  space: boolean;
}

/** A line: pieces `a` up to (not including) `b` of paragraph `para`. */
export interface Line {
  para: number;
  a: number;
  b: number;
}

export type Align = 'left' | 'center' | 'right';

/** Line height as a multiple of the letter size, unless the text says otherwise. */
export const LEADING = 1.15;

/** Width of pieces a..b-1 set as one line. */
export function lineWidth(pieces: Piece[], a: number, b: number, spacing: number): number {
  let w = 0;
  for (let i = a; i < b; i++) w += pieces[i]!.adv + (i + 1 < b ? pieces[i]!.kern : 0);
  return b > a ? Math.max(0, w - spacing) : 0;
}

/** A line without the spaces at its ends. */
function trimmed(pieces: Piece[], para: number, a: number, b: number): Line {
  while (a < b && pieces[a]!.space) a++;
  while (b > a && pieces[b - 1]!.space) b--;
  return { para, a, b };
}

/**
 * Break paragraphs into lines no wider than `max` (no limit when absent):
 * at spaces where it can, inside a word only when the word alone is too wide.
 * `split` says whether a word had to be broken.
 */
export function breakLines(paras: Piece[][], max: number | undefined, spacing: number): { lines: Line[]; split: boolean } {
  const lines: Line[] = [];
  let split = false;
  paras.forEach((pieces, para) => {
    if (max === undefined || !(max > 0)) return void lines.push(trimmed(pieces, para, 0, pieces.length));
    let a = 0;
    let brk = -1;
    for (let i = 0; i < pieces.length; i++) {
      if (pieces[i]!.space) {
        // spaces at the start of a line take no room
        if (i === a) a = i + 1;
        else brk = i;
        continue;
      }
      if (i === a || lineWidth(pieces, a, i + 1, spacing) <= max + 1e-9) continue;
      if (brk > a) {
        lines.push(trimmed(pieces, para, a, brk));
        a = brk + 1;
        // the word carried over may itself be too wide: look at it again
        while (a < i && lineWidth(pieces, a, i + 1, spacing) > max + 1e-9) {
          let cut = a + 1;
          while (cut < i && lineWidth(pieces, a, cut + 1, spacing) <= max + 1e-9) cut++;
          lines.push(trimmed(pieces, para, a, cut));
          a = cut;
          split = true;
        }
      } else {
        lines.push(trimmed(pieces, para, a, i));
        a = i;
        split = true;
      }
      brk = -1;
    }
    lines.push(trimmed(pieces, para, a, pieces.length));
  });
  return { lines, split };
}

export interface FitBox {
  /** The size asked for: the result is never bigger. */
  max: number;
  /** The smallest size worth giving. */
  min: number;
  /** Room to fit into. */
  width: number;
  height: number;
  /** May long lines be broken? */
  wrap: boolean;
  /** Line height, and the letters' reach above and below the baseline, for one unit of size. */
  leading: number;
  ascent: number;
  descent: number;
}

/**
 * The biggest size, up to the one asked for, at which the text fits the room.
 * A line a little too long is made smaller rather than broken; text much too
 * long for one line is broken into as few lines as give the biggest letters.
 */
export function fitSize(paras: Piece[][], spacing: number, box: FitBox): number {
  const high = (n: number): number => box.ascent - box.descent + (n - 1) * box.leading;
  const fits = (size: number, max: number | undefined): boolean => {
    const { lines, split } = breakLines(paras, max, spacing);
    if (split || high(lines.length) * size > box.height + 1e-6) return false;
    return lines.every((l) => lineWidth(paras[l.para]!, l.a, l.b, spacing) * size <= box.width + 1e-6);
  };
  const widest = Math.max(0, ...paras.map((p) => lineWidth(p, 0, p.length, spacing)));
  // as typed, one line for each line
  const plain = Math.min(box.max, widest > 0 ? box.width / widest : box.max, box.height / high(paras.length));
  if (!box.wrap || plain >= box.max * 0.6) return Math.max(box.min, plain);
  if (fits(box.max, box.width / box.max)) return box.max;
  let lo = Math.max(box.min, plain);
  let hi = box.max;
  if (!fits(lo, box.width / lo)) return lo;
  for (let i = 0; i < 18; i++) {
    const mid = (lo + hi) / 2;
    if (fits(mid, box.width / mid)) lo = mid;
    else hi = mid;
  }
  return lo;
}
