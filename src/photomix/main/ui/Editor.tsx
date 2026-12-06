/** The editor: the canvas with its bars floating over it, and the keys that work in it. */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ImagePlus, LayoutGrid, PanelLeftClose, PanelLeftOpen, Redo2, Share, Undo2 } from 'lucide-react';
import { LogoMark } from '@/ui/icons';
import { IconButton, Segmented, useIsPhone, useIsTouch } from '@/ui/primitives';
import { canRedo } from '../core/history';
import { applyCropBox, applyWarpGrid, choosePhotos, copyLayer, deleteLayer, editLayer, mergeWith, redo, renameOpen, select, setTool, showLibrary } from '../state/actions';
import { canUndoHere, keep, mix, selectedLayer, useDoc, useMix } from '../state/store';
import { hintFor } from './hints';
import { LayerStrip } from './Layers';
import { undoStep } from './menus';
import { Bottom, TOOL_KEYS, setMoveMode, toggleSide, useRoomy } from './Panels';
import { Stage, stageApi } from './Stage';

/** Standard keeps to what most pictures need; Advanced shows every control. */
export function ModeSwitch() {
  const adv = useMix((s) => s.advanced);
  return (
    <Segmented
      label="Mode"
      value={adv ? 'advanced' : 'standard'}
      onChange={(v) => {
        keep('pcm.mode', v);
        useMix.setState({ advanced: v === 'advanced' });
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
  // In a mix, a roomy window's column down the left can be hidden for more room.
  const roomy = useRoomy() && named;
  const open = useMix((s) => s.sideOpen);
  return (
    <div className="glass bar">
      <IconButton label="Menu" onClick={() => useMix.setState({ sheet: 'menu' })}>
        <LogoMark style={{ width: 24, height: 24 }} />
      </IconButton>
      <IconButton label="My mixes" onClick={() => void showLibrary()}>
        <LayoutGrid />
      </IconButton>
      {roomy && (
        <IconButton label={open ? 'Hide side panel' : 'Show side panel'} onClick={toggleSide}>
          {open ? <PanelLeftClose /> : <PanelLeftOpen />}
        </IconButton>
      )}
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
  const undoable = useMix((s) => !!s.pending || canUndoHere(s));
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
        {/* Only there when there is something to redo. */}
        {redoable && (
          <IconButton label="Redo" keys={`${mod}⇧Z`} onClick={redo}>
            <Redo2 />
          </IconButton>
        )}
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
      // Choosing what to merge with: nothing else happens until that is settled or called off.
      if (s.merging) return void (key === 'escape' && mergeWith(null));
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
      // Crop: Enter makes the crop (as Apply does), Escape drops the box first.
      if (key === 'enter' && s.tool === 'crop' && s.layerCrop) return (done(), void applyCropBox());
      if (key === 'escape' && s.tool === 'crop' && s.layerCrop) return useMix.setState({ layerCrop: null });
      // Warp: the same with its grid.
      if (key === 'enter' && s.tool === 'warp' && s.warpGrid) return (done(), void applyWarpGrid());
      if (key === 'escape' && s.tool === 'warp' && s.warpGrid) return useMix.setState({ warpGrid: null });
      if (key === 'escape' && s.moveAnywhere) return useMix.setState({ moveAnywhere: false });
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
      if ((key === 'delete' || key === 'backspace') && !painting && s.tool !== 'canvas' && s.tool !== 'crop' && s.tool !== 'warp') return (done(), deleteLayer());
      if (key.startsWith('arrow') && !painting && s.tool !== 'canvas' && s.tool !== 'crop' && s.tool !== 'warp') {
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
  // A tool's line stays while its panel is open. Move, Pan and Select have no panel, so theirs shows
  // for a moment when one is switched to, and then gets out of the way.
  const moving = useMix((s) => s.tool === null);
  const moveMode = useMix((s) => s.moveMode);
  const anywhere = useMix((s) => s.moveAnywhere);
  // A roomy desktop window says the mode in the corner by the dock instead.
  const roomy = useRoomy();
  const [flash, setFlash] = useState(false);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) return void (first.current = false);
    setFlash(true);
    const t = setTimeout(() => setFlash(false), 2600);
    return () => clearTimeout(t);
  }, [moving, moveMode]);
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
      {/* Move from anywhere stays said while it is on: a drag does something unexpected otherwise. */}
      {messages(roomy || (moving && !flash && !anywhere) ? null : hint)}
    </>
  );
}
