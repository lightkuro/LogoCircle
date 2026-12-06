/**
 * Pointer shapes over the handles of both apps, so the pointer says what a drag will do before it
 * starts: a two-way arrow along the way a handle resizes, a turning arrow on the rotate handle.
 */

const RESIZE = ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'] as const;

/**
 * The resize pointer for a handle that lies `angle` radians from the middle of what it resizes
 * (on screen, y down: 0 is right, π/2 is down). Pointers come in four directions, 45° apart, so a
 * turned box gets the nearest.
 */
export function resizeCursor(angle: number): string {
  const step = Math.round(angle / (Math.PI / 4));
  return RESIZE[((step % 4) + 4) % 4];
}

/** The same, from the screen positions of the handle and of the middle. */
export const resizeCursorAt = (handle: { x: number; y: number }, middle: { x: number; y: number }): string => resizeCursor(Math.atan2(handle.y - middle.y, handle.x - middle.x));

// A turning arrow, dark with a light edge so it shows on any picture. No built-in pointer means "turn".
const ROTATE_SVG =
  "<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24' fill='none' stroke-linecap='round' stroke-linejoin='round'>" +
  "<path d='M18.5 12.5a6.5 6.5 0 1 1-1.9-4.6' stroke='white' stroke-width='4.5'/><path d='M17.5 3.5v4.4h-4.4' stroke='white' stroke-width='4.5'/>" +
  "<path d='M18.5 12.5a6.5 6.5 0 1 1-1.9-4.6' stroke='black' stroke-width='1.8'/><path d='M17.5 3.5v4.4h-4.4' stroke='black' stroke-width='1.8'/></svg>";

/** The pointer over a rotate handle. Where an image pointer is not shown, a grabbing hand. */
export const ROTATE_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(ROTATE_SVG)}") 12 12, grab`;
