/** The right-click menus: what can be done with the thing under the pointer, without hunting for its button. */
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  ArrowUpToLine,
  Blend,
  Brush,
  Check,
  ClipboardPaste,
  Copy,
  Crop,
  Eraser,
  Expand,
  Eye,
  EyeOff,
  FlipHorizontal2,
  FlipVertical2,
  ImagePlus,
  Lasso,
  LayoutGrid,
  Layers,
  Magnet,
  Maximize,
  Merge,
  Move,
  PaintBucket,
  Pencil,
  Plus,
  Redo2,
  RotateCcw,
  RotateCw,
  Scaling,
  Scissors,
  Shapes,
  Share,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  Type,
  Undo2,
  WandSparkles,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { Warp } from '@/ui/warpIcon';
import { useUi, type MenuItem } from '@/store/ui';
import { canRedo } from '../core/history';
import { getLayer, isBackground, type Doc, type Layer } from '../core/model';
import {
  addBackground,
  addShape,
  addText,
  applyCrop,
  applyCropBox,
  applyWarpGrid,
  choosePhotos,
  copyLayer,
  deleteLayer,
  editLayer,
  fitLayer,
  flipLayer,
  moveFromAnywhere,
  startMerge,
  pastePhoto,
  redo,
  reorderLayer,
  select,
  setTool,
  showLibrary,
  turnLayer,
  uncropLayer,
  unwarpLayer,
  undo,
  undoOne,
  wasCropped,
  wasWarped,
} from '../state/actions';
import { canStepBack, canUndoHere, currentDoc, mix, useMix } from '../state/store';
import { OneToOne } from './icons';
import { stageApi } from './Stage';

/** `touch`: opened by a finger, so it sits clear of the finger and its headings fold out in place. */
export function openMenu(x: number, y: number, items: MenuItem[], touch = false, beside = false): void {
  if (items.length) useUi.setState({ menu: { x, y, items, touch, beside } });
}
const openMenuAt = openMenu;

/** Undo, but something waiting for Apply is dropped first: that is the last thing that happened. */
export function undoStep(): void {
  if (mix().pending) stageApi.discardPending();
  else undo();
}

const set = useMix.setState;

/** Would the plain, one-step Undo do something other than Undo itself right now? */
export function stepDiffers(s = mix()): boolean {
  if (!canStepBack(s) || s.pending) return false;
  const h = s.hist!;
  const now = h.held ?? h.present;
  return s.tool ? now === s.toolStart : s.spans.some((sp) => sp.end === now && h.past.includes(sp.start));
}

/**
 * What can be done to a layer, from its picture on the canvas or its button in the list. Kept
 * short: the tools, the flips and the order each fold out from one line.
 */
export function layerItems(layer: Layer, doc: Doc, withTools = true): MenuItem[] {
  const at = doc.layers.findIndex((l) => l.id === layer.id);
  const top = at === doc.layers.length - 1;
  const bottom = at === 0;
  const tool = (t: Parameters<typeof setTool>[0]) => (): void => {
    select(layer.id);
    if (mix().tool !== t) setTool(t);
  };
  // A background is one color over the whole canvas: nothing to cut, fill, crop, move, flip or turn.
  const fixed = isBackground(layer);
  const edits: MenuItem[] = [
    { label: 'Cut', icon: Scissors, keys: 'C', onSelect: tool('cut') },
    { label: 'Fill', icon: Eraser, keys: 'F', onSelect: tool('fill') },
    { label: 'Adjust', icon: SlidersHorizontal, keys: 'A', onSelect: tool('adjust') },
    { label: 'Looks', icon: Sparkles, keys: 'L', onSelect: tool('looks') },
    { label: 'Blend', icon: Blend, keys: 'B', onSelect: tool('combine') },
    { label: 'Crop', icon: Crop, keys: 'R', onSelect: tool('crop') },
    { label: 'Warp', icon: Warp, keys: 'W', onSelect: tool('warp') },
  ].filter((e) => !fixed || ['Adjust', 'Looks', 'Blend'].includes(e.label));
  const tools: MenuItem[] = withTools ? [{ label: 'Edit', icon: Pencil, onSelect: edits[0].onSelect, children: edits }] : [];
  // A finger on a layer hides it: a drag anywhere can move it instead. Not while a tool is in hand.
  const anywhere: MenuItem[] =
    mix().tool || fixed ? [] : [{ label: 'Move from anywhere', icon: Move, checked: mix().moveAnywhere && mix().sel === layer.id, onSelect: () => moveFromAnywhere(layer.id) }];
  return [
    ...tools,
    ...anywhere,
    { label: 'Duplicate', icon: Copy, keys: 'Ctrl D', onSelect: () => copyLayer(layer.id) },
    ...(fixed
      ? []
      : [
          {
            label: 'Flip and turn',
            icon: FlipHorizontal2,
            onSelect: () => flipLayer('x', layer.id),
            children: [
              { label: 'Flip sideways', icon: FlipHorizontal2, onSelect: () => flipLayer('x', layer.id) },
              { label: 'Flip upside down', icon: FlipVertical2, onSelect: () => flipLayer('y', layer.id) },
              { label: 'Turn right', icon: RotateCw, onSelect: () => turnLayer(layer.id) },
              { label: 'Straighten', icon: RotateCcw, disabled: layer.rot === 0, onSelect: () => editLayer({ rot: 0 }, { id: layer.id }) },
              { label: 'Fit to picture', icon: Expand, onSelect: () => fitLayer(layer.id) },
            ],
          },
        ]),
    {
      label: 'Order',
      icon: Layers,
      onSelect: () => reorderLayer(1, layer.id),
      children: [
        { label: 'Move up', icon: ArrowUp, disabled: top, onSelect: () => reorderLayer(1, layer.id) },
        { label: 'Move down', icon: ArrowDown, disabled: bottom, onSelect: () => reorderLayer(-1, layer.id) },
        { label: 'To the top', icon: ArrowUpToLine, disabled: top, onSelect: () => reorderLayer(doc.layers.length, layer.id) },
        { label: 'To the bottom', icon: ArrowDownToLine, disabled: bottom, onSelect: () => reorderLayer(-doc.layers.length, layer.id) },
      ],
    },
    { label: 'Merge with…', icon: Merge, disabled: doc.layers.length < 2, onSelect: () => startMerge(layer.id) },
    ...(layer.mask ? [{ label: 'Remove cut-out', icon: RotateCcw, onSelect: () => editLayer({ mask: null, feather: 0 }, { id: layer.id }) }] : []),
    { label: layer.hidden ? 'Show' : 'Hide', icon: layer.hidden ? Eye : EyeOff, onSelect: () => editLayer({ hidden: !layer.hidden }, { id: layer.id }) },
    { label: 'Delete', icon: Trash2, keys: 'Del', danger: true, divide: true, onSelect: () => deleteLayer(layer.id) },
  ];
}

