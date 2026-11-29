import { describe, expect, it } from 'vitest';
import { canRedo, canUndo, cancel, commit, hold, preview, reachable, redo, release, start, undo } from './history';

describe('undo history', () => {
  it('steps back and forward', () => {
    let h = start('a');
    expect(canUndo(h)).toBe(false);
    h = commit(h, 'b');
    h = commit(h, 'c');
    expect(h.present).toBe('c');
    h = undo(h);
    expect(h.present).toBe('b');
    expect(canRedo(h)).toBe(true);
    h = undo(h);
    expect(h.present).toBe('a');
    expect(undo(h)).toEqual(h);
    h = redo(redo(h));
    expect(h.present).toBe('c');
    expect(redo(h)).toEqual(h);
  });

  it('a new step forgets what was undone', () => {
    let h = commit(commit(start('a'), 'b'), 'c');
    h = commit(undo(h), 'd');
    expect(h.past).toEqual(['a', 'b']);
    expect(h.future).toEqual([]);
  });

  it('ignores a step that changes nothing', () => {
    const h = commit(start('a'), 'b');
    expect(commit(h, 'b')).toBe(h);
  });

  it('a live edit is one step', () => {
    let h = commit(start('a'), 'b');
    h = hold(h);
    h = preview(h, 'b1');
    h = preview(h, 'b2');
    h = preview(h, 'b3');
    expect(h.present).toBe('b3');
    expect(canUndo(h)).toBe(true);
    h = release(h);
    expect(h.past).toEqual(['a', 'b']);
    expect(undo(h).present).toBe('b');
  });

  it('a live edit that ends where it began leaves no step', () => {
    let h = commit(start('a'), 'b');
    h = release(preview(preview(h, 'x'), 'b'));
    expect(h.past).toEqual(['a']);
    expect(h.held).toBeNull();
  });

  it('a cancelled live edit leaves no trace', () => {
    let h = commit(start('a'), 'b');
    h = cancel(preview(hold(h), 'zzz'));
    expect(h).toEqual(commit(start('a'), 'b'));
  });

  it('preview holds on its own, and undo during a live edit drops the edit first', () => {
    let h = commit(start('a'), 'b');
    h = preview(h, 'b1');
    expect(h.held).toBe('b');
    h = undo(h);
    expect(h.present).toBe('a');
    expect(h.future).toEqual(['b']);
  });

  it('a commit during a live edit starts from where the edit began', () => {
    let h = start('a');
    h = commit(preview(h, 'a1'), 'b');
    expect(h.past).toEqual(['a']);
    expect(h.held).toBeNull();
  });

  it('forgets the oldest steps past the limit', () => {
    let h = start(0);
    for (let i = 1; i <= 10; i++) h = commit(h, i, 4);
    expect(h.past).toEqual([6, 7, 8, 9]);
    h = release(preview(h, 11), 4);
    expect(h.past).toEqual([7, 8, 9, 10]);
  });

  it('lists everything still reachable', () => {
    let h = commit(commit(start('a'), 'b'), 'c');
    h = preview(undo(h), 'b!');
    expect(reachable(h).sort()).toEqual(['a', 'b', 'b!', 'c']);
  });
});
