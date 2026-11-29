import { create } from 'zustand';
import type { AdjustKey, Layer, Project, Rect } from './model';

export type Tool = 'move' | 'cut' | 'looks' | 'adjust' | 'fill' | 'blend' | 'crop';
export type Sheet = 'menu' | 'mixes' | 'export' | 'logos' | null;

export interface View {
  /** Screen pixels per canvas pixel. */
  zoom: number;
  /** Screen position of the canvas's top left corner. */
  x: number;
  y: number;
}

interface State {
  project: Project | null;
  past: Project[];
  future: Project[];
  /** The project as it was when the current drag or slider move started. */
  from: Project | null;
  selected: string | null;
  tool: Tool;
  view: View;
  /** Cut-out: AI (smart) or brush; adding to what is kept or taking away. */
  cutMode: 'smart' | 'brush';
  cutKeep: boolean;
  /** Brush radius in screen pixels. */
  brush: number;
  /** Adjust: which slider shows, and whether it applies everywhere or where painted. */
  adjustKey: AdjustKey;
  paint: boolean;
  paintAdd: boolean;
  /** A slider is moving: work on smaller copies so it keeps up. */
  draft: boolean;
  /** Something slow is happening (shown over the canvas). */
  busy: { label: string; progress?: number } | null;
  sheet: Sheet;
  crop: { rect: Rect; aspect: number | null } | null;
  /** Bumped when pixels change without the project changing (a stroke in progress). */
  tick: number;
  /** Bumped to ask the stage to fit the picture to the screen. */
  fit: number;
  /** The view was zoomed or moved by hand: leave it where it is. */
  viewMoved: boolean;
}

const LIMIT = 40;

export const useMix = create<State>(() => ({
  project: null,
  past: [],
  future: [],
  from: null,
  selected: null,
  tool: 'move',
  view: { zoom: 1, x: 0, y: 0 },
  cutMode: 'smart',
  cutKeep: true,
  brush: 28,
  adjustKey: 'exposure',
  paint: false,
  paintAdd: true,
  draft: false,
  busy: null,
  sheet: null,
  crop: null,
  tick: 0,
  fit: 0,
  viewMoved: false,
}));

export const mix = (): State => useMix.getState();

/** Open a project: a fresh history. */
export function open(project: Project | null): void {
  useMix.setState((s) => ({ project, past: [], future: [], from: null, selected: project?.layers.at(-1)?.id ?? null, tool: 'move', crop: null, fit: s.fit + 1 }));
}

/** A finished change: one undo step. */
export function commit(next: Project): void {
  const s = mix();
  if (!s.project || next === s.project) return;
  useMix.setState({ project: next, past: [...s.past, s.from ?? s.project].slice(-LIMIT), future: [], from: null, draft: false });
}

/** A change while dragging: shown, but only one undo step when the drag ends. */
export function preview(next: Project, draft = false): void {
  const s = mix();
  if (!s.project) return;
  useMix.setState({ project: next, from: s.from ?? s.project, draft });
}

/** A change that is not worth an undo step (a new name). */
export function replace(next: Project): void {
  if (mix().project) useMix.setState({ project: next });
}

/** The drag or slider move is over. */
export function settle(): void {
  const s = mix();
  if (!s.from) {
    if (s.draft) useMix.setState({ draft: false });
    return;
  }
  if (s.from === s.project) useMix.setState({ from: null, draft: false });
  else useMix.setState({ past: [...s.past, s.from].slice(-LIMIT), future: [], from: null, draft: false });
}

/** Put the project back as it was before the drag. */
export function cancel(): void {
  const s = mix();
  if (s.from) useMix.setState({ project: s.from, from: null, draft: false });
}

export function undo(): void {
  const s = mix();
  settle();
  const t = mix();
  if (!t.past.length || !t.project) return;
  const prev = t.past[t.past.length - 1];
  useMix.setState({ project: prev, past: t.past.slice(0, -1), future: [t.project, ...t.future], selected: keepSelection(prev, s.selected) });
}

export function redo(): void {
  const s = mix();
  if (!s.future.length || !s.project) return;
  const next = s.future[0];
  useMix.setState({ project: next, past: [...s.past, s.project], future: s.future.slice(1), selected: keepSelection(next, s.selected) });
}

const keepSelection = (p: Project, id: string | null): string | null => (p.layers.some((l) => l.id === id) ? id : (p.layers.at(-1)?.id ?? null));

export function selectedLayer(s: Pick<State, 'project' | 'selected'> = mix()): Layer | undefined {
  return s.project?.layers.find((l) => l.id === s.selected);
}

/** Every project state still reachable by undo or redo. */
export const reachable = (s: State = mix()): Project[] => [...s.past, ...(s.project ? [s.project] : []), ...s.future, ...(s.from ? [s.from] : [])];
