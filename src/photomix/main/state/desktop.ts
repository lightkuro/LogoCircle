/** True in the desktop app, which serves the page from `app://` (see `desktop/` at the top of the repository). */
export const DESKTOP = typeof location !== 'undefined' && location.protocol === 'app:';
