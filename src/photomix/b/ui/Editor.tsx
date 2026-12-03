/** The editor: the canvas with its bars floating over it, and the keys that work in it. */
import { logoHome } from '@/sites';
import { useEffect, type ReactNode } from 'react';
import { ImagePlus, LayoutGrid, Maximize, Redo2, Share, Undo2 } from 'lucide-react';
import { LogoMark } from '@/ui/icons';
import { IconButton, Tip, useIsPhone, useIsTouch } from '@/ui/primitives';
import { canRedo, canUndo } from '../core/history';
import { choosePhotos, closeProject, copyLayer, deleteLayer, editLayer, redo, renameOpen, saveNow, select, setTool, undo } from '../state/actions';
import { mix, selectedLayer, useDoc, useMix, type MixState } from '../state/store';
import { LayerStrip } from './Layers';
import { Bottom, TOOL_KEYS } from './Panels';
import { ExportSheet, LogoSheet } from './Sheets';
import { Stage, stageApi } from './Stage';

/** One short line about what the tool in hand expects. */
function hintFor(s: MixState, touch: boolean): string | null {
  const tap = touch ? 'Tap' : 'Click';
  switch (s.tool) {
    case 'cut':
      if (s.cutMode === 'brush') return s.cutOp === 'keep' ? 'Brush over what to keep.' : 'Brush over what to take away.';
      if (s.ai === 'loading') return 'Getting Smart cut-out ready…';
      return s.cutOp === 'keep' ? `${tap} what to keep, or draw across it.` : `${tap} what to take away, or draw across it.`;
    case 'fill':
      return 'Brush over what to remove.';
    case 'crop':
      return 'Drag the corners. Nothing is thrown away.';
    case 'looks':
    case 'adjust':
      return s.paintFx ? (s.fxOp === 'add' ? 'Brush where it should show.' : 'Brush where to take it off.') : null;
    default:
      return null;
  }
}

/** Save first, then leave: a page on its way out cannot be trusted to finish writing. */
function leave(e: React.MouseEvent<HTMLAnchorElement>): void {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
  e.preventDefault();
  const href = e.currentTarget.href;
  void saveNow().finally(() => (location.href = href));
}

function TopBar({ switcher }: { switcher: ReactNode }) {
  const phone = useIsPhone();
  const name = useMix((s) => s.hist?.present.name ?? '');
  const undoable = useMix((s) => !!s.hist && canUndo(s.hist));
  const redoable = useMix((s) => !!s.hist && canRedo(s.hist));
  const empty = useMix((s) => (s.hist?.present.layers.length ?? 0) === 0);
  const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+';
  return (
    <div className="chrome-top pmb-top">
      <div className="glass bar">
        <Tip label="Back to LogoCircle" side="bottom">
          <a className="ib" href={logoHome()} aria-label="Back to LogoCircle" onClick={leave}>
            <LogoMark style={{ width: 24, height: 24 }} />
          </a>
        </Tip>
        <IconButton label="My mixes" onClick={() => void closeProject()}>
          <LayoutGrid />
        </IconButton>
        {!phone && (
          <input className="pmb-name" value={name} aria-label="Name" spellCheck={false} onChange={(e) => renameOpen(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
        )}
        <div className="pmb-switch-slot">{switcher}</div>
      </div>
      <div className="glass bar">
        <IconButton label="Undo" keys={`${mod}Z`} disabled={!undoable} onClick={undo}>
          <Undo2 />
        </IconButton>
        <IconButton label="Redo" keys={`${mod}⇧Z`} disabled={!redoable} onClick={redo}>
          <Redo2 />
        </IconButton>
        {!phone && (
          <>
            <span className="sep" />
            <IconButton label="Fit to screen" keys="0" onClick={() => stageApi.fit()}>
              <Maximize />
            </IconButton>
          </>
        )}
        {phone ? (
          <IconButton label="Save picture" disabled={empty} onClick={() => useMix.setState({ sheet: 'export' })}>
            <Share />
          </IconButton>
        ) : (
          <button type="button" className="btn ml-1" data-variant="primary" disabled={empty} onClick={() => useMix.setState({ sheet: 'export' })}>
            <Share />
            Save picture
          </button>
        )}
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
      if (mod && key === 'z') return (done(), e.shiftKey ? redo() : undo());
      if (mod && key === 'y') return (done(), redo());
      if (mod && key === 'd') return (done(), copyLayer());
      if (mod || e.altKey) return;
      // A slider that has the keyboard keeps its arrow keys.
      const onSlider = !!target?.closest?.('[role="slider"], .slider');
      const layer = selectedLayer(s);
      const painting = s.tool === 'cut' || s.tool === 'fill' || s.paintFx;
      if (key === 'escape') return s.tool ? setTool(null) : select(null);
      if (key === '0') return stageApi.fit();
      if (key === '=' || key === '+') return stageApi.zoomBy(1.25);
      if (key === '-') return stageApi.zoomBy(0.8);
      if (key === '[') return useMix.setState({ brush: Math.max(6, Math.round(s.brush * 0.85)) });
      if (key === ']') return useMix.setState({ brush: Math.min(160, Math.round(s.brush * 1.18) + 1) });
      if (TOOL_KEYS[key]) return setTool(TOOL_KEYS[key]);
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

export function Editor({ switcher, messages }: { switcher: ReactNode; messages: (hint: string | null) => ReactNode }) {
  const doc = useDoc();
  const touch = useIsTouch();
  const hint = useMix((s) => hintFor(s, touch));
  useKeys();
  if (!doc) return null;
  return (
    <>
      <Stage />
      {doc.layers.length === 0 && (
        <div className="pmb-empty">
          <div>
            Nothing here yet.
            <button type="button" className="btn" data-variant="primary" data-size="lg" onClick={() => void choosePhotos()}>
              <ImagePlus aria-hidden />
              Add a photo
            </button>
          </div>
        </div>
      )}
      <TopBar switcher={switcher} />
      <LayerStrip />
      <Bottom />
      {messages(hint)}
      <ExportSheet />
      <LogoSheet />
    </>
  );
}
