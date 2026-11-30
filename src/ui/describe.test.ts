import { describe, expect, it } from 'vitest';
import { regularPoints } from '@/geom';
import { newDoc } from '@/model/doc';
import type { Doc, EllipseGuide, Guide, PolyGuide, RectGuide, Shape } from '@/model/types';
import { describeSelection, guideName } from './describe';

const circle = (id: string, extra: Partial<EllipseGuide> = {}): EllipseGuide => ({ id, type: 'ellipse', cx: 0, cy: 0, rx: 50, ry: 50, rot: 0, width: 0, ...extra });
const rect = (id: string, w: number, h: number): RectGuide => ({ id, type: 'rect', cx: 0, cy: 0, w, h, rot: 0, radius: 0 });
const poly = (id: string, pts: { x: number; y: number }[]): PolyGuide => ({ id, type: 'poly', pts });
const shape = (id: string, extra: Partial<Shape> = {}): Shape => ({ id, rings: [], fill: 0, ...extra });
const doc = (patch: Partial<Doc>): Doc => ({ ...newDoc(), ...patch });

describe('guideName', () => {
  it('names outlines the way the tools that make them do', () => {
    expect(guideName(circle('a'))).toBe('Circle');
    expect(guideName(circle('a', { ry: 20 }))).toBe('Oval');
    expect(guideName(rect('a', 40, 40))).toBe('Square');
    expect(guideName(rect('a', 80, 40))).toBe('Rectangle');
    expect(guideName(poly('a', regularPoints(0, 0, 50, 3)))).toBe('Triangle');
    expect(guideName(poly('a', regularPoints(0, 0, 50, 6)))).toBe('Polygon');
    expect(guideName(poly('a', regularPoints(0, 0, 50, 5, 0, 0.45)))).toBe('Star');
    expect(guideName({ id: 'l', type: 'line', x0: 0, y0: 0, x1: 1, y1: 1, width: 0, cut: true } as Guide)).toBe('Cut line');
  });
});

describe('describeSelection', () => {
  it('is nothing when nothing that exists is selected', () => {
    expect(describeSelection(doc({}), [])).toBeNull();
    expect(describeSelection(doc({}), ['gone'])).toBeNull();
  });

  it('tells an outline from a colored shape', () => {
    const d = doc({ guides: [circle('c', { width: 12 })], shapes: [shape('s', { fill: 1 })] });
    expect(describeSelection(d, ['c'])).toMatchObject({ kind: 'outline', title: 'Outline', detail: 'Circle, thick' });
    expect(describeSelection(d, ['s'])).toMatchObject({ kind: 'shape', title: 'Colored shape', detail: 'Color 2', swatch: d.palette[1] });
  });

  it('counts a whole word as one text, and a lone letter as a colored shape of it', () => {
    const letters = [shape('a', { group: 'w' }), shape('b', { group: 'w' })];
    const d = doc({
      shapes: letters,
      groups: { w: { id: 'w', kind: 'text', text: { value: 'Ab', fontId: 'inter', size: 100, spacing: 0, fill: 0, m: [1, 0, 0, 1, 0, 0], pristine: true } } },
    });
    expect(describeSelection(d, ['a', 'b'])).toMatchObject({ kind: 'text', title: 'Text', detail: '“Ab”' });
    expect(describeSelection(d, ['a'])).toMatchObject({ kind: 'shape', detail: 'Color 1, letter of “Ab”' });
  });

  it('says what a group or a mix is made of', () => {
    const d = doc({
      guides: [circle('c1', { group: 'g' }), circle('c2'), circle('c3')],
      shapes: [shape('s1', { group: 'g' }), shape('s2')],
      groups: { g: { id: 'g', kind: 'group' } },
    });
    expect(describeSelection(d, ['c1', 's1'])).toMatchObject({ kind: 'group', title: 'Group', detail: '1 colored shape, 1 outline' });
    expect(describeSelection(d, ['c2', 'c3'])).toMatchObject({ kind: 'outline', title: '2 outlines' });
    expect(describeSelection(d, ['c2', 's2', 'c1', 's1'])).toMatchObject({ kind: 'mixed', title: '3 selected', detail: '1 colored shape, 1 outline, 1 group' });
  });
});
