import { describe, expect, it } from 'vitest';
import { nudge } from './onScreen';

describe('keeping a menu on the screen', () => {
  const box = (left: number, top: number, w: number, h: number) => ({ left, top, right: left + w, bottom: top + h });

  it('leaves one that is already on the screen alone', () => {
    expect(nudge(box(20, 30, 190, 240), 390, 800)).toEqual({ x: 0, y: 0 });
  });

  it('brings one back from past the left edge: the list over the first button of a phone dock', () => {
    // centred on a button 34px from the left, 190px wide
    expect(nudge(box(-61, 400, 190, 240), 390, 800)).toEqual({ x: 69, y: 0 });
  });

  it('brings one back from past the right and the bottom', () => {
    expect(nudge(box(300, 700, 190, 240), 390, 800)).toEqual({ x: -108, y: -148 });
  });

  it('brings one back from above the top', () => {
    expect(nudge(box(40, -30, 190, 240), 390, 800)).toEqual({ x: 0, y: 38 });
  });

  it('keeps the start of one too big to fit in view', () => {
    expect(nudge(box(100, 100, 500, 900), 390, 800)).toEqual({ x: -92, y: -92 });
  });

  it('takes the gap to keep from the edges', () => {
    expect(nudge(box(2, 2, 100, 100), 390, 800, 0)).toEqual({ x: 0, y: 0 });
    expect(nudge(box(2, 2, 100, 100), 390, 800, 12)).toEqual({ x: 10, y: 10 });
  });
});
