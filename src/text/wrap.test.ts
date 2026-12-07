import { describe, expect, it } from 'vitest';
import { breakLines, fitSize, lineWidth, type Piece } from './wrap';

/** Every letter one wide, spaces half. */
const para = (s: string): Piece[] => [...s].map((ch) => ({ adv: ch === ' ' ? 0.5 : 1, kern: 0, space: ch === ' ' }));
const text = (s: string): Piece[][] => s.split('\n').map(para);
const words = (s: string, max?: number): string[] => breakLines(text(s), max, 0).lines.map((l) => s.split('\n')[l.para]!.slice(l.a, l.b));

describe('breaking lines', () => {
  it('leaves text alone without a width', () => {
    expect(words('one two three')).toEqual(['one two three']);
    expect(words('one\ntwo')).toEqual(['one', 'two']);
  });

  it('breaks at spaces and drops the space', () => {
    expect(words('one two three', 7.5)).toEqual(['one two', 'three']);
    expect(words('one two three', 5)).toEqual(['one', 'two', 'three']);
  });

  it('keeps typed line breaks, and an empty line stays a line', () => {
    expect(words('one two\n\nthree four', 5)).toEqual(['one', 'two', '', 'three', 'four']);
  });

  it('breaks inside a word only when the word alone is too wide', () => {
    const one = breakLines(text('abcdefgh'), 3, 0);
    expect(one.split).toBe(true);
    expect(one.lines.map((l) => l.b - l.a)).toEqual([3, 3, 2]);
    const two = breakLines(text('ab cdefgh'), 3, 0);
    expect(two.lines.map((l) => [l.a, l.b])).toEqual([
      [0, 2],
      [3, 6],
      [6, 9],
    ]);
    expect(breakLines(text('ab cd'), 3, 0).split).toBe(false);
  });

  it('measures a line without the spacing after its last letter', () => {
    const p: Piece[] = [
      { adv: 1.2, kern: -0.1, space: false },
      { adv: 1.2, kern: 0.3, space: false },
    ];
    expect(lineWidth(p, 0, 2, 0.2)).toBeCloseTo(2.1);
    expect(lineWidth(p, 0, 1, 0.2)).toBeCloseTo(1);
  });
});

describe('fitting text to the canvas', () => {
  const box = { max: 200, min: 10, width: 1000, height: 1000, wrap: true, leading: 1.2, ascent: 0.8, descent: -0.2 };

  it('keeps the size asked for when the text fits', () => {
    expect(fitSize(text('abcd'), 0, box)).toBe(200);
  });

  it('shrinks a line that is a little too long instead of breaking it', () => {
    // 6.5 wide: fits at 153
    expect(fitSize(text('abc def'), 0, box)).toBeCloseTo(1000 / 6.5);
  });

  it('breaks a line that is much too long, and keeps the letters big', () => {
    const s = fitSize(text('aaaa bbbb cccc dddd'), 0, box);
    expect(s).toBeGreaterThan(1000 / 17.5);
    const { lines, split } = breakLines(text('aaaa bbbb cccc dddd'), 1000 / s, 0);
    expect(split).toBe(false);
    expect(lines.length).toBeGreaterThan(1);
    // and the block is no taller than the room
    expect((1 + (lines.length - 1) * 1.2) * s).toBeLessThanOrEqual(1000.001);
  });

  it('never breaks a word to fit: a long word is made smaller', () => {
    const s = fitSize(text('abcdefghijklmnopqrst'), 0, box);
    expect(s).toBeCloseTo(50);
  });

  it('without wrapping, only gets smaller', () => {
    expect(fitSize(text('aaaa bbbb cccc dddd'), 0, { ...box, wrap: false })).toBeCloseTo(1000 / 17.5);
  });

  it('fits the height when many lines are typed', () => {
    const s = fitSize(text('a\nb\nc\nd\ne\nf\ng\nh'), 0, box);
    expect((1 + 7 * 1.2) * s).toBeLessThanOrEqual(1000.001);
    expect(s).toBeLessThan(200);
  });
});
