/** What a crash screen asks of the next start, kept for one reload (src/ui/CrashGuard.tsx). */

/** LogoCircle: start with a blank logo instead of the one that was open. */
export const BLANK_FLAG = 'lc.blank';
/** PhotoCircle Mix: start on the start screen instead of reopening the last mix. */
export const FRESH_FLAG = 'pm.fresh';

/** Whether the flag was set, clearing it. */
export function takeFlag(name: string): boolean {
  try {
    const on = sessionStorage.getItem(name) === '1';
    sessionStorage.removeItem(name);
    return on;
  } catch {
    return false;
  }
}

/** Reload with the flag set. */
export function reloadWith(name: string): void {
  try {
    sessionStorage.setItem(name, '1');
  } catch {
    /* private mode: a plain reload */
  }
  location.reload();
}
