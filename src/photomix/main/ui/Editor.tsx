/** The editor: the canvas with its bars floating over it, and the keys that work in it. */
import { useEffect, type ReactNode } from 'react';
import { ImagePlus, LayoutGrid, Redo2, Share, Undo2 } from 'lucide-react';
import { LogoMark } from '@/ui/icons';
import { IconButton, Segmented, useIsPhone, useIsTouch } from '@/ui/primitives';
import { canRedo, canUndo } from '../core/history';
import { choosePhotos, copyLayer, deleteLayer, editLayer, redo, renameOpen, select, setTool, showLibrary } from '../state/actions';
import { keep, mix, selectedLayer, useDoc, useMix, type MixState } from '../state/store';
import { LayerStrip } from './Layers';
import { undoStep } from './menus';
import { Bottom, TOOL_KEYS, setMoveMode } from './Panels';
import { Stage, stageApi } from './Stage';

/** One short line about what the tool in hand expects. */
function hintFor(s: MixState, touch: boolean): string | null {
  const tap = touch ? 'Tap' : 'Click';
  const keep = s.cutOp === 'keep';
  switch (s.tool) {
    case 'cut':
      if (s.pending === 'cut') return keep ? 'Green is what will be kept. Apply, or try again.' : 'Red is what will be removed. Apply, or try again.';
      if (s.cutMode === 'brush') return keep ? 'Brush over what to keep.' : 'Brush over what to take away.';
      if (s.ai === 'loading') return 'Getting Smart cut-out ready…';
      if (s.cutMode === 'lasso') return keep ? 'Draw a loop around what to keep.' : 'Draw a loop around what to take away.';
      return keep ? `${tap} what to keep, or brush over it.` : `${tap} what to take away, or brush over it.`;
    case 'fill':
      if (s.pending === 'fill') return 'Red is what will be removed. Add more, or press Fill.';
      return s.review ? 'Brush over what to remove, then press Fill.' : 'Brush over what to remove.';
    case 'crop':
      return 'Drag the corners. Nothing is thrown away.';
    case 'looks':
    case 'adjust':
      return s.paintFx ? (s.fxOp === 'add' ? 'Brush where it should show.' : 'Brush where to take it off.') : null;
    default:
      if (s.moveMode === 'pan') return 'Drag to look around.';
      if (s.moveMode === 'pick') return `${tap} a layer to pick it. ${tap} again for the one underneath.`;
      return null;
  }
}

/** Standard keeps to what most pictures need; Advanced shows every control. */
export function ModeSwitch() {
  const adv = useMix((s) => s.advanced);
  return (
    <Segmented
      label="Mode"
      value={adv ? 'advanced' : 'standard'}
      onChange={(v) => {
        keep('pcm.mode', v);
        useMix.setState({ advanced: v === 'advanced', ...(v === 'standard' && mix().moveMode === 'pick' ? { moveMode: 'move' as const } : null) });
      }}
      options={[
        { value: 'standard', label: 'Standard', tip: 'The essentials' },
        { value: 'advanced', label: 'Advanced', tip: 'Every control, and Expand' },
      ]}
    />
  );
}

