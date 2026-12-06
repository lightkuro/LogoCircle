import type { Method } from './store';
import type { PackId } from './tools';

/**
 * The way Auto cut-out works. A way picked in Settings is kept. Until one is picked, the desktop app
 * uses Fine cut-out (BiRefNet) once it is downloaded; BEN3 is only ever used when picked.
 */
export function autoWay(picked: boolean, method: Method, desktop: boolean, has: Partial<Record<PackId, boolean>>): Method {
  if (picked || !desktop) return method;
  return has['subject-fine'] ? 'best' : method;
}
