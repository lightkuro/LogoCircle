// End-to-end run of the two-address site: LogoCircle at logo.<base>, PhotoCircle Mix at mix.<base>,
// other names sent on, Mix reading LogoCircle's logos through the hidden frame, and one look for both.
//
//   npm run build && node e2e/split.mjs
//
// Serves the build through the real Worker with `wrangler dev` (no Cloudflare account needed) on
// port 8797, and uses logo.kuro.localhost and mix.kuro.localhost, which a browser resolves to this
// machine and treats as two addresses of one site, like logo.kurolight.dev and mix.kurolight.dev.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { get } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');

const here = dirname(fileURLToPath(import.meta.url));
const shots = process.env.E2E_SHOTS || join(here, 'shots', 'split');
mkdirSync(shots, { recursive: true });
const PORT = 8797;
const at = (name, path = '/') => `http://${name}.kuro.localhost:${PORT}${path}`;

let failures = 0;
let checks = 0;
const check = (ok, what) => {
  checks++;
  console.log(`${ok ? '  ok  ' : '  FAIL'} ${what}`);
  if (!ok) failures++;
};

const server = spawn('npx', ['wrangler', 'dev', '--port', String(PORT), '--ip', '127.0.0.1'], { cwd: join(here, '..'), stdio: 'ignore', detached: true });
const stop = () => {
  try {
    process.kill(-server.pid);
  } catch {
    /* already gone */
  }
};
async function waitForServer() {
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

/** One request as the Worker answers it, without following where it points (Node does not know the test names, so the name goes in the Host header). */
const ask = (address) =>
  new Promise((resolve, reject) => {
    const u = new URL(address);
    get({ host: '127.0.0.1', port: PORT, path: u.pathname + u.search, headers: { Host: u.host } }, (res) => {
      res.resume();
      resolve({ status: res.statusCode, location: res.headers.location });
    }).on('error', reject);
  });

const settle = (page, ms = 400) => page.waitForTimeout(ms);
/** Where a page is, without any query (an earlier Mix version adds ?v=a or ?v=b). */
const where = (page) => {
  const u = new URL(page.url());
  return u.origin + u.pathname;
};
const isMix = (page) => page.waitForFunction(() => window.__pcm?.mix().screen === 'start' || window.__pcm?.mix().screen === 'editor', null, { timeout: 30000 });
const isLogo = (page) => page.waitForFunction(() => !!window.__lc?.doc(), null, { timeout: 30000 });

let browser;
try {
  await waitForServer();
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));

  console.log('Addresses');
  await page.goto(at('mix'));
  await isMix(page);
  check(where(page) === at('mix') && (await page.title()) === 'PhotoCircle Mix', `Mix is the page at the root of its own address (${page.url()})`);
  await page.goto(at('logo'));
  await isLogo(page);
  check(page.url() === at('logo') && /LogoCircle/.test(await page.title()), `LogoCircle is the page at the root of its own (${page.url()})`);
  // Each other way in is sent on (a temporary redirect, answered by the Worker before any page loads).
  for (const [from, to] of [
    [at('logo', '/photo'), at('mix')],
    [at('logo', '/photo?v=a'), at('mix', '/?v=a')],
    [at('mix', '/photo'), at('mix')],
    [at('photo'), at('mix')],
    [at('photos'), at('mix')],
    [at('photo', '/photo/'), at('mix')],
    [at('photocircle', '/photo'), at('mix')],
    [at('logocircle'), at('logo')],
  ]) {
    const r = await ask(from);
    const short = (u) => u.replace(/^http:\/\//, '').replace(`:${PORT}`, '');
    check(r.status === 302 && r.location === to, `${short(from)} leads to ${short(to)} (${r.status})`);
  }
  await page.goto(at('logo', '/photo'));
  await isMix(page);
  check(where(page) === at('mix'), 'and a browser following it lands on Mix');
  // A path with no page of its own leads to the app at that address (the Worker sends it to the root).
  await page.goto(at('mix', '/nothing-here'));
  await isMix(page);
  check(where(page) === at('mix'), "an unknown path on Mix's address ends at Mix, not at LogoCircle");

  console.log('Offline worker');
  await page.goto(at('logo'));
  await isLogo(page);
  await page.waitForFunction(() => navigator.serviceWorker.getRegistrations().then((r) => r.length > 0), null, { timeout: 30000 }).catch(() => undefined);
  const onLogo = await page.evaluate(() => navigator.serviceWorker.getRegistrations().then((r) => r.length));
  await page.goto(at('mix'));
  await isMix(page);
  await settle(page, 1500);
  const onMix = await page.evaluate(() => navigator.serviceWorker.getRegistrations().then((r) => r.length));
  check(onLogo === 1 && onMix === 0, `LogoCircle keeps itself for offline use on its own address (${onLogo}), and never on Mix's (${onMix})`);
  // Come back a second time: Mix's root must still be Mix (an offline worker there would answer with LogoCircle).
  await page.goto(at('mix'));
  await isMix(page);
  check((await page.title()) === 'PhotoCircle Mix', "a second visit to Mix's address is still Mix");

  console.log('Between the two');
  await page.goto(at('logo'));
  await isLogo(page);
  // Something worth saving: LogoCircle keeps the logo on the canvas by itself.
  await page.waitForFunction(() => indexedDB.databases().then((d) => d.length > 0), null, { timeout: 15000 }).catch(() => undefined);
  await settle(page, 1500);
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByText('PhotoCircle Mix (experimental)').click();
  await isMix(page);
  check(where(page) === at('mix'), "LogoCircle's menu opens Mix at Mix's address");
  await page.getByRole('button', { name: 'Menu' }).click();
  await page.getByText('Back to LogoCircle').click();
  await isLogo(page);
  check(page.url() === at('logo'), "and Mix's menu goes back to LogoCircle's");
  const saved = await page.evaluate(() => window.__lc.doc().id);
  const logoStores = await page.evaluate(() => indexedDB.databases().then((d) => d.map((x) => x.name)));
  // Storage that stops answering (it happens to a page a phone put aside and brought back) must not
  // hold the way to Mix shut: the button used to wait for the save, and so did nothing at all.
  await page.evaluate(() => {
    IDBDatabase.prototype.transaction = function () {
      const tx = {};
      tx.objectStore = () => ({ put: () => ({}), get: () => ({}), delete: () => ({}), transaction: tx });
      return tx;
    };
  });
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByText('PhotoCircle Mix (experimental)').click();
  const out = await page
    .waitForURL((u) => u.origin === new URL(at('mix')).origin, { timeout: 6000 })
    .then(
      () => true,
      () => false,
    );
  check(out, 'the way to Mix still works when saving never finishes');

  console.log('Logos, through the hidden frame');
  await page.goto(at('mix'));
  await isMix(page);
  const own = await page.evaluate(() => indexedDB.databases().then((d) => d.map((x) => x.name)));
  const b64 = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 800;
    c.height = 600;
    const g = c.getContext('2d');
    g.fillStyle = '#5aa7e8';
    g.fillRect(0, 0, 800, 600);
    return c.toDataURL('image/jpeg', 0.9).split(',')[1];
  });
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Add photos' }).click()]);
  await chooser.setFiles([{ name: 'sky.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(b64, 'base64') }]);
  await page.waitForFunction(() => window.__pcm.mix().screen === 'editor' && !window.__pcm.mix().busy);
  // A wide window has a Logo button in the dock; a narrower one has it under Add.
  const dock = page.getByRole('toolbar', { name: 'Tools' });
  if (await dock.getByRole('button', { name: 'Logo', exact: true }).count()) await dock.getByRole('button', { name: 'Logo', exact: true }).click();
  else {
    await dock.getByRole('button', { name: 'Add', exact: true }).hover();
    await page.getByRole('menuitem', { name: 'Logo', exact: true }).click();
  }
  await page
    .locator('.pmm-logo')
    .first()
    .waitFor({ timeout: 15000 })
    .catch(() => undefined);
  const offered = await page.locator('.pmm-logo').count();
  const framed = await page.evaluate(() => [...document.querySelectorAll('iframe')].map((f) => f.src));
  check(
    offered >= 1 && framed.length === 1 && framed[0] === `http://logo.kuro.localhost:8797/bridge`,
    `Mix lists the logos saved at LogoCircle's address (${offered}), asked for through one unseen frame`,
  );
  await page.screenshot({ path: join(shots, 'logos.png') });
  await page.locator('.pmm-logo').first().click();
  await page.waitForFunction(() => window.__pcm.doc().layers.length === 2 && !window.__pcm.mix().busy, null, { timeout: 30000 }).catch(() => undefined);
  const added = await page.evaluate(() => window.__pcm.doc().layers.map((l) => `${l.kind} ${l.w}x${l.h}`));
  check(added.length === 2 && added[1].startsWith('logo '), `and one of them comes in as a layer (${added.join(', ')}; LogoCircle's was ${saved})`);
  check(logoStores.length > 0 && !own.some((n) => logoStores.includes(n)), `each address keeps its own saved work (LogoCircle's: ${logoStores.join(', ')}; Mix's: ${own.join(', ') || 'nothing yet'})`);
  // The frame answers Mix's address only.
  await page.goto(`http://127.0.0.1:${PORT}/privacy`);
  const stranger = await page.evaluate(
    (src) =>
      new Promise((resolve) => {
        const f = document.createElement('iframe');
        f.hidden = true;
        let heard = false;
        addEventListener('message', (e) => {
          if (e.data?.lc === 'logos') heard = true;
        });
        f.onload = () => {
          f.contentWindow.postMessage({ lc: 'logos', id: 1, ask: 'list' }, '*');
          setTimeout(() => resolve(heard), 1500);
        };
        f.src = src;
        document.body.appendChild(f);
      }),
    at('logo', '/bridge'),
  );
  check(stranger === false, "the frame answers nobody but Mix's own address");

  console.log('One look for both');
  await page.goto(at('logo'));
  await isLogo(page);
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByText('Settings', { exact: true }).click();
  await page.getByRole('radio', { name: 'Dark', exact: true }).click();
  await settle(page);
  const cookie = (await context.cookies()).find((c) => c.name === 'lc.look');
  check(cookie?.value === 'dark.auto' && cookie.domain.replace(/^\./, '') === 'kuro.localhost', `choosing Dark in LogoCircle is kept for the whole site (${cookie?.value} for ${cookie?.domain})`);
  await page.goto(at('mix'));
  await isMix(page);
  check((await page.evaluate(() => document.documentElement.dataset.theme)) === 'dark', 'and Mix opens dark too');

  // A phone, quickly: the same addresses.
  const phone = await browser.newContext({ ...devices['iPhone 13'] });
  const p2 = await phone.newPage();
  await p2.goto(at('photo'));
  await isMix(p2);
  check(where(p2) === at('mix'), 'on a phone, another name for Mix leads to its address');
  await phone.close();

  check(errors.length === 0, `no errors on the pages${errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''}`);
} catch (e) {
  console.log('  FAIL', e.message.split('\n').slice(0, 6).join('\n'));
  failures++;
} finally {
  await browser?.close();
  stop();
}
console.log(failures ? `${failures} failed (${checks} checks)` : `${checks} of ${checks} checks passed. Screenshots: ${shots}`);
process.exit(failures ? 1 : 0);
