import { describe, expect, it } from 'vitest';
import { ellipseEdge, evalC, lineEdge, type Ring } from '@/geom';
import { newDoc } from '@/model/doc';
import type { Doc, Shape } from '@/model/types';
import { docToPdf, parseColor, pdfLayout } from './pdf';

const text = (bytes: Uint8Array): string => Array.from(bytes, (b) => String.fromCharCode(b)).join('');
const square = (x: number, y: number, s: number): Ring => [lineEdge(x, y, x + s, y), lineEdge(x + s, y, x + s, y + s), lineEdge(x + s, y + s, x, y + s), lineEdge(x, y + s, x, y)];
const shape = (id: string, rings: Ring[], more: Partial<Shape> = {}): Shape => ({ id, rings, fill: '#ff0000', ...more });
const withShapes = (shapes: Shape[], more: Partial<Doc> = {}): Doc => ({ ...newDoc('My logo'), shapes, ...more });
/** What the page draws: the body of object 4. */
const drawing = (pdf: string): string => /4 0 obj\n<< \/Length \d+ >>\nstream\n([\s\S]*?)\nendstream/.exec(pdf)![1]!;

describe('PDF export', () => {
  it('is a well-formed file: header, trailer, and a table that points at every object', () => {
    const pdf = text(docToPdf(withShapes([shape('a', [square(100, 100, 200)], { opacity: 0.5, stroke: { color: '#000000', width: 8 } })])));
    expect(pdf.startsWith('%PDF-1.4\n')).toBe(true);
    expect(pdf.endsWith('%%EOF\n')).toBe(true);
    const at = Number(/startxref\n(\d+)\n%%EOF/.exec(pdf)![1]);
    expect(pdf.slice(at, at + 5)).toBe('xref\n');
    const rows = [...pdf.slice(at).matchAll(/^(\d{10}) (\d{5}) ([nf]) $/gm)];
    const count = Number(/xref\n0 (\d+)\n/.exec(pdf)![1]);
    expect(rows.length).toBe(count);
    expect(count).toBe(Number(/\/Size (\d+)/.exec(pdf)![1]));
    expect(rows[0]![3]).toBe('f');
    rows.slice(1).forEach((row, i) => expect(pdf.slice(Number(row[1])).startsWith(`${i + 1} 0 obj\n`)).toBe(true));
    // every stream says how long it is
    for (const m of pdf.matchAll(/\/Length (\d+) >>\nstream\n/g)) expect(pdf.slice(m.index + m[0].length + Number(m[1]), m.index + m[0].length + Number(m[1]) + 10)).toBe('\nendstream');
    expect(pdf).toContain('/Root 1 0 R');
    expect(pdf).toContain('/Info 5 0 R');
  });

  it('has one page the size of the frame, flipped so the top stays the top, and carries the name', () => {
    const doc = withShapes([shape('a', [square(0, 0, 10)])], { artboard: { x: 20, y: 30, w: 800, h: 450 } });
    const pdf = text(docToPdf(doc));
    expect(pdf).toContain('/MediaBox [0 0 800 450]');
    expect(pdf).toContain('/Count 1');
    expect(drawing(pdf).split('\n')[0]).toBe('1 0 0 -1 -20 480 cm');
    // "My logo" as UTF-16
    expect(pdf).toContain('/Title <FEFF004D00790020006C006F0067006F>');
  });

  it('draws a shape as a filled path in its color', () => {
    const page = drawing(text(docToPdf(withShapes([shape('a', [square(100, 100, 200)], { fill: 0 })], { palette: ['#0080ff'] }))));
    expect(page).toContain('0 0.502 1 rg');
    expect(page).toContain('100 100 m\n300 100 l\n300 300 l\n100 300 l\n100 100 l\nh\nf');
  });

  it('turns arcs into curves that stay on the circle', () => {
    const page = drawing(text(docToPdf(withShapes([shape('a', [[ellipseEdge(500, 500, 100, 100)]])]))));
    const curves = [...page.matchAll(/^([-\d. ]+) c$/gm)].map((m) => m[1]!.split(' ').map(Number));
    expect(curves.length).toBe(4);
    expect(page).not.toMatch(/ A|^A/m);
    for (const [x1, y1, x2, y2, x3, y3] of curves) {
      expect(Math.hypot(x3! - 500, y3! - 500)).toBeCloseTo(100, 1);
      // the handles of a quarter turn sit a little outside the circle
      for (const [x, y] of [
        [x1!, y1!],
        [x2!, y2!],
      ])
        expect(Math.hypot(x! - 500, y! - 500)).toBeCloseTo(100 * Math.hypot(1, 0.5523), 1);
    }
    const start = evalC(ellipseEdge(500, 500, 100, 100).c, 0);
    expect(page).toContain(`${start.x} ${start.y} m`);
  });

  it('leaves out hidden shapes and paints the background only when asked', () => {
    const doc = withShapes([shape('a', [square(0, 0, 10)], { hidden: true }), shape('b', [square(50, 50, 10)], { fill: '#00ff00' })], { paper: '#ffffff' });
    const plain = drawing(text(docToPdf(doc)));
    expect(plain).not.toContain('1 0 0 rg');
    expect(plain).toContain('0 1 0 rg');
    expect(plain).not.toContain(' re');
    const backed = drawing(text(docToPdf(doc, { background: true })));
    expect(backed).toContain('1 1 1 rg\n0 0 1024 1024 re\nf');
  });

  it('fades a see-through shape through a graphics state', () => {
    const pdf = text(docToPdf(withShapes([shape('a', [square(0, 0, 10)], { opacity: 0.4 })])));
    expect(pdf).toContain('<< /Type /ExtGState /ca 0.4 /CA 1 >>');
    expect(pdf).toMatch(/\/ExtGState << \/G0 6 0 R >>/);
    expect(drawing(pdf)).toMatch(/q\n\/G0 gs\n1 0 0 rg\n/);
  });

  it('paints a border before the fill when it sits outside, and after it otherwise', () => {
    const stroke = { color: '#0000ff', width: 12, join: 'miter', cap: 'butt' } as const;
    const outside = drawing(text(docToPdf(withShapes([shape('a', [square(0, 0, 10)], { stroke: { ...stroke, outside: true } })]))));
    expect(outside).toContain('0 0 1 RG\n12 w\n0 j\n0 J\n4 M');
    expect(outside.indexOf('\nS\n')).toBeGreaterThan(0);
    expect(outside.indexOf('\nS\n')).toBeLessThan(outside.indexOf('\nf\n'));
    expect(outside).not.toContain('\nB\n');
    const inside = drawing(text(docToPdf(withShapes([shape('a', [square(0, 0, 10)], { stroke })]))));
    expect(inside).toContain('\nB\n');
    // hollow letters: a border and no fill
    const hollow = drawing(text(docToPdf(withShapes([shape('a', [square(0, 0, 10)], { fill: null, stroke })]))));
    expect(hollow).toContain('\nS\n');
    expect(hollow).not.toContain(' rg');
  });

  it('fades a bordered shape as one piece', () => {
    const pdf = text(docToPdf(withShapes([shape('a', [square(0, 0, 10)], { opacity: 0.5, stroke: { color: '#000000', width: 4 } })])));
    expect(drawing(pdf)).toContain('q\n/G0 gs\n/X0 Do\nQ');
    expect(pdf).toMatch(/\/Subtype \/Form \/BBox \[0 0 1024 1024\] \/Group << \/S \/Transparency >>/);
    expect(pdf).toMatch(/\/XObject << \/X0 7 0 R >>/);
  });

  it('adds the construction lines when asked', () => {
    const doc = withShapes([shape('a', [square(0, 0, 10)])], { guides: [{ id: 'g', type: 'line', x0: 10, y0: 20, x1: 300, y1: 400, width: 0 }] });
    expect(drawing(text(docToPdf(doc)))).not.toContain(' RG');
    const page = drawing(text(docToPdf(doc, { guides: true })));
    expect(page).toContain('0.541 0.561 0.596 RG');
    expect(page).toContain('10 20 m\n300 400 l\nS');
  });

  it('crops to the artwork when asked', () => {
    const pdf = text(docToPdf(withShapes([shape('a', [square(100, 200, 100)])]), { crop: 'content' }));
    expect(pdf).toContain('/MediaBox [0 0 108 108]');
    expect(drawing(pdf).split('\n')[0]).toBe('1 0 0 -1 -96 304 cm');
  });

  it('reads the colors the app can hold', () => {
    expect(parseColor('#fff')).toEqual({ r: 1, g: 1, b: 1, a: 1 });
    expect(parseColor('#00FF0080')?.a).toBeCloseTo(0.502, 3);
    expect(parseColor('rgb(255, 0, 0)')).toEqual({ r: 1, g: 0, b: 0, a: 1 });
    expect(parseColor('none')).toBeNull();
    expect(parseColor('transparent')).toBeNull();
  });
  describe('page, scale and tile', () => {
    const frame = { w: 500, h: 500 };

    it('left alone, the page is the frame and the logo fills it', () => {
      expect(pdfLayout(frame)).toMatchObject({ w: 500, h: 500, k: 1, cols: 1, rows: 1, at: [{ x: 0, y: 0 }] });
    });

    it('scale makes the logo page bigger or smaller', () => {
      expect(pdfLayout(frame, { scale: 0.5 })).toMatchObject({ w: 250, h: 250, k: 0.5 });
      const pdf = text(docToPdf(withShapes([shape('a', [square(100, 100, 200)])], { artboard: { x: 20, y: -20, w: 500, h: 500 } }), {}, { scale: 2 }));
      expect(pdf).toContain('/MediaBox [0 0 1000 1000]');
      // the same drawing, twice the size: no second copy of it in the file
      expect(drawing(pdf).split('\n')[0]).toBe('2 0 0 -2 -40 960 cm');
      expect(pdf).not.toContain('/L Do');
    });

    it('on paper the logo is centred, as big as fits inside the margins', () => {
      const a4 = pdfLayout(frame, { page: 'a4' });
      expect(a4.w).toBeCloseTo(595.28);
      expect(a4.h).toBeCloseTo(841.89);
      const side = 500 * a4.k;
      expect(side).toBeCloseTo(595.28 - 2 * 28.35);
      expect(a4.at[0]!.x).toBeCloseTo(28.35);
      expect(a4.at[0]!.y).toBeCloseTo((841.89 - side) / 2);
      // half the size, still in the middle
      const half = pdfLayout(frame, { page: 'a4', scale: 0.5 });
      expect(half.k).toBeCloseTo(a4.k / 2);
      expect(half.at[0]!.x + (500 * half.k) / 2).toBeCloseTo(595.28 / 2);
    });

    it('a wide logo turns the sheet on its side', () => {
      const l = pdfLayout({ w: 800, h: 300 }, { page: 'letter' });
      expect([l.w, l.h]).toEqual([792, 612]);
    });

    it('tiles fill a sheet: as many across as asked, as many rows as fit, none over the margins', () => {
      const l = pdfLayout(frame, { page: 'a4', tile: true, across: 4 });
      const side = 500 * l.k;
      expect(l.cols).toBe(4);
      expect(side).toBeCloseTo((595.28 - 2 * 28.35) / 4);
      expect(l.rows).toBe(Math.floor((841.89 - 2 * 28.35) / side));
      expect(l.at).toHaveLength(l.cols * l.rows);
      for (const p of l.at) {
        expect(p.x).toBeGreaterThanOrEqual(28.35 - 1e-6);
        expect(p.y).toBeGreaterThanOrEqual(28.35 - 1e-6);
        expect(p.x + side).toBeLessThanOrEqual(595.28 - 28.35 + 1e-6);
        expect(p.y + side).toBeLessThanOrEqual(841.89 - 28.35 + 1e-6);
      }
      // the block sits in the middle
      expect(l.at[0]!.y).toBeCloseTo(841.89 - (l.at[l.at.length - 1]!.y + side));
    });

    it('tiles on the logo page make a page exactly that many logos big', () => {
      expect(pdfLayout(frame, { tile: true, across: 3, down: 2 })).toMatchObject({ w: 1500, h: 1000, cols: 3, rows: 2 });
      // never more than a PDF page may be
      const huge = pdfLayout({ w: 4000, h: 4000 }, { tile: true, across: 12, down: 12, scale: 4 });
      expect(huge.w).toBeLessThanOrEqual(14400 + 1e-6);
      expect(pdfLayout(frame, { tile: true, across: 99, down: 0 })).toMatchObject({ cols: 12, rows: 1 });
    });

    it('a tiled file draws the logo once and shows it at each place, trimmed to the frame', () => {
      const doc = withShapes([shape('a', [square(100, 100, 200)], { opacity: 0.5, stroke: { color: '#000000', width: 4 } })]);
      const pdf = text(docToPdf(doc, {}, { page: 'a4', tile: true, across: 2 }));
      const l = pdfLayout({ w: 1024, h: 1024 }, { page: 'a4', tile: true, across: 2 });
      expect(pdf).toContain('/MediaBox [0 0 595.28 841.89]');
      const shows = drawing(pdf).split('\n');
      expect(shows).toHaveLength(l.at.length);
      expect(shows.every((line) => /^q [\d.]+ 0 0 [\d.]+ [\d.]+ [\d.]+ cm \/L Do Q$/.test(line))).toBe(true);
      // the first copy is the top left one: PDF counts up from the bottom
      const first = shows[0]!.split(' ').map(Number);
      expect(first[5]).toBeCloseTo(l.at[0]!.x, 1);
      expect(first[6]).toBeCloseTo(841.89 - l.at[0]!.y - 1024 * l.k, 1);
      // the logo itself: one drawing, in a box the size of the frame, with what it needs to draw the see-through shape
      expect(pdf.match(/ rg\n/g)).toHaveLength(1);
      expect(pdf).toMatch(/\/Subtype \/Form \/BBox \[0 0 1024 1024\] \/Resources << \/ExtGState << [^>]+ >> \/XObject << \/X0 \d+ 0 R >> >>/);
      // and the table still points at every object
      const at = Number(/startxref\n(\d+)/.exec(pdf)![1]);
      expect(pdf.slice(at, at + 4)).toBe('xref');
      for (const m of pdf.slice(at).matchAll(/^(\d{10}) 00000 n /gm)) expect(pdf.slice(Number(m[1]), Number(m[1]) + 12)).toMatch(/^\d+ 0 obj\n/);
    });
  });
});
