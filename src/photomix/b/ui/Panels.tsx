/** The tools along the bottom, and the few controls each one needs, right above them. */
import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import { Blend, Brush, Check, Crop, Eraser, RotateCcw, Scissors, SlidersHorizontal, Sparkles, WandSparkles } from 'lucide-react';
import { Segmented, Slider, ToolButton } from '@/ui/primitives';
import { LOOKS, autoAdjust, buildPipeline, renderPixels } from '../core/adjust';
import { BLEND_MODES } from '../core/blend';
import { ADJUST_KEYS, NO_ADJUST, cropRect, isPlain, type AdjustKey, type Layer } from '../core/model';
import { applyCrop, editLayer, prepareAi, release, setCropAspect, setTool } from '../state/actions';
import { getCanvas, getProxy, makeCanvas } from '../state/assets';
import { useDoc, useMix, useSelected, type Tool } from '../state/store';
import { stageApi } from './Stage';

const set = useMix.setState;

function Row({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <div className="pmb-row">
      {label && <span className="pmb-row-label">{label}</span>}
      {children}
    </div>
  );
}

function Done() {
  return (
    <button type="button" className="chip" data-active="true" onClick={() => setTool(null)}>
      <Check aria-hidden />
      Done
    </button>
  );
}

function BrushSize() {
  const brush = useMix((s) => s.brush);
  return (
    <Row label="Size">
      <Slider label="Brush size" value={brush} min={6} max={160} onChange={(v) => set({ brush: v })} />
    </Row>
  );
}

// --- Cut out ---------------------------------------------------------------------------------

/** Soften goes from 0 to 100; at 100 the fade is 3% of the photo's long side. */
const featherPx = (layer: Layer, v: number): number => (v / 100) * 0.03 * Math.max(layer.w, layer.h);
const featherValue = (layer: Layer): number => Math.round((layer.feather / (0.03 * Math.max(layer.w, layer.h))) * 100);

function CutPanel({ layer }: { layer: Layer }) {
  const mode = useMix((s) => s.cutMode);
  const op = useMix((s) => s.cutOp);
  const ai = useMix((s) => s.ai);
  return (
    <div className="pmb-panel glass rise">
      <Row>
        <Segmented
          label="How to cut out"
          value={mode}
          onChange={(m) => {
            set({ cutMode: m });
            if (m === 'smart') prepareAi();
          }}
          options={[
            { value: 'smart', label: 'Smart', tip: ai === 'failed' ? 'Could not start on this device' : 'Point at something and it is found for you' },
            { value: 'brush', label: 'Brush', tip: 'Paint it by hand' },
          ]}
        />
        <Segmented
          label="Keep or remove"
          value={op}
          onChange={(v) => set({ cutOp: v })}
          options={[
            { value: 'keep', label: 'Keep', tip: 'Add to what stays' },
            { value: 'remove', label: 'Remove', tip: 'Take away from what stays' },
          ]}
        />
      </Row>
      {mode === 'brush' && <BrushSize />}
      {layer.mask && (
        <Row label="Soften">
          <Slider label="Soften the edge" value={featherValue(layer)} min={0} max={100} onChange={(v) => editLayer({ feather: featherPx(layer, v) }, { live: true })} onCommit={release} />
        </Row>
      )}
      <div className="pmb-chips">
        <button type="button" className="chip" onClick={() => stageApi.invertCut()}>
          Invert
        </button>
        <button type="button" className="chip" disabled={!layer.mask} onClick={() => editLayer({ mask: null, feather: 0 })}>
          <RotateCcw aria-hidden />
          Keep all
        </button>
        <span className="pmb-spacer" />
        <Done />
      </div>
    </div>
  );
}

// --- Combine -----------------------------------------------------------------------------------

