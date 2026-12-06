// When something goes wrong at start, both apps say so and offer a way on, instead of a blank,
// dark page. Run after `npm run build`: node e2e/recovery.mjs
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const here = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.E2E_PORT) || 4183;
const BASE = `http://localhost:${PORT}`;

let failures = 0;
const check = (ok, what) => {
  console.log(`${ok ? '  ok  ' : '  FAIL'} ${what}`);
  if (!ok) failures++;
};

async function waitForServer() {
  for (let i = 0; i < 80; i++) {
    try {
      if ((await fetch(BASE)).ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('preview server did not start');
}

const alertText = (page) => page.locator('[role="alert"]').first().innerText({ timeout: 15000 });

async function logoCircle(browser) {
  console.log('LogoCircle');
  const ctx = await browser.newContext({ colorScheme: 'dark' });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/`);
  await page.waitForFunction(() => window.__lc && document.querySelector('.stage-svg'));
  // A logo that cannot be drawn: before, the whole page went blank and stayed so after a reload.
  await page.evaluate(() => {
    const doc = window.__lc.doc();
    window.__lc.commit({ ...doc, name: 'Broken', shapes: [{ id: 'x', fill: 0, rings: 'not a list' }] });
  });
  const text = await alertText(page);
  check(/LogoCircle hit a problem/.test(text) && /still saved/.test(text), `a drawing error shows what happened (“${text.split('\n')[0]}”)`);
  check(await page.getByRole('button', { name: 'Reload' }).isVisible(), 'and offers Reload');
  // A logo stored like that opens again on every reload. (Autosave does not store this one, as its preview
  // fails too, so store it directly.)
  await page.evaluate(
    (doc) =>
      new Promise((done, fail) => {
        const open = indexedDB.open('logocircle');
        open.onerror = () => fail(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction('kv', 'readwrite');
          tx.objectStore('kv').put(doc, `doc:${doc.id}`);
          tx.objectStore('kv').put(doc.id, 'current');
          tx.oncomplete = () => done();
          tx.onerror = () => fail(tx.error);
        };
      }),
    await page.evaluate(() => ({ ...window.__lc.doc(), name: 'Broken', shapes: [{ id: 'x', fill: 0, rings: 'not a list' }] })),
  );
  await page.reload();
  check(/LogoCircle hit a problem/.test(await alertText(page)), 'after a reload the same logo fails the same way, and says so');
  await page.getByRole('button', { name: 'Open a blank logo' }).click();
  await page.waitForFunction(() => window.__lc && document.querySelector('.stage-svg'));
  const fresh = await page.evaluate(() => ({ shapes: window.__lc.doc().shapes.length, name: window.__lc.doc().name, alert: !!document.querySelector('.crash') }));
  check(!fresh.alert && fresh.shapes === 0 && fresh.name !== 'Broken', 'Open a blank logo starts on a blank logo');
  await page.waitForTimeout(1000);
  await page.reload();
  await page.waitForFunction(() => window.__lc && document.querySelector('.stage-svg'));
  check(!(await page.locator('.crash').count()), 'and a reload then stays on it');
  await ctx.close();

  // The page's own files do not load.
  const ctx2 = await browser.newContext({ colorScheme: 'dark', serviceWorkers: 'block' });
  const page2 = await ctx2.newPage();
  await page2.route(/\/assets\/main-.*\.js$/, (r) => r.abort());
  const t0 = Date.now();
  await page2.goto(`${BASE}/`);
  const note = await alertText(page2);
  check(/LogoCircle did not load/.test(note), `files that do not load are named, not a blank page (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  check((await page2.getByRole('button', { name: 'Load a fresh copy' }).count()) === 1, 'with Load a fresh copy');
  await page2.unroute(/\/assets\/main-.*\.js$/);
  await page2.getByRole('button', { name: 'Load a fresh copy' }).click();
  await page2.waitForFunction(() => window.__lc && document.querySelector('.stage-svg'), null, { timeout: 15000 });
  check(true, 'which then loads the app');
  await ctx2.close();
}

async function mix(browser) {
  console.log('PhotoCircle Mix');
  const ctx = await browser.newContext({ colorScheme: 'dark' });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/photo`);
  await page.waitForFunction(() => window.__pcm && window.__pcm.mix().screen !== 'loading');
  // A mix whose layer cannot be drawn, open in the editor.
  await page.evaluate(() => {
    const now = Date.now();
    const broken = { v: 1, id: 'p-broken', name: 'Broken', w: 1600, h: 1200, crop: null, layers: 'not a list', createdAt: now, updatedAt: now };
    window.__pcm.set({ screen: 'editor', hist: { past: [], present: broken, future: [], held: null }, sel: null, tool: null, sheet: null, pending: null });
  });
  const text = await alertText(page);
  check(/PhotoCircle Mix hit a problem/.test(text), `a drawing error shows what happened (“${text.split('\n')[0]}”)`);
  await page.getByRole('button', { name: 'Go to the start screen' }).click();
  await page.waitForFunction(() => window.__pcm && window.__pcm.mix().screen !== 'loading');
  const after = await page.evaluate(() => ({ screen: window.__pcm.mix().screen, alert: !!document.querySelector('.crash') }));
  check(!after.alert && after.screen === 'start', `Go to the start screen does (${after.screen})`);
  await ctx.close();

  const ctx2 = await browser.newContext({ colorScheme: 'dark' });
  const page2 = await ctx2.newPage();
  await page2.route(/\/assets\/photo-.*\.js$/, (r) => r.abort());
  await page2.goto(`${BASE}/photo`);
  const note = await alertText(page2);
  check(
    /PhotoCircle Mix did not load/.test(note) && (await page2.getByRole('button', { name: 'Load a fresh copy' }).count()) === 0,
    'files that do not load are named; Mix keeps its downloads (no fresh copy)',
  );
  await ctx2.close();
}

const server = spawn(process.execPath, [join(here, '..', 'node_modules', 'vite', 'bin', 'vite.js'), 'preview', '--port', String(PORT), '--strictPort'], { stdio: 'ignore', cwd: join(here, '..') });
let browser;
try {
  await waitForServer();
  browser = await chromium.launch();
  await logoCircle(browser);
  await mix(browser);
} catch (e) {
  console.log('  FAIL', e.message.split('\n')[0]);
  failures++;
} finally {
  await browser?.close();
  server.kill();
}
console.log(failures ? `${failures} failed` : 'all passed');
process.exit(failures ? 1 : 0);
