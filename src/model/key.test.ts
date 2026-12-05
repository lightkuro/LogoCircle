import { describe, expect, it } from 'vitest';
import { buildStarter } from '@/examples/starter';
import { newDoc } from './doc';
import { designKey } from './key';

describe('designKey', () => {
  it('matches every build of the default design, whatever its ids', async () => {
    const a = await buildStarter();
    const key = designKey(a);
    for (let i = 0; i < 40; i++) {
      const b = await buildStarter();
      expect(b.guides[0]!.id).not.toBe(a.guides[0]!.id);
      expect(designKey(b)).toBe(key);
    }
  });

  it('ignores name, dates and a stored copy', async () => {
    const a = await buildStarter();
    const stored = JSON.parse(JSON.stringify({ ...a, id: 'other', name: 'Mine', createdAt: 1, updatedAt: 2 }));
    expect(designKey(stored)).toBe(designKey(a));
  });

  it('tells a changed logo apart', async () => {
    const a = await buildStarter();
    const key = designKey(a);
    const moved = { ...a, guides: a.guides.map((g, i) => (i === 0 && g.type === 'ellipse' ? { ...g, cx: g.cx + 1 } : g)) };
    expect(designKey(moved)).not.toBe(key);
    expect(designKey({ ...a, palette: ['#000000', '#ffffff'] })).not.toBe(key);
    expect(designKey({ ...a, paper: null })).not.toBe(key);
    expect(designKey({ ...a, shapes: a.shapes.slice(1) })).not.toBe(key);
    expect(designKey(newDoc('Blank'))).not.toBe(key);
  });

  it('counts no cut pieces and an empty list as the same', () => {
    const d = newDoc('Blank');
    expect(designKey({ ...d, trimmed: [] })).toBe(designKey({ ...d, trimmed: undefined }));
  });
});
