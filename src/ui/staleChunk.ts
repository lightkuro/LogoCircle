/**
 * After a new deploy, an open page may ask for a file of the old build that is no longer there.
 * Reload then, but not again within a minute, so a file that is missing for another reason does
 * not reload the page over and over. (A flag kept for the whole tab, as before, meant the second
 * deploy in a long session left the page broken.)
 */
export function reloadOnStaleChunk(key: string): void {
  window.addEventListener('vite:preloadError', () => {
    try {
      const last = Number(sessionStorage.getItem(key)) || 0;
      if (Date.now() - last < 60_000) return;
      sessionStorage.setItem(key, String(Date.now()));
    } catch {
      return;
    }
    location.reload();
  });
}
