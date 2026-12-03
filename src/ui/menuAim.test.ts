import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Aim, STOP_MS, towards } from './menuAim';

// A list open to the right of a menu: the menu's rows are at x < 200.
const right = { left: 204, top: 100, right: 404, bottom: 300 };
const left = { left: -210, top: 100, right: -10, bottom: 300 };

describe('heading for the open list', () => {
  it('is true along any straight path to it, from above, level or below', () => {
    expect(towards({ x: 60, y: 110 }, { x: 80, y: 122 }, right)).toBe(true); // down and across
    expect(towards({ x: 60, y: 290 }, { x: 80, y: 280 }, right)).toBe(true); // up and across
    expect(towards({ x: 60, y: 200 }, { x: 90, y: 200 }, right)).toBe(true); // straight across
    // From a row below the list's bottom edge, towards its far bottom corner: a triangle to the two near corners would miss this.
    expect(towards({ x: 60, y: 340 }, { x: 150, y: 318 }, right)).toBe(true);
  });

  it('is false when moving along the menu, or away', () => {
    expect(towards({ x: 60, y: 110 }, { x: 60, y: 140 }, right)).toBe(false); // straight down the rows
    expect(towards({ x: 60, y: 110 }, { x: 40, y: 120 }, right)).toBe(false); // away
    expect(towards({ x: 60, y: 110 }, { x: 60, y: 110 }, right)).toBe(false); // not moving
    expect(towards({ x: 300, y: 200 }, { x: 150, y: 200 }, right)).toBe(false); // coming back out of the list
  });

  it('works whichever side the list opened on', () => {
    expect(towards({ x: 60, y: 110 }, { x: 40, y: 122 }, left)).toBe(true);
    expect(towards({ x: 60, y: 110 }, { x: 80, y: 122 }, left)).toBe(false);
    expect(towards({ x: 60, y: 110 }, { x: 300, y: 200 }, right)).toBe(true); // already inside it
  });
});

describe('a row under a passing pointer', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('waits while the pointer heads for the list, and takes over if it stops', () => {
    const aim = new Aim();
    const apply = vi.fn();
    aim.move({ x: 60, y: 110 }, true, right, apply); // on the open heading
    aim.move({ x: 80, y: 122 }, false, right, apply); // crossing the next row, on the way
    aim.move({ x: 100, y: 134 }, false, right, apply);
    expect(apply).not.toHaveBeenCalled();
    vi.advanceTimersByTime(STOP_MS - 1);
    expect(apply).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2);
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('takes over at once when the pointer turns away', () => {
    const aim = new Aim();
    const apply = vi.fn();
    aim.move({ x: 60, y: 110 }, true, right, apply);
    aim.move({ x: 80, y: 122 }, false, right, apply);
    expect(apply).not.toHaveBeenCalled();
    aim.move({ x: 78, y: 150 }, false, right, apply); // straight down now
    expect(apply).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(STOP_MS * 2);
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('never waits when no list is open, and forgets on reset', () => {
    const aim = new Aim();
    const apply = vi.fn();
    aim.move({ x: 60, y: 110 }, false, null, apply);
    aim.move({ x: 80, y: 122 }, false, null, apply);
    expect(apply).toHaveBeenCalledTimes(2);
    aim.move({ x: 100, y: 134 }, false, right, apply); // would wait…
    aim.reset(); // …but the pointer reached the list
    vi.advanceTimersByTime(STOP_MS * 2);
    expect(apply).toHaveBeenCalledTimes(2);
  });
});
