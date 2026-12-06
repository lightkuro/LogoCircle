/** Everything the interface shows: the open project with its undo history, and what is picked. */
import { create } from 'zustand';
import type { History } from '../core/history';
import type { AdjustKey, Doc, Layer, Rect } from '../core/model';
import type { ProjectMeta } from './storage';

/** No tool (null) is Move. Looks sits inside Adjust, as its second page. */
export type Tool = 'cut' | 'combine' | 'looks' | 'adjust' | 'fill' | 'crop' | 'warp' | 'canvas' | 'gen';

/** What a drag on the picture does while no other tool is in hand. */
export type MoveMode = 'move' | 'pan' | 'pick';

/** Ways to cut out: point at or brush over a thing and it is found; draw around it and it is found inside; or paint by hand. */
export type CutMode = 'smart' | 'lasso' | 'brush';

/** Where the canvas sits on screen: screen = project × k + (x, y), in CSS pixels. */
export interface View {
  x: number;
  y: number;
  k: number;
}

export interface Notice {
  id: number;
  text: string;
  action?: { label: string; run: () => void };
}

export interface MixState {
  /** `start` is the first screen, with nothing open; `library` is My mixes, which can sit over an open mix. */
  screen: 'loading' | 'start' | 'library' | 'editor';
  projects: ProjectMeta[];
  hist: History<Doc> | null;
  /** The selected layer. */
  sel: string | null;
  tool: Tool | null;
  moveMode: MoveMode;
  cutMode: CutMode;
  /** How Fill is marked: by brush, or Smart (tap or brush a thing and all of it is marked). */
  fillMode: 'brush' | 'smart';
  /** The way of moving last used that was not Pan, so the mode button can go back to it. */
  lastMove: 'move' | 'pick';
  cutOp: 'keep' | 'remove';
  /** Cut out: what is taken away shows red over the photo, or fades back. */
  cutView: 'red' | 'faded';
  /** How soft the brush's edge is, 0 to 100. Only strokes made from now on. */
  soft: number;
  /** Review first: Smart finds and Fill marks wait for Apply instead of happening on release. */
  review: boolean;
  /** Something is waiting for Apply: a found shape (cut) or brushed marks (fill). */
  pending: 'cut' | 'fill' | null;
  /** Fill, with Review first: the brush marks or unmarks. */
  fillOp: 'add' | 'remove';
  /** Brush width on screen, in CSS pixels (zoom in for a finer brush). */
  brush: number;
  /** Looks and Adjust: brushing where they apply, rather than everywhere. */
  paintFx: boolean;
  fxOp: 'add' | 'remove';
  adjustKey: AdjustKey;
  /** A long row of choices: `pages` shows a set at a time on same-size buttons; `slide` is one row to drag along. Kept on this device. */
  rows: 'pages' | 'slide';
  /** Width / height the crop is held to, or null for any shape. */
  cropAspect: number | null;
  /** On a phone the bar of tools gives its place to the tool in hand, unless this is on. Kept on this device. */
  dockAlways: boolean;
  /** A roomy desktop window: the column down the left is shown. Hidden, a tool's settings sit above the dock. Kept on this device. */
  sideOpen: boolean;
  /** The project as it was when the tool in hand was picked up: Undo, inside a tool, stops there. */
  toolStart: Doc | null;
  /** Each stay in a tool that changed something, from how the project was to how it was left: outside a tool, Undo and Redo cross one in a single step. */
  spans: { start: Doc; end: Doc }[];
  /** Merge: this layer is waiting for the one it is to be merged with to be chosen. */
  merging: string | null;
  /** In a tool: only the picked layer shows, on the checkerboard, without the layers around it. */
  solo: boolean;
  /** In a tool: one finger moves the view instead of working (the Pan button, on a phone). */
  toolPan: boolean;
  /** Move: a drag anywhere on the picture moves the picked layer, so a finger need not cover it. */
  moveAnywhere: boolean;
  /** Crop: the box drawn on the picked layer, in that layer's own pixels. Null is the whole layer. */
  layerCrop: Rect | null;
  /**
   * Warp: the grid's nine points as dragged, in the pixels of what is being warped (the layer, or
   * the layer before an earlier warp, which Warp starts from again). Null: not changed yet.
   */
  warpGrid: { x: number; y: number }[] | null;
  view: View;
  /** True until the view is moved by hand: the picture then stays fitted as things change around it. */
  fitted: boolean;
  /** `blank`: a new mix's size and background, for a start that is not a photo (`blank-logo`: then a logo). */
  sheet: 'export' | 'logos' | 'menu' | 'settings' | 'blank' | 'blank-logo' | null;
  /** Advanced shows every control; Standard keeps to what most pictures need. Kept on this device. */
  advanced: boolean;
  /** Which way to do a thing, where there is a choice (the better ones are downloads: see Settings). Kept on this device. */
  autoMethod: Method;
  /** Whether Auto cut-out's way was picked in Settings. Until it is, the desktop app uses Fine cut-out once downloaded (see `autoWay`). */
  autoPicked: boolean;
  fillMethod: Method;
  expandMethod: Method;
  /** `stop`, when there is one, ends the work early (a button beside the message). */
  busy: { text: string; progress?: number; stop?: () => void } | null;
  /**
   * Generative tools (desktop app only; see Settings › Generative). `gen` turns them on. `genQuality`
   * picks which of the two chosen models a job uses: `genQuick` or `genBest` (model ids). `genFill`
   * makes Fill and Expand use the model too, with `genPrompt` saying what goes there (empty: just remove).
   */
  gen: boolean;
  genQuality: 'quick' | 'best';
  genQuick: string;
  genBest: string;
  genFill: boolean;
  genPrompt: string;
  notice: Notice | null;
  ai: 'idle' | 'loading' | 'ready' | 'failed';
  /** Goes up whenever a picture finishes loading or rendering, so views redraw. */
  tick: number;
  /** A file is being dragged over the window. */
  dropping: boolean;
}

