/** The tools along the bottom, and the few controls each one needs, right above them. */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react';
import {
  Blend,
  Brush,
  Check,
  ClipboardPaste,
  Copy,
  Crop,
  Ellipsis,
  Eraser,
  Eye,
  FlipHorizontal2,
  FlipVertical2,
  Hand,
  ImagePlus,
  LayoutGrid,
  Maximize,
  MousePointer2,
  MousePointerClick,
  RotateCcw,
  RotateCw,
  Scan,
  Scissors,
  Shapes,
  Share,
  SlidersHorizontal,
  Trash2,
  Undo2,
  WandSparkles,
} from 'lucide-react';
import { Segmented, Slider, Tip, useIsPhone, useIsTouch } from '@/ui/primitives';
import { LOOKS, autoAdjust, buildPipeline, renderPixels } from '../core/adjust';
import { BLEND_MODES } from '../core/blend';
import { canUndo } from '../core/history';
import { ADJUST_KEYS, NO_ADJUST, cropRect, isPlain, type AdjustKey, type Layer } from '../core/model';
import { applyCrop, choosePhotos, copyLayer, deleteLayer, editLayer, fitLayer, flipLayer, pastePhoto, prepareAi, release, setCropAspect, setTool, showLibrary, turnLayer } from '../state/actions';
import { getCanvas, getProxy, makeCanvas } from '../state/assets';
import { mix, useDoc, useMix, useSelected, type CutMode, type MoveMode, type Tool } from '../state/store';
import { undoStep } from './menus';
import { stageApi } from './Stage';

const set = useMix.setState;

function Row({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <div className="pmm-row">
      {label && <span className="pmm-row-label">{label}</span>}
      {children}
    </div>
  );
}

/** A small button in a panel. `tip` says what it does, on hover. `short` is its label on a phone, where room is tight ('' for the icon alone). */
function Chip({
  icon,
  label,
  short,
  tip,
  active,
  disabled,
  primary,
  onClick,
}: {
  icon?: ReactNode;
  label: string;
  short?: string;
  tip?: string;
  active?: boolean;
  disabled?: boolean;
  primary?: boolean;
  onClick: () => void;
}) {
  const phone = useIsPhone();
  const text = phone && short !== undefined ? short : label;
  const b: ReactElement = (
    <button type="button" className="chip" aria-label={label} data-active={active || primary || undefined} aria-pressed={active} disabled={disabled} onClick={onClick}>
      {icon}
      {text}
    </button>
  );
  return tip ? (
    <Tip label={tip} side="top">
      {b}
    </Tip>
  ) : (
    b
  );
}

function Done() {
  return <Chip icon={<Check aria-hidden />} label="Done" tip="Finish and go back to moving things" primary onClick={() => setTool(null)} />;
}

/** Undo, right where the work is. */
function UndoChip() {
  const can = useMix((s) => !!s.pending || (!!s.hist && canUndo(s.hist)));
  return <Chip icon={<Undo2 aria-hidden />} label="Undo" short="" tip="Take back the last step" disabled={!can} onClick={undoStep} />;
}

function ReviewChip({ about }: { about: string }) {
  const review = useMix((s) => s.review);
  return (
    <Chip
      icon={<Eye aria-hidden />}
      label="Review first"
      short="Review"
      tip={review ? `On: ${about} waits for you to press Apply` : `Off: ${about} happens as soon as you let go`}
      active={review}
      onClick={() => set({ review: !review })}
    />
  );
}

/** Brush size and, where the brush has one, how soft its edge is. Both are for strokes from now on. */
function BrushRow({ size = true, softness = false }: { size?: boolean; softness?: boolean }) {
  const brush = useMix((s) => s.brush);
  const soft = useMix((s) => s.soft);
  const phone = useIsPhone();
  if (!size && !softness) return null;
  return (
    <div className="pmm-row pmm-sliders">
      {size && (
        <Tip label="How wide the brush is ( [ and ] )" side="top">
          <label className="pmm-slider">
            <span className="pmm-row-label">Size</span>
            <Slider label="Brush size" value={brush} min={6} max={160} hideValue={phone && softness} onChange={(v) => set({ brush: v })} />
          </label>
        </Tip>
      )}
      {softness && (
        <Tip label="How soft the edge is, for what you do next. Earlier work stays as it is" side="top">
          <label className="pmm-slider">
            <span className="pmm-row-label">Softness</span>
            <Slider label="Softness" value={soft} min={0} max={100} hideValue={phone && size} format={(v) => `${v}%`} onChange={(v) => set({ soft: v })} />
          </label>
        </Tip>
      )}
    </div>
  );
}

