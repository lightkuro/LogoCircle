import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Popover } from '@base-ui/react/popover';
import {
  ArrowDown,
  ArrowUp,
  Bandage,
  Blend,
  Copy,
  Crop,
  Eye,
  EyeOff,
  FlipHorizontal2,
  FlipVertical2,
  ImagePlus,
  Maximize,
  Move,
  Plus,
  Redo2,
  RotateCcw,
  Scissors,
  Share,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Undo2,
} from 'lucide-react';
import { IconButton, Segmented, Slider, Tip, useIsPhone } from '@/ui/primitives';
import { LogoMark } from '@/ui/icons';
import { applyTone, LOOKS, toneOf } from './adjust';
import { canvasOf, ctx2d, maskOf } from './bitmaps';
import { invertMask, filled } from './mask';
import { ADJUST_KEYS, BLENDS, duplicateLayer, moveLayer, NO_ADJUST, removeLayer, updateLayer, type Layer } from './model';
import { baseOf, layerThumb } from './render';
import { prepareSmart, setMask } from './ops';
import { applyCrop } from './Stage';
import { commit, mix, preview, redo, settle, undo, useMix, type Tool } from './store';
import { pickPhotos } from './files';

const fmtSigned = (v: number): string => (v > 0 ? `+${Math.round(v)}` : String(Math.round(v)));

// --- top bar -----------------------------------------------------------------

export function TopBar({ switcher }: { switcher: ReactNode }) {
  const phone = useIsPhone();
  const has = useMix((s) => !!s.project?.layers.length);
  const canUndo = useMix((s) => s.past.length > 0);
  const canRedo = useMix((s) => s.future.length > 0);
  const tool = useMix((s) => s.tool);
  const name = useMix((s) => s.project?.name ?? '');
  return (
    <div className="chrome-top pma-top">
      <div className="glass bar">
        <IconButton label="Menu" onClick={() => useMix.setState({ sheet: 'menu' })}>
          <LogoMark style={{ width: 24, height: 24 }} />
        </IconButton>
        {!phone && (
          <span className="pma-title">
            {has ? name || 'Photo Mix' : 'Photo Mix'}
            <span className="pma-badge">Experimental</span>
          </span>
        )}
      </div>
      <div className="glass bar">{switcher}</div>
      {has && (
        <div className="glass bar">
          <IconButton label="Undo" keys="⌘Z" disabled={!canUndo} onClick={undo}>
            <Undo2 />
          </IconButton>
          <IconButton label="Redo" keys="⇧⌘Z" disabled={!canRedo} onClick={redo}>
            <Redo2 />
          </IconButton>
          <span className="sep" />
          <IconButton label="Crop" active={tool === 'crop'} onClick={() => (tool === 'crop' ? useMix.setState({ tool: 'move', crop: null }) : startCrop())}>
            <Crop />
          </IconButton>
          <IconButton label="Export" onClick={() => useMix.setState({ sheet: 'export' })}>
            <Share />
          </IconButton>
        </div>
      )}
      {!has && <span className="pma-spacer" />}
    </div>
  );
}

function startCrop(): void {
  const p = mix().project;
  if (!p) return;
  useMix.setState({ tool: 'crop', crop: { rect: { x: 0, y: 0, w: p.width, h: p.height }, aspect: null } });
}

// --- layers ------------------------------------------------------------------

