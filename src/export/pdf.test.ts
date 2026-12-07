import { describe, expect, it } from 'vitest';
import { ellipseEdge, evalC, lineEdge, type Ring } from '@/geom';
import { newDoc } from '@/model/doc';
import type { Doc, Shape } from '@/model/types';
import { docToPdf, parseColor } from './pdf';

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
});
