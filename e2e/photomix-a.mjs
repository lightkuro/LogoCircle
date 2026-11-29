// End-to-end test for Photo Mix, version A: two generated photos are cut out, styled, cleaned up,
// cropped, exported and found again after a reload, on a desktop and a phone viewport.
//
//   npm run build && node e2e/photomix-a.mjs
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');

const here = dirname(fileURLToPath(import.meta.url));
const shots = process.env.E2E_SHOTS || join(here, 'shots', 'photomix-a');
mkdirSync(shots, { recursive: true });
const PORT = Number(process.env.E2E_PORT) || 4192;
const BASE = `http://localhost:${PORT}`;

let failures = 0;
const check = (ok, what) => {
  console.log(`${ok ? '  ok  ' : '  FAIL'} ${what}`);
  if (!ok) failures++;
};

const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { cwd: join(here, '..'), stdio: 'ignore' });
for (let i = 0; i < 80; i++) {
  try {
    if ((await fetch(`${BASE}/photo`)).ok) break;
  } catch {
    /* not up yet */
  }
  await new Promise((r) => setTimeout(r, 250));
}

/** A PNG made in the page: a gradient with noise, an orange disc and a blue box. */
async function photo(page, kind) {
  const url = await page.evaluate((kind) => {
    const c = document.createElement('canvas');
    c.width = 1200;
    c.height = 800;
    const g = c.getContext('2d');
    const bg = g.createLinearGradient(0, 0, 1200, 800);
    bg.addColorStop(0, kind === 'a' ? '#8fb7d9' : '#6fa86b');
    bg.addColorStop(1, kind === 'a' ? '#3f6d92' : '#2f5b3a');
    g.fillStyle = bg;
    g.fillRect(0, 0, 1200, 800);
    for (let i = 0; i < 6000; i++) {
      g.fillStyle = `rgba(255,255,255,${Math.random() * 0.12})`;
      g.fillRect(Math.random() * 1200, Math.random() * 800, 3, 3);
    }
    if (kind === 'a') {
      g.fillStyle = '#2346d8';
      g.fillRect(820, 140, 200, 160);
    } else {
      g.fillStyle = '#e8792a';
      g.beginPath();
      g.arc(600, 400, 220, 0, Math.PI * 2);
      g.fill();
    }
    return c.toDataURL('image/png');
  }, kind);
  return { name: kind === 'a' ? 'lake.png' : 'ball.png', mimeType: 'image/png', buffer: Buffer.from(url.split(',')[1], 'base64') };
}

const state = (page) =>
  page.evaluate(() => {
    const s = window.__pma.state();
    return { project: s.project, selected: s.selected, tool: s.tool, view: s.view, busy: s.busy, past: s.past.length };
  });

/** Screen point of a canvas point. */
const screen = (s, x, y) => ({ x: s.view.x + x * s.view.zoom, y: s.view.y + y * s.view.zoom });

async function addPhoto(page, file, opener) {
  const chooser = page.waitForEvent('filechooser');
  await opener();
  await (await chooser).setFiles(file);
}

async function waitIdle(page, timeout = 60000) {
  await page.waitForFunction(() => !window.__pma.state().busy, null, { timeout });
}

