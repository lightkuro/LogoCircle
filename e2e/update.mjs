// End-to-end run of what a new release does to a browser that has LogoCircle from an earlier one:
// the copy kept for offline use must be whole, a new release must take over by itself, a file that
// is no longer there must be answered as missing (not with the page), and a browser left with a
// broken copy must come right without anyone clearing anything.
//
//   npm run build && node e2e/update.mjs
//
// Releases are made from the one build in ./dist by giving every script and stylesheet a new name,
// which is what a real release does to them. Each is served through the real Worker with
// `wrangler dev` on port 8798, at logo.kuro.localhost and mix.kuro.localhost (see e2e/split.mjs).
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { cpSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { get } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const work = join(here, '.update');
const site = join(work, 'site');
const PORT = 8798;
const at = (name, path = '/') => `http://${name}.kuro.localhost:${PORT}${path}`;

let failures = 0;
let checks = 0;
const check = (ok, what) => {
  checks++;
  console.log(`${ok ? '  ok  ' : '  FAIL'} ${what}`);
  if (!ok) failures++;
};

// --- Releases --------------------------------------------------------------------------------

const walk = (dir) => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)) : [join(dir, f)]));

/** Put release `n` in the served folder: the build, with every script and stylesheet under a new name. */
function release(n) {
  rmSync(site, { recursive: true, force: true });
  cpSync(join(root, 'dist'), site, { recursive: true });
  const tag = `r${n}`;
  const renamed = [];
  for (const f of readdirSync(join(site, 'assets'))) {
    const m = /^(.*-)(.{8})\.(js|css)$/.exec(f);
    if (!m) continue;
    const to = `${m[1]}${tag}${m[2].slice(tag.length)}.${m[3]}`;
    renameSync(join(site, 'assets', f), join(site, 'assets', to));
    renamed.push([f, to]);
  }
  for (const file of walk(site)) {
    if (!/\.(html|js|css|webmanifest)$/.test(file) || file.includes(`${join(site, 'photomix')}`)) continue;
    let text = readFileSync(file, 'utf8');
    const before = text;
    for (const [from, to] of renamed) text = text.split(from).join(to);
    // The offline worker tells a changed page by its revision.
    if (file === join(site, 'sw.js')) text = text.replace(/revision:"([0-9a-f]{4})/g, `revision:"${tag}00`.slice(0, 14));
    if (text !== before) writeFileSync(file, text);
  }
  return tag;
}

// --- The Worker, run locally -----------------------------------------------------------------

let server;
const stop = () => {
  try {
    if (server) process.kill(-server.pid);
  } catch {
    /* already gone */
  }
  server = undefined;
};
async function serve() {
  stop();
  await new Promise((r) => setTimeout(r, 400));
  server = spawn('npx', ['wrangler', 'dev', '--config', join(work, 'wrangler.json'), '--port', String(PORT), '--ip', '127.0.0.1'], { cwd: root, stdio: 'ignore', detached: true });
  for (let i = 0; i < 160; i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${PORT}/favicon.svg`)).ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('wrangler dev did not start');
}
/** A new release goes out: from now on only its files are there. */
async function deploy(n) {
  const tag = release(n);
  await serve();
  return tag;
}

/** One request as the Worker answers it, without following where it points. */
const ask = (address, headers = {}) =>
  new Promise((resolve, reject) => {
    const u = new URL(address);
    get({ host: '127.0.0.1', port: PORT, path: u.pathname + u.search, headers: { Host: u.host, ...headers } }, (res) => {
      res.resume();
      resolve({ status: res.statusCode, type: res.headers['content-type'] ?? '', cache: res.headers['cache-control'] ?? '', location: res.headers.location });
    }).on('error', reject);
  });

// --- The pages -------------------------------------------------------------------------------

const isLogo = (page, timeout = 30000) => page.waitForFunction(() => !!window.__lc?.doc(), null, { timeout });
/** Which release the page on screen is running: the tag in its main script's name. */
const running = (page) => page.evaluate(() => /main-(r\d+)/.exec(document.querySelector('script[type="module"][src*="/assets/main-"]')?.src ?? '')?.[1] ?? null).catch(() => null);
/** Wait for LogoCircle to be up on release `tag` (the page may reload itself on the way). */
async function settlesOn(page, tag, ms = 30000) {
  const until = Date.now() + ms;
  let last = null;
  while (Date.now() < until) {
    last = await running(page);
    const up = await page.evaluate(() => !!window.__lc?.doc()).catch(() => false);
    if (last === tag && up) return true;
    await page.waitForTimeout(250);
  }
  console.log(`       (still on ${last})`);
  return false;
}
/** The offline worker in charge has finished storing its copy and has this page. False if that does not happen. */
async function offlineReady(page, ms = 30000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const ready = await page
      .evaluate(() => navigator.serviceWorker.getRegistration().then((r) => !!r?.active && r.active.state === 'activated' && !r.installing && !r.waiting && !!navigator.serviceWorker.controller))
      .catch(() => false);
    if (ready) return true;
    await page.waitForTimeout(250);
  }
  return false;
}
/** Forget what the browser's ordinary cache holds, as a phone does on its own: only the offline copy is left. */
async function forgetCache(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.clearBrowserCache');
  await cdp.detach();
}

