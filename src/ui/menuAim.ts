/**
 * Moving a mouse from a menu's heading to the list it opened beside it usually means cutting a
 * corner across the rows in between. Those rows must not take over while the pointer is only
 * passing through, and must still wake at once when it is not.
 *
 * So while a side list is open, a row under the pointer waits as long as the pointer is heading
 * for that list: inside the shape made by where the pointer just was and the list's four corners.
 * The shape is drawn again from every new position, so turning away ends the wait immediately.
 * And if the pointer simply stops on a row, that row takes over after a pause too short to notice.
 */
export interface Pt {
  x: number;
  y: number;
}
export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** How long a pointer has to rest on a row, on its way to the open list, before that row takes over. */
export const STOP_MS = 50;
/** Movements smaller than this do not count as a new direction. */
const STEP = 2;

const side = (a: Pt, b: Pt, p: Pt): number => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
function inTriangle(p: Pt, a: Pt, b: Pt, c: Pt): boolean {
  const d1 = side(a, b, p);
  const d2 = side(b, c, p);
  const d3 = side(c, a, p);
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
}
const inBox = (p: Pt, b: Box): boolean => p.x >= b.left && p.x <= b.right && p.y >= b.top && p.y <= b.bottom;

/**
 * Is a pointer that was at `from` and is now at `at` on its way to `box`? True when `at` is
 * inside the shape spanned by `from` and the box's four corners (whichever side the box is on).
 */
export function towards(from: Pt, at: Pt, box: Box): boolean {
  if (inBox(at, box)) return true;
  if (inBox(from, box)) return false;
  if (from.x === at.x && from.y === at.y) return false;
  const c: Pt[] = [
    { x: box.left, y: box.top },
    { x: box.right, y: box.top },
    { x: box.right, y: box.bottom },
    { x: box.left, y: box.bottom },
  ];
  // The shape is the pointer's triangle with each pair of corners, taken together.
  for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) if (inTriangle(at, from, c[i]!, c[j]!)) return true;
  return false;
}

/** One menu's memory of where the pointer has been, and the row that is waiting, if any. */
export class Aim {
  private last: Pt | null = null;
  private from: Pt | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;

  /**
   * The pointer moved to `at`, over a row. `current` says the row is the one whose list is open
   * (nothing to decide). `panel` is that open list's box, or null when none is open. `apply`
   * makes the row under the pointer take over: now, or once the pointer rests.
   */
  move(at: Pt, current: boolean, panel: Box | null, apply: () => void): void {
    if (!this.last || Math.hypot(at.x - this.last.x, at.y - this.last.y) >= STEP) {
      this.from = this.last;
      this.last = at;
    }
    clearTimeout(this.timer);
    if (current) return;
    if (panel && this.from && towards(this.from, at, panel)) {
      this.timer = setTimeout(apply, STOP_MS);
      return;
    }
    apply();
  }

  /** Forget the pointer's path and drop any row that was waiting (the pointer reached the list, or the menu closed). */
  reset(): void {
    clearTimeout(this.timer);
    this.last = null;
    this.from = null;
  }
}