async function desktop(browser) {
  console.log('desktop');
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log('  pageerror', e.message));
  page.on('console', (m) => m.type() === 'error' && console.log('  console', m.text().slice(0, 300)));
  // a logo to bring in later: name LogoCircle's starter design, which saves it to My logos
  await page.goto(`${BASE}/`);
  await page.waitForFunction(() => !!window.__lc);
  await page.waitForTimeout(800);
  await page.evaluate(() => window.__lc.commit({ ...window.__lc.doc(), name: 'Test logo', updatedAt: Date.now() }));
  await page.waitForTimeout(1200);
  // the way in: LogoCircle's menu, in Advanced mode only
  await page.getByRole('button', { name: 'Menu' }).click();
  check(!(await page.getByText('Photo Mix (experimental)').isVisible()), 'Classic mode has no Photo Mix in the menu');
  await page.keyboard.press('Escape');
  await page.getByRole('radio', { name: 'Advanced' }).click();
  await page.getByRole('button', { name: 'Menu' }).click();
  await page.getByText('Photo Mix (experimental)').click();
  await page.waitForURL(/\/photo/);
  check(true, 'Advanced mode menu opens Photo Mix');
  await page.goto(`${BASE}/photo?v=a`);
  await page.getByRole('heading', { name: 'Photo Mix' }).waitFor();
  await page.screenshot({ path: join(shots, 'd0-empty.png') });
  check(await page.getByRole('button', { name: 'Add photos' }).isVisible(), 'empty start offers Add photos');

  await addPhoto(page, await photo(page, 'a'), () => page.getByRole('button', { name: 'Add photos' }).click());
  await page.waitForFunction(() => window.__pma.state().project?.layers.length === 1);
  let s = await state(page);
  check(s.project.width === 1200 && s.project.height === 800, 'the first photo sets the canvas size');

  await addPhoto(page, await photo(page, 'b'), async () => {
    await page.getByRole('button', { name: 'Add a layer' }).click();
    await page
      .getByRole('menuitem', { name: 'Photo' })
      .or(page.getByText('Photo', { exact: true }))
      .first()
      .click();
  });
  await page.waitForFunction(() => window.__pma.state().project?.layers.length === 2);
  s = await state(page);
  const top = s.project.layers[1];
  check(s.selected === top.id && top.scale < 1, 'the second photo comes in smaller, on top, selected');
  await page.screenshot({ path: join(shots, 'd1-two-photos.png') });

  // smart cut-out: tap the ball
  await page.getByRole('button', { name: 'Cut out' }).click();
  await page.evaluate(() => window.__pma.smartReady());
  await waitIdle(page);
  const ballCentre = screen(s, top.x, top.y);
  await page.mouse.click(ballCentre.x, ballCentre.y);
  await page.waitForFunction(() => window.__pma.state().project.layers[1].mask, null, { timeout: 90000 });
  await waitIdle(page);
  const cov = await page.evaluate(() => {
    const l = window.__pma.state().project.layers[1];
    const m = window.__pma.mask(l.mask);
    let inside = 0;
    let nIn = 0;
    let outside = 0;
    let nOut = 0;
    for (let y = 0; y < m.h; y += 4)
      for (let x = 0; x < m.w; x += 4) {
        const d = Math.hypot(x - 600, y - 400);
        const v = m.data[y * m.w + x] > 128;
        if (d < 200) {
          nIn++;
          if (v) inside++;
        } else if (d > 240) {
          nOut++;
          if (v) outside++;
        }
      }
    return { inside: inside / nIn, outside: outside / nOut };
  });
  check(cov.inside > 0.95 && cov.outside < 0.03, `smart cut-out keeps the ball (${(cov.inside * 100).toFixed(1)}% in, ${(cov.outside * 100).toFixed(1)}% out)`);
  await page.screenshot({ path: join(shots, 'd2-cut-out.png') });

  // a softer edge
  const soft = page.getByRole('slider', { name: 'Soft edge' });
  await soft.focus();
  for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight');
  s = await state(page);
  check(s.project.layers[1].feather === 6, 'Soft edge softens the cut-out');

  // a look and an adjustment
  await page.getByRole('button', { name: 'Looks' }).click();
  await page.getByRole('button', { name: 'Mono' }).click();
  s = await state(page);
  check(s.project.layers[1].look === 'mono', 'Looks: Mono applies');
  const px = await page.evaluate(() => window.__pma.pixel(600, 400));
  check(Math.abs(px[0] - px[2]) < 6, 'the ball turned grey');
  await page.getByRole('button', { name: 'Adjust', exact: true }).click();
  await page.getByRole('textbox', { name: 'Exposure value' }).fill('40');
  await page.keyboard.press('Enter');
  s = await state(page);
  check(s.project.layers[1].adjust.exposure === 40, 'Adjust: exposure set by typing');
  await page.screenshot({ path: join(shots, 'd3-look-adjust.png') });

  // painted adjustment: only where painted
  await page.getByRole('radio', { name: 'Painted' }).click();
  s = await state(page);
  check(!!s.project.layers[1].adjustMask && s.tool === 'adjust', 'Painted: adjustments wait to be painted on');
  const p0 = screen(s, top.x - 120 * top.scale, top.y);
  await page.mouse.move(p0.x, p0.y);
  await page.mouse.down();
  await page.mouse.move(p0.x + 60, p0.y + 10, { steps: 6 });
  await page.mouse.up();
  const painted = await page.evaluate(() => {
    const l = window.__pma.state().project.layers[1];
    const m = window.__pma.mask(l.adjustMask);
    return m.data.reduce((n, v) => n + (v > 100 ? 1 : 0), 0);
  });
  check(painted > 500, 'brushing paints where the look applies');
  await page.getByRole('radio', { name: 'Everywhere' }).click();

  // fill: remove the blue box from the bottom photo
  await page.getByRole('button', { name: /^lake/ }).click();
  await page.getByRole('button', { name: 'Fill', exact: true }).click();
  s = await state(page);
  const bottom = s.project.layers[0];
  check(s.selected === bottom.id, 'tapping a layer in the list selects it');
  const a = screen(s, 830, 150);
  const b = screen(s, 1010, 290);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  for (let row = 0; row <= 6; row++) {
    const y = a.y + ((b.y - a.y) * row) / 6;
    await page.mouse.move(row % 2 ? a.x : b.x, y, { steps: 8 });
  }
  await page.mouse.up();
  await page.waitForFunction(() => window.__pma.state().project.layers[0].patches.length === 1, null, { timeout: 60000 });
  await waitIdle(page);
  const blue = await page.evaluate(() => window.__pma.pixel(920, 220));
  check(blue[2] - blue[0] < 120 && !(blue[0] < 60 && blue[2] > 180), `Fill removed the blue box (now ${blue.slice(0, 3)})`);
  await page.screenshot({ path: join(shots, 'd4-fill.png') });

  // blend mode
  await page.getByRole('button', { name: /^ball/ }).click();
  await page.getByRole('button', { name: 'Blend', exact: true }).click();
  await page.getByRole('button', { name: 'Multiply' }).click();
  s = await state(page);
  check(s.project.layers[1].blend === 'multiply', 'Blend: Multiply');

  // crop to a square, undo, redo
  await page.getByRole('button', { name: 'Crop' }).click();
  await page.getByRole('button', { name: 'Square' }).click();
  await page.screenshot({ path: join(shots, 'd5-crop.png') });
  await page.getByRole('button', { name: 'Crop', exact: true }).last().click();
  s = await state(page);
  check(s.project.width === 800 && s.project.height === 800, 'crop to a square');
  await page.keyboard.press('Control+z');
  s = await state(page);
  check(s.project.width === 1200, 'undo puts the size back');
  await page.keyboard.press('Control+Shift+z');
  s = await state(page);
  check(s.project.width === 800, 'redo crops again');

  // a logo from LogoCircle
  await page.getByRole('button', { name: 'Add a layer' }).click();
  await page.getByText('Logo from My logos').click();
  const card = page.locator('.pma-card-open').first();
  await card.waitFor({ timeout: 5000 }).catch(async () => {
    await page.screenshot({ path: join(shots, 'dx-logos.png') });
    console.log('  logos sheet:', await page.evaluate(() => document.querySelector('.sheet-body')?.textContent));
  });
  await card.click();
  await page.waitForFunction(() => window.__pma.state().project.layers.length === 3);
  s = await state(page);
  check(s.project.layers[2].kind === 'logo', 'a LogoCircle logo comes in as a layer');
  await page.getByRole('button', { name: 'Move', exact: true }).click();
  await page.screenshot({ path: join(shots, 'd6-logo.png') });

  // drag the logo
  s = await state(page);
  const logo = s.project.layers[2];
  const c0 = screen(s, logo.x, logo.y);
  await page.mouse.move(c0.x, c0.y);
  await page.mouse.down();
  await page.mouse.move(c0.x + 80, c0.y + 40, { steps: 5 });
  await page.mouse.up();
  const moved = (await state(page)).project.layers.find((l) => l.id === logo.id);
  check(Math.abs(moved.x - logo.x) > 20, 'dragging moves the layer');

  // export
  await page.getByRole('button', { name: 'Export' }).click();
  await page.getByRole('radio', { name: 'PNG' }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download' }).click();
  const file = await download;
  check(/\.png$/.test(file.suggestedFilename()), `exports ${file.suggestedFilename()}`);
  await page.keyboard.press('Escape');

  // still there after a reload
  await page.waitForTimeout(1200);
  await page.reload();
  await page.waitForFunction(() => window.__pma.state().project?.layers.length === 3, null, { timeout: 10000 });
  s = await state(page);
  check(s.project.layers[0].patches.length === 1 && !!s.project.layers[1].mask && s.project.width === 800, 'the mix is back after a reload, with its cut-out and fill');
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(shots, 'd7-reloaded.png') });

  // the version switch
  await page.getByRole('radio', { name: 'B' }).click();
  await page.waitForFunction(() => document.documentElement.dataset.pmVersion === 'b');
  check(new URL(page.url()).searchParams.get('v') === 'b', 'the A/B switch changes version');
  await page.getByRole('radio', { name: 'A' }).click();
  await page.waitForFunction(() => document.documentElement.dataset.pmVersion === 'a');
  await context.close();
}