mkdirSync(work, { recursive: true });
writeFileSync(
  join(work, 'wrangler.json'),
  JSON.stringify({
    ...JSON.parse(
      readFileSync(join(root, 'wrangler.jsonc'), 'utf8')
        .split('\n')
        .filter((l) => !l.trim().startsWith('//'))
        .join('\n'),
    ),
    $schema: undefined,
    main: '../../worker/index.js',
    assets: { ...JSON.parse(readFileSync(join(root, 'wrangler.jsonc'), 'utf8').replace(/^\s*\/\/.*$/gm, '')).assets, directory: './site' },
  }),
);

let browser;
try {
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const errors = [];

  console.log('The copy kept for offline use');
  await deploy(1);
  let page = await context.newPage();
  await page.goto(at('logo'));
  await isLogo(page);
  check((await running(page)) === 'r1', 'LogoCircle opens on the first release');
  check(await offlineReady(page, 15000), 'and its offline worker has the page from the first visit on');
  await forgetCache(page);
  await context.setOffline(true);
  const offline = await page
    .reload()
    .then(() => isLogo(page, 8000))
    .then(
      () => true,
      () => false,
    );
  check(offline, 'with no network and nothing else kept, LogoCircle still opens from its offline copy');
  await context.setOffline(false);

  console.log('A new release');
  await deploy(2);
  await page.goto(at('logo'));
  check(await settlesOn(page, 'r2'), 'a browser that had the release before moves to the new one by itself');
  await offlineReady(page);
  await page.close();

  console.log('Releases while away');
  // Two releases go out while LogoCircle is closed, and the browser's ordinary cache has let go of the old files.
  page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await forgetCache(page);
  await deploy(3);
  await deploy(4);
  await page.goto(at('logo'));
  const first = await isLogo(page, 8000).then(
    () => true,
    () => false,
  );
  check(first, 'coming back after releases went out, LogoCircle opens (not an empty page)');
  check(await settlesOn(page, 'r4'), 'and then moves to the newest release by itself');
  await offlineReady(page);

  console.log('Files that are no longer there');
  for (const [what, address, headers] of [
    ['a script of an older release', at('logo', '/assets/main-r1xxxxxx.js'), { 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'script' }],
    ['the same on Mix', at('mix', '/assets/photo-r1xxxxxx.js'), { 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'script' }],
    ['a stylesheet', at('logo', '/assets/main-r1xxxxxx.css'), { 'Sec-Fetch-Mode': 'no-cors', 'Sec-Fetch-Dest': 'style' }],
    ['a missing file asked for with no hints', at('logo', '/assets/main-r1xxxxxx.js'), {}],
  ]) {
    const r = await ask(address, headers);
    check(r.status === 404 && !/immutable|max-age=[1-9]/.test(r.cache), `${what} is answered as missing, and not to be kept (${r.status} ${r.type || 'no type'}; ${r.cache || 'no cache line'})`);
  }
  const real = await ask(at('logo', `/assets/${readdirSync(join(site, 'assets')).find((f) => /^main-.*\.js$/.test(f))}`));
  check(real.status === 200 && /javascript/.test(real.type) && /immutable/.test(real.cache), `a file that is there is served as before (${real.status} ${real.type}; ${real.cache})`);
  for (const name of ['logo', 'mix']) {
    const r = await ask(at(name, '/nothing-here'), { 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document', Accept: 'text/html' });
    check(r.status === 302 && r.location === at(name), `an address with no page on ${name}. leads to the app there (${r.status} ${r.location ?? ''})`);
  }

  console.log('A browser left with a broken copy');
  // As releases before this one could leave it: the offline worker hands out its page, but a script
  // the page needs was never kept, and the release it came from is gone.
  const lost = await page.evaluate(async () => {
    let n = 0;
    for (const key of await caches.keys()) {
      const cache = await caches.open(key);
      for (const req of await cache.keys()) if (/\/assets\/.*\.js$/.test(new URL(req.url).pathname) && !/workbox/.test(req.url)) n += (await cache.delete(req)) ? 1 : 0;
    }
    return n;
  });
  await page.close();
  page = await context.newPage();
  await forgetCache(page);
  await deploy(5);
  await page.goto(at('logo'));
  check(lost > 0 && (await settlesOn(page, 'r5')), `it comes right by itself with the next release, nothing to clear or reload (${lost} scripts were missing)`);

  check(errors.length === 0, `no errors on the pages${errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''}`);
} catch (e) {
  console.log('  FAIL', e.message.split('\n').slice(0, 6).join('\n'));
  failures++;
} finally {
  await browser?.close();
  stop();
  rmSync(work, { recursive: true, force: true });
}
console.log(failures ? `${failures} failed (${checks} checks)` : `${checks} of ${checks} checks passed.`);
process.exit(failures ? 1 : 0);