// --- Cut out ---------------------------------------------------------------------------------

function CutPanel({ layer }: { layer: Layer }) {
  const mode = useMix((s) => s.cutMode);
  const op = useMix((s) => s.cutOp);
  const view = useMix((s) => s.cutView);
  const ai = useMix((s) => s.ai);
  const pending = useMix((s) => s.pending === 'cut');
  const phone = useIsPhone();
  const smartTip = ai === 'failed' ? 'Could not start on this device' : undefined;
  return (
    <div className="pmm-panel glass rise">
      <Row>
        <Segmented<CutMode>
          label="How to cut out"
          value={mode}
          onChange={(m) => {
            set({ cutMode: m, pending: null });
            if (m !== 'brush') prepareAi();
          }}
          options={[
            { value: 'smart', label: phone ? 'Smart' : 'Smart brush', tip: smartTip ?? 'Click a thing, or brush over it, and it is found for you' },
            { value: 'lasso', label: phone ? 'Lasso' : 'Smart lasso', tip: smartTip ?? 'Draw a loop around a thing and it is found inside the loop' },
            { value: 'brush', label: 'Brush', tip: 'Paint it by hand' },
          ]}
        />
      </Row>
      <Row>
        <Segmented
          label="Keep or remove"
          value={op}
          onChange={(v) => set({ cutOp: v })}
          options={[
            { value: 'keep', label: 'Keep', tip: 'What you mark stays' },
            { value: 'remove', label: 'Remove', tip: 'What you mark is taken away' },
          ]}
        />
        <Segmented
          label="How removed parts show"
          value={view}
          onChange={(v) => set({ cutView: v })}
          options={[
            { value: 'red', label: 'Red', tip: 'Removed parts show red over the photo' },
            { value: 'faded', label: 'Faded', tip: 'Removed parts fade back, kept parts stay bright' },
          ]}
        />
      </Row>
      <BrushRow size={mode === 'brush'} softness />
      <div className="pmm-chips">
        {pending ? (
          <>
            <Chip
              icon={<Check aria-hidden />}
              label="Apply"
              tip={op === 'keep' ? 'Keep what is shown in green (Enter)' : 'Remove what is shown in red (Enter)'}
              primary
              onClick={() => stageApi.applyPending()}
            />
            <Chip icon={<RotateCcw aria-hidden />} label="Discard" short="" tip="Drop what was found and try again (Esc)" onClick={() => stageApi.discardPending()} />
          </>
        ) : (
          <>
            <UndoChip />
            <Chip icon={<FlipHorizontal2 aria-hidden />} label="Invert" short="" tip="Swap what is kept and what is removed" onClick={() => stageApi.invertCut()} />
            <Chip icon={<RotateCcw aria-hidden />} label="Reset" short="" tip="Back to the whole photo" disabled={!layer.mask} onClick={() => editLayer({ mask: null, feather: 0 })} />
          </>
        )}
        {mode !== 'brush' && <ReviewChip about="what Smart finds" />}
        <span className="pmm-spacer" />
        <Done />
      </div>
    </div>
  );
}

// --- Blend -------------------------------------------------------------------------------------

const BLEND_TIPS: Record<string, string> = {
  normal: 'Sits on top as it is',
  multiply: 'Darkens: white disappears',
  screen: 'Lightens: black disappears',
  overlay: 'More contrast, mixing light and dark',
  'soft-light': 'A gentle overlay',
  'hard-light': 'A strong overlay',
  darken: 'Keeps whichever is darker',
  lighten: 'Keeps whichever is lighter',
  difference: 'Inverts where the layer is light',
  color: 'Its colors, on the brightness underneath',
  luminosity: 'Its brightness, on the colors underneath',
};