function CombinePanel({ layer }: { layer: Layer }) {
  return (
    <div className="pmb-panel glass rise">
      <div className="pmb-chips scroll-x" role="radiogroup" aria-label="How this layer mixes with what is under it">
        {BLEND_MODES.map((m) => (
          <button key={m.id} type="button" role="radio" aria-checked={layer.blend === m.id} className="chip" data-active={layer.blend === m.id} onClick={() => editLayer({ blend: m.id })}>
            {m.name}
          </button>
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
    </div>
  );
}

// --- Looks and Adjust ------------------------------------------------------------------------------

/** Brushing a look or adjustment onto part of a layer, instead of all of it. */
function PaintRow({ layer }: { layer: Layer }) {
  const on = useMix((s) => s.paintFx);
  const op = useMix((s) => s.fxOp);
  const brush = useMix((s) => s.brush);
  return (
    <Row>
      <button type="button" className="chip" data-active={on} aria-pressed={on} onClick={() => set({ paintFx: !on })}>
        <Brush aria-hidden />
        Brush it on
      </button>
      {on ? (
        <>
          <Segmented
            label="Brush adds or erases"
            value={op}
            onChange={(v) => set({ fxOp: v })}
            options={[
              { value: 'add', label: 'Add' },
              { value: 'remove', label: 'Erase' },
            ]}
          />
          <Slider label="Brush size" value={brush} min={6} max={160} hideValue onChange={(v) => set({ brush: v })} />
        </>
      ) : (
        layer.fxMask && (
          <button type="button" className="chip" onClick={() => editLayer({ fxMask: null })}>
            <RotateCcw aria-hidden />
            Everywhere
          </button>
        )
      )}
    </Row>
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
    <button type="button" className="pmb-look" data-active={active} aria-pressed={active} onClick={() => editLayer({ look: id ? { id, amount: layer.look?.amount || 1 } : null })}>
      <canvas ref={ref} width={LOOK_SIDE} height={LOOK_SIDE} />
      {name}
    </button>
  );
}

function LooksPanel({ layer }: { layer: Layer }) {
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
    <div className="pmb-panel glass rise">
      <div className="pmb-looks scroll-x">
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
      {current && <PaintRow layer={layer} />}
    </div>
  );
}

const ADJUST_NAMES: Record<AdjustKey, string> = { exposure: 'Exposure', contrast: 'Contrast', highlights: 'Highlights', shadows: 'Shadows', saturation: 'Saturation', warmth: 'Warmth' };

function AdjustPanel({ layer }: { layer: Layer }) {
  const key = useMix((s) => s.adjustKey);
  const plain = isPlain(layer.adjust);
  const auto = (): void => {
    const p = getProxy(layer.src);
    if (p) editLayer({ adjust: autoAdjust(p.data) });
  };
  return (
    <div className="pmb-panel glass rise">
      <div className="pmb-chips scroll-x">
        {ADJUST_KEYS.map((k) => (
          <button key={k} type="button" className="chip" data-active={k === key} aria-pressed={k === key} onClick={() => set({ adjustKey: k })}>
            {ADJUST_NAMES[k]}
            {layer.adjust[k] !== 0 && <span className="pmb-chip-dot" aria-label="changed" />}
          </button>
        ))}
        <button type="button" className="chip" onClick={auto}>
          <WandSparkles aria-hidden />
          Auto
        </button>
        <button type="button" className="chip" disabled={plain} onClick={() => editLayer({ adjust: { ...NO_ADJUST } })}>
          <RotateCcw aria-hidden />
          Reset
        </button>
      </div>
      <Row>
        <Slider label={ADJUST_NAMES[key]} value={layer.adjust[key]} min={-100} max={100} onChange={(v) => editLayer({ adjust: { ...layer.adjust, [key]: v } }, { live: true })} onCommit={release} />
      </Row>
      {!plain && <PaintRow layer={layer} />}
    </div>
  );
}

// --- Fill ---------------------------------------------------------------------------------------------

function FillPanel() {
  return (
    <div className="pmb-panel glass rise">
      <BrushSize />
      <div className="pmb-chips">
        <span className="pmb-spacer" />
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
  const shapes: { name: string; value: number | null }[] = [
    { name: 'Free', value: null },
    { name: 'Original', value: doc.w / doc.h },
    { name: 'Square', value: 1 },
    { name: '4:3', value: 4 / 3 },
    { name: '3:4', value: 3 / 4 },
    { name: '16:9', value: 16 / 9 },
    { name: '9:16', value: 9 / 16 },
  ];
  const same = (a: number | null, b: number | null): boolean => (a === null || b === null ? a === b : Math.abs(a - b) < 1e-3);
  // "Original" and a named shape can be the same number: light up the first that matches.
  const active = shapes.findIndex((s) => same(s.value, aspect));
  const c = cropRect(doc);
  return (
    <div className="pmb-panel glass rise">
      <div className="pmb-chips scroll-x" role="radiogroup" aria-label="Shape">
        {shapes.map((s, i) => (
          <button key={s.name} type="button" role="radio" aria-checked={i === active} className="chip" data-active={i === active} onClick={() => setCropAspect(s.value)}>
            {s.name}
          </button>
        ))}
      </div>
      <div className="pmb-chips">
        <button
          type="button"
          className="chip"
          disabled={!doc.crop}
          onClick={() => {
            set({ cropAspect: null });
            applyCrop(null);
          }}
        >
          <RotateCcw aria-hidden />
          Whole picture
        </button>
        <span className="bar-hint" style={{ fontVariantNumeric: 'tabular-nums' }}>
          {Math.round(c.w)} × {Math.round(c.h)}
        </span>
        <span className="pmb-spacer" />
        <Done />
      </div>
    </div>
  );
}

// --- The dock --------------------------------------------------------------------------------------------

const TOOLS: { id: Tool; label: string; icon: ReactNode; keys: string }[] = [
  { id: 'cut', label: 'Cut out', icon: <Scissors />, keys: 'C' },
  { id: 'combine', label: 'Combine', icon: <Blend />, keys: 'B' },
  { id: 'looks', label: 'Looks', icon: <Sparkles />, keys: 'L' },
  { id: 'adjust', label: 'Adjust', icon: <SlidersHorizontal />, keys: 'A' },
  { id: 'fill', label: 'Fill', icon: <Eraser />, keys: 'F' },
  { id: 'crop', label: 'Crop', icon: <Crop />, keys: 'R' },
];
export const TOOL_KEYS: Record<string, Tool> = Object.fromEntries(TOOLS.map((t) => [t.keys.toLowerCase(), t.id]));

export function Bottom() {
  const tool = useMix((s) => s.tool);
  const layer = useSelected();
  const doc = useDoc();
  if (!doc || doc.layers.length === 0) return <div className="chrome-bottom pmb-bottom" />;
  return (
    <div className="chrome-bottom pmb-bottom">
      {tool === 'crop' && <CropPanel />}
      {layer && tool === 'cut' && <CutPanel layer={layer} />}
      {layer && tool === 'combine' && <CombinePanel layer={layer} />}
      {layer && tool === 'looks' && <LooksPanel layer={layer} />}
      {layer && tool === 'adjust' && <AdjustPanel layer={layer} />}
      {layer && tool === 'fill' && <FillPanel />}
      <div className="pmb-dock glass" role="toolbar" aria-label="Tools">
        {TOOLS.map((t) => (
          <ToolButton key={t.id} label={t.label} keys={t.keys} icon={t.icon} active={tool === t.id} disabled={t.id !== 'crop' && !layer} onClick={() => setTool(t.id)} />
        ))}
      </div>
    </div>
  );
}