function history(): MenuItem[] {
  const hist = mix().hist;
  return [
    { label: 'Undo', icon: Undo2, keys: 'Ctrl Z', disabled: !mix().pending && !canUndoHere(mix()), onSelect: undoStep },
    // The plain Undo, where it would do something the one above would not: step into a stay in a tool, or out of this one.
    ...(stepDiffers() ? [{ label: 'Undo one step', icon: Undo2, onSelect: undoOne }] : []),
    // Redo is only offered when there is something to redo.
    ...(hist && canRedo(hist) ? [{ label: 'Redo', icon: Redo2, keys: 'Ctrl ⇧ Z', onSelect: redo }] : []),
  ];
}

const done: MenuItem = { label: 'Done', icon: Check, keys: 'Esc', divide: true, onSelect: () => setTool(null) };

/** Looking around, on one line that folds out. */
function viewItems(divide = true): MenuItem[] {
  return [
    {
      label: 'View',
      icon: ZoomIn,
      divide,
      onSelect: () => stageApi.fit(),
      children: [
        { label: 'Fit to screen', icon: Maximize, keys: '0', onSelect: () => stageApi.fit() },
        { label: 'Actual size', icon: OneToOne, keys: '1', onSelect: () => stageApi.actualSize() },
        { label: 'Zoom in', icon: ZoomIn, keys: '+', onSelect: () => stageApi.zoomBy(1.25) },
        { label: 'Zoom out', icon: ZoomOut, keys: '−', onSelect: () => stageApi.zoomBy(0.8) },
      ],
    },
  ];
}

export function addItems(): MenuItem[] {
  return [
    { label: 'Add a photo', icon: ImagePlus, onSelect: () => void choosePhotos() },
    { label: 'Add text', icon: Type, onSelect: () => void addText() },
    { label: 'Add a shape', icon: Square, onSelect: () => addShape() },
    { label: 'Add a logo', icon: Shapes, onSelect: () => set({ sheet: 'logos' }) },
    { label: 'Add background color', icon: PaintBucket, onSelect: () => addBackground() },
    { label: 'Paste a photo', icon: ClipboardPaste, keys: 'Ctrl V', onSelect: () => void pastePhoto() },
  ];
}

