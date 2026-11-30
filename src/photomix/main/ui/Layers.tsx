/** The layers, down the right edge: top of the stack first, with the way to add more. */
import { useEffect, useRef, useState } from 'react';
import { Popover } from '@base-ui/react/popover';
import { ArrowDown, ArrowUp, Copy, Ellipsis, Eye, EyeOff, FlipHorizontal2, FlipVertical2, Maximize, Plus, RotateCw, Trash2 } from 'lucide-react';
import { IconButton, Tip, useIsPhone } from '@/ui/primitives';
import { pixelKey, type Layer } from '../core/model';
import { copyLayer, deleteLayer, editLayer, fitLayer, flipLayer, reorderLayer, select, turnLayer } from '../state/actions';
import { drawLayerThumb } from '../state/render';
import { currentDoc, useDoc, useMix } from '../state/store';
import { layerItems, openMenu } from './menus';
import { addEntries } from './Panels';
import { stageApi } from './Stage';

function LayerButton({ layer, active, index, count }: { layer: Layer; active: boolean; index: number; count: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const tick = useMix((s) => s.tick);
  const key = pixelKey(layer);
  useEffect(() => {
    if (canvas.current) drawLayerThumb(canvas.current, layer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tick]);
  const item = (icon: React.ReactNode, label: string, run: () => void, opts: { disabled?: boolean; danger?: boolean } = {}) => (
    <Popover.Close className="menu-item" data-tone={opts.danger ? 'danger' : undefined} disabled={opts.disabled} onClick={run}>
      {icon}
      {label}
    </Popover.Close>
  );
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Tip label={active ? `${layer.name}: click for more` : layer.name} side="left">
        <button
          ref={button}
          type="button"
          className="pmm-layer"
          data-active={active}
          data-hidden={layer.hidden}
          data-layer={layer.id}
          aria-label={`Layer ${count - index}: ${layer.name}`}
          aria-pressed={active}
          onClick={() => {
            // The first tap picks the layer; a tap on the picked one opens what can be done with it.
            if (active) setOpen(true);
            else select(layer.id);
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            select(layer.id);
            const doc = currentDoc();
            if (doc) openMenu(e.clientX, e.clientY, layerItems(layer, doc));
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
      <Popover.Portal>
        <Popover.Positioner anchor={button} side="left" align="start" sideOffset={12} collisionPadding={8} style={{ zIndex: 30 }}>
          <Popover.Popup className="pop pmm-menu">
            {item(<Copy />, 'Duplicate', () => copyLayer(layer.id))}
            {item(<FlipHorizontal2 />, 'Flip sideways', () => flipLayer('x', layer.id))}
            {item(<FlipVertical2 />, 'Flip upside down', () => flipLayer('y', layer.id))}
            {item(<RotateCw />, 'Turn right', () => turnLayer(layer.id))}
            {item(<Maximize />, 'Fit to picture', () => fitLayer(layer.id))}
            <div className="menu-sep" />
            {item(<ArrowUp />, 'Bring forward', () => reorderLayer(1, layer.id), { disabled: index === 0 })}
            {item(<ArrowDown />, 'Send back', () => reorderLayer(-1, layer.id), { disabled: index === count - 1 })}
            {item(layer.hidden ? <Eye /> : <EyeOff />, layer.hidden ? 'Show' : 'Hide', () => editLayer({ hidden: !layer.hidden }, { id: layer.id }))}
            <div className="menu-sep" />
            {item(<Trash2 />, 'Delete', () => deleteLayer(layer.id), { danger: true })}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

function AddButton() {
  return (
    <Popover.Root>
      <Tip label="Add a photo, text, shape or logo" side="left">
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

export function LayerStrip() {
  const doc = useDoc();
  const sel = useMix((s) => s.sel);
  const fitted = useMix((s) => s.fitted);
  const phone = useIsPhone();
  if (!doc) return null;
  const layers = [...doc.layers].reverse();
  return (
    <div className="pmm-strip glass">
      <AddButton />
      {layers.length > 0 && (
        <div className="pmm-strip-list">
          {layers.map((l, i) => (
            <LayerButton key={l.id} layer={l} active={l.id === sel} index={i} count={layers.length} />
          ))}
        </div>
      )}
      {/* Phones have no room for this in the top bar: it shows up once the picture has been moved or zoomed. */}
      {phone && !fitted && layers.length > 0 && (
        <IconButton label="Fit to screen" tipSide="left" onClick={() => stageApi.fit()}>
          <Maximize />
        </IconButton>
      )}
    </div>
  );
}
