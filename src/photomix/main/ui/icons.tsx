/** The few icons the icon set has no drawing for. */
import { forwardRef, type SVGProps } from 'react';
import type { LucideIcon } from 'lucide-react';
import type { ShapeType } from '../core/model';

/** Actual size: one picture pixel to one screen pixel. */
export const OneToOne = forwardRef<SVGSVGElement, SVGProps<SVGSVGElement>>(function OneToOne(props, ref) {
  return (
    <svg ref={ref} viewBox="0 0 24 24" width={24} height={24} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden {...props}>
      <path d="M4.5 9.5 7 7.5V17M17 9.5l2.5-2V17" />
      <path d="M12.5 10.2v.1M12.5 14.8v.1" strokeWidth={2.6} />
    </svg>
  );
}) as unknown as LucideIcon;

/** A checkerboard: the layer on its own, with nothing behind it. */
export function Checker() {
  return (
    <svg viewBox="0 0 24 24" width={24} height={24} fill="none" stroke="currentColor" strokeWidth={2} strokeLinejoin="round" aria-hidden>
      <rect x="4" y="4" width="16" height="16" rx="2.5" />
      <path d="M4.5 4.5h7.5v7.5H4.5zM12 12h7.5v7.5H12z" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** Each shape as its own small picture, filled, the way it lands on the canvas. */
export function ShapeIcon({ type }: { type: ShapeType }) {
  const shape = ((): React.ReactNode => {
    switch (type) {
      case 'rect':
        return <rect x="3" y="5.5" width="18" height="13" />;
      case 'round':
        return <rect x="3" y="5.5" width="18" height="13" rx="4.2" />;
      case 'ellipse':
        return <circle cx="12" cy="12" r="9" />;
      case 'triangle':
        return <path d="M12 4 21.5 20h-19z" />;
      case 'star':
        return <polygon points="12.0,3.0 14.4,9.3 21.1,9.6 15.9,13.9 17.6,20.4 12.0,16.7 6.4,20.4 8.1,13.9 2.9,9.6 9.6,9.3" />;
      case 'heart':
        return <path d="M12 20.6C3.6 14.6 3 9.6 4.9 6.7 6.7 4 10.2 4 12 6.8 13.8 4 17.3 4 19.1 6.7 21 9.6 20.4 14.6 12 20.6z" />;
      case 'arrow':
        return <path d="M3 9.4h10.2V5.2L21 12l-7.8 6.8v-4.2H3z" />;
      case 'line':
        return <rect x="3" y="10.4" width="18" height="3.2" rx="1.6" />;
    }
  })();
  return (
    <svg viewBox="0 0 24 24" width={24} height={24} fill="currentColor" stroke="none" aria-hidden>
      {shape}
    </svg>
  );
}
