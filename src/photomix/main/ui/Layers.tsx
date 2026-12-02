/** The layers, down the right edge: top of the stack first, with the way to add more. */
import { useEffect, useRef } from 'react';
import { Popover } from '@base-ui/react/popover';
import { Ellipsis, EyeOff, Hand, Maximize, Merge, Plus } from 'lucide-react';
import { IconButton, Tip, useIsPhone, useIsTouch } from '@/ui/primitives';
import { pixelKey, type Layer } from '../core/model';
import { mergeWith, reorderLayer, select } from '../state/actions';
import { drawLayerThumb } from '../state/render';
import { currentDoc, mix, useDoc, useMix } from '../state/store';
import { layerItems, openMenu } from './menus';
import { Checker } from './icons';
import { MOVE_MODES, addEntries, setMoveMode } from './Panels';
import { stageApi } from './Stage';

/** How far a pointer travels before a press on a layer becomes a drag to reorder. */
const DRAG_SLOP = 6;
/** A finger has to rest this long first, so that swiping the list still scrolls it. */
const DRAG_HOLD = 260;

function LayerButton({
  layer,
  active,
  index,
  count,
  merging,
  onDrag,
}: {
  layer: Layer;
  active: boolean;
  index: number;
  count: number;
  /** Merge is asking which layer: the one that asked, if any. */
  merging: string | null;
  onDrag: (e: React.PointerEvent<HTMLButtonElement>) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const tick = useMix((s) => s.tick);
  const touch = useIsTouch();
  const key = pixelKey(layer);
  useEffect(() => {
    if (canvas.current) drawLayerThumb(canvas.current, layer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tick]);
  const menu = (x: number, y: number, beside = false): void => {
    const doc = currentDoc();
    if (doc) openMenu(x, y, layerItems(layer, doc, false), touch, beside);
  };
  if (merging) {
    const from = layer.id === merging;
    return (
      <Tip label={from ? `${layer.name}: being merged` : `Merge with ${layer.name}`} side="left">
        <button
          type="button"
          className="pmm-layer"
          data-layer={layer.id}
          data-merge={from ? 'from' : 'with'}
          aria-label={from ? `${layer.name}: being merged` : `Merge with ${layer.name}`}
          disabled={from}
          onClick={() => mergeWith(layer.id)}
        >
          <canvas ref={canvas} width={88} height={88} />
          {from && (
            <span className="pmm-layer-badge">
              <Merge />
            </span>
          )}
        </button>
      </Tip>
    );
  }
  return (
    <Tip label={active ? `${layer.name}: click for more, drag to reorder` : layer.name} side="left">
      <button
        type="button"
        className="pmm-layer"
        data-active={active}
        data-hidden={layer.hidden}
        data-layer={layer.id}
        aria-label={`Layer ${count - index}: ${layer.name}`}
        aria-pressed={active}
        aria-haspopup="menu"
        onPointerDown={onDrag}
        onClick={(e) => {
          // A drag that just ended is not a click.
          if (e.currentTarget.dataset.dragged) return void delete e.currentTarget.dataset.dragged;
          // The first tap picks the layer; a tap on the picked one opens what can be done with it.
          if (!active) return select(layer.id);
          const r = e.currentTarget.getBoundingClientRect();
          menu(r.left - 12, r.top, true);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          select(layer.id);
          menu(e.clientX, e.clientY);
        }}
      >
        <canvas ref={canvas} width={88} height={88} />
        {layer.hidden && (
          <span className="pmm-layer-badge">
            <EyeOff />
          </span>
        )}
        {active && (
          <span className="pmm-layer-more" aria-hidden>
            <Ellipsis />
          </span>
        )}
      </button>
    </Tip>
  );
}

function AddButton() {
  return (
    <Popover.Root>
      <Tip label="Add photo, text, shape or logo" side="left">
        <Popover.Trigger className="ib" aria-label="Add">
          <Plus />
        </Popover.Trigger>
      </Tip>
      <Popover.Portal>
        <Popover.Positioner side="left" align="start" sideOffset={12} collisionPadding={8} style={{ zIndex: 30 }}>
          <Popover.Popup className="pop pmm-menu">
            {addEntries().map((e) => (
              <Popover.Close key={e.id} className="menu-item" onClick={e.run}>
                {e.icon}
                {e.label}
              </Popover.Close>
            ))}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

/**
 * How a finger's drag behaves, on a phone: beside the layers, so it is in reach whether or not the
 * bar of tools is showing. With no tool in hand a tap flips between Pan and the way of moving used
 * last, and a hold lists all three. In a tool it is Pan alone: on, one finger looks around and the
 * tool waits.
 */
function ModeButton() {
  const tool = useMix((s) => s.tool);
  const moveMode = useMix((s) => s.moveMode);
  const toolPan = useMix((s) => s.toolPan);
  const hold = useRef<ReturnType<typeof setTimeout>>(undefined);
  const held = useRef(false);
  useEffect(() => () => clearTimeout(hold.current), []);
  if (tool) {
    return (
      <IconButton label="Pan" tipSide="left" active={toolPan} data-mode="pan" onClick={() => useMix.setState({ toolPan: !toolPan })}>
        <Hand />
      </IconButton>
    );
  }
  const shown = MOVE_MODES.find((m) => m.id === moveMode) ?? MOVE_MODES[0];
  return (
    <IconButton
      label={shown.label}
      tipSide="left"
      data-mode={shown.id}
      aria-haspopup="menu"
      onPointerDown={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        held.current = false;
        clearTimeout(hold.current);
        hold.current = setTimeout(() => {
          held.current = true;
          openMenu(
            r.left - 12,
            r.top - 96,
            MOVE_MODES.map((m) => ({ label: m.label, checked: mix().moveMode === m.id, onSelect: () => setMoveMode(m.id) })),
            true,
            true,
          );
        }, 420);
      }}
      onPointerUp={() => clearTimeout(hold.current)}
      onPointerCancel={() => clearTimeout(hold.current)}
      onContextMenu={(e) => e.preventDefault()}
      onClick={() => {
        if (held.current) return void (held.current = false);
        setMoveMode(moveMode === 'pan' ? mix().lastMove : 'pan');
      }}
    >
      {shown.icon}
    </IconButton>
  );
}

export function LayerStrip() {
  const doc = useDoc();
  const sel = useMix((s) => s.sel);
  const fitted = useMix((s) => s.fitted);
  const tool = useMix((s) => s.tool);
  const solo = useMix((s) => s.solo);
  const merging = useMix((s) => s.merging);
  const phone = useIsPhone();
  const list = useRef<HTMLDivElement>(null);
  if (!doc) return null;
  const layers = [...doc.layers].reverse();
  /**
   * Drag a layer up or down the strip to change what is in front. A mouse drags at once; a finger
   * rests a moment first, so a swipe still scrolls a long list. The others slide out of the way.
   */
  const startDrag = (id: string, from: number, e: React.PointerEvent<HTMLButtonElement>): void => {
    if (e.button !== 0 || layers.length < 2 || merging) return;
    const el = e.currentTarget;
    const box = list.current;
    if (!box) return;
    const touch = e.pointerType !== 'mouse';
    const y0 = e.clientY;
    const pointer = e.pointerId;
    const step = el.offsetHeight + 6;
    const others = [...box.querySelectorAll<HTMLElement>('.pmm-layer')];
    let dragging = false;
    let armed = !touch;
    let to = from;
    const hold = touch ? setTimeout(() => (armed = true), DRAG_HOLD) : undefined;
    // Once the wait is over the finger's movement is the drag, not a scroll of the list.
    const noScroll = (ev: TouchEvent): void => {
      if (armed && ev.cancelable) ev.preventDefault();
    };
    el.addEventListener('touchmove', noScroll, { passive: false });
    const place = (dy: number): void => {
      to = Math.max(0, Math.min(layers.length - 1, from + Math.round(dy / step)));
      el.style.transform = `translateY(${Math.max(-from * step, Math.min((layers.length - 1 - from) * step, dy))}px)`;
      others.forEach((o, i) => {
        if (o === el) return;
        const shift = from < to && i > from && i <= to ? -step : from > to && i >= to && i < from ? step : 0;
        o.style.transform = shift ? `translateY(${shift}px)` : '';
      });
    };
    const move = (ev: PointerEvent): void => {
      if (ev.pointerId !== pointer) return;
      const dy = ev.clientY - y0;
      if (!dragging) {
        if (Math.abs(dy) < DRAG_SLOP) return;
        // A finger that moved before the wait was over is scrolling.
        if (!armed) return end();
        dragging = true;
        el.dataset.drag = '';
        box.dataset.sorting = '';
        try {
          el.setPointerCapture(pointer);
        } catch {
          /* the pointer is already gone */
        }
      }
      ev.preventDefault();
      place(dy);
    };
    const end = (ev?: PointerEvent): void => {
      if (ev && ev.pointerId !== pointer) return;
      clearTimeout(hold);
      el.removeEventListener('touchmove', noScroll);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      if (!dragging) return;
      delete el.dataset.drag;
      delete box.dataset.sorting;
      for (const o of others) o.style.transform = '';
      // The click that follows the lift belongs to the drag.
      el.dataset.dragged = '';
      setTimeout(() => delete el.dataset.dragged, 0);
      // The strip shows the top of the stack first, so down the strip is back in the stack.
      if (ev?.type !== 'pointercancel' && to !== from) {
        select(id);
        reorderLayer(from - to, id);
      }
    };
    window.addEventListener('pointermove', move, { passive: false });
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  };
  if (merging) {
    // Merge asks one thing: with which layer? Everything else dims until one is chosen, or it is called off.
    return (
      <>
        <div className="pmm-merge-scrim" onClick={() => mergeWith(null)}>
          <div className="hint-pill glass pmm-merge-ask" onClick={(e) => e.stopPropagation()}>
            <b>Merge</b>
            Pick layer to merge.
            <button type="button" className="chip" onClick={() => mergeWith(null)}>
              Cancel
            </button>
          </div>
        </div>
        <div className="pmm-strip glass" data-merging role="group" aria-label="Merge with which layer?">
          <div className="pmm-strip-list" ref={list}>
            {layers.map((l, i) => (
              <LayerButton key={l.id} layer={l} active={false} index={i} count={layers.length} merging={merging} onDrag={() => undefined} />
            ))}
          </div>
        </div>
      </>
    );
  }
  return (
    <div className="pmm-strip glass">
      <AddButton />
      {layers.length > 0 && (
        <div className="pmm-strip-list" ref={list}>
          {layers.map((l, i) => (
            <LayerButton key={l.id} layer={l} active={l.id === sel} index={i} count={layers.length} merging={null} onDrag={(e) => startDrag(l.id, i, e)} />
          ))}
        </div>
      )}
      {/* Phones have no room for this in the top bar: it shows up once the picture has been moved or zoomed. */}
      {phone && !fitted && layers.length > 0 && (
        <IconButton label="Fit to screen" tipSide="left" onClick={() => stageApi.fit()}>
          <Maximize />
        </IconButton>
      )}
      {/* In a tool: the picked layer on its own, on the checkerboard, or with the rest of the picture round it. */}
      {tool && tool !== 'canvas' && tool !== 'gen' && sel && (
        <IconButton label="Only this layer" tipSide="left" active={solo} data-solo onClick={() => useMix.setState({ solo: !solo })}>
          <Checker />
        </IconButton>
      )}
      {phone && layers.length > 0 && <ModeButton />}
    </div>
  );
}