function BlendPanel({ layer }: { layer: Layer }) {
  return (
    <div className="pmm-panel glass rise">
      <div className="pmm-chips pmm-wrap" role="radiogroup" aria-label="How this layer mixes with what is under it">
        {BLEND_MODES.map((m) => (
          <Tip key={m.id} label={BLEND_TIPS[m.id] ?? m.name} side="top">
            <button type="button" role="radio" aria-checked={layer.blend === m.id} className="chip" data-active={layer.blend === m.id} onClick={() => editLayer({ blend: m.id })}>
              {m.name}
            </button>
          </Tip>
        ))}
      </div>
      <Row label="Opacity">
        <Slider
          label="Opacity"
          value={Math.round(layer.opacity * 100)}
          min={0}
          max={100}
          format={(v) => `${v}%`}
          onChange={(v) => editLayer({ opacity: v / 100 }, { live: true })}
          onCommit={release}
        />
      </Row>
      <div className="pmm-chips">
        <UndoChip />
        <Chip
          icon={<RotateCcw aria-hidden />}
          label="Reset"
          short=""
          tip="Normal, fully solid"
          disabled={layer.blend === 'normal' && layer.opacity === 1}
          onClick={() => editLayer({ blend: 'normal', opacity: 1 })}
        />
        <span className="pmm-spacer" />
        <Done />
      </div>
    </div>
  );
}

// --- Adjust, with Looks as its second page -------------------------------------------------------

/** Brushing a look or adjustment onto part of a layer, instead of all of it. */
function PaintRow({ layer }: { layer: Layer }) {
  const on = useMix((s) => s.paintFx);
  const op = useMix((s) => s.fxOp);
  return (
    <>
      <div className="pmm-chips">
        <Chip icon={<Brush aria-hidden />} label="Brush it on" tip="Brush where this applies, instead of everywhere" active={on} onClick={() => set({ paintFx: !on })} />
        {on ? (
          <Segmented
            label="Brush adds or erases"
            value={op}
            onChange={(v) => set({ fxOp: v })}
            options={[
              { value: 'add', label: 'Add', tip: 'Brush it onto more of the photo' },
              { value: 'remove', label: 'Erase', tip: 'Brush it off again' },
            ]}
          />
        ) : (
          layer.fxMask && <Chip icon={<RotateCcw aria-hidden />} label="Everywhere" tip="Forget the brushing: apply to the whole layer" onClick={() => editLayer({ fxMask: null })} />
        )}
      </div>
      {on && <BrushRow softness />}
    </>
  );
}

const LOOK_SIDE = 108;

function LookButton({ id, name, base, layer, active }: { id: string | null; name: string; base: ImageData | null; layer: Layer; active: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c || !base) return;
    const out = new Uint8ClampedArray(base.data.length);
    renderPixels(base.data, out, buildPipeline(layer.adjust, id ? { id, amount: 1 } : null), null, null);
    c.getContext('2d')!.putImageData(new ImageData(out, base.width, base.height), 0, 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base, id, JSON.stringify(layer.adjust)]);
  return (
    <button type="button" className="pmm-look" data-active={active} aria-pressed={active} onClick={() => editLayer({ look: id ? { id, amount: layer.look?.amount || 1 } : null })}>
      <canvas ref={ref} width={LOOK_SIDE} height={LOOK_SIDE} />
      {name}
    </button>
  );
}

