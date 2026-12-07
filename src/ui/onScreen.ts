/**
 * A net under every menu and list: whatever placed it, it ends up on the screen.
 *
 * Each one is placed by its own code first (centred on its button, beside the pointer, and so on).
 * This looks at where it really landed, and again whenever that could have changed, and slides it
 * back in by however much it sticks out. It moves the menu with `translate`, which the placing
 * code and the opening animations leave alone.
 */

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** How far to move a box so it sits inside a room `w` by `h`, `pad` from every side. One too big to fit keeps its start (left, top) in view. */
export function nudge(box: Box, w: number, h: number, pad = 8): { x: number; y: number } {
  const axis = (a: number, b: number, size: number): number => {
    if (a < pad) return pad - a;
    if (b > size - pad) return Math.max(pad - a, size - pad - b);
    return 0;
  };
  return { x: axis(box.left, box.right, w), y: axis(box.top, box.bottom, h) };
}

/** What counts as a menu: the lists of the docks, right-click menus, and the menus of the bars. */
const MENUS = '[role="menu"], .flyout, .flyout-sub, .bar-menu';
const PAD = 8;

/** The menus on the page now, with how far each has been moved. */
const moved = new Map<HTMLElement, { x: number; y: number }>();
let frame = 0;

function room(): { w: number; h: number } {
  // The narrower of the two: a page wider than the screen must not count as room.
  const w = Math.min(window.innerWidth, document.documentElement.clientWidth || window.innerWidth);
  return { w, h: window.innerHeight };
}

function check(): void {
  frame = 0;
  const { w, h } = room();
  // In page order, so a list is settled before the list that folds out of it.
  const all = [...moved.keys()].sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
  for (const el of all) {
    if (!el.isConnected) {
      moved.delete(el);
      continue;
    }
    const at = moved.get(el)!;
    const r = el.getBoundingClientRect();
    // not laid out (hidden, or not yet measured by its own code)
    if (r.width === 0 && r.height === 0) continue;
    const n = nudge({ left: r.left - at.x, top: r.top - at.y, right: r.right - at.x, bottom: r.bottom - at.y }, w, h, PAD);
    const x = Math.round(n.x);
    const y = Math.round(n.y);
    if (x === at.x && y === at.y) continue;
    at.x = x;
    at.y = y;
    el.style.translate = x || y ? `${x}px ${y}px` : '';
  }
}

function soon(): void {
  if (!frame && moved.size) frame = requestAnimationFrame(check);
}

let sizes: ResizeObserver | null = null;

function take(el: HTMLElement): void {
  if (moved.has(el)) return;
  moved.set(el, { x: 0, y: 0 });
  sizes?.observe(el);
}

/**
 * Start keeping menus on the screen. Once, when the app starts.
 * A menu is looked at the moment it is added, before it is first painted, then again on the next
 * frame, when its opening animation ends, when it or the window changes size, and after a tap.
 */
export function keepMenusOnScreen(): void {
  if (typeof window === 'undefined' || typeof MutationObserver === 'undefined' || sizes) return;
  sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(soon);
  new MutationObserver((records) => {
    let found = false;
    for (const rec of records)
      for (const node of rec.addedNodes) {
        if (!(node instanceof HTMLElement)) continue;
        if (node.matches(MENUS)) {
          take(node);
          found = true;
        }
        for (const el of node.querySelectorAll<HTMLElement>(MENUS)) {
          take(el);
          found = true;
        }
      }
    if (!found) return;
    // Now, before the menu is painted; and once more when everything has settled.
    if (frame) cancelAnimationFrame(frame);
    check();
    soon();
    setTimeout(soon, 260);
  }).observe(document.body, { childList: true, subtree: true });
  window.addEventListener('resize', soon);
  window.addEventListener('orientationchange', soon);
  window.visualViewport?.addEventListener('resize', soon);
  document.addEventListener('animationend', soon, true);
  document.addEventListener('transitionend', soon, true);
  document.addEventListener('click', soon, true);
}