function useThumb(l: Layer, side: number): string {
  const tick = useMix((s) => s.tick);
  return useMemo(() => {
    const c = layerThumb(l, side);
    return c ? c.toDataURL() : '';
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [l.src, l.patches, l.mask, l.feather, l.look, l.lookAmount, l.adjust, l.adjustMask, l.flipX, l.flipY, side, tick]);
}

function LayerItem({ l, index }: { l: Layer; index: number }) {
  const selected = useMix((s) => s.selected === l.id);
  const count = useMix((s) => s.project?.layers.length ?? 0);
  const [open, setOpen] = useState(false);
  const thumb = useThumb(l, 96);
  const act = (f: () => void) => () => {
    f();
    setOpen(false);
  };
  const change = (c: Partial<Layer>): void => {
    const p = mix().project;
    if (p) commit(updateLayer(p, l.id, c));
  };
  return (
    <Popover.Root
      open={open}
      onOpenChange={(o) => {
        // the first tap selects the layer; the menu opens on the next
        if (o && mix().selected !== l.id) {
          useMix.setState({ selected: l.id });
          return;
        }
        setOpen(o);
      }}
    >
      <Popover.Trigger className="pma-layer" data-selected={selected || undefined} data-hidden={l.hidden || undefined} aria-label={`${l.name}${selected ? ', selected' : ''}`}>
        {thumb && <img src={thumb} alt="" draggable={false} style={{ transform: `scale(${l.flipX ? -1 : 1}, ${l.flipY ? -1 : 1})` }} />}
        {l.hidden && <EyeOff className="pma-layer-hidden" />}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="left" align="start" sideOffset={12} collisionPadding={8} style={{ zIndex: 30 }}>
          <Popover.Popup className="pop bar-menu pma-layer-menu">
            <div className="pma-menu-title">{l.name}</div>
            <button type="button" className="menu-item" onClick={act(() => change({ flipX: !l.flipX }))}>
              <FlipHorizontal2 /> Flip sideways
            </button>
            <button type="button" className="menu-item" onClick={act(() => change({ flipY: !l.flipY }))}>
              <FlipVertical2 /> Flip upside down
            </button>
            <button
              type="button"
              className="menu-item"
              onClick={act(() => {
                const p = mix().project!;
                const d = duplicateLayer(p, l.id);
                commit(d.project);
                useMix.setState({ selected: d.id });
              })}
            >
              <Copy /> Duplicate
            </button>
            <button type="button" className="menu-item" disabled={index === count - 1} onClick={act(() => commit(moveLayer(mix().project!, l.id, 1)))}>
              <ArrowUp /> Bring forward
            </button>
            <button type="button" className="menu-item" disabled={index === 0} onClick={act(() => commit(moveLayer(mix().project!, l.id, -1)))}>
              <ArrowDown /> Send backward
            </button>
            <button type="button" className="menu-item" onClick={act(() => change({ hidden: !l.hidden }))}>
              {l.hidden ? <Eye /> : <EyeOff />} {l.hidden ? 'Show' : 'Hide'}
            </button>
            <button type="button" className="menu-item" data-tone="danger" onClick={act(() => deleteLayer(l.id))}>
              <Trash2 /> Delete
            </button>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function deleteLayer(id: string): void {
  const p = mix().project;
  if (!p) return;
  const i = p.layers.findIndex((l) => l.id === id);
  const next = removeLayer(p, id);
  commit(next);
  useMix.setState({ selected: next.layers[Math.min(i, next.layers.length - 1)]?.id ?? null });
}

export function LayerColumn() {
  const layers = useMix((s) => s.project?.layers ?? []);
  return (
    <div className="pma-layers glass">
      <Popover.Root>
        <Tip label="Add a photo or logo" side="left">
          <Popover.Trigger className="ib pma-add" aria-label="Add a layer">
            <Plus />
          </Popover.Trigger>
        </Tip>
        <Popover.Portal>
          <Popover.Positioner side="left" align="start" sideOffset={12} collisionPadding={8} style={{ zIndex: 30 }}>
            <Popover.Popup className="pop bar-menu" style={{ width: 210 }}>
              <Popover.Close className="menu-item" onClick={pickPhotos}>
                <ImagePlus /> Photo
              </Popover.Close>
              <Popover.Close className="menu-item" onClick={() => useMix.setState({ sheet: 'logos' })}>
                <LogoMark /> Logo from My logos
              </Popover.Close>
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
      <div className="pma-layer-list">
        {layers
          .map((l, i) => ({ l, i }))
          .reverse()
          .map(({ l, i }) => (
            <LayerItem key={l.id} l={l} index={i} />
          ))}
      </div>
    </div>
  );
}

// --- dock and tool options -----------------------------------------------------

const TOOLS: { tool: Tool; label: string; icon: ReactNode; tip: string }[] = [
  { tool: 'move', label: 'Move', icon: <Move />, tip: 'Move, resize and turn a layer' },
  { tool: 'cut', label: 'Cut out', icon: <Scissors />, tip: 'Keep just part of a layer' },
  { tool: 'looks', label: 'Looks', icon: <Sparkles />, tip: 'One-tap styles' },
  { tool: 'adjust', label: 'Adjust', icon: <SlidersHorizontal />, tip: 'Light and color' },
  { tool: 'fill', label: 'Fill', icon: <Bandage />, tip: 'Paint over something to remove it' },
  { tool: 'blend', label: 'Blend', icon: <Blend />, tip: 'How a layer mixes with the ones below' },
];

export function BottomBar() {
  const tool = useMix((s) => s.tool);
  const l = useMix((s) => s.project?.layers.find((x) => x.id === s.selected));
  return (
    <div className="chrome-bottom pma-bottom">
      {l && tool !== 'crop' && (
        <div className="glass pma-panel rise" key={tool}>
          {tool === 'move' && <MovePanel l={l} />}
          {tool === 'cut' && <CutPanel l={l} />}
          {tool === 'looks' && <LooksPanel l={l} />}
          {tool === 'adjust' && <AdjustPanel l={l} />}
          {tool === 'fill' && <FillPanel />}
          {tool === 'blend' && <BlendPanel l={l} />}
        </div>
      )}
      {tool === 'crop' ? (
        <div className="glass pma-panel rise">
          <CropPanel />
        </div>
      ) : (
        <div className="glass dock pma-dock" role="toolbar" aria-label="Tools">
          {TOOLS.map((t) => (
            <Tip key={t.tool} label={t.tip}>
              <button
                type="button"
                className="tool"
                aria-pressed={tool === t.tool}
                data-active={tool === t.tool || undefined}
                disabled={!l}
                onClick={() => {
                  useMix.setState({ tool: t.tool });
                  if (t.tool === 'cut' && mix().cutMode === 'smart') void prepareSmart();
                }}
              >
                {t.icon}
                <span>{t.label}</span>
              </button>
            </Tip>
          ))}
        </div>
      )}
    </div>
  );
}

/** Change the selected layer while a slider moves; one undo step when it lets go. */
function live(l: Layer, change: Partial<Layer>, draft = false): void {
  const p = mix().project;
  if (p) preview(updateLayer(p, l.id, change), draft);
}

function Chip({ icon, label, onClick, active, disabled, tone }: { icon?: ReactNode; label: string; onClick: () => void; active?: boolean; disabled?: boolean; tone?: 'danger' }) {
  return (
    <button type="button" className="chip" data-active={active || undefined} aria-pressed={active} disabled={disabled} data-tone={tone} onClick={onClick}>
      {icon}
      {label}
    </button>
  );
}

function Row({ children, scroll }: { children: ReactNode; scroll?: boolean }) {
  return <div className={`pma-row${scroll ? ' scroll-x' : ''}`}>{children}</div>;
}

function Labeled({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="pma-labeled">
      <span className="pma-label">{label}</span>
      {children}
    </div>
  );
}

function MovePanel({ l }: { l: Layer }) {
  const p = useMix((s) => s.project)!;
  const change = (c: Partial<Layer>): void => commit(updateLayer(p, l.id, c));
  return (
    <Row scroll>
      <Chip icon={<FlipHorizontal2 />} label="Flip" onClick={() => change({ flipX: !l.flipX })} />
      <Chip icon={<FlipVertical2 />} label="Flip up" onClick={() => change({ flipY: !l.flipY })} />
      <Chip icon={<Maximize />} label="Fill canvas" onClick={() => change({ x: p.width / 2, y: p.height / 2, rotation: 0, scale: Math.max(p.width / l.w, p.height / l.h) })} />
      <Chip
        icon={<Copy />}
        label="Duplicate"
        onClick={() => {
          const d = duplicateLayer(p, l.id);
          commit(d.project);
          useMix.setState({ selected: d.id });
        }}
      />
      <Chip icon={<Trash2 />} label="Delete" tone="danger" onClick={() => deleteLayer(l.id)} />
    </Row>
  );
}

function CutPanel({ l }: { l: Layer }) {
  const mode = useMix((s) => s.cutMode);
  const keep = useMix((s) => s.cutKeep);
  const brush = useMix((s) => s.brush);
  const phone = useIsPhone();
  return (
    <>
      <Row>
        <Segmented
          label="How to cut out"
          value={mode}
          onChange={(v) => {
            useMix.setState({ cutMode: v });
            if (v === 'smart') void prepareSmart();
          }}
          options={[
            { value: 'smart', label: 'Smart', tip: 'Tap or scribble on something: it finds the edges (on this device)' },
            { value: 'brush', label: 'Brush', tip: 'Paint by hand' },
          ]}
        />
        <Segmented
          label="Keep or remove"
          value={keep ? 'keep' : 'remove'}
          onChange={(v) => useMix.setState({ cutKeep: v === 'keep' })}
          options={[
            { value: 'keep', label: 'Keep' },
            { value: 'remove', label: 'Remove' },
          ]}
        />
        {!phone && <CutActions l={l} />}
      </Row>
      <p className="pma-hint">{mode === 'smart' ? (keep ? 'Tap or scribble on what to keep' : 'Tap or scribble on what to remove') : keep ? 'Paint what to keep' : 'Paint what to remove'}</p>
      {mode === 'brush' && (
        <Labeled label="Size">
          <Slider label="Brush size" value={brush} min={4} max={120} onChange={(v) => useMix.setState({ brush: v })} />
        </Labeled>
      )}
      {!phone && l.mask && (
        <Labeled label="Soft edge">
          <Slider label="Soft edge" value={l.feather} min={0} max={40} onChange={(v) => live(l, { feather: v })} onCommit={settle} />
        </Labeled>
      )}
      {phone && l.mask && (
        // one row on phones: the actions, then the edge
        <Row>
          <CutActions l={l} />
          <span className="pma-label pma-label-short">Edge</span>
          <div className="pma-size">
            <Slider label="Soft edge" value={l.feather} min={0} max={40} onChange={(v) => live(l, { feather: v })} onCommit={settle} hideValue />
          </div>
        </Row>
      )}
    </>
  );
}

function CutActions({ l }: { l: Layer }) {
  const p = useMix((s) => s.project)!;
  const phone = useIsPhone();
  return (
    <>
      <Chip
        label="Invert"
        disabled={!l.mask}
        onClick={() => {
          const m = l.mask ? maskOf(l.mask) : undefined;
          if (m) setMask(p, l, 'mask', invertMask(m));
        }}
      />
      <Chip icon={<RotateCcw />} label={phone ? 'Reset' : 'Start over'} disabled={!l.mask} onClick={() => commit(updateLayer(p, l.id, { mask: null, feather: 0 }))} />
    </>
  );
}

/** A look's preview on this layer, small. */
function useLookThumbs(l: Layer): Record<string, string> {
  return useMemo(() => {
    const src = baseOf(l);
    if (!src) return {};
    const k = 72 / Math.max(l.w, l.h);
    const c = canvasOf(l.w * k, l.h * k);
    const g = ctx2d(c);
    g.drawImage(src, 0, 0, c.width, c.height);
    const base = g.getImageData(0, 0, c.width, c.height);
    const out: Record<string, string> = {};
    for (const look of LOOKS) {
      const img = new ImageData(new Uint8ClampedArray(base.data), c.width, c.height);
      applyTone(img.data, img.data, c.width, c.height, toneOf(look.id, 100, NO_ADJUST));
      g.putImageData(img, 0, 0);
      out[look.id] = c.toDataURL('image/jpeg', 0.8);
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [l.src, l.patches]);
}

function LooksPanel({ l }: { l: Layer }) {
  const thumbs = useLookThumbs(l);
  const p = useMix((s) => s.project)!;
  return (
    <>
      <div className="pma-looks scroll-x">
        {LOOKS.map((look) => (
          <button
            key={look.id}
            type="button"
            className="pma-look"
            data-active={l.look === look.id || undefined}
            aria-pressed={l.look === look.id}
            onClick={() => commit(updateLayer(p, l.id, { look: look.id, lookAmount: l.look === look.id ? l.lookAmount : 100 }))}
          >
            {thumbs[look.id] && <img src={thumbs[look.id]} alt="" draggable={false} />}
            <span>{look.label}</span>
          </button>
        ))}
      </div>
      {l.look !== 'none' && (
        <Labeled label="Strength">
          <Slider label="Look strength" value={l.lookAmount} min={0} max={100} onChange={(v) => live(l, { lookAmount: v }, true)} onCommit={settle} />
        </Labeled>
      )}
      <WherePanel l={l} />
    </>
  );
}

function AdjustPanel({ l }: { l: Layer }) {
  const key = useMix((s) => s.adjustKey);
  const p = useMix((s) => s.project)!;
  const label = ADJUST_KEYS.find((a) => a.key === key)!.label;
  const changed = ADJUST_KEYS.some(({ key: k }) => l.adjust[k] !== 0);
  return (
    <>
      <Row scroll>
        {ADJUST_KEYS.map(({ key: k, label: name }) => (
          <button key={k} type="button" className="chip" data-active={key === k || undefined} aria-pressed={key === k} onClick={() => useMix.setState({ adjustKey: k })}>
            {name}
            {l.adjust[k] !== 0 && <span className="pma-dot" aria-label="changed" />}
          </button>
        ))}
        <Chip icon={<RotateCcw />} label="Reset" disabled={!changed} onClick={() => commit(updateLayer(p, l.id, { adjust: { ...NO_ADJUST } }))} />
      </Row>
      <Labeled label={label}>
        <Slider label={label} value={l.adjust[key]} min={-100} max={100} format={fmtSigned} onChange={(v) => live(l, { adjust: { ...l.adjust, [key]: v } }, true)} onCommit={settle} />
      </Labeled>
      <WherePanel l={l} />
    </>
  );
}

/** Looks and adjustments apply to the whole layer, or only where painted. */
function WherePanel({ l }: { l: Layer }) {
  const paint = useMix((s) => s.paint);
  const tool = useMix((s) => s.tool);
  const add = useMix((s) => s.paintAdd);
  const brush = useMix((s) => s.brush);
  const p = useMix((s) => s.project)!;
  const where = l.adjustMask ? 'paint' : 'all';
  useEffect(() => {
    // painting happens in Adjust; Looks shows the choice and switches over to paint
    if (tool === 'looks' && paint) useMix.setState({ paint: false });
  }, [tool, paint]);
  return (
    <Row>
      <Segmented
        label="Where it applies"
        value={where}
        onChange={(v) => {
          if (v === 'all') {
            commit(updateLayer(p, l.id, { adjustMask: null }));
            useMix.setState({ paint: false });
          } else {
            if (!l.adjustMask) setMask(p, l, 'adjustMask', filled(l.w, l.h, 0));
            useMix.setState({ paint: true, paintAdd: true, tool: 'adjust' });
          }
        }}
        options={[
          { value: 'all', label: 'Everywhere' },
          { value: 'paint', label: 'Painted', tip: 'Paint where it applies' },
        ]}
      />
      {tool === 'adjust' && where === 'paint' && (
        <>
          <Segmented
            label="Paint or erase"
            value={paint ? (add ? 'add' : 'erase') : 'off'}
            onChange={(v) => useMix.setState(v === 'off' ? { paint: false } : { paint: true, paintAdd: v === 'add' })}
            options={[
              { value: 'add', label: 'Paint' },
              { value: 'erase', label: 'Erase' },
              { value: 'off', label: 'Done' },
            ]}
          />
          {paint && (
            <div className="pma-size">
              <Slider label="Brush size" value={brush} min={4} max={120} onChange={(v) => useMix.setState({ brush: v })} hideValue />
            </div>
          )}
        </>
      )}
    </Row>
  );
}

function FillPanel() {
  const brush = useMix((s) => s.brush);
  return (
    <>
      <p className="pma-hint">Paint over what to remove. It is filled in from around it.</p>
      <Labeled label="Size">
        <Slider label="Brush size" value={brush} min={4} max={120} onChange={(v) => useMix.setState({ brush: v })} />
      </Labeled>
    </>
  );
}

function BlendPanel({ l }: { l: Layer }) {
  const p = useMix((s) => s.project)!;
  return (
    <>
      <Labeled label="Opacity">
        <Slider label="Opacity" value={Math.round(l.opacity * 100)} min={0} max={100} format={(v) => `${v}%`} onChange={(v) => live(l, { opacity: v / 100 })} onCommit={settle} />
      </Labeled>
      <Row scroll>
        {BLENDS.map((b) => (
          <Chip key={b.value} label={b.label} active={l.blend === b.value} onClick={() => commit(updateLayer(p, l.id, { blend: b.value }))} />
        ))}
      </Row>
    </>
  );
}

const ASPECTS: { label: string; ratio: number | 'original' | null }[] = [
  { label: 'Free', ratio: null },
  { label: 'Original', ratio: 'original' },
  { label: 'Square', ratio: 1 },
  { label: '4:5', ratio: 4 / 5 },
  { label: '3:2', ratio: 3 / 2 },
  { label: '16:9', ratio: 16 / 9 },
  { label: '9:16', ratio: 9 / 16 },
];

function CropPanel() {
  const crop = useMix((s) => s.crop);
  const p = useMix((s) => s.project)!;
  const [pick, setPick] = useState('Free');
  return (
    <>
      <Row scroll>
        {ASPECTS.map((a) => (
          <Chip
            key={a.label}
            label={a.label}
            active={pick === a.label}
            onClick={() => {
              setPick(a.label);
              const ratio = a.ratio === 'original' ? p.width / p.height : a.ratio;
              if (!ratio) return useMix.setState({ crop: { rect: crop?.rect ?? { x: 0, y: 0, w: p.width, h: p.height }, aspect: null } });
              let w = p.width;
              let h = w / ratio;
              if (h > p.height) {
                h = p.height;
                w = h * ratio;
              }
              useMix.setState({ crop: { rect: { x: (p.width - w) / 2, y: (p.height - h) / 2, w, h }, aspect: ratio } });
            }}
          />
        ))}
      </Row>
      <Row>
        <span className="pma-hint">{crop ? `${Math.round(crop.rect.w)} × ${Math.round(crop.rect.h)}` : ''}</span>
        <span className="flex-1" />
        <button type="button" className="btn" onClick={() => useMix.setState({ tool: 'move', crop: null })}>
          Cancel
        </button>
        <button type="button" className="btn" data-variant="primary" onClick={applyCrop}>
          Crop
        </button>
      </Row>
    </>
  );
}
