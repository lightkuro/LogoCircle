// If the page's own files do not load (a broken offline copy, a network fault), the page would stay
// empty: say so instead, with a way on. Plain script, no build step: it must work when nothing else does.
// The page's <script> tag says which app it is: data-app, data-saved, and data-fresh for LogoCircle,
// whose offline copy can be thrown away and fetched again.
(function () {
  var me = document.currentScript;
  var app = me.getAttribute('data-app');
  var saved = me.getAttribute('data-saved');
  var fresh = me.hasAttribute('data-fresh');
  var shown = false;
  function button(label, run) {
    var b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.style.cssText = 'font:600 15px system-ui,sans-serif;height:44px;padding:0 18px;border-radius:12px;border:1px solid rgba(128,128,128,.4);background:transparent;color:inherit;cursor:pointer';
    b.onclick = run;
    return b;
  }
  function freshCopy() {
    var steps = [];
    if (navigator.serviceWorker)
      steps.push(
        navigator.serviceWorker.getRegistrations().then(function (all) {
          return Promise.all(
            all.map(function (r) {
              return r.unregister();
            }),
          );
        }),
      );
    if (window.caches)
      steps.push(
        caches.keys().then(function (keys) {
          return Promise.all(
            keys.map(function (k) {
              return caches.delete(k);
            }),
          );
        }),
      );
    Promise.all(steps).then(reload, reload);
  }
  function reload() {
    location.reload();
  }
  function show() {
    var root = document.getElementById('root');
    if (shown || !root || root.childElementCount) return;
    shown = true;
    var box = document.createElement('div');
    box.setAttribute('role', 'alert');
    box.className = 'boot-note';
    box.style.cssText =
      'position:fixed;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:24px 16px;text-align:center;font:15px/1.4 system-ui,sans-serif;background:Canvas;color:CanvasText';
    var h = document.createElement('h1');
    h.textContent = app + ' did not load';
    h.style.cssText = 'margin:0;font-size:22px';
    var p = document.createElement('p');
    p.textContent = saved;
    p.style.cssText = 'margin:0;opacity:.7;max-width:420px';
    var row = document.createElement('div');
    row.style.cssText = 'display:flex;flex-wrap:wrap;justify-content:center;gap:8px;margin-top:8px';
    row.appendChild(button('Reload', reload));
    if (fresh) row.appendChild(button('Load a fresh copy', freshCopy));
    box.appendChild(h);
    box.appendChild(p);
    box.appendChild(row);
    root.appendChild(box);
  }
  // A file of the page failed: give the rest a moment, then say so.
  window.addEventListener(
    'error',
    function (e) {
      var t = e.target;
      if (t && (t.tagName === 'SCRIPT' || t.tagName === 'LINK')) setTimeout(show, 1500);
    },
    true,
  );
  // Nothing at all after a while.
  setTimeout(show, 12000);
})();