function LooksPage({ layer }: { layer: Layer }) {
  const tick = useMix((s) => s.tick);
  // A small square of the photo to show each look on.
  const base = useMemo(() => {
    const src = getCanvas(layer.src);
    if (!src) return null;
    const c = makeCanvas(LOOK_SIDE, LOOK_SIDE);
    const g = c.getContext('2d', { willReadFrequently: true })!;
    const side = Math.min(src.width, src.height);
    g.imageSmoothingQuality = 'high';
    g.drawImage(src, (src.width - side) / 2, (src.height - side) / 2, side, side, 0, 0, LOOK_SIDE, LOOK_SIDE);
    return g.getImageData(0, 0, LOOK_SIDE, LOOK_SIDE);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layer.src, tick]);
  const current = layer.look && layer.look.amount > 0 ? layer.look.id : null;
  return (
    <>
      <div className="pmm-looks pmm-wrap">
        <LookButton id={null} name="Original" base={base} layer={layer} active={!current} />
        {LOOKS.map((l) => (
          <LookButton key={l.id} id={l.id} name={l.name} base={base} layer={layer} active={current === l.id} />
        ))}
      </div>
      {layer.look && (
        <Row label="Amount">
          <Slider
            label="How much of the look"
            value={Math.round(layer.look.amount * 100)}
            min={0}
            max={100}
            format={(v) => `${v}%`}
            onChange={(v) => editLayer({ look: { id: layer.look!.id, amount: v / 100 } }, { live: true })}
            onCommit={release}
          />
        </Row>
      )}
    </>
  );
}

const ADJUST_NAMES: Record<AdjustKey, string> = { exposure: 'Exposure', contrast: 'Contrast', highlights: 'Highlights', shadows: 'Shadows', saturation: 'Saturation', warmth: 'Warmth' };
const ADJUST_TIPS: Record<AdjustKey, string> = {
  exposure: 'Brighter or darker overall',
  contrast: 'The gap between light and dark',
  highlights: 'Only the bright parts',
  shadows: 'Only the dark parts',
  saturation: 'How strong the colors are',
  warmth: 'Warmer (orange) or cooler (blue)',
};

function LightPage({ layer }: { layer: Layer }) {
  const key = useMix((s) => s.adjustKey);
  return (
    <>
      <div className="pmm-chips pmm-wrap">
        {ADJUST_KEYS.map((k) => (
          <Tip key={k} label={ADJUST_TIPS[k]} side="top">
            <button type="button" className="chip" data-active={k === key} aria-pressed={k === key} onClick={() => set({ adjustKey: k })}>
              {ADJUST_NAMES[k]}
              {layer.adjust[k] !== 0 && <span className="pmm-chip-dot" aria-label="changed" />}
            </button>
          </Tip>
        ))}
      </div>
      <Row>
        <Slider label={ADJUST_NAMES[key]} value={layer.adjust[key]} min={-100} max={100} onChange={(v) => editLayer({ adjust: { ...layer.adjust, [key]: v } }, { live: true })} onCommit={release} />
      </Row>
    </>
  );
}

function AdjustPanel({ layer, page }: { layer: Layer; page: 'adjust' | 'looks' }) {
  const plain = isPlain(layer.adjust);
  const looked = !!(layer.look && layer.look.amount > 0);
  const auto = (): void => {
    const p = getProxy(layer.src);
    if (p) editLayer({ adjust: autoAdjust(p.data) });
  };
  return (
    <div className="pmm-panel glass rise">
      <Row>
        <Segmented
          label="Adjust or Looks"
          value={page}
          // Two pages of one tool: nothing else changes when going between them.
          onChange={(v) => set({ tool: v })}
          options={[
            { value: 'adjust', label: 'Light and color', tip: 'Sliders for brightness, contrast and color' },
            { value: 'looks', label: 'Looks', tip: 'Ready-made styles, in one click' },
          ]}
        />
      </Row>
      {page === 'adjust' ? <LightPage layer={layer} /> : <LooksPage layer={layer} />}
      {(!plain || looked) && <PaintRow layer={layer} />}
      <div className="pmm-chips">
        <UndoChip />
        {page === 'adjust' && <Chip icon={<WandSparkles aria-hidden />} label="Auto" tip="A balanced starting point, worked out from the photo" onClick={auto} />}
        <Chip
          icon={<RotateCcw aria-hidden />}
          label="Reset"
          short=""
          tip={page === 'adjust' ? 'All sliders back to zero' : 'No look'}
          disabled={page === 'adjust' ? plain : !looked}
          onClick={() => editLayer(page === 'adjust' ? { adjust: { ...NO_ADJUST } } : { look: null })}
        />
        <span className="pmm-spacer" />
        <Done />
      </div>
    </div>
  );
}

