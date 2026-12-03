/**
 * Where a tool's controls stand. On a phone, or a narrow window, they are a compact panel above the
 * dock. A roomy desktop window has a column down the left for them instead, with every control in
 * view at once: no pages, nothing folded away.
 */
import { createContext, useContext, type ReactNode } from 'react';
import { useLayoutKind, useMedia } from '@/store/settings';

/** Wide enough for the column down the left. */
const ROOMY = '(min-width: 1000px)';
/** Wide enough, beside that column, for the dock to show each way of moving and each thing to add as its own button. */
const WIDE_DOCK = '(min-width: 1180px)';

export function useRoomy(): boolean {
  const kind = useLayoutKind();
  const roomy = useMedia(ROOMY);
  return kind === 'desktop' && roomy;
}

export function useWideDock(): boolean {
  const kind = useLayoutKind();
  const wide = useMedia(WIDE_DOCK);
  return kind === 'desktop' && wide;
}

/** True inside the column down the left. */
export const SideContext = createContext(false);
export const useSide = (): boolean => useContext(SideContext);

/** A tool's panel: compact above the dock, or in the column with its name on top. */
export function Panel({ title, children, testid }: { title: string; children: ReactNode; testid?: string }) {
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
      <h2 className="pmm-side-title">{title}</h2>
      {children}
    </section>
  );
}
