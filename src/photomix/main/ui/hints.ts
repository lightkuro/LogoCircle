/** The line that says which tool or way of moving is in hand, and what to do with it. */
import type { MixState } from '../state/store';

/**
 * One short line about the tool in hand: its name first (the tools are icons, so the name says
 * which one this is), then the least that says what to do. Name and text are parted by a tab.
 */
export function hintFor(s: MixState, touch: boolean): string | null {
  const tap = touch ? 'Tap' : 'Click';
  const keep = s.cutOp === 'keep';
  const named = (name: string, text = ''): string => `${name}\t${text}`;
  if (s.tool && s.toolPan) return named('Pan');
  switch (s.tool) {
    case 'cut': {
      const name = s.cutMode === 'brush' ? 'Brush' : s.cutMode === 'lasso' ? 'Smart lasso' : 'Smart brush';
      const to = keep ? 'keep' : 'remove';
      if (s.pending === 'cut') return named(name, keep ? 'Green is kept. Apply?' : 'Red is removed. Apply?');
      if (s.cutMode === 'brush') return named(name, `Brush to ${to}.`);
      if (s.ai === 'loading') return named(name, 'Getting ready…');
      if (s.cutMode === 'lasso') return named(name, `Loop to ${to}.`);
      return named(name, `${tap} or brush to ${to}.`);
    }
    case 'fill': {
      const name = s.fillMode === 'smart' ? 'Smart fill' : 'Fill';
      if (s.pending === 'fill') return named(name, 'Red is removed. Fill?');
      if (s.fillMode === 'smart') return named(name, s.ai === 'loading' ? 'Getting ready…' : `${tap} or brush to remove.`);
      return named(name, 'Brush to remove.');
    }
    case 'crop':
      return named('Crop', 'Drag corners.');
    case 'warp':
      return named('Warp', 'Drag points.');
    case 'canvas':
      return named('Canvas size', 'Drag corners.');
    case 'looks':
    case 'adjust':
      return s.paintFx ? (s.fxOp === 'add' ? 'Brush to add.' : 'Brush to take off.') : null;
    case 'combine':
    case 'gen':
      return null;
    default:
      if (s.moveAnywhere) return named('Move from anywhere', 'Drag anywhere.');
      if (s.moveMode === 'pan') return named('Pan');
      if (s.moveMode === 'pick') return named('Select', `${tap} layer.`);
      return named('Move');
  }
}

/** The names of the tools whose line above says nothing (their panel is all there is to them). */
const QUIET: Record<string, string> = { adjust: 'Adjust', looks: 'Looks', combine: 'Blend', gen: 'Generate' };

/** The mode's name and its line, for the corner of a roomy screen: always a name, even where the line above has none. */
export function modeLine(s: MixState, touch: boolean): { name: string; text: string } {
  const h = hintFor(s, touch);
  if (h?.includes('\t')) {
    const [name, text] = h.split('\t');
    return { name, text };
  }
  return { name: (s.tool && QUIET[s.tool]) || 'Move', text: h ?? '' };
}
