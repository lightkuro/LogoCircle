// Part of LogoCircle's offline worker (loaded by the generated sw.js; see workbox.importScripts in
// vite.config.ts). When a new release replaces the one before, every LogoCircle page still open is
// loaded again from the new release. The page normally does that itself, but a page whose scripts
// never started (an older release could leave its offline copy with a file missing) cannot: it
// would sit there empty until someone reloaded it by hand.
(function () {
  // Only when taking over from an earlier worker: a first visit has nothing to be reloaded for.
  var replacing = false;
  self.addEventListener('install', function () {
    replacing = !!self.registration.active;
  });
  self.addEventListener('activate', function (event) {
    if (!replacing) return;
    event.waitUntil(
      self.clients
        .claim()
        .then(function () {
          return self.clients.matchAll({ type: 'window' });
        })
        .then(function (pages) {
          pages.forEach(function (page) {
            // Not the unseen frame PhotoCircle Mix reads logos through: it holds no release's page.
            if (page.frameType !== 'top-level') return;
            // Started, not waited for: the reload is answered by this worker, which answers nothing
            // until it has finished taking over. Waiting here for the reload would never end.
            page.navigate(page.url).catch(function () {
              /* the page left, or is reloading itself */
            });
          });
        })
        .catch(function () {
          /* nothing to take over */
        }),
    );
  });
})();
