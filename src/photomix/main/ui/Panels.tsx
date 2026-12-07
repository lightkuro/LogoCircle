/** The tools along the bottom, and the few controls each one needs, right above them. */
import { Children, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Blend,
  Brush,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardPaste,
  Copy,
  Crop,
  Ellipsis,
  Eraser,
  Expand,
  Eye,
  EyeOff,
  File,
  FileDown,
  FileUp,
  FlipHorizontal2,
  FlipVertical2,
  Hand,
  ImagePlus,
  Lasso,
  Layers,
  LayoutGrid,
  Magnet,
  Maximize,
  Merge,
  Minus,
  MousePointerClick,
  Move,
  PaintBucket,
  Palette,
  Plus,
  RotateCcw,
  RotateCw,
  Scaling,
  Scissors,
  Settings,
  Shapes,
  Share,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  Wand,
  Type,
  Undo2,
  WandSparkles,
  ZoomIn,
} from 'lucide-react';
import { Warp } from '@/ui/warpIcon';
import { Segmented, Slider, Tip, useIsPhone, useIsTouch } from '@/ui/primitives';
import { LOOKS, autoAdjust, buildPipeline, renderPixels } from '../core/adjust';
import { BLEND_MODES } from '../core/blend';
import { ADJUST_KEYS, MAX_BORDER, MAX_CANVAS, NO_ADJUST, SHAPES, cropRect, isBackground, isPlain, pixelKey, type AdjustKey, type BorderSpec, type Layer, type TextSpec } from '../core/model';
import {
  addBackground,
  addShape,
  addText,
  backgroundTool,
  applyCrop,
  applyCropBox,
  applyWarpGrid,
  choosePhotos,
  copyLayer,
  deleteLayer,
  editLayer,
  editShape,
  editText,
  fitLayer,
  flipLayer,
  genReport,
  genStart,
  startMerge,
  moveFromAnywhere,
  pastePhoto,
  prepareAi,
  release,
  releaseText,
  reorderLayer,
  setBackgroundColor,
  setCanvasSize,
  setCropAspect,
  setTool,
  showLibrary,
  sideways,
  straightenTo,
  turnLayer,
  uncropLayer,
  unwarpLayer,
  undoOne,
  wasCropped,
  wasWarped,
} from '../state/actions';
import { SHAPE_NAMES, SWATCHES, fontChoices, type FontChoice } from '../state/drawn';
import { chooseProjectFile, expandPicture, matchColors, saveProjectFile } from '../state/extra';
import { getCanvas, getProxy, makeCanvas } from '../state/assets';
import { drawLayerThumb } from '../state/render';
import { canUndoHere, mix, useDoc, useMix, useSelected, type CutMode, type MoveMode, type Tool } from '../state/store';
import { DESKTOP } from '../state/desktop';
import { syncTools } from '../state/tools';
import { GenPanel, GenQuality, GenWords } from './GenPanel';
import { OneToOne, ShapeIcon } from './icons';
import { stepDiffers, undoStep } from './menus';
import { stageApi } from './Stage';
import { Panel, SideContext, useColumn, useRoomy, useSide, useWideDock } from './panel';
import { modeLine } from './hints';

export { toggleSide, useColumn, useRoomy } from './panel';

const set = useMix.setState;

function Row({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <div className="pmm-row">
      {label && <span className="pmm-row-label">{label}</span>}
      {children}
    </div>
  );
}

/**
 * A choice shown as symbols: small, so a panel keeps to few rows on a phone. Each has its name
 * for screen readers and as a tip, and the line under the top bar says which one is in hand.
 */
function IconSeg<T extends string>({ label, value, onChange, options }: { label: string; value: T; onChange: (v: T) => void; options: { value: T; label: string; icon: ReactNode; tip?: string }[] }) {
  return (
    <div className="pmm-iconseg" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <Tip key={o.value} label={o.tip ?? o.label} side="top">
          <button
            type="button"
            role="radio"
            aria-checked={o.value === value}
            aria-label={o.label}
            className="pmm-iconseg-b"
            data-active={o.value === value || undefined}
            onClick={() => onChange(o.value)}
          >
            {o.icon}
          </button>
        </Tip>
      ))}
    </div>
  );
}

interface PagerProps {
  className: string;
  children: ReactNode;
  label?: string;
  group?: boolean;
}

/**
 * A long row of choices. Unless Settings says otherwise it is shown a page at a time, every
 * choice on a button of the same size; the other way is one long row that slides.
 */
function Pager(props: PagerProps) {
  const rows = useMix((s) => s.rows);
  const count = Children.count(props.children);
  // Pages are for a row that is a little too long. One that would need three or more (the fonts,
  // on a phone) is quicker to slide along than to page through.
  const [long, setLong] = useState(false);
  const side = useSide();
  useEffect(() => setLong(false), [count]);
  // In the column down the left every choice is in view: they wrap onto as many lines as they need.
  if (side) {
    return (
      <div className={`${props.className} pmm-wrap`} role={props.group ? 'radiogroup' : undefined} aria-label={props.label}>
        {props.children}
      </div>
    );
  }
  return rows === 'slide' || long ? <SlideRow {...props} /> : <PagedRow {...props} onLong={() => setLong(true)} />;
}

/** The most pages a row is split into; longer than that and it slides instead. */
const MAX_PAGES = 2;

/** The room an arrow takes at each end of a paged row. */
const NAV = 30;

/**
 * Pages: as many same-size buttons as fit, the rest a swipe or an arrow away. Nothing is ever
 * half shown. The page with the choice in use is the one that opens.
 */
