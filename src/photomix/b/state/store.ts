/** Everything the interface shows: the open project with its undo history, and what is picked. */
import { create } from 'zustand';
import type { History } from '../core/history';
import type { AdjustKey, Doc, Layer } from '../core/model';
import type { ProjectMeta } from './storage';

export type Tool = 'cut' | 'combine' | 'looks' | 'adjust' | 'fill' | 'crop';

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
  screen: 'loading' | 'home' | 'editor';
  projects: ProjectMeta[];
  hist: History<Doc> | null;
  /** The selected layer. */
  sel: string | null;
  tool: Tool | null;
  cutMode: 'smart' | 'brush';
  cutOp: 'keep' | 'remove';
  /** Brush width on screen, in CSS pixels (zoom in for a finer brush). */
  brush: number;
  /** Looks and Adjust: brushing where they apply, rather than everywhere. */
  paintFx: boolean;
  fxOp: 'add' | 'remove';
  adjustKey: AdjustKey;
  /** Width / height the crop is held to, or null for any shape. */
  cropAspect: number | null;
  view: View;
  /** True until the view is moved by hand: the picture then stays fitted as things change around it. */
  fitted: boolean;
  sheet: 'export' | 'logos' | null;
  busy: { text: string; progress?: number } | null;
  notice: Notice | null;
  ai: 'idle' | 'loading' | 'ready' | 'failed';
  /** Goes up whenever a picture finishes loading or rendering, so views redraw. */
  tick: number;
  /** A file is being dragged over the window. */
  dropping: boolean;
}

export const useMix = create<MixState>(() => ({
  screen: 'loading',
  projects: [],
  hist: null,
  sel: null,
  tool: null,
  cutMode: 'smart',
  cutOp: 'keep',
  brush: 36,
  paintFx: false,
  fxOp: 'add',
  adjustKey: 'exposure',
  cropAspect: null,
  view: { x: 0, y: 0, k: 1 },
  fitted: true,
  sheet: null,
  busy: null,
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