// --- Fill ---------------------------------------------------------------------------------------------

function FillPanel() {
  const pending = useMix((s) => s.pending === 'fill');
  const op = useMix((s) => s.fillOp);
  return (
    <div className="pmm-panel glass rise">
      <BrushRow />
      <div className="pmm-chips">
        {pending ? (
          <>
            <Chip icon={<Check aria-hidden />} label="Fill" tip="Remove what is marked in red, filling in from around it (Enter)" primary onClick={() => stageApi.applyPending()} />
            <Chip icon={<RotateCcw aria-hidden />} label="Reset" short="" tip="Clear the marks (Esc)" onClick={() => stageApi.discardPending()} />
            <Segmented
              label="Brush marks or unmarks"
              value={op}
              onChange={(v) => set({ fillOp: v })}
              options={[
                { value: 'add', label: 'Mark', tip: 'Brush over more to remove' },
                { value: 'remove', label: 'Unmark', tip: 'Brush marks away again' },
              ]}
            />
          </>
        ) : (
          <UndoChip />
        )}
        <ReviewChip about="filling" />
        <span className="pmm-spacer" />
        <Done />
      </div>
    </div>
  );
}

// --- Crop ---------------------------------------------------------------------------------------------

function CropPanel() {
  const doc = useDoc();
  const aspect = useMix((s) => s.cropAspect);
  if (!doc) return null;
  const shapes: { name: string; value: number | null; tip: string }[] = [
    { name: 'Free', value: null, tip: 'Any shape' },
    { name: 'Original', value: doc.w / doc.h, tip: 'The shape the picture started with' },
    { name: 'Square', value: 1, tip: '1:1' },
    { name: '4:3', value: 4 / 3, tip: 'A classic photo, lying down' },
    { name: '3:4', value: 3 / 4, tip: 'A classic photo, standing up' },
    { name: '16:9', value: 16 / 9, tip: 'Wide, like a screen' },
    { name: '9:16', value: 9 / 16, tip: 'Tall, like a phone' },
  ];
  const same = (a: number | null, b: number | null): boolean => (a === null || b === null ? a === b : Math.abs(a - b) < 1e-3);
  // "Original" and a named shape can be the same number: light up the first that matches.
  const active = shapes.findIndex((s) => same(s.value, aspect));
  const c = cropRect(doc);
  return (
    <div className="pmm-panel glass rise">
      <div className="pmm-chips pmm-wrap" role="radiogroup" aria-label="Shape">
        {shapes.map((s, i) => (
          <Tip key={s.name} label={s.tip} side="top">
            <button type="button" role="radio" aria-checked={i === active} className="chip" data-active={i === active} onClick={() => setCropAspect(s.value)}>
              {s.name}
            </button>
          </Tip>
        ))}
      </div>
      <div className="pmm-chips">
        <UndoChip />
        <Chip
          icon={<RotateCcw aria-hidden />}
          label="Reset"
          short=""
          tip="Back to the whole picture. Cropping never throws anything away"
          disabled={!doc.crop}
          onClick={() => {
            set({ cropAspect: null });
            applyCrop(null);
          }}
        />
        <span className="bar-hint" style={{ fontVariantNumeric: 'tabular-nums' }}>
          {Math.round(c.w)} × {Math.round(c.h)}
        </span>
        <span className="pmm-spacer" />
        <Done />
      </div>
    </div>
  );
}

// --- The dock --------------------------------------------------------------------------------------------

interface Entry {
  id: string;
  label: string;
  icon: ReactNode;
  keys?: string;
  active?: boolean;
  disabled?: boolean;
  danger?: boolean;
  divide?: boolean;
  run: () => void;
}

let closeOpenList: (() => void) | null = null;

/**
 * A dock button that holds a short list, as LogoCircle's do: with a mouse the list is there
 * the moment the pointer is, and a click on the button does its main thing; a finger taps to open it.
 */
