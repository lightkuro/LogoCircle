/**
 * Where controls stand. A tool's are always a compact panel above the dock. A roomy desktop window
 * also has a column down the left for the picked layer: what it is, its own settings (text, shape,
 * background color) with everything in view at once, and what can be done to it.
 */
import { createContext, useContext, type ReactNode } from 'react';
import { useLayoutKind, useMedia } from '@/store/settings';
import { keep, useMix } from '../state/store';

/** Wide enough for the column down the left. */
const ROOMY = '(min-width: 1000px)';
/** Wide enough for the dock to show each way of moving as its own button. */
const WIDE_DOCK = '(min-width: 1000px)';

export function useRoomy(): boolean {
  const kind = useLayoutKind();
  const roomy = useMedia(ROOMY);
  return kind === 'desktop' && roomy;
}

/** A roomy window with its column shown. */
export function useColumn(): boolean {
  const open = useMix((s) => s.sideOpen);
  return useRoomy() && open;
}

export function toggleSide(): void {
  const open = !useMix.getState().sideOpen;
  useMix.setState({ sideOpen: open });
  keep('pcm.side', open ? 'open' : 'closed');
}

export function useWideDock(): boolean {
  const kind = useLayoutKind();
  const wide = useMedia(WIDE_DOCK);
  return kind === 'desktop' && wide;
}

/** True inside the column down the left. */
export const SideContext = createContext(false);
export const useSide = (): boolean => useContext(SideContext);

/** A panel: compact above the dock, or in the column with its name on top (or a head of its own). */
export function Panel({ title, children, testid, head }: { title: string; children: ReactNode; testid?: string; head?: ReactNode }) {
  const side = useSide();
  if (!side) {
    return (
      <div className="pmm-panel glass rise" data-testid={testid}>
        {children}
      </div>
    );
  }
  return (
    <section className="pmm-panel pmm-side glass" aria-label={title} data-testid={testid}>
      {head ?? <h2 className="pmm-side-title">{title}</h2>}
      {children}
    </section>
  );
}