function PagedRow({ className, children, label, group, onLong }: PagerProps & { onLong: () => void }) {
  const outer = useRef<HTMLDivElement>(null);
  const ref = useRef<HTMLDivElement>(null);
  const items = Children.toArray(children);
  const count = items.length;
  const [lay, setLay] = useState({ per: count, pages: 1 });
  const [page, setPage] = useState(0);
  const measure = (): void => {
    const el = ref.current;
    const box = outer.current;
    if (!el || !box || !box.clientWidth) return;
    // How wide the widest choice wants to be: every button gets that much, or an even share of the row.
    const at = el.scrollLeft;
    el.style.gridAutoColumns = 'max-content';
    let widest = 1;
    for (const c of el.children) if (!(c as HTMLElement).dataset.filler) widest = Math.max(widest, (c as HTMLElement).offsetWidth);
    el.style.gridAutoColumns = '';
    el.scrollLeft = at;
    const full = box.clientWidth;
    // A very long name does not get to push the row down to one or two a page.
    widest = Math.min(widest, Math.max(64, (full - NAV * 2) / 3));
    let per = Math.max(1, Math.floor(full / widest));
    if (count > per) per = Math.max(1, Math.floor((full - NAV * 2) / widest));
    const pages = Math.max(1, Math.ceil(count / per));
    if (pages > MAX_PAGES) return onLong();
    setLay((l) => (l.per === per && l.pages === pages ? l : { per, pages }));
  };
  useLayoutEffect(() => {
    measure();
    const box = outer.current;
    if (!box) return;
    const ro = new ResizeObserver(measure);
    ro.observe(box);
    // Font names are shown in their fonts, which arrive after the row does.
    document.fonts?.addEventListener?.('loadingdone', measure);
    return () => {
      ro.disconnect();
      document.fonts?.removeEventListener?.('loadingdone', measure);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [count]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const cells = [...el.children];
    const at = cells.findIndex((c) => c.querySelector('[data-active="true"]'));
    const p = at < 0 ? 0 : Math.floor(at / lay.per);
    el.scrollLeft = p * el.clientWidth;
    setPage(p);
  }, [lay.per, lay.pages]);
  const turn = (dir: 1 | -1): void => {
    const el = ref.current;
    if (el) el.scrollTo({ left: Math.max(0, Math.min(lay.pages - 1, page + dir)) * el.clientWidth, behavior: 'smooth' });
  };
  const paged = lay.pages > 1;
  const fillers = paged ? lay.pages * lay.per - count : 0;
  return (
    <div ref={outer} className="pmm-pager" data-rows="pages" data-paged={paged || undefined}>
      {paged && (
        <button type="button" className="pmm-nav" aria-label="Earlier ones" disabled={page === 0} onClick={() => turn(-1)}>
          <ChevronLeft aria-hidden />
        </button>
      )}
      <div
        ref={ref}
        className={`${className} pmm-pages`}
        role={group ? 'radiogroup' : undefined}
        aria-label={label}
        style={{ '--per': lay.per } as React.CSSProperties}
        onScroll={(e) => {
          const el = e.currentTarget;
          const p = Math.round(el.scrollLeft / Math.max(1, el.clientWidth));
          if (p !== page) setPage(p);
        }}
        onWheel={(e) => {
          if (paged && Math.abs(e.deltaY) > Math.abs(e.deltaX) && Math.abs(e.deltaY) > 8) turn(e.deltaY > 0 ? 1 : -1);
        }}
      >
        {items.map((c, i) => (
          <div key={i} className="pmm-cell" role="none" data-snap={i % lay.per === 0 || undefined}>
            {c}
          </div>
        ))}
        {Array.from({ length: fillers }, (_, i) => (
          <div key={`f${i}`} className="pmm-cell" data-filler aria-hidden />
        ))}
      </div>
      {paged && (
        <button type="button" className="pmm-nav" aria-label="More" disabled={page >= lay.pages - 1} onClick={() => turn(1)}>
          <ChevronRight aria-hidden />
        </button>
      )}
    </div>
  );
}

/**
 * Slide: the whole row on one line that is dragged or swiped along, each button as wide as its
 * name. Arrows at its ends move it for a mouse. The choice in use is brought into view.
 */
function SlideRow({ className, children, label, group }: PagerProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState({ back: false, on: false });
  const check = (): void => {
    const el = ref.current;
    if (!el) return;
    const back = el.scrollLeft > 2;
    const on = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setMore((m) => (m.back === back && m.on === on ? m : { back, on }));
  };
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const active = el.querySelector<HTMLElement>('[data-active="true"]');
    if (active) el.scrollLeft = Math.max(0, active.offsetLeft - (el.clientWidth - active.offsetWidth) / 2);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const turn = (dir: 1 | -1): void => ref.current?.scrollBy({ left: dir * ref.current.clientWidth * 0.8, behavior: 'smooth' });
  return (
    <div className="pmm-pager" data-rows="slide">
      <div
        ref={ref}
        className={`${className} pmm-paged`}
        role={group ? 'radiogroup' : undefined}
        aria-label={label}
        onScroll={check}
        onWheel={(e) => {
          if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && ref.current) ref.current.scrollLeft += e.deltaY;
        }}
      >
        {children}
      </div>
      {more.back && (
        <button type="button" className="pmm-page" data-side="back" aria-label="Earlier ones" onClick={() => turn(-1)}>
          <ChevronLeft aria-hidden />
        </button>
      )}
      {more.on && (
        <button type="button" className="pmm-page" data-side="on" aria-label="More" onClick={() => turn(1)}>
          <ChevronRight aria-hidden />
        </button>
      )}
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
  act,
  onClick,
}: {
  icon?: ReactNode;
  label: string;
  short?: string;
  tip?: string;
  active?: boolean;
  disabled?: boolean;
  primary?: boolean;
  /** Leaves the tool or settles it (Done, Cancel, Apply): never small. */
  act?: boolean;
  onClick: () => void;
}) {
  const phone = useIsPhone();
  const text = phone && short !== undefined ? short : label;
  const b: ReactElement = (
    <button
      type="button"
      className={primary || act ? 'chip pmm-act' : 'chip'}
      aria-label={label}
      data-active={primary || undefined}
      data-on={active || undefined}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
    >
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
  return <Chip icon={<Check aria-hidden />} label="Done" tip="Back to Move" primary onClick={() => setTool(null)} />;
}

/** Undo, right where the work is. */
function UndoChip() {
  const can = useMix((s) => !!s.pending || canUndoHere(s));
  return <Chip icon={<Undo2 aria-hidden />} label="Undo" short="" disabled={!can} onClick={undoStep} />;
}

function ReviewChip() {
  const review = useMix((s) => s.review);
  return <Chip icon={<Eye aria-hidden />} label="Review first" short="Review" tip="Check each change first" active={review} onClick={() => set({ review: !review })} />;
}

/** Brush size and, where the brush has one, how soft its edge is. Both are for strokes from now on. */
function BrushRow({ size = true, softness = false, lead }: { size?: boolean; softness?: boolean; lead?: ReactNode }) {
  const brush = useMix((s) => s.brush);
  const soft = useMix((s) => s.soft);
  const phone = useIsPhone();
  if (!size && !softness && !lead) return null;
  return (
    <div className="pmm-row pmm-sliders">
      {lead}
      {size && (
        <Tip label="Brush width" keys="[ ]" side="top">
          <label className="pmm-slider">
            <span className="pmm-row-label">Size</span>
            <Slider label="Brush size" value={brush} min={6} max={160} hideValue={phone && softness} onChange={(v) => set({ brush: v })} />
          </label>
        </Tip>
      )}
      {softness && (
        <Tip label="Edge softness, next strokes" side="top">
          <label className="pmm-slider">
            <span className="pmm-row-label">Feather</span>
            <Slider label="Softness" value={soft} min={0} max={100} hideValue={phone && size} format={(v) => `${v}%`} onChange={(v) => set({ soft: v })} />
          </label>
        </Tip>
      )}
    </div>
  );
}

// --- Cut out ---------------------------------------------------------------------------------

/** Desktop app, generative tools on: cut out by naming the thing. With no words it keeps the main subject (removes the background). */
function CutWords() {
  const [words, setWords] = useState('');
  const busy = useMix((s) => !!s.busy);
  const go = (): void => {
    if (busy) return;
    stageApi.cutWith(async (image) => (await genStart()).cutoutByWords(image, words, genReport('Cutting out…')));
  };
  return (
    <Row>
      <GenWords value={words} onChange={setWords} onEnter={go} label="What to cut out" placeholder='Name what to keep: "the dog". Empty keeps the main subject' />
      <Chip icon={<Sparkles aria-hidden />} label={words.trim() ? 'Cut out by words' : 'Remove background'} tip="Model finds it. Needs Qwen-Image 2.1" disabled={busy} onClick={go} />
    </Row>
  );
}

function CutPanel({ layer }: { layer: Layer }) {
  const mode = useMix((s) => s.cutMode);
  const op = useMix((s) => s.cutOp);
  const view = useMix((s) => s.cutView);
  const ai = useMix((s) => s.ai);
  const adv = useMix((s) => s.advanced);
  const pending = useMix((s) => s.pending === 'cut');
  const gen = useMix((s) => s.gen) && DESKTOP;
  const smartTip = ai === 'failed' ? 'Could not start on this device' : undefined;
  return (
    <Panel title="Cut out">
      <Row>
        <IconSeg<CutMode>
          label="How to cut"
          value={mode}
          onChange={(m) => {
            set({ cutMode: m, pending: null });
            if (m !== 'brush') prepareAi();
          }}
          options={[
            { value: 'smart', label: 'Smart brush', icon: <Wand aria-hidden />, tip: smartTip ?? 'Smart brush: click or brush over a thing to select it' },
            { value: 'lasso', label: 'Smart lasso', icon: <Lasso aria-hidden />, tip: smartTip ?? 'Smart lasso: draw a loop around a thing to select it' },
            { value: 'brush', label: 'Brush', icon: <Brush aria-hidden />, tip: 'Brush: paint by hand' },
          ]}
        />
        <IconSeg
          label="Keep or remove"
          value={op}
          onChange={(v) => set({ cutOp: v })}
          options={[
            { value: 'keep', label: 'Keep', icon: <Plus aria-hidden />, tip: 'Keep: marked parts stay' },
            { value: 'remove', label: 'Remove', icon: <Minus aria-hidden />, tip: 'Remove: marked parts go' },
          ]}
        />
        <Chip
          icon={<WandSparkles aria-hidden />}
          label="Auto"
          tip={ai === 'failed' ? 'Could not start on this device' : 'Select the main subject'}
          disabled={ai === 'failed'}
          onClick={() => stageApi.autoCut()}
        />
        {adv && (
          <Segmented
            label="How removed parts show"
            value={view}
            onChange={(v) => set({ cutView: v })}
            options={[
              { value: 'red', label: 'Red', tip: 'Removed parts turn red' },
              { value: 'faded', label: 'Faded', tip: 'Removed parts fade' },
            ]}
          />
        )}
      </Row>
      {/* A brush has a size, and by hand also a feather. A lasso has neither. */}
      <BrushRow size={mode !== 'lasso'} softness={mode === 'brush'} />
      {gen && <CutWords />}
      <div className="pmm-chips">
        {pending ? (
          <>
            <Chip icon={<Check aria-hidden />} label="Apply" tip="Apply (Enter)" primary onClick={() => stageApi.applyPending()} />
            <Chip icon={<RotateCcw aria-hidden />} label="Discard" short="" tip="Discard (Esc)" act onClick={() => stageApi.discardPending()} />
          </>
        ) : (
          <>
            <UndoChip />
            {adv && <Chip icon={<FlipHorizontal2 aria-hidden />} label="Invert" short="" tip="Swap kept and removed" onClick={() => stageApi.invertCut()} />}
            {adv && <Chip icon={<Magnet aria-hidden />} label="Snap" short="" tip="Snap edge to photo edges" disabled={!layer.mask} onClick={() => stageApi.snapEdges()} />}
            <Chip
              icon={<RotateCcw aria-hidden />}
              label="Reset"
              short={adv ? '' : undefined}
              tip="Show whole photo again"
              disabled={!layer.mask}
              onClick={() => editLayer({ mask: null, feather: 0 })}
            />
          </>
        )}
        {adv && mode !== 'brush' && <ReviewChip />}
        <span className="pmm-spacer" />
        <Done />
      </div>
    </Panel>
  );
}

// --- Blend -------------------------------------------------------------------------------------

const BLEND_TIPS: Record<string, string> = {
  normal: 'No mixing',
  multiply: 'Darkens. White disappears',
  screen: 'Lightens. Black disappears',
  overlay: 'Adds contrast',
  'soft-light': 'Gentle contrast',
  'hard-light': 'Strong contrast',
  darken: 'Keeps the darker',
  lighten: 'Keeps the lighter',
  difference: 'Inverts under light areas',
  color: 'Colors only',
  luminosity: 'Brightness only',
};

function BlendPanel({ layer }: { layer: Layer }) {
  return (
    <Panel title="Blend">
      <Pager className="pmm-chips" group label="How this layer mixes with what is under it">
        {BLEND_MODES.map((m) => (
          <Tip key={m.id} label={BLEND_TIPS[m.id] ?? m.name} side="top">
            <button type="button" role="radio" aria-checked={layer.blend === m.id} className="chip" data-active={layer.blend === m.id} onClick={() => editLayer({ blend: m.id })}>
              {m.name}
            </button>
          </Tip>
        ))}
      </Pager>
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
    </Panel>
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
        <Chip icon={<Brush aria-hidden />} label="Brush it on" tip="Apply only where you brush" active={on} onClick={() => set({ paintFx: !on })} />
        {on ? (
          <Segmented
            label="Brush adds or erases"
            value={op}
            onChange={(v) => set({ fxOp: v })}
            options={[
              { value: 'add', label: 'Add', tip: 'Brush it on' },
              { value: 'remove', label: 'Erase', tip: 'Brush it off' },
            ]}
          />
        ) : (
          layer.fxMask && <Chip icon={<RotateCcw aria-hidden />} label="Everywhere" tip="Apply to whole layer" onClick={() => editLayer({ fxMask: null })} />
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
      <Pager className="pmm-looks" label="Looks">
        <LookButton id={null} name="Original" base={base} layer={layer} active={!current} />
        {LOOKS.map((l) => (
          <LookButton key={l.id} id={l.id} name={l.name} base={base} layer={layer} active={current === l.id} />
        ))}
      </Pager>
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

const ADJUST_NAMES: Record<AdjustKey, string> = {
  exposure: 'Exposure',
  contrast: 'Contrast',
  highlights: 'Highlights',
  shadows: 'Shadows',
  clarity: 'Clarity',
  saturation: 'Saturation',
  warmth: 'Warmth',
};
const ADJUST_TIPS: Record<AdjustKey, string> = {
  exposure: 'Overall brightness',
  contrast: 'Light against dark',
  highlights: 'Bright areas only',
  shadows: 'Dark areas only',
  clarity: 'Detail and texture',
  saturation: 'Color strength',
  warmth: 'Orange or blue tint',
};

function LightPage({ layer }: { layer: Layer }) {
  const key = useMix((s) => s.adjustKey);
  return (
    <>
      <Pager className="pmm-chips" label="What to adjust">
        {ADJUST_KEYS.map((k) => (
          <Tip key={k} label={ADJUST_TIPS[k]} side="top">
            <button type="button" className="chip" data-active={k === key} aria-pressed={k === key} onClick={() => set({ adjustKey: k })}>
              {ADJUST_NAMES[k]}
              {layer.adjust[k] !== 0 && <span className="pmm-chip-dot" aria-label="changed" />}
            </button>
          </Tip>
        ))}
      </Pager>
      <Row>
        <Slider label={ADJUST_NAMES[key]} value={layer.adjust[key]} min={-100} max={100} onChange={(v) => editLayer({ adjust: { ...layer.adjust, [key]: v } }, { live: true })} onCommit={release} />
      </Row>
    </>
  );
}

function AdjustPanel({ layer, page }: { layer: Layer; page: 'adjust' | 'looks' }) {
  const plain = isPlain(layer.adjust);
  const looked = !!(layer.look && layer.look.amount > 0);
  const adv = useMix((s) => s.advanced);
  // Something visible underneath to match.
  const under = useMix((s) => {
    const layers = s.hist?.present.layers ?? [];
    const at = layers.findIndex((l) => l.id === layer.id);
    return layers.slice(0, Math.max(0, at)).some((l) => !l.hidden);
  });
  const auto = (): void => {
    const p = getProxy(layer.src);
    if (p) editLayer({ adjust: autoAdjust(p.data) });
  };
  return (
    <Panel title={page === 'looks' ? 'Looks' : 'Adjust'}>
      <Row>
        <Segmented
          label="Adjust or Looks"
          value={page}
          // Two pages of one tool: nothing else changes when going between them.
          onChange={(v) => set({ tool: v })}
          options={[
            { value: 'adjust', label: 'Light and color', tip: 'Sliders' },
            { value: 'looks', label: 'Looks', tip: 'One-click styles' },
          ]}
        />
      </Row>
      {page === 'adjust' ? <LightPage layer={layer} /> : <LooksPage layer={layer} />}
      {adv && (!plain || looked) && <PaintRow layer={layer} />}
      <div className="pmm-chips">
        <UndoChip />
        {page === 'adjust' && <Chip icon={<WandSparkles aria-hidden />} label="Auto fix" short="Auto" tip="Balance light and color" onClick={auto} />}
        {page === 'adjust' && under && <Chip icon={<Palette aria-hidden />} label="Match colors" short="Match" tip="Match layers underneath" onClick={() => matchColors(layer.id)} />}
        <Chip
          icon={<RotateCcw aria-hidden />}
          label="Reset"
          short=""
          tip={page === 'adjust' ? 'Set every slider to 0' : 'Remove the look'}
          disabled={page === 'adjust' ? plain : !looked}
          onClick={() => editLayer(page === 'adjust' ? { adjust: { ...NO_ADJUST } } : { look: null })}
        />
        <span className="pmm-spacer" />
        <Done />
      </div>
    </Panel>
  );
}

// --- Fill ---------------------------------------------------------------------------------------------

/** Desktop app, generative tools on: is the model doing the filling, and with what words? */
function useGenFill(): { offered: boolean; on: boolean; toggle: () => void } {
  const offered = useMix((s) => s.gen) && DESKTOP;
  const on = useMix((s) => s.genFill) && offered;
  return {
    offered,
    on,
    toggle: () => {
      set({ genFill: !mix().genFill });
      void syncTools();
    },
  };
}

/** The words for a generative fill or expand, and which model does it. */
function GenFillRow({ expand = false }: { expand?: boolean }) {
  const words = useMix((s) => s.genPrompt);
  return (
    <Row>
      <GenWords
        value={words}
        onChange={(v) => set({ genPrompt: v })}
        label={expand ? 'What the new edges show' : 'What goes there'}
        placeholder={expand ? 'What should the new edges show? Leave empty to carry the scene on' : 'What goes there? Leave empty to just remove'}
      />
      <GenQuality />
    </Row>
  );
}

function FillPanel() {
  const pending = useMix((s) => s.pending === 'fill');
  const op = useMix((s) => s.fillOp);
  const adv = useMix((s) => s.advanced);
  const gen = useGenFill();
  const mode = useMix((s) => s.fillMode);
  const ai = useMix((s) => s.ai);
  return (
    <Panel title="Fill">
      <BrushRow
        lead={
          <IconSeg
            label="How to mark"
            value={mode}
            onChange={(m) => {
              set({ fillMode: m });
              if (m === 'smart') prepareAi();
            }}
            options={[
              { value: 'brush', label: 'Brush', icon: <Brush aria-hidden />, tip: 'Brush: paint what to remove' },
              {
                value: 'smart',
                label: 'Smart',
                icon: <Wand aria-hidden />,
                tip: ai === 'failed' ? 'Could not start on this device' : 'Smart: click a thing, or brush over it, and all of it is marked',
              },
            ]}
          />
        }
      />
      {gen.on && <GenFillRow />}
      <div className="pmm-chips">
        {pending ? (
          <>
            <Chip icon={<Check aria-hidden />} label="Fill" tip="Fill (Enter)" primary onClick={() => stageApi.applyPending()} />
            <Chip icon={<RotateCcw aria-hidden />} label="Reset" short="" tip="Clear marks (Esc)" onClick={() => stageApi.discardPending()} />
            <Segmented
              label="Brush marks or unmarks"
              value={op}
              onChange={(v) => set({ fillOp: v })}
              options={[
                { value: 'add', label: 'Mark' },
                { value: 'remove', label: 'Unmark' },
              ]}
            />
          </>
        ) : (
          <UndoChip />
        )}
        {adv && !gen.on && <ReviewChip />}
        {gen.offered && <Chip icon={<Sparkles aria-hidden />} label="Generative" tip="Model fills marks with what you ask for. Mark, then press Fill" active={gen.on} onClick={gen.toggle} />}
        <span className="pmm-spacer" />
        <Done />
      </div>
    </Panel>
  );
}

// --- Crop ---------------------------------------------------------------------------------------------

const same = (a: number | null, b: number | null): boolean => (a === null || b === null ? a === b : Math.abs(a - b) < 1e-3);

/** The shapes a crop can be held to. "Original" is the shape of the thing being cropped. */
function ShapeChips({ original }: { original: number }) {
  const aspect = useMix((s) => s.cropAspect);
  const shapes: { name: string; value: number | null; tip: string }[] = [
    { name: 'Free', value: null, tip: 'Any shape' },
    { name: 'Original', value: original, tip: 'Starting shape' },
    { name: 'Square', value: 1, tip: '1:1' },
    { name: '4:3', value: 4 / 3, tip: 'Classic photo, wide' },
    { name: '3:4', value: 3 / 4, tip: 'Classic photo, tall' },
    { name: '16:9', value: 16 / 9, tip: 'Screen' },
    { name: '9:16', value: 9 / 16, tip: 'Phone' },
  ];
  // "Original" and a named shape can be the same number: light up the first that matches.
  const active = shapes.findIndex((s) => same(s.value, aspect));
  return (
    <Pager className="pmm-chips" group label="Shape">
      {shapes.map((s, i) => (
        <Tip key={s.name} label={s.tip} side="top">
          <button type="button" role="radio" aria-checked={i === active} className="chip" data-active={i === active} onClick={() => setCropAspect(s.value)}>
            {s.name}
          </button>
        </Tip>
      ))}
    </Pager>
  );
}

/** Crop: trims the picked layer. The box is on the stage; Apply makes the crop, and Reset brings back the layer as it was before any. */
function CropPanel({ layer }: { layer: Layer }) {
  const box = useMix((s) => s.layerCrop);
  const aspect = useMix((s) => s.cropAspect);
  const r = box ?? { x: 0, y: 0, w: layer.w, h: layer.h };
  const turned = sideways(layer);
  const cropped = wasCropped(layer);
  const w = Math.round((turned ? r.h : r.w) * layer.scale);
  const h = Math.round((turned ? r.w : r.h) * layer.scale);
  /** A typed size: the box keeps its middle (as far as the layer allows) and, if a shape is chosen, that shape. */
  const resize = (nw: number, nh: number, by: 'w' | 'h'): void => {
    const maxW = (turned ? layer.h : layer.w) * layer.scale;
    const maxH = (turned ? layer.w : layer.h) * layer.scale;
    if (aspect) {
      if (by === 'w') nh = nw / aspect;
      else nw = nh * aspect;
      const f = Math.min(1, maxW / nw, maxH / nh);
      nw *= f;
      nh *= f;
    } else {
      nw = Math.min(nw, maxW);
      nh = Math.min(nh, maxH);
    }
    const bw = (turned ? nh : nw) / layer.scale;
    const bh = (turned ? nw : nh) / layer.scale;
    const x = Math.max(0, Math.min(layer.w - bw, r.x + r.w / 2 - bw / 2));
    const y = Math.max(0, Math.min(layer.h - bh, r.y + r.h / 2 - bh / 2));
    set({ layerCrop: { x, y, w: bw, h: bh } });
  };
  const size = (
    <span className="pmm-size">
      <PixelField label="Crop width" value={w} onSet={(v) => resize(v, h, 'w')} />
      <span className="bar-hint" aria-hidden>
        ×
      </span>
      <PixelField label="Crop height" value={h} onSet={(v) => resize(w, v, 'h')} />
    </span>
  );
  return (
    <Panel title="Crop">
      {/* Bending lives here too, beside the shapes. Not offered with a box drawn: going there would drop the box. */}
      <div className="pmm-beside">
        <ShapeChips original={turned ? layer.h / layer.w : layer.w / layer.h} />
        {!box && <Chip icon={<Warp aria-hidden />} label="Warp" tip="Bend layer by its points (W)" onClick={() => setTool('warp')} />}
      </div>
      <div className="pmm-chips">
        <Chip
          icon={<RotateCcw aria-hidden />}
          label="Reset"
          short=""
          tip={cropped ? 'Whole layer, as before any crop' : 'Drop the box'}
          disabled={!box && !cropped}
          onClick={() => uncropLayer(layer.id)}
        />
        {size}
        <span className="pmm-spacer" />
        {/* Only Apply crops. Done leaves the layer as it is. */}
        {box ? <Chip label="Cancel" tip="Leave without cropping" act onClick={() => setTool(null)} /> : <Done />}
        {box && <Chip icon={<Check aria-hidden />} label="Apply" tip="Crop to the box (Enter)" primary onClick={() => void applyCropBox()} />}
      </div>
    </Panel>
  );
}

/** Warp: bends the picked layer by its grid on the stage. Reached from Crop. Apply redraws the layer; Reset brings it back flat. */
function WarpPanel({ layer }: { layer: Layer }) {
  const grid = useMix((s) => s.warpGrid);
  const warped = wasWarped(layer);
  const drawn = layer.kind === 'text' || layer.kind === 'shape';
  return (
    <Panel title="Warp">
      <div className="pmm-chips">
        <Chip
          icon={<RotateCcw aria-hidden />}
          label="Reset"
          short=""
          tip={warped ? 'Flat again, as before any warp' : 'Points back'}
          disabled={!grid && !warped}
          onClick={() => unwarpLayer(layer.id)}
        />
        {!grid && <Chip icon={<Crop aria-hidden />} label="Crop" tip="Back to trimming layer (R)" onClick={() => setTool('crop')} />}
        <span className="pmm-spacer" />
        {/* Only Apply warps. Done leaves the layer as it is. */}
        {grid ? <Chip label="Cancel" tip="Leave without warping" act onClick={() => setTool(null)} /> : <Done />}
        {grid && <Chip icon={<Check aria-hidden />} label="Apply" tip={drawn ? 'Warp; it becomes a picture (Enter)' : 'Warp layer (Enter)'} primary onClick={() => void applyWarpGrid()} />}
      </div>
    </Panel>
  );
}

/** A whole number of pixels that is typed: it counts when the box is left or Enter is pressed. */
export function PixelField({ label, value, onSet }: { label: string; value: number; onSet: (v: number) => void }) {
  const [typed, setTyped] = useState(String(value));
  useEffect(() => setTyped(String(value)), [value]);
  const commit = (): void => {
    const v = Math.round(Number(typed));
    if (Number.isFinite(v) && v >= 16 && v !== value) onSet(Math.min(MAX_CANVAS, v));
    else setTyped(String(value));
  };
  return (
    <input
      className="field pmm-px"
      type="text"
      inputMode="numeric"
      aria-label={label}
      value={typed}
      onChange={(e) => setTyped(e.target.value.replace(/[^0-9]/g, '').slice(0, 5))}
      onBlur={commit}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') e.currentTarget.blur();
      }}
    />
  );
}

/** Canvas size: the whole picture. Drag the box to trim it, or type a size (larger adds room round the edges). */
function CanvasPanel() {
  const doc = useDoc();
  const adv = useMix((s) => s.advanced);
  const layer = useSelected();
  const [grow, setGrow] = useState(15);
  const gen = useGenFill();
  if (!doc) return null;
  const c = cropRect(doc);
  const w = Math.round(c.w);
  const h = Math.round(c.h);
  return (
    <Panel title="Canvas size">
      <ShapeChips original={doc.w / doc.h} />
      <Row label="Size">
        <PixelField label="Width" value={w} onSet={(v) => setCanvasSize(v, h)} />
        <span className="bar-hint" aria-hidden>
          ×
        </span>
        <PixelField label="Height" value={h} onSet={(v) => setCanvasSize(w, v)} />
        <span className="bar-hint">px</span>
      </Row>
      {adv && layer?.kind === 'photo' && (
        <Row label="Expand">
          <Slider label="Expand by" value={grow} min={5} max={50} step={5} format={(v) => `${v}%`} onChange={setGrow} />
          <Chip icon={<Maximize aria-hidden />} label="Expand" tip="Make photo bigger, fill new edges" onClick={() => void expandPicture(grow / 100, layer.id)} />
          {gen.offered && <Chip icon={<Sparkles aria-hidden />} label="Generative" tip="Model draws new edges" active={gen.on} onClick={gen.toggle} />}
        </Row>
      )}
      {adv && layer?.kind === 'photo' && gen.on && <GenFillRow expand />}
      <Row label="Straighten">
        <Slider label="Straighten" value={Math.round((doc.angle ?? 0) * 10) / 10} min={-45} max={45} step={0.5} format={(v) => `${v}°`} onChange={(v) => straightenTo(v, true)} onCommit={release} />
      </Row>
      <div className="pmm-chips">
        <UndoChip />
        <Chip
          icon={<RotateCcw aria-hidden />}
          label="Reset"
          short=""
          tip="Show whole picture again"
          disabled={!doc.crop && !doc.angle}
          onClick={() => {
            set({ cropAspect: null });
            if (doc.angle) straightenTo(0);
            if (doc.crop) applyCrop(null);
          }}
        />
        <span className="pmm-spacer" />
        <Done />
      </div>
    </Panel>
  );
}

// --- Text and shapes: what shows while one is picked and no tool is in hand -------------------------

/** Colors as a grid of large dots that fills the row (two rows of five on a phone), with one for any color. */
/** The colors to pick from, and any other. With `none`, the first choice is no color at all (picked as ''). */
export function Swatches({ value, onPick, label, none }: { value: string; onPick: (color: string) => void; label: string; none?: boolean }) {
  return (
    <div className="pmm-swatch-grid" role="radiogroup" aria-label={label}>
      {none && (
        <Tip label="No color" side="top">
          <button type="button" role="radio" aria-checked={value === ''} aria-label="None" className="pmm-swatch pmm-swatch-none" data-active={value === ''} onClick={() => onPick('')} />
        </Tip>
      )}
      {SWATCHES.map((c) => (
        <button key={c} type="button" role="radio" aria-checked={value === c} aria-label={c} className="pmm-swatch" data-active={value === c} style={{ background: c }} onClick={() => onPick(c)} />
      ))}
      <Tip label="Any color" side="top">
        <label className="pmm-swatch pmm-swatch-any" data-active={!!value && !SWATCHES.includes(value)} style={!value || SWATCHES.includes(value) ? undefined : { background: value }}>
          <Palette aria-hidden />
          <input type="color" aria-label="Any color" value={/^#[0-9a-f]{6}$/i.test(value) ? value : '#ffffff'} onChange={(e) => onPick(e.target.value)} />
        </label>
      </Tip>
    </div>
  );
}

interface FoldItem {
  id: string;
  /** What a screen reader calls the button. */
  label: string;
  icon?: ReactNode;
  /** What the button shows: the setting's name and, where it helps, what it is set to ("Font: Poppins"). */
  face?: ReactNode;
  tip?: string;
  body: ReactNode;
  /** The same setting with more of it in view at once: a handle above pulls the panel up to show this instead. */
  tall?: ReactNode;
}

/**
 * A row of buttons, each standing for one setting, sharing the whole row. Press one and its
 * controls take the panel (as tall as they need); the arrow goes back to the buttons. A setting
 * with a long list has a handle on top: pull it up, or tap it, to see many at a time.
 */
function Folds({ items }: { items: FoldItem[] }) {
  const [open, setOpen] = useState<string | null>(null);
  const [tall, setTall] = useState(false);
  const grab = useRef<number | null>(null);
  const side = useSide();
  // In the column down the left nothing is folded: each setting under its name, the long lists at their longest.
  if (side) {
    return (
      <>
        {items.map((i) => (
          <section key={i.id} className="pmm-section" aria-label={i.label}>
            <h3 className="pmm-section-title">{i.label}</h3>
            {i.tall ?? i.body}
          </section>
        ))}
      </>
    );
  }
  const it = items.find((i) => i.id === open);
  if (it) {
    return (
      <div className="pmm-fold" data-fold={it.id} data-tall={(tall && !!it.tall) || undefined}>
        {it.tall && (
          <button
            type="button"
            className="pmm-grab"
            aria-label={tall ? 'Show fewer' : 'Show more at a time'}
            aria-expanded={tall}
            onPointerDown={(e) => {
              grab.current = e.clientY;
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerUp={(e) => {
              const dy = grab.current === null ? 0 : e.clientY - grab.current;
              grab.current = null;
              // Pulled up: more. Pulled down: fewer. Just pressed: the other one.
              setTall(Math.abs(dy) < 10 ? !tall : dy < 0);
            }}
            onPointerCancel={() => (grab.current = null)}
          />
        )}
        {/* Back is a button with its word, on its own line: nothing like the arrows at the ends of a long row. */}
        <div className="pmm-fold-head">
          <button
            type="button"
            className="chip pmm-act pmm-fold-back"
            onClick={() => {
              setOpen(null);
              setTall(false);
            }}
          >
            <ArrowLeft aria-hidden />
            Back
          </button>
          <span className="pmm-fold-name">{it.label}</span>
        </div>
        <div className="pmm-fold-body">{tall && it.tall ? it.tall : it.body}</div>
      </div>
    );
  }
  return (
    <div className="pmm-chips pmm-folds">
      {items.map((i) => (
        <Tip key={i.id} label={i.tip ?? i.label} side="top">
          <button type="button" className="chip pmm-fold-chip" aria-label={i.label} aria-haspopup="true" onClick={() => setOpen(i.id)}>
            {i.icon}
            {i.face ?? i.label}
          </button>
        </Tip>
      ))}
    </div>
  );
}

const ALIGNS = [
  ['left', 'Left', AlignLeft],
  ['center', 'Middle', AlignCenter],
  ['right', 'Right', AlignRight],
] as const;

const isDark = (hex: string): boolean => {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return false;
  const n = parseInt(m[1], 16);
  return ((n >> 16) & 255) * 0.299 + ((n >> 8) & 255) * 0.587 + (n & 255) * 0.114 < 110;
};

/**
 * A border round text or a shape: how thick, and what color. The thickness is in the picture's
 * own pixels as the layer is sized now (resize the layer and its border goes with it).
 */
function BorderRow({
  layer,
  border,
  fill,
  onChange,
  onCommit = release,
}: {
  layer: Layer;
  border: BorderSpec | undefined;
  fill: string;
  onChange: (border: BorderSpec | undefined, live: boolean) => void;
  onCommit?: () => void;
}) {
  const max = Math.max(4, Math.round(MAX_BORDER * layer.scale));
  const px = border ? Math.max(fill ? 0 : 1, Math.round(border.width * layer.scale)) : 0;
  const color = border?.color ?? (isDark(fill) ? '#ffffff' : '#111113');
  const width = (v: number): number => Math.min(MAX_BORDER, v / layer.scale);
  return (
    <div className="pmm-stack">
      <Row label="Width">
        {/* With no fill the border is all there is: it thins to 1 px, not to nothing. */}
        <Slider
          label="Border thickness"
          value={px}
          min={fill ? 0 : 1}
          max={max}
          format={(v) => `${v} px`}
          onChange={(v) => onChange(v > 0 ? { color, width: width(v) } : undefined, true)}
          onCommit={onCommit}
        />
      </Row>
      {/* Choosing a color where there is no border yet starts one. None takes it off (with no fill, the fill comes back instead). */}
      <Swatches label="Border color" value={border ? color : ''} none onPick={(c) => onChange(c ? { color: c, width: border?.width ?? width(Math.min(max, 6)) } : undefined, false)} />
    </div>
  );
}

function TextPanel({ layer, text }: { layer: Layer; text: TextSpec }) {
  const side = useSide();
  const [fonts, setFonts] = useState<FontChoice[]>([]);
  const [, bump] = useState(0);
  // The words as typed, so the box keeps up even while the picture of them is still being drawn.
  const [typed, setTyped] = useState(text.content);
  useEffect(() => setTyped(text.content), [layer.id, text.content]);
  useEffect(() => {
    let alive = true;
    void fontChoices().then((list) => {
      if (!alive) return;
      setFonts(list);
      // Each chip shows its own font once that font has arrived.
      for (const f of list) void f.ready.then(() => alive && bump((n) => n + 1)).catch(() => undefined);
    });
    return () => {
      alive = false;
    };
  }, []);
  const font = fonts.find((f) => f.id === text.font);
  const Lined = (ALIGNS.find(([a]) => a === text.align) ?? ALIGNS[1])[2];
  return (
    <Panel title="Text" head={<LayerHead layer={layer} title="Text" />}>
      <Row>
        <textarea
          className="field pmm-words"
          rows={1}
          value={typed}
          aria-label="Words"
          placeholder="Type here"
          spellCheck={false}
          onChange={(e) => {
            setTyped(e.target.value);
            void editText(layer.id, { content: e.target.value }, true);
          }}
          onBlur={releaseText}
          onKeyDown={(e) => e.stopPropagation()}
        />
      </Row>
      <Folds
        key={layer.id}
        items={[
          {
            id: 'font',
            label: 'Font',
            face: (
              <>
                Font:
                <span style={font ? { fontFamily: `"${font.family}", system-ui` } : undefined}>{font?.name ?? ''}</span>
              </>
            ),
            tall: (
              <div className="pmm-font-grid" role="radiogroup" aria-label="Font">
                {fonts.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    role="radio"
                    aria-checked={text.font === f.id}
                    className="chip pmm-font"
                    data-active={text.font === f.id}
                    style={{ fontFamily: `"${f.family}", system-ui` }}
                    onClick={() => void editText(layer.id, { font: f.id })}
                  >
                    {f.name}
                  </button>
                ))}
              </div>
            ),
            body: (
              <Pager className="pmm-chips" group label="Font">
                {fonts.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    role="radio"
                    aria-checked={text.font === f.id}
                    className="chip pmm-font"
                    data-active={text.font === f.id}
                    style={{ fontFamily: `"${f.family}", system-ui` }}
                    onClick={() => void editText(layer.id, { font: f.id })}
                  >
                    {f.name}
                  </button>
                ))}
              </Pager>
            ),
          },
          {
            id: 'color',
            label: 'Color',
            icon: <span className="pmm-dot" data-none={!text.color || undefined} style={text.color ? { background: text.color } : undefined} aria-hidden />,
            body: <Swatches label="Text color" value={text.color} none onPick={(color) => void editText(layer.id, { color })} />,
          },
          {
            id: 'border',
            label: 'Border',
            icon: <span className="pmm-dot pmm-dot-ring" data-off={!text.border || undefined} style={{ borderColor: text.border?.color ?? 'currentColor' }} aria-hidden />,
            body: <BorderRow layer={layer} border={text.border} fill={text.color} onChange={(border, live) => void editText(layer.id, { border }, live)} onCommit={releaseText} />,
          },
          {
            id: 'align',
            label: 'Line up',
            icon: <Lined aria-hidden />,
            face: '',
            body: (
              <div className="pmm-align" role="radiogroup" aria-label="Line up">
                {ALIGNS.map(([align, name, Icon]) => (
                  <Tip key={align} label={name} side="top">
                    <button
                      type="button"
                      role="radio"
                      aria-checked={text.align === align}
                      aria-label={name}
                      className="ib"
                      data-active={text.align === align || undefined}
                      onClick={() => void editText(layer.id, { align })}
                    >
                      <Icon />
                    </button>
                  </Tip>
                ))}
              </div>
            ),
          },
        ]}
      />
      {side && <LayerActions layer={layer} />}
    </Panel>
  );
}

function ShapePanel({ layer }: { layer: Layer }) {
  const side = useSide();
  const shape = layer.shape!;
  return (
    <Panel title="Shape" head={<LayerHead layer={layer} title="Shape" />}>
      <Folds
        key={layer.id}
        items={[
          {
            id: 'shape',
            label: 'Shape',
            icon: <ShapeIcon type={shape.type} />,
            face: `Shape: ${SHAPE_NAMES[shape.type]}`,
            body: (
              <Pager className="pmm-chips" group label="Shape">
                {SHAPES.map((t) => (
                  <Tip key={t} label={SHAPE_NAMES[t]} side="top">
                    <button
                      type="button"
                      role="radio"
                      aria-checked={shape.type === t}
                      aria-label={SHAPE_NAMES[t]}
                      className="chip pmm-shape"
                      data-active={shape.type === t}
                      onClick={() => editShape(layer.id, { type: t })}
                    >
                      <ShapeIcon type={t} />
                    </button>
                  </Tip>
                ))}
              </Pager>
            ),
          },
          {
            id: 'color',
            label: 'Color',
            icon: <span className="pmm-dot" data-none={!shape.color || undefined} style={shape.color ? { background: shape.color } : undefined} aria-hidden />,
            body: <Swatches label="Shape color" value={shape.color} none onPick={(color) => editShape(layer.id, { color })} />,
          },
          {
            id: 'border',
            label: 'Border',
            icon: <span className="pmm-dot pmm-dot-ring" data-off={!shape.border || undefined} style={{ borderColor: shape.border?.color ?? 'currentColor' }} aria-hidden />,
            body: <BorderRow layer={layer} border={shape.border} fill={shape.color} onChange={(border, live) => editShape(layer.id, { border }, live)} />,
          },
        ]}
      />
      {side && <LayerActions layer={layer} />}
    </Panel>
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
  run?: () => void;
  /** A heading: its items fold out under it. */
  children?: Entry[];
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
  caret,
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
  /** A small arrow over the button: for one whose press does something else, so its list is not a guess. Add and More are plainly lists. */
  caret?: boolean;
}) {
  const touch = useIsTouch();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** A finger held on the button opens its list, and the click that follows the lift does nothing more. */
  const hold = useRef<ReturnType<typeof setTimeout>>(undefined);
  const held = useRef(false);
  /** The heading whose items are folded out. */
  const [unfolded, setUnfolded] = useState<string | null>(null);
  useEffect(() => {
    if (!open) setUnfolded(null);
  }, [open]);
  // Keep the list on the screen: slide it sideways by however much it sticks out.
  useLayoutEffect(() => {
    const el = list.current;
    if (!open || !el) return;
    el.style.marginLeft = '';
    const r = el.getBoundingClientRect();
    const over = r.left < 8 ? 8 - r.left : r.right > window.innerWidth - 8 ? window.innerWidth - 8 - r.right : 0;
    if (over) el.style.marginLeft = `${over}px`;
  }, [open, entries.length, unfolded]);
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
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      clearTimeout(hold.current);
    },
    [],
  );
  return (
    <div
      ref={wrap}
      className="tool-group"
      onPointerEnter={(e) => {
        if (e.pointerType !== 'mouse' || disabled) return;
        clearTimeout(timer.current);
        // Only when the pointer settles on the button: sweeping across the dock opens nothing.
        timer.current = setTimeout(() => setOpen(true), 110);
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
        onPointerDown={(e) => {
          if (e.pointerType === 'mouse' || disabled) return;
          held.current = false;
          clearTimeout(hold.current);
          hold.current = setTimeout(() => {
            held.current = true;
            setOpen(true);
          }, 420);
        }}
        onPointerUp={() => clearTimeout(hold.current)}
        onPointerCancel={() => clearTimeout(hold.current)}
        onContextMenu={(e) => e.preventDefault()}
        onClick={() => {
          if (held.current) return void (held.current = false);
          // The button's own job first; when there is none to do (it is already done), the list.
          if (onMain?.()) return void (touch && setOpen(false));
          setOpen(touch ? !open : true);
        }}
      >
        {caret && (
          <svg className="tool-caret" data-open={open || undefined} viewBox="0 0 11 5" aria-hidden>
            <path d="M2.25 3.75 5.5 1.25l3.25 2.5" />
          </svg>
        )}
        {icon}
        <span>{label}</span>
      </button>
      {open && (
        <div ref={list} className="pop flyout" data-align={align} role="menu" aria-label={label}>
          {entries.map((e) => {
            const row = (it: Entry, inner = false): ReactElement => (
              <button
                key={it.id}
                type="button"
                role="menuitem"
                className={inner ? 'menu-item menu-inner' : 'menu-item'}
                data-active={it.active || undefined}
                data-tone={it.danger ? 'danger' : undefined}
                data-open={(it.children && unfolded === it.id) || undefined}
                aria-expanded={it.children ? unfolded === it.id : undefined}
                disabled={it.disabled}
                onClick={() => {
                  if (it.children) return setUnfolded(unfolded === it.id ? null : it.id);
                  setOpen(false);
                  it.run?.();
                }}
              >
                {it.icon}
                {it.label}
                {it.keys && !touch && <kbd>{it.keys}</kbd>}
                {it.children && <ChevronDown className="menu-fold" data-open={unfolded === it.id || undefined} aria-hidden />}
              </button>
            );
            return (
              <div key={e.id}>
                {e.divide && <div className="menu-sep" />}
                {row(e)}
                {e.children && unfolded === e.id && e.children.map((c) => row(c, true))}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** A dock button. Without `active` it does a thing (adds a photo) rather than being a mode that is on or off. */
function DockTool({ label, tip, keys, icon, active, disabled, onClick }: { label: string; tip: string; keys: string; icon: ReactNode; active?: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <Tip label={tip} keys={keys || undefined}>
      <button type="button" className="tool" aria-label={label} aria-pressed={active} data-active={active || undefined} disabled={disabled} onClick={onClick}>
        {icon}
        <span>{label}</span>
      </button>
    </Tip>
  );
}

export const MOVE_MODES: { id: MoveMode; label: string; icon: ReactNode; keys: string; tip: string }[] = [
  { id: 'move', label: 'Move', icon: <Move />, keys: 'V', tip: 'Move, resize, turn picked layer' },
  { id: 'pan', label: 'Pan', icon: <Hand />, keys: 'H', tip: 'Drag to look around' },
  { id: 'pick', label: 'Select', icon: <MousePointerClick />, keys: 'S', tip: 'Click to pick layer; nothing moves' },
];

const TOOLS: { id: Tool; label: string; tip: string; icon: ReactNode; keys: string }[] = [
  { id: 'fill', label: 'Fill', tip: 'Brush to remove', icon: <Eraser />, keys: 'F' },
  { id: 'cut', label: 'Cut', tip: 'Cut out: keep part of layer', icon: <Scissors />, keys: 'C' },
  { id: 'adjust', label: 'Adjust', tip: 'Light, color and looks', icon: <SlidersHorizontal />, keys: 'A' },
  { id: 'combine', label: 'Blend', tip: 'Mix layer with those under it', icon: <Blend />, keys: 'B' },
  { id: 'crop', label: 'Crop', tip: 'Trim or bend picked layer', icon: <Crop />, keys: 'R' },
];
// Looks is a page of Adjust and Warp a button in Crop: neither has a place in the dock, both keep their key.
export const TOOL_KEYS: Record<string, Tool> = { ...Object.fromEntries(TOOLS.map((t) => [t.keys.toLowerCase(), t.id])), l: 'looks', w: 'warp' };
/** The extra tool of the desktop app while generative tools are on (Settings › Generative). */
const GEN_TOOL: (typeof TOOLS)[number] = { id: 'gen', label: 'Generate', tip: 'Make picture or change layer with words', icon: <Sparkles />, keys: '' };

/** Pick how dragging on the picture behaves, and go back to it from any tool. */
export function setMoveMode(mode: MoveMode): void {
  if (mix().tool) setTool(null);
  set(mode === 'pan' ? { moveMode: mode, moveAnywhere: false } : { moveMode: mode, lastMove: mode, moveAnywhere: false });
}

/** What can be added to a mix. The same list serves the dock, the layer strip and the first screen. */
export function addEntries(): Entry[] {
  return [
    { id: 'photo', label: 'Photo', icon: <ImagePlus />, run: () => void choosePhotos() },
    { id: 'text', label: 'Text', icon: <Type />, run: () => void addText() },
    { id: 'shape', label: 'Shape', icon: <Square />, run: () => addShape() },
    { id: 'logo', label: 'Logo', icon: <Shapes />, run: () => set({ sheet: 'logos' }) },
    { id: 'background', label: 'Background', icon: <PaintBucket />, run: () => addBackground() },
    ...(DESKTOP && mix().gen && mix().screen === 'editor' ? [{ id: 'generate', label: 'Generate a picture', icon: <Sparkles />, run: () => setTool('gen') }] : []),
    { id: 'paste', label: 'Paste a photo', icon: <ClipboardPaste />, keys: 'Ctrl V', divide: true, run: () => void pastePhoto() },
  ];
}

/** The head of the column for a picked layer: a small picture of it, what it is, how big it shows, and a quick hide. */
function LayerHead({ layer, title }: { layer: Layer; title: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const tick = useMix((s) => s.tick);
  const key = pixelKey(layer);
  useEffect(() => {
    if (canvas.current) drawLayerThumb(canvas.current, layer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tick]);
  const size = isBackground(layer) ? 'The whole canvas' : `${Math.round(layer.w * layer.scale)} × ${Math.round(layer.h * layer.scale)} px`;
  const sub = layer.name && layer.name !== title ? `${layer.name} · ${size}` : size;
  const hide = layer.hidden ? 'Show' : 'Hide';
  return (
    <div className="pmm-insp-head">
      <canvas ref={canvas} className="pmm-insp-thumb" width={88} height={88} aria-hidden />
      <div className="pmm-insp-name">
        <h2>{title}</h2>
        <span title={sub}>{sub}</span>
      </div>
      <Tip label={hide} side="bottom">
        <button type="button" className="ib" aria-label={hide} aria-pressed={!!layer.hidden} onClick={() => editLayer({ hidden: !layer.hidden }, { id: layer.id })}>
          {layer.hidden ? <EyeOff /> : <Eye />}
        </button>
      </Tip>
    </div>
  );
}

/**
 * In the column down the left: what can be done to the picked layer (the same as its right-click
 * menu, with room to show it all). Flips and turns are one row of symbols; the rest have their words.
 */
function LayerActions({ layer }: { layer: Layer }) {
  const doc = useDoc();
  const anywhere = useMix((s) => s.moveAnywhere);
  if (!doc) return null;
  const at = doc.layers.findIndex((l) => l.id === layer.id);
  // A background covers the canvas as it is: nothing to move, flip or turn.
  const fixed = isBackground(layer);
  const turns = [
    { label: 'Flip sideways', icon: <FlipHorizontal2 />, run: () => flipLayer('x') },
    { label: 'Flip upside down', icon: <FlipVertical2 />, run: () => flipLayer('y') },
    { label: 'Turn right', icon: <RotateCw />, run: () => turnLayer() },
    { label: 'Fit to picture', icon: <Expand />, run: () => fitLayer() },
  ];
  return (
    <>
      {!fixed && (
        <section className="pmm-section" aria-label="Arrange">
          <h3 className="pmm-section-title">Arrange</h3>
          <div className="pmm-iconrow">
            {turns.map((t) => (
              <Tip key={t.label} label={t.label} side="top">
                <button type="button" className="ib" aria-label={t.label} onClick={t.run}>
                  {t.icon}
                </button>
              </Tip>
            ))}
          </div>
          <Chip icon={<Move aria-hidden />} label="Move from anywhere" tip="Drag anywhere to move layer" active={anywhere} onClick={() => moveFromAnywhere(layer.id)} />
        </section>
      )}
      <section className="pmm-section" aria-label="Order">
        <h3 className="pmm-section-title">Order</h3>
        <div className="pmm-pair">
          <button type="button" className="chip" disabled={at === doc.layers.length - 1} onClick={() => reorderLayer(1)}>
            <ArrowUp />
            Move up
          </button>
          <button type="button" className="chip" disabled={at <= 0} onClick={() => reorderLayer(-1)}>
            <ArrowDown />
            Move down
          </button>
        </div>
      </section>
      <section className="pmm-section" aria-label="Layer">
        <div className="pmm-list">
          <button type="button" onClick={() => copyLayer()}>
            <Copy />
            Duplicate
          </button>
          <button type="button" disabled={doc.layers.length < 2} onClick={() => startMerge()}>
            <Merge />
            Merge with…
          </button>
          <button type="button" data-tone="danger" onClick={() => deleteLayer()}>
            <Trash2 />
            Delete
          </button>
        </div>
      </section>
    </>
  );
}

/** A picked background: its color. In the column, the rest of what can be done to it. */
function BackgroundPanel({ layer }: { layer: Layer }) {
  const side = useSide();
  const color = layer.color ?? '#ffffff';
  const swatches = <Swatches value={color} label="Background color" onPick={(c) => setBackgroundColor(layer.id, c)} />;
  return (
    <Panel title="Background" testid="background-panel" head={<LayerHead layer={layer} title="Background" />}>
      {side ? (
        <section className="pmm-section" aria-label="Color">
          <h3 className="pmm-section-title">Color</h3>
          {swatches}
        </section>
      ) : (
        swatches
      )}
      {side && <LayerActions layer={layer} />}
    </Panel>
  );
}

/** A picked photo or logo, in the column: what can be done to it. */
function LayerPanel({ layer }: { layer: Layer }) {
  const title = layer.kind === 'logo' ? 'Logo' : 'Photo';
  return (
    <Panel title={title} head={<LayerHead layer={layer} title={title} />}>
      <LayerActions layer={layer} />
    </Panel>
  );
}

/** The column with nothing picked: the canvas, and a way to change its size. */
function CanvasCard() {
  const doc = useDoc();
  if (!doc) return null;
  const empty = doc.layers.length === 0;
  return (
    <Panel
      title="Canvas"
      head={
        <div className="pmm-insp-head">
          <span className="pmm-insp-thumb pmm-insp-icon" aria-hidden>
            <Scaling />
          </span>
          <div className="pmm-insp-name">
            <h2>Canvas</h2>
            <span>
              {doc.w} × {doc.h} px
            </span>
          </div>
        </div>
      }
    >
      <section className="pmm-section" aria-label="Size">
        <button type="button" className="chip" disabled={empty} onClick={() => setTool('canvas')}>
          <Scaling />
          Change size
        </button>
        <p className="pmm-insp-note">Click a layer to edit it.</p>
      </section>
    </Panel>
  );
}

/** Just above the dock, on a roomy screen: which mode is in hand, and the least that says what to do. */
function ModeLine() {
  const touch = useIsTouch();
  const line = useMix((s) => {
    const m = modeLine(s, touch);
    return `${m.name}\t${m.text}`;
  });
  const anywhere = useMix((s) => s.moveAnywhere);
  const [name, text] = line.split('\t');
  return (
    <div className="pmm-modeline" aria-live="polite" data-testid="mode">
      <b>{name}</b>
      {text && <span>{text}</span>}
      {anywhere && (
        <button type="button" className="chip pmm-act" onClick={() => set({ moveAnywhere: false })}>
          Stop
        </button>
      )}
    </div>
  );
}

export function Bottom() {
  const tool = useMix((s) => s.tool);
  const moveMode = useMix((s) => s.moveMode);
  const adv = useMix((s) => s.advanced);
  const gen = useMix((s) => s.gen) && DESKTOP;
  const dockAlways = useMix((s) => s.dockAlways);
  const stepOnly = useMix((s) => stepDiffers(s));
  const phone = useIsPhone();
  const roomy = useRoomy();
  // A roomy window can hide its column: then the panels sit above the dock, as in a narrower one.
  const column = useColumn();
  const wide = useWideDock();
  const layer = useSelected();
  const doc = useDoc();
  if (!doc) return <div className="chrome-bottom pmm-bottom" />;
  // On a phone the tool in hand takes the bar's place (its Done brings the bar back), and how
  // dragging behaves is chosen beside the layers, where it can be reached either way.
  const bare = phone && !dockAlways && tool !== null && tool !== 'gen';
  const empty = doc.layers.length === 0;
  const modes = MOVE_MODES;
  const shown = modes.find((m) => m.id === moveMode) ?? modes[0];
  const moving = tool === null;
  const at = layer ? doc.layers.findIndex((l) => l.id === layer.id) : -1;
  // A background is one color over the whole canvas: it is not moved, cut, filled or cropped.
  const fixed = !!layer && isBackground(layer);
  // What the tool in hand needs: always a compact panel above the dock.
  const toolPanel: ReactNode =
    tool === 'canvas' && !empty ? (
      <CanvasPanel />
    ) : gen && tool === 'gen' ? (
      <GenPanel layer={layer ?? null} />
    ) : !layer ? null : tool === 'crop' ? (
      <CropPanel layer={layer} />
    ) : tool === 'warp' ? (
      <WarpPanel layer={layer} />
    ) : tool === 'cut' ? (
      <CutPanel layer={layer} />
    ) : tool === 'combine' ? (
      <BlendPanel layer={layer} />
    ) : tool === 'looks' || tool === 'adjust' ? (
      <AdjustPanel layer={layer} page={tool} />
    ) : tool === 'fill' ? (
      <FillPanel />
    ) : null;
  // The picked layer's own settings (text, shape, background color). The column also has one for a picked photo or logo.
  const layerPanel: ReactNode = !layer ? null : layer.kind === 'text' && layer.text ? (
    <TextPanel layer={layer} text={layer.text} />
  ) : layer.kind === 'shape' && layer.shape ? (
    <ShapePanel layer={layer} />
  ) : isBackground(layer) ? (
    <BackgroundPanel layer={layer} />
  ) : column ? (
    <LayerPanel layer={layer} />
  ) : null;
  // Short at the top level: what is about the picked layer, the view and files each fold out.
  const more: Entry[] = [
    {
      id: 'layer',
      label: 'Layer',
      icon: <Layers />,
      disabled: !layer,
      children: [
        { id: 'dup', label: 'Duplicate', icon: <Copy />, keys: 'Ctrl D', run: () => copyLayer() },
        { id: 'up', label: 'Move up', icon: <ArrowUp />, disabled: at === doc.layers.length - 1, run: () => reorderLayer(1) },
        { id: 'down', label: 'Move down', icon: <ArrowDown />, disabled: at <= 0, run: () => reorderLayer(-1) },
        { id: 'merge', label: 'Merge with…', icon: <Merge />, disabled: doc.layers.length < 2, run: () => startMerge() },
        { id: 'fitl', label: 'Fit to picture', icon: <Expand />, disabled: fixed, run: () => fitLayer() },
        { id: 'del', label: 'Delete', icon: <Trash2 />, keys: 'Del', danger: true, run: () => deleteLayer() },
      ],
    },
    {
      id: 'flip',
      label: 'Flip and turn',
      icon: <FlipHorizontal2 />,
      disabled: !layer || fixed,
      children: [
        { id: 'flipx', label: 'Flip sideways', icon: <FlipHorizontal2 />, run: () => flipLayer('x') },
        { id: 'flipy', label: 'Flip upside down', icon: <FlipVertical2 />, run: () => flipLayer('y') },
        { id: 'turn', label: 'Turn right', icon: <RotateCw />, run: () => turnLayer() },
      ],
    },
    {
      id: 'view',
      label: 'View',
      icon: <ZoomIn />,
      children: [
        { id: 'fit', label: 'Fit to screen', icon: <Maximize />, keys: '0', run: () => stageApi.fit() },
        { id: 'actual', label: 'Actual size', icon: <OneToOne />, keys: '1', run: () => stageApi.actualSize() },
      ],
    },
    // The plain Undo: one step at a time, whatever the tool. Only listed while it differs from the Undo button.
    ...(stepOnly ? [{ id: 'undo1', label: 'Undo one step', icon: <Undo2 />, divide: true, run: () => undoOne() }] : []),
    { id: 'canvas', label: 'Canvas size', icon: <Scaling />, divide: !stepOnly, active: tool === 'canvas', disabled: empty, run: () => setTool('canvas') },
    { id: 'save', label: 'Save picture', icon: <Share />, disabled: empty, run: () => set({ sheet: 'export' }) },
    ...(adv
      ? [
          {
            id: 'file',
            label: 'Project file',
            icon: <File />,
            children: [
              { id: 'savefile', label: 'Save project file', icon: <FileDown />, disabled: empty, run: () => void saveProjectFile() },
              { id: 'openfile', label: 'Open project file', icon: <FileUp />, run: () => chooseProjectFile() },
            ],
          },
        ]
      : []),
    { id: 'mixes', label: 'My mixes', icon: <LayoutGrid />, divide: true, run: () => void showLibrary() },
    { id: 'settings', label: 'Settings', icon: <Settings />, run: () => set({ sheet: 'settings' }) },
  ];
  const tools = (gen ? [...TOOLS, GEN_TOOL] : TOOLS).map((t) => (
    <DockTool
      key={t.id}
      label={t.label}
      tip={t.tip}
      keys={t.keys}
      icon={t.icon}
      active={tool === t.id || (t.id === 'adjust' && tool === 'looks') || (t.id === 'crop' && tool === 'warp')}
      disabled={t.id === 'gen' ? false : !layer || (fixed && !backgroundTool(t.id))}
      onClick={() => setTool((t.id === 'adjust' && tool === 'looks') || (t.id === 'crop' && tool === 'warp') ? tool : t.id)}
    />
  ));
  const add = <DockGroup label="Add" tip="Add photo, text, shape, logo or background" icon={<Plus />} entries={addEntries()} />;
  const dock = (
    <div className="pmm-dock glass" role="toolbar" aria-label="Tools" data-wide={wide || undefined}>
      {wide ? (
        // Room enough: each way of moving has its own button. What can be added stays under Add.
        <>
          {modes.map((m) => (
            <DockTool key={m.id} label={m.label} tip={m.tip} keys={m.keys} icon={m.icon} active={moving && moveMode === m.id} onClick={() => setMoveMode(m.id)} />
          ))}
          <span className="pmm-dock-sep" aria-hidden />
          {add}
          <span className="pmm-dock-sep" aria-hidden />
          {tools}
          <span className="pmm-dock-sep" aria-hidden />
        </>
      ) : (
        <>
          {!phone && (
            <DockGroup
              label={shown.label}
              tip={shown.tip}
              keys={shown.keys}
              icon={shown.icon}
              active={moving}
              caret
              // From another tool, the button goes back to moving. Already there, it flips between
              // looking around (Pan) and the way of moving used last; the list is a hover or a hold away.
              onMain={() => {
                if (!moving) setTool(null);
                else setMoveMode(moveMode === 'pan' ? mix().lastMove : 'pan');
                return true;
              }}
              entries={modes.map((m) => ({ id: m.id, label: m.label, icon: m.icon, keys: m.keys, active: moving && moveMode === m.id, run: () => setMoveMode(m.id) }))}
            />
          )}
          {add}
          {tools}
        </>
      )}
      {/* A phone's More sits at the right edge, so its list lines up with that; elsewhere lists sit centred over their button. */}
      <DockGroup label="More" tip="Layer, view, canvas size, save, settings" icon={<Ellipsis />} align={phone ? 'end' : undefined} entries={more} />
    </div>
  );
  // A roomy window names the mode in hand above the dock, whether its column is shown or not.
  const named = roomy ? <ModeLine /> : null;
  if (column) {
    // The column has the picked layer (or, with none, the canvas); the tool in hand stays above the dock.
    return (
      <>
        <SideContext.Provider value>
          <div className="pmm-sidebar">{layerPanel ?? <CanvasCard />}</div>
        </SideContext.Provider>
        <div className="chrome-bottom pmm-bottom" data-roomy>
          {named}
          {toolPanel}
          {dock}
        </div>
      </>
    );
  }
  return (
    <div className="chrome-bottom pmm-bottom">
      {named}
      {toolPanel ?? (tool === null ? layerPanel : null)}
      {!bare && dock}
    </div>
  );
}