async function phone(browser) {
  console.log('phone');
  const context = await browser.newContext({ ...devices['iPhone 13'] });
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log('  pageerror', e.message));
  await page.goto(`${BASE}/photo?v=a`);
  await page.getByRole('heading', { name: 'Photo Mix' }).waitFor();
  await page.screenshot({ path: join(shots, 'p0-empty.png') });
  await addPhoto(page, await photo(page, 'a'), () => page.getByRole('button', { name: 'Add photos' }).click());
  await page.waitForFunction(() => window.__pma.state().project?.layers.length === 1);
  await addPhoto(page, await photo(page, 'b'), async () => {
    await page.getByRole('button', { name: 'Add a layer' }).tap();
    await page.getByText('Photo', { exact: true }).tap();
  });
  await page.waitForFunction(() => window.__pma.state().project?.layers.length === 2);
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(shots, 'p1-two-photos.png') });

  // nothing overlaps: the dock fits, the layers sit clear of the top bar
  const dock = await page.locator('.pma-dock').boundingBox();
  const vp = page.viewportSize();
  check(dock && dock.x >= 0 && dock.x + dock.width <= vp.width, 'the dock fits the phone');
  const layers = await page.locator('.pma-layers').boundingBox();
  const topBar = await page.locator('.pma-top').boundingBox();
  check(layers.y >= topBar.y + topBar.height, 'the layer list is below the top bar');

  // brush cut-out with a finger
  await page.getByRole('button', { name: 'Cut out' }).tap();
  await page.getByRole('radio', { name: 'Brush' }).tap();
  const s = await state(page);
  const top = s.project.layers[1];
  const c = screen(s, top.x, top.y);
  const cdp = await context.newCDPSession(page);
  const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  await touch('touchStart', c.x - 40, c.y);
  for (let i = 1; i <= 8; i++) await touch('touchMove', c.x - 40 + i * 10, c.y + i * 2);
  await touch('touchEnd');
  await page.waitForFunction(() => !!window.__pma.state().project.layers[1].mask, null, { timeout: 5000 }).catch(() => {});
  check(!!(await state(page)).project.layers[1].mask, 'a finger paints a cut-out');
  await page.screenshot({ path: join(shots, 'p2-brush.png') });

  // two fingers zoom the view, and leave the cut-out alone
  const before = (await state(page)).view.zoom;
  const pastBefore = (await state(page)).past;
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [
      { x: c.x - 30, y: c.y, id: 1 },
      { x: c.x + 30, y: c.y, id: 2 },
    ],
  });
  for (let i = 1; i <= 6; i++)
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [
        { x: c.x - 30 - i * 12, y: c.y, id: 1 },
        { x: c.x + 30 + i * 12, y: c.y, id: 2 },
      ],
    });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  const after = await state(page);
  check(after.view.zoom > before * 1.5 && after.past === pastBefore, 'pinch zooms without painting');

  await page.getByRole('button', { name: 'Looks' }).tap();
  await page.screenshot({ path: join(shots, 'p3-looks.png') });
  await page.getByRole('button', { name: 'Adjust', exact: true }).tap();
  await page.screenshot({ path: join(shots, 'p4-adjust.png') });
  await page.getByRole('button', { name: 'Menu' }).tap();
  await page.waitForTimeout(350);
  await page.screenshot({ path: join(shots, 'p5-menu.png') });
  await context.close();
}

const browser = await chromium.launch();
try {
  const only = process.env.E2E_ONLY;
  if (!only || only === 'desktop') await desktop(browser);
  if (!only || only === 'phone') await phone(browser);
} catch (e) {
  console.log('  FAIL', e.message);
  failures++;
} finally {
  await browser.close();
  server.kill();
}
console.log(failures ? `${failures} failed` : 'all passed');
process.exit(failures ? 1 : 0);