/** Top left: the menu, My mixes, the name and the mode. Shared by the editor and the first screen. */
export function TopLeft({ named }: { named?: boolean }) {
  const phone = useIsPhone();
  const name = useMix((s) => s.hist?.present.name ?? '');
  return (
    <div className="glass bar">
      <IconButton label="Menu" onClick={() => useMix.setState({ sheet: 'menu' })}>
        <LogoMark style={{ width: 24, height: 24 }} />
      </IconButton>
      <IconButton label="My mixes" onClick={() => void showLibrary()}>
        <LayoutGrid />
      </IconButton>
      {!phone && named && (
        <input className="pmm-name" value={name} aria-label="Name" spellCheck={false} onChange={(e) => renameOpen(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
      )}
      {/* On a phone the mode is in the menu, where there is room for its words. */}
      {!phone && (
        <div className="pmm-switch-slot">
          <ModeSwitch />
        </div>
      )}
    </div>
  );
}

function TopBar() {
  const undoable = useMix((s) => !!s.pending || (!!s.hist && canUndo(s.hist)));
  const redoable = useMix((s) => !!s.hist && canRedo(s.hist));
  const empty = useMix((s) => (s.hist?.present.layers.length ?? 0) === 0);
  const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+';
  return (
    <div className="chrome-top pmm-top">
      <TopLeft named />
      <div className="glass bar">
        <IconButton label="Undo" keys={`${mod}Z`} disabled={!undoable} onClick={undoStep}>
          <Undo2 />
        </IconButton>
        <IconButton label="Redo" keys={`${mod}⇧Z`} disabled={!redoable} onClick={redo}>
          <Redo2 />
        </IconButton>
        <span className="sep" />
        <IconButton label="Save picture" disabled={empty} onClick={() => useMix.setState({ sheet: 'export' })}>
          <Share />
        </IconButton>
      </div>
    </div>
  );
}

function useKeys(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const target = e.target as HTMLElement | null;
      if (target?.closest?.('input, textarea, [contenteditable="true"]')) return;
      const s = mix();
      if (s.screen !== 'editor' || s.sheet) return;
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();
      const done = (): void => e.preventDefault();
      if (mod && key === 'z') return (done(), e.shiftKey ? redo() : undoStep());
      if (mod && key === 'y') return (done(), redo());
      if (mod && key === 'd') return (done(), copyLayer());
      if (mod || e.altKey) return;
      // A slider that has the keyboard keeps its arrow keys.
      const onSlider = !!target?.closest?.('[role="slider"], .slider');
      const layer = selectedLayer(s);
      const painting = s.tool === 'cut' || s.tool === 'fill' || s.paintFx;
      if (key === 'enter' && s.pending) return (done(), stageApi.applyPending());
      if (key === 'escape') return s.pending ? stageApi.discardPending() : s.tool ? setTool(null) : select(null);
      if (key === 'v') return setMoveMode('move');
      if (key === 'h') return setMoveMode('pan');
      if (key === 's') return setMoveMode('pick');
      if (key === '0') return stageApi.fit();
      if (key === '1') return stageApi.actualSize();
      if (key === '=' || key === '+') return stageApi.zoomBy(1.25);
      if (key === '-') return stageApi.zoomBy(0.8);
      if (key === '[') return useMix.setState({ brush: Math.max(6, Math.round(s.brush * 0.85)) });
      if (key === ']') return useMix.setState({ brush: Math.min(160, Math.round(s.brush * 1.18) + 1) });
      if (TOOL_KEYS[key]) return void (s.tool !== TOOL_KEYS[key] && setTool(TOOL_KEYS[key]));
      if (!layer || onSlider) return;
      if ((key === 'delete' || key === 'backspace') && !painting && s.tool !== 'crop') return (done(), deleteLayer());
      if (key.startsWith('arrow') && !painting && s.tool !== 'crop') {
        done();
        const step = (e.shiftKey ? 10 : 1) / s.view.k;
        const dx = key === 'arrowleft' ? -step : key === 'arrowright' ? step : 0;
        const dy = key === 'arrowup' ? -step : key === 'arrowdown' ? step : 0;
        editLayer({ x: layer.x + dx, y: layer.y + dy });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

export function Editor({ messages }: { messages: (hint: string | null) => ReactNode }) {
  const doc = useDoc();
  const touch = useIsTouch();
  const hint = useMix((s) => hintFor(s, touch));
  useKeys();
  if (!doc) return null;
  return (
    <>
      <Stage />
      {doc.layers.length === 0 && (
        <div className="pmm-empty">
          <div>
            Nothing here yet.
            <button type="button" className="btn" data-variant="primary" data-size="lg" onClick={() => void choosePhotos()}>
              <ImagePlus aria-hidden />
              Add a photo
            </button>
          </div>
        </div>
      )}
      <TopBar />
      <LayerStrip />
      <Bottom />
      {messages(hint)}
    </>
  );
}