/** How a tool works: the built-in way, the downloaded tool, or (Auto cut-out in the desktop app only) one of the heavier downloaded tools. */
export type Method = 'built-in' | 'pack' | 'best' | 'ben3';
const asMethod = (v: string | null): Method => (v === 'pack' || v === 'best' || v === 'ben3' ? v : 'built-in');

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Remember a choice for next time. */
export function keep(
  key: 'pcm.rows' | 'pcm.dock' | 'pcm.side' | 'pcm.mode' | 'pcm.auto' | 'pcm.fill' | 'pcm.expand' | 'pcm.gen' | 'pcm.gen.quality' | 'pcm.gen.quick' | 'pcm.gen.best',
  value: string,
): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* private mode: the choice lasts for this visit */
  }
}

export const useMix = create<MixState>(() => ({
  screen: 'loading',
  projects: [],
  hist: null,
  sel: null,
  tool: null,
  advanced: read('pcm.mode') === 'advanced',
  rows: read('pcm.rows') === 'slide' ? 'slide' : 'pages',
  dockAlways: read('pcm.dock') === 'always',
  sideOpen: read('pcm.side') !== 'closed',
  autoMethod: asMethod(read('pcm.auto')),
  autoPicked: read('pcm.auto') !== null,
  fillMethod: asMethod(read('pcm.fill')),
  expandMethod: asMethod(read('pcm.expand')),
  moveMode: 'move',
  cutMode: 'smart',
  fillMode: 'brush',
  lastMove: 'move',
  cutOp: 'keep',
  cutView: 'red',
  soft: 0,
  review: false,
  pending: null,
  fillOp: 'add',
  brush: 36,
  paintFx: false,
  fxOp: 'add',
  adjustKey: 'exposure',
  cropAspect: null,
  layerCrop: null,
  warpGrid: null,
  toolStart: null,
  spans: [],
  merging: null,
  solo: false,
  toolPan: false,
  moveAnywhere: false,
  view: { x: 0, y: 0, k: 1 },
  fitted: true,
  sheet: null,
  busy: null,
  gen: read('pcm.gen') === 'on',
  genQuality: read('pcm.gen.quality') === 'best' ? 'best' : 'quick',
  genQuick: read('pcm.gen.quick') || 'flux',
  genBest: read('pcm.gen.best') || 'qwen-turbo',
  genFill: false,
  genPrompt: '',
  notice: null,
  ai: 'idle',
  tick: 0,
  dropping: false,
}));

export const mix = (): MixState => useMix.getState();
export const currentDoc = (): Doc | null => mix().hist?.present ?? null;
export const useDoc = (): Doc | null => useMix((s) => s.hist?.present ?? null);

export function selectedLayer(s: MixState = mix()): Layer | undefined {
  const doc = s.hist?.present;
  return doc && s.sel ? doc.layers.find((l) => l.id === s.sel) : undefined;
}
export const useSelected = (): Layer | undefined => useMix((s) => selectedLayer(s));

/** A tool by what counts as one stay in it: Adjust and Looks are two pages of the same tool. */
const stay = (tool: Tool | null): string | null => (tool === 'looks' ? 'adjust' : tool);

// A stay in a tool is one edit once it is over. Whatever way a tool is picked up or put down, note
// how the project was at the start, and at the end keep the pair if anything changed.
useMix.subscribe((s, prev) => {
  if (stay(s.tool) === stay(prev.tool)) return;
  const now = s.hist ? (s.hist.held ?? s.hist.present) : null;
  const done = prev.tool && prev.toolStart && now && now !== prev.toolStart && s.hist!.past.includes(prev.toolStart);
  useMix.setState({ toolStart: s.tool ? now : null, ...(done ? { spans: [...s.spans, { start: prev.toolStart!, end: now }].slice(-40) } : null) });
});

/** Is there something Undo would take back, here? In a tool that means something done in this stay. */
export function canUndoHere(s: MixState): boolean {
  const h = s.hist;
  if (!h) return false;
  if (h.held !== null && h.held !== h.present) return true;
  return h.past.length > 0 && !(s.tool !== null && (h.held ?? h.present) === s.toolStart);
}

/** Is there a step to take back whatever the tool: the plain, one-at-a-time Undo (More, and the right-click menu). */
export const canStepBack = (s: MixState): boolean => !!s.hist && s.hist.past.length > 0;