/** Right-click on the picture: about the tool in hand, or the layer that was clicked, or the picture as a whole. */
export function openStageMenu(x: number, y: number, hit: string | null, touch = false): void {
  const openMenu = (mx: number, my: number, items: MenuItem[]): void => openMenuAt(mx, my, items, touch);
  const s = mix();
  const doc = currentDoc();
  if (!doc) return;
  const layer = getLayer(doc, s.sel);
  if (s.tool === 'cut') {
    const waiting = s.pending === 'cut';
    return openMenu(x, y, [
      ...(waiting
        ? [
            { label: 'Apply', icon: Check, keys: 'Enter', onSelect: () => stageApi.applyPending() },
            { label: 'Discard', icon: RotateCcw, keys: 'Esc', onSelect: () => stageApi.discardPending() },
          ]
        : []),
      ...history().map((h, i) => (i === 0 && waiting ? { ...h, divide: true } : h)),
      { label: 'Keep', checked: s.cutOp === 'keep', divide: true, onSelect: () => set({ cutOp: 'keep' }) },
      { label: 'Remove', checked: s.cutOp === 'remove', onSelect: () => set({ cutOp: 'remove' }) },
      {
        label: 'How to cut',
        icon: s.cutMode === 'brush' ? Brush : s.cutMode === 'lasso' ? Lasso : WandSparkles,
        divide: true,
        onSelect: () => undefined,
        children: [
          { label: 'Smart brush', icon: WandSparkles, checked: s.cutMode === 'smart', onSelect: () => set({ cutMode: 'smart', pending: null }) },
          { label: 'Smart lasso', icon: Lasso, checked: s.cutMode === 'lasso', onSelect: () => set({ cutMode: 'lasso', pending: null }) },
          { label: 'Brush', icon: Brush, checked: s.cutMode === 'brush', onSelect: () => set({ cutMode: 'brush', pending: null }) },
        ],
      },
      { label: 'Auto', icon: Sparkles, onSelect: () => stageApi.autoCut() },
      ...(s.advanced
        ? [
            {
              label: 'More',
              icon: SlidersHorizontal,
              onSelect: () => undefined,
              children: [
                { label: 'Show removed parts in red', checked: s.cutView === 'red', onSelect: () => set({ cutView: 'red' }) },
                { label: 'Show removed parts faded', checked: s.cutView === 'faded', onSelect: () => set({ cutView: 'faded' }) },
                { label: 'Invert', icon: FlipHorizontal2, onSelect: () => stageApi.invertCut() },
                { label: 'Snap to edges', icon: Magnet, disabled: !layer?.mask, onSelect: () => stageApi.snapEdges() },
              ],
            },
          ]
        : []),
      { label: 'Reset', icon: RotateCcw, disabled: !layer?.mask, onSelect: () => editLayer({ mask: null, feather: 0 }) },
      ...viewItems(),
      done,
    ]);
  }
  if (s.tool === 'fill') {
    const waiting = s.pending === 'fill';
    return openMenu(x, y, [
      ...(waiting
        ? [
            { label: 'Fill', icon: Check, keys: 'Enter', onSelect: () => stageApi.applyPending() },
            { label: 'Clear marks', icon: RotateCcw, keys: 'Esc', onSelect: () => stageApi.discardPending() },
          ]
        : []),
      ...history().map((h, i) => (i === 0 && waiting ? { ...h, divide: true } : h)),
      ...(s.advanced ? [{ label: 'Review first', checked: s.review, divide: true, onSelect: () => set({ review: !s.review }) }] : []),
      ...viewItems(),
      done,
    ]);
  }
  if (s.tool === 'canvas') {
    return openMenu(x, y, [...history(), { label: 'Reset', icon: RotateCcw, disabled: !doc.crop, divide: true, onSelect: () => (set({ cropAspect: null }), applyCrop(null)) }, ...viewItems(), done]);
  }
  if (s.tool === 'crop') {
    return openMenu(x, y, [
      ...(s.layerCrop ? [{ label: 'Apply', icon: Check, keys: 'Enter', onSelect: () => void applyCropBox() }] : []),
      ...history().map((h, i) => (i === 0 && s.layerCrop ? { ...h, divide: true } : h)),
      { label: 'Reset', icon: RotateCcw, disabled: !s.layerCrop && !wasCropped(layer), divide: true, onSelect: () => uncropLayer() },
      ...viewItems(),
      done,
    ]);
  }
  if (s.tool === 'warp') {
    return openMenu(x, y, [
      ...(s.warpGrid ? [{ label: 'Apply', icon: Check, keys: 'Enter', onSelect: () => void applyWarpGrid() }] : []),
      ...history().map((h, i) => (i === 0 && s.warpGrid ? { ...h, divide: true } : h)),
      { label: 'Reset', icon: RotateCcw, disabled: !s.warpGrid && !wasWarped(layer), divide: true, onSelect: () => unwarpLayer() },
      ...viewItems(),
      done,
    ]);
  }
  if (s.tool) return openMenu(x, y, [...history(), ...viewItems(), done]);
  const clicked = getLayer(doc, hit);
  if (clicked) return openMenu(x, y, [...layerItems(clicked, doc), ...viewItems()]);
  openMenu(x, y, [
    { label: 'Add', icon: Plus, onSelect: () => void choosePhotos(), children: addItems() },
    ...history().map((h, i) => (i === 0 ? { ...h, divide: true } : h)),
    ...viewItems(),
    { label: 'Canvas size', icon: Scaling, divide: true, disabled: doc.layers.length === 0, onSelect: () => setTool('canvas') },
    { label: 'Save picture', icon: Share, disabled: doc.layers.length === 0, onSelect: () => set({ sheet: 'export' }) },
    { label: 'My mixes', icon: LayoutGrid, onSelect: () => void showLibrary() },
  ]);
}