function DockGroup({
  label,
  tip,
  keys,
  icon,
  active,
  disabled,
  entries,
  align,
  onMain,
}: {
  label: string;
  tip: string;
  keys?: string;
  icon: ReactNode;
  active?: boolean;
  disabled?: boolean;
  entries: Entry[];
  align?: 'start' | 'end';
  onMain?: () => boolean;
}) {
  const touch = useIsTouch();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const closeMe = useRef(() => setOpen(false)).current;
  useLayoutEffect(() => {
    if (open) {
      if (closeOpenList && closeOpenList !== closeMe) closeOpenList();
      closeOpenList = closeMe;
    } else if (closeOpenList === closeMe) closeOpenList = null;
  }, [open, closeMe]);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent): void => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <div
      ref={wrap}
      className="tool-group"
      onPointerEnter={(e) => {
        if (e.pointerType !== 'mouse' || disabled) return;
        clearTimeout(timer.current);
        setOpen(true);
      }}
      onPointerLeave={(e) => {
        if (e.pointerType !== 'mouse') return;
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setOpen(false), 220);
      }}
    >
      <button
        type="button"
        className="tool tool-more"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title={touch ? undefined : keys ? `${tip} (${keys})` : tip}
        data-active={active || undefined}
        disabled={disabled}
        onClick={() => {
          // The button's own job first; when there is none to do (it is already done), the list.
          if (onMain?.()) return void (touch && setOpen(false));
          setOpen(touch ? !open : true);
        }}
      >
        <svg className="tool-caret" data-open={open || undefined} viewBox="0 0 11 5" aria-hidden>
          <path d="M2.25 3.75 5.5 1.25l3.25 2.5" />
        </svg>
        {icon}
        <span>{label}</span>
      </button>
      {open && (
        <div className="pop flyout" data-align={align} role="menu" aria-label={label}>
          {entries.map((e) => (
            <div key={e.id}>
              {e.divide && <div className="menu-sep" />}
              <button
                type="button"
                role="menuitem"
                className="menu-item"
                data-active={e.active || undefined}
                data-tone={e.danger ? 'danger' : undefined}
                disabled={e.disabled}
                onClick={() => {
                  setOpen(false);
                  e.run();
                }}
              >
                {e.icon}
                {e.label}
                {e.keys && !touch && <kbd>{e.keys}</kbd>}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function DockTool({ label, tip, keys, icon, active, disabled, onClick }: { label: string; tip: string; keys: string; icon: ReactNode; active: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <Tip label={tip} keys={keys}>
      <button type="button" className="tool" aria-label={label} aria-pressed={active} data-active={active || undefined} disabled={disabled} onClick={onClick}>
        {icon}
        <span>{label}</span>
      </button>
    </Tip>
  );
}

const MOVE_MODES: { id: MoveMode; label: string; icon: ReactNode; keys: string; tip: string }[] = [
  { id: 'move', label: 'Move', icon: <MousePointer2 />, keys: 'V', tip: 'Drag a layer to move it; pull a corner to resize, the top handle to turn' },
  { id: 'pan', label: 'Pan', icon: <Hand />, keys: 'H', tip: 'Drag to look around. Nothing in the picture moves' },
  { id: 'pick', label: 'Select', icon: <MousePointerClick />, keys: 'S', tip: 'Click a layer to pick it; click again for the one underneath. Nothing moves' },
];

const TOOLS: { id: Tool; label: string; tip: string; icon: ReactNode; keys: string }[] = [
  { id: 'fill', label: 'Fill', tip: 'Brush over something to remove it', icon: <Eraser />, keys: 'F' },
  { id: 'cut', label: 'Cut out', tip: 'Keep just part of a layer', icon: <Scissors />, keys: 'C' },
  { id: 'adjust', label: 'Adjust', tip: 'Light, color and looks', icon: <SlidersHorizontal />, keys: 'A' },
  { id: 'combine', label: 'Blend', tip: 'How a layer mixes with the ones under it', icon: <Blend />, keys: 'B' },
  { id: 'crop', label: 'Crop', tip: 'Trim the picture to a shape', icon: <Crop />, keys: 'R' },
];
export const TOOL_KEYS: Record<string, Tool> = { ...Object.fromEntries(TOOLS.map((t) => [t.keys.toLowerCase(), t.id])), l: 'looks' };

/** Pick how dragging on the picture behaves, and go back to it from any tool. */
export function setMoveMode(mode: MoveMode): void {
  if (mix().tool) setTool(null);
  set({ moveMode: mode });
}

export function Bottom() {
  const tool = useMix((s) => s.tool);
  const moveMode = useMix((s) => s.moveMode);
  const layer = useSelected();
  const doc = useDoc();
  if (!doc || doc.layers.length === 0) return <div className="chrome-bottom pmm-bottom" />;
  const shown = MOVE_MODES.find((m) => m.id === moveMode)!;
  const moving = tool === null;
  const more: Entry[] = [
    { id: 'photo', label: 'Add a photo', icon: <ImagePlus />, run: () => void choosePhotos() },
    { id: 'paste', label: 'Paste a photo', icon: <ClipboardPaste />, keys: 'Ctrl V', run: () => void pastePhoto() },
    { id: 'logo', label: 'Add a logo', icon: <Shapes />, run: () => set({ sheet: 'logos' }) },
    { id: 'dup', label: 'Duplicate layer', icon: <Copy />, keys: 'Ctrl D', disabled: !layer, divide: true, run: () => copyLayer() },
    { id: 'flipx', label: 'Flip sideways', icon: <FlipHorizontal2 />, disabled: !layer, run: () => flipLayer('x') },
    { id: 'flipy', label: 'Flip upside down', icon: <FlipVertical2 />, disabled: !layer, run: () => flipLayer('y') },
    { id: 'turn', label: 'Turn right', icon: <RotateCw />, disabled: !layer, run: () => turnLayer() },
    { id: 'fitl', label: 'Fit layer to picture', icon: <Maximize />, disabled: !layer, run: () => fitLayer() },
    { id: 'del', label: 'Delete layer', icon: <Trash2 />, keys: 'Del', disabled: !layer, danger: true, run: () => deleteLayer() },
    { id: 'fit', label: 'Fit to screen', icon: <Maximize />, keys: '0', divide: true, run: () => stageApi.fit() },
    { id: 'actual', label: 'Actual size', icon: <Scan />, keys: '1', run: () => stageApi.actualSize() },
    { id: 'save', label: 'Save picture', icon: <Share />, divide: true, run: () => set({ sheet: 'export' }) },
    { id: 'mixes', label: 'My mixes', icon: <LayoutGrid />, run: () => void showLibrary() },
  ];
  return (
    <div className="chrome-bottom pmm-bottom">
      {tool === 'crop' && <CropPanel />}
      {layer && tool === 'cut' && <CutPanel layer={layer} />}
      {layer && tool === 'combine' && <BlendPanel layer={layer} />}
      {layer && (tool === 'looks' || tool === 'adjust') && <AdjustPanel layer={layer} page={tool} />}
      {layer && tool === 'fill' && <FillPanel />}
      <div className="pmm-dock glass" role="toolbar" aria-label="Tools">
        <DockGroup
          label={shown.label}
          tip={shown.tip}
          keys={shown.keys}
          icon={shown.icon}
          active={moving}
          align="start"
          // From another tool, the button goes back to moving; already there, it opens its list.
          onMain={() => {
            if (moving) return false;
            setTool(null);
            return true;
          }}
          entries={MOVE_MODES.map((m) => ({ id: m.id, label: m.label, icon: m.icon, keys: m.keys, active: moving && moveMode === m.id, run: () => setMoveMode(m.id) }))}
        />
        {TOOLS.map((t) => (
          <DockTool
            key={t.id}
            label={t.label}
            tip={t.tip}
            keys={t.keys}
            icon={t.icon}
            active={tool === t.id || (t.id === 'adjust' && tool === 'looks')}
            disabled={t.id !== 'crop' && !layer}
            onClick={() => setTool(t.id === 'adjust' && tool === 'looks' ? 'looks' : t.id)}
          />
        ))}
        <DockGroup label="More" tip="Add things, flip and turn, zoom, save" icon={<Ellipsis />} align="end" entries={more} />
      </div>
    </div>
  );
}
