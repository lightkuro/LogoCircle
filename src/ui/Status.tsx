import { CircleDashed, Group as GroupIcon, Image as ImageIcon, Info, Layers2, Type, X } from 'lucide-react';
import { useDoc } from '@/store/doc';
import { leaveSingle, useUi } from '@/store/ui';
import { useIsPhone, useIsTouch } from '@/store/settings';
import { describeSelection, type Described, type SelectionKind } from './describe';
import { useHint } from './ContextBar';

/** A mode that changes what a tap or a drag does, and the way out of it. */
export interface ModeBadge {
  label: string;
  /** What the mode expects, said under the label. */
  hint: string;
  /** Name of the button that ends it. */
  stop: string;
  end: () => void;
}

const back = (): void => useUi.setState({ selectMode: 'move' });

/** The mode in force while something is selected, if any: the things that make taps behave differently. */
function useMode(): ModeBadge | null {
  const touch = useIsTouch();
  const multi = useUi((s) => s.multi);
  const moveOnly = useUi((s) => !!s.moveOnly);
  const selectMode = useUi((s) => s.selectMode);
  const tap = touch ? 'Tap' : 'Click';
  if (multi) return { label: 'Selecting', hint: `${tap} items to add or take away`, stop: 'Stop selecting', end: () => useUi.setState({ multi: false }) };
  if (moveOnly) return { label: 'Move only', hint: 'Only moving and turning', stop: 'Show all handles', end: () => useUi.setState({ moveOnly: null }) };
  switch (selectMode) {
    case 'points':
      return { label: 'Move points', hint: 'Drag corners and points', stop: 'Back to normal moving', end: back };
    case 'single':
      return { label: 'One at a time', hint: `${tap} pieces to add or take away`, stop: 'Back to normal selecting', end: () => leaveSingle(true) };
    case 'box':
      return { label: 'Box select', hint: 'Drag around items to select', stop: 'Back to normal selecting', end: back };
    case 'lasso':
      return { label: 'Lasso', hint: 'Draw around items to select', stop: 'Back to normal selecting', end: back };
    case 'pan':
      return { label: 'Pan', hint: 'Drag to move view', stop: 'Back to normal moving', end: back };
    default:
      return null;
  }
}

/**
 * What is selected, and the mode in force, while plain selecting: null while a
 * tool, a panel or a bar of its own (frame, pattern, corner) has the stage.
 */
function useStatus(): { what: Described; mode: ModeBadge | null } | null {
  const selection = useUi((s) => s.selection);
  const busy = useUi((s) => s.tool !== 'arrange' || s.frameEdit || !!s.pattern || !!s.fillet || !!s.warp || !!s.corner || s.sheet !== null);
  const doc = useDoc((s) => s.doc);
  const mode = useMode();
  if (busy || !selection.length) return null;
  const what = describeSelection(doc, selection);
  return what ? { what, mode } : null;
}

/** How far down the top of the screen the label reaches, so messages can sit below it. */
export function useStatusDepth(): number {
  const status = useStatus();
  return !status ? 0 : status.mode ? 64 : 44;
}

const ICONS: Record<Exclude<SelectionKind, 'shape'>, typeof Info> = {
  outline: CircleDashed,
  text: Type,
  photo: ImageIcon,
  group: GroupIcon,
  mixed: Layers2,
};

function Swatch({ color }: { color: string }) {
  return <span className="status-swatch" style={{ background: color }} aria-hidden />;
}

/**
 * The top of the screen, under the top bar: what is selected ("Outline ·
 * Circle", "Colored shape · Color 2") and any mode that changes what a tap
 * does, with the way out of it. Phones also say there what the tool in hand
 * expects (desktops say that in the bar along the bottom).
 */
export function TopStatus() {
  const phone = useIsPhone();
  const hint = useHint();
  const status = useStatus();

  if (status) {
    const { what, mode } = status;
    const Icon = what.kind === 'shape' ? null : ICONS[what.kind];
    return (
      <div className="hint-area" role="status" aria-live="polite">
        <div className="glass status-pill rise-down" key={mode?.label ?? 'selection'} data-mode={mode ? '' : undefined}>
          <div className="status-row">
            {mode && (
              <button type="button" className="status-mode" aria-label={`${mode.label}: ${mode.stop.toLowerCase()}`} onClick={mode.end}>
                {mode.label}
                <X aria-hidden />
              </button>
            )}
            {what.swatch ? <Swatch color={what.swatch} /> : Icon && <Icon className="status-icon" aria-hidden />}
            <span className="status-title">{what.title}</span>
            {what.detail && <span className="status-detail">{what.detail}</span>}
          </div>
          {mode && <div className="status-hint">{mode.hint}</div>}
        </div>
      </div>
    );
  }

  if (!phone || !hint) return null;
  return (
    <div className="hint-area" aria-live="polite">
      <div className="glass hint-pill rise-down" key={hint.replace(/\d+/g, '#')}>
        <Info />
        <span>{hint}</span>
      </div>
    </div>
  );
}
