import { createLucideIcon } from 'lucide-react';

/** Warp: a grid bowed out at the top and bottom (none of the stock icons shows a bend). In the style of the others. */
export const Warp = createLucideIcon('warp', [
  ['path', { d: 'M4 7c5.3-3.5 10.7-3.5 16 0v10c-5.3 3.5-10.7 3.5-16 0Z', key: 'outline' }],
  ['path', { d: 'M12 4.4v15.2', key: 'down' }],
  ['path', { d: 'M4 12h16', key: 'across' }],
]);
