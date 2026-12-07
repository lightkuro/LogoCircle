// End-to-end run of PhotoCircle Mix, the main version: a real flow on a desktop and on a phone,
// with actual on-device cut-outs (Smart brush, Smart lasso, Review first), a fill, an export and a reload.
//
//   npm run build && node e2e/photomix-main.mjs
//
// Serves the build with `vite preview` on port 4290 (set E2E_URL to use a server that is
// already running). Screenshots go to E2E_SHOTS, or e2e/shots/photomix-main.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');

const here = dirname(fileURLToPath(import.meta.url));
const shots = process.env.E2E_SHOTS || join(here, 'shots', 'photomix-main');
mkdirSync(shots, { recursive: true });
const PORT = 4293;
const BASE = process.env.E2E_URL || `http://localhost:${PORT}`;

let failures = 0;
let checks = 0;
const check = (ok, what) => {
  checks++;
  console.log(`${ok ? '  ok  ' : '  FAIL'} ${what}`);
  if (!ok) failures++;
};
const near = (a, b, tol) => Math.abs(a - b) <= tol;

async function waitForServer() {
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(`${BASE}/photo`)).ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('preview server did not start');
}

// --- Test pictures, drawn in the browser ----------------------------------------------------

/** A beach: sky, sea, sand, a big orange ball (to cut out) and a small dark rock (to fill away). */
async function makeBeach(page, w, h, type = 'image/jpeg') {
  const b64 = await page.evaluate(
    ([w, h, type]) => {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const g = c.getContext('2d');
      const sky = g.createLinearGradient(0, 0, 0, h * 0.5);
      sky.addColorStop(0, '#5aa7e8');
      sky.addColorStop(1, '#bfe0f7');
      g.fillStyle = sky;
      g.fillRect(0, 0, w, h * 0.5);
      g.fillStyle = '#2f7fb5';
      g.fillRect(0, h * 0.5, w, h * 0.14);
      const sand = g.createLinearGradient(0, h * 0.64, 0, h);
      sand.addColorStop(0, '#e9d3a0');
      sand.addColorStop(1, '#d9bd82');
      g.fillStyle = sand;
      g.fillRect(0, h * 0.64, w, h * 0.36);
      // a little grain, so the fill has texture to borrow
      for (let i = 0; i < (w * h) / 900; i++) {
        g.fillStyle = `rgba(120, 90, 40, ${0.05 + ((i * 37) % 10) / 100})`;
        g.fillRect((i * 7919) % w, h * 0.64 + ((i * 104729) % (h * 0.36)), 3, 2);
      }
      // the ball
      const r = h * 0.17;
      const ball = g.createRadialGradient(w * 0.36 - r * 0.3, h * 0.6 - r * 0.3, r * 0.1, w * 0.36, h * 0.6, r);
      ball.addColorStop(0, '#ffb35c');
      ball.addColorStop(1, '#e2571c');
      g.fillStyle = ball;
      g.beginPath();
      g.arc(w * 0.36, h * 0.6, r, 0, Math.PI * 2);
      g.fill();
      // the rock
      g.fillStyle = '#2a2622';
      g.beginPath();
      g.ellipse(w * 0.78, h * 0.82, w * 0.028, h * 0.022, 0, 0, Math.PI * 2);
      g.fill();
      return c.toDataURL(type, 0.92).split(',')[1];
    },
    [w, h, type],
  );
  return Buffer.from(b64, 'base64');
}

/** A flower on green: red petals round a yellow middle. */
async function makeFlower(page, w, h) {
  const b64 = await page.evaluate(
    ([w, h]) => {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const g = c.getContext('2d');
      g.fillStyle = '#3f8f4f';
      g.fillRect(0, 0, w, h);
      for (let i = 0; i < 400; i++) {
        g.fillStyle = i % 2 ? '#357d44' : '#4a9d5a';
        g.fillRect((i * 7919) % w, (i * 104729) % h, 14, 5);
      }
      g.fillStyle = '#d7263d';
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2;
        g.beginPath();
        g.ellipse(w / 2 + Math.cos(a) * w * 0.17, h / 2 + Math.sin(a) * h * 0.17, w * 0.12, h * 0.085, a, 0, Math.PI * 2);
        g.fill();
      }
      g.fillStyle = '#f6c945';
      g.beginPath();
      g.arc(w / 2, h / 2, w * 0.1, 0, Math.PI * 2);
      g.fill();
      return c.toDataURL('image/png').split(',')[1];
    },
    [w, h],
  );
  return Buffer.from(b64, 'base64');
}

// --- Helpers that look inside the page --------------------------------------------------------

const snap = (page, name) => page.screenshot({ path: join(shots, `${name}.png`) });
const state = (page) =>
  page.evaluate(() => {
    const s = window.__pcm.mix();
    const d = s.hist?.present ?? null;
    return {
      screen: s.screen,
      tool: s.tool,
      sel: s.sel,
      busy: !!s.busy,
      ai: s.ai,
      view: s.view,
      undo: s.hist?.past.length ?? 0,
      redo: s.hist?.future.length ?? 0,
      doc: d,
      projects: s.projects.length,
    };
  });
const idle = (page, timeout = 60000) => page.waitForFunction(() => !window.__pcm.mix().busy, null, { timeout });
const layerOf = async (page, i) => (await state(page)).doc.layers[i];

/** Screen position of a point given as a fraction (0 to 1) across a layer's own picture. */
const layerPoint = (page, layerId, u, v) =>
  page.evaluate(
    ([id, u, v]) => {
      const s = window.__pcm.mix();
      const l = s.hist.present.layers.find((x) => x.id === id);
      const cos = Math.cos(l.rot);
      const sin = Math.sin(l.rot);
      const sx = l.scale * (l.flipX ? -1 : 1);
      const sy = l.scale * (l.flipY ? -1 : 1);
      const px = (u - 0.5) * l.w;
      const py = (v - 0.5) * l.h;
      const x = l.x + cos * sx * px - sin * sy * py;
      const y = l.y + sin * sx * px + cos * sy * py;
      const r = document.querySelector('.pmm-stage').getBoundingClientRect();
      return { x: r.left + x * s.view.k + s.view.x, y: r.top + y * s.view.k + s.view.y };
    },
    [layerId, u, v],
  );

/** Share of a stored mask that is kept, and whether given spots (fractions) are kept. */
const maskInfo = (page, maskId, spots = []) =>
  page.evaluate(
    async ([id, spots]) => {
      const c = await window.__pcm.ensureAsset(id);
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let kept = 0;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 127) kept++;
      return { share: kept / (c.width * c.height), at: spots.map(([u, v]) => d[(Math.floor(v * c.height) * c.width + Math.floor(u * c.width)) * 4 + 3]) };
    },
    [maskId, spots],
  );

/** Average colour of a small square of a stored photo, centred on a fraction across it. */
const photoColour = (page, assetId, u, v) =>
  page.evaluate(
    async ([id, u, v]) => {
      const c = await window.__pcm.ensureAsset(id);
      const d = c.getContext('2d').getImageData(Math.round(u * c.width) - 4, Math.round(v * c.height) - 4, 9, 9).data;
      const sum = [0, 0, 0];
      for (let i = 0; i < d.length; i += 4) for (let k = 0; k < 3; k++) sum[k] += d[i + k];
      return sum.map((x) => Math.round(x / (d.length / 4)));
    },
    [assetId, u, v],
  );

/** Size and a few pixels of a saved picture file. */
const readPicture = (page, buffer, type, spots = []) =>
  page.evaluate(
    async ([b64, type, spots]) => {
      const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
      const bmp = await createImageBitmap(new Blob([bytes], { type }));
      const c = document.createElement('canvas');
      c.width = bmp.width;
      c.height = bmp.height;
      const g = c.getContext('2d');
      g.drawImage(bmp, 0, 0);
      return { w: bmp.width, h: bmp.height, at: spots.map(([u, v]) => [...g.getImageData(Math.floor(u * bmp.width), Math.floor(v * bmp.height), 1, 1).data]) };
    },
    [buffer.toString('base64'), type, spots],
  );

async function choose(page, trigger, files) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), trigger()]);
  await chooser.setFiles(files);
  await page.waitForFunction(() => window.__pcm.mix().screen === 'editor' && !window.__pcm.mix().busy);
}

/** Press a slider's thumb and nudge it with the keyboard. */
async function nudge(page, label, key, times) {
  await page.getByRole('slider', { name: label }).focus();
  for (let i = 0; i < times; i++) await page.keyboard.press(key);
}

const settle = (page, ms = 350) => page.waitForTimeout(ms);
/** Pick a tool, and give the picture a moment to settle between the bars again. */
/** Add something from the dock's Add list. */
async function addFromDock(page, name) {
  await page.getByRole('toolbar', { name: 'Tools' }).getByRole('button', { name: 'Add', exact: true }).hover();
  await page.getByRole('menuitem', { name, exact: true }).click();
}

async function tool(page, name) {
  // Warp is a button in Crop.
  if (name === 'Warp') {
    if ((await page.evaluate(() => window.__pcm.mix().tool)) !== 'crop') await tool(page, 'Crop');
    const warp = page.locator('.pmm-panel').getByRole('button', { name: 'Warp', exact: true });
    if (page.__tag === 'phone') await warp.tap();
    else await warp.click();
    return settle(page, 400);
  }
  const button = page.getByRole('toolbar', { name: 'Tools' }).getByRole('button', { name });
  if (page.__tag === 'phone') {
    // On a phone the tool in hand has the bar's place: Done brings the bar back.
    if (!(await page.getByRole('toolbar', { name: 'Tools' }).count())) {
      await page.locator('.pmm-panel').getByRole('button', { name: 'Done', exact: true }).tap();
      await settle(page, 300);
    }
    await button.tap();
  } else await button.click();
  await settle(page, 400);
}

/** Where a point of a layer (fractions across it) is on the canvas, in the project's own pixels. */
const layerSpot = (page, layerId, u, v) =>
  page.evaluate(
    ([id, u, v]) => {
      const l = window.__pcm.doc().layers.find((x) => x.id === id);
      const cos = Math.cos(l.rot);
      const sin = Math.sin(l.rot);
      const sx = l.scale * (l.flipX ? -1 : 1);
      const sy = l.scale * (l.flipY ? -1 : 1);
      const px = (u - 0.5) * l.w;
      const py = (v - 0.5) * l.h;
      return { x: l.x + cos * sx * px - sin * sy * py, y: l.y + sin * sx * px + cos * sy * py };
    },
    [layerId, u, v],
  );

/** A pixel of the editing canvas, at a screen position. */
const screenPixel = (page, x, y) =>
  page.evaluate(
    ([x, y]) => {
      const c = document.querySelector('.pmm-canvas');
      const r = c.getBoundingClientRect();
      const k = c.width / r.width;
      return [...c.getContext('2d').getImageData(Math.round((x - r.left) * k), Math.round((y - r.top) * k), 1, 1).data];
    },
    [x, y],
  );

/** Is every one of these elements fully on screen (not cut off, not scrolled out of reach)? */
const allReachable = (page, selector) =>
  page.evaluate((selector) => {
    const els = [...document.querySelectorAll(selector)];
    const bad = els.filter((el) => {
      const r = el.getBoundingClientRect();
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return r.left < 0 || r.right > innerWidth || r.top < 0 || r.bottom > innerHeight || !(top && (el === top || el.contains(top)));
    });
    return { count: els.length, bad: bad.map((el) => el.textContent) };
  }, selector);

async function drag(page, points, steps = 6) {
  await page.mouse.move(points[0].x, points[0].y);
  await page.mouse.down();
  for (const p of points.slice(1)) await page.mouse.move(p.x, p.y, { steps });
  await page.mouse.up();
}

const chip = (page, name) => page.locator('.pmm-panel').getByRole('button', { name, exact: true });

/** Text and shapes keep each setting behind a button: open one (going back from another first). */
async function fold(page, name) {
  const press = (loc) => (page.__tag === 'phone' ? loc.tap() : loc.click());
  if (await page.locator('.pmm-fold-back').count()) await press(page.locator('.pmm-fold-back'));
  await press(page.locator('.pmm-folds').getByRole('button', { name, exact: true }));
  await settle(page, 250);
}

/** Open the More list in the dock (a hover with a mouse, a tap with a finger). */
async function more(page) {
  const button = page.getByRole('toolbar', { name: 'Tools' }).getByRole('button', { name: 'More', exact: true });
  if (page.__tag === 'phone') await button.tap();
  else await button.hover();
  await page.getByRole('menu', { name: 'More' }).waitFor();
}
/** Pick something from the More list: `under` is the heading it folds out from, if any. */
async function fromMore(page, name, under) {
  await more(page);
  const list = page.getByRole('menu', { name: 'More' });
  const press = (loc) => (page.__tag === 'phone' ? loc.tap() : loc.click());
  if (under) await press(list.getByRole('menuitem', { name: under, exact: true }));
  await press(list.getByRole('menuitem', { name, exact: true }));
  await settle(page, 400);
}

/** A desktop window too narrow for the column down the left: panels sit above the dock, as on a tablet. */
async function desktop(browser) {
  console.log('Desktop, compact (980 × 900)');
  const context = await browser.newContext({ viewport: { width: 980, height: 900 }, acceptDownloads: true });
  const page = await context.newPage();
  page.__tag = 'desktop';
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // MediaPipe writes its start-up notes (INFO:, W0…, I0…) to the error stream; they are not errors.
  page.on('console', (m) => m.type() === 'error' && !/favicon|Failed to load resource|^INFO:|^[WI]\d{4} /.test(m.text()) && errors.push(m.text()));

  // The way in: LogoCircle's menu, in Classic mode too.
  await page.goto(`${BASE}/`);
  await page.waitForFunction(() => !!window.__lc);
  await page.waitForTimeout(600);
  await page.evaluate(() => window.__lc.commit({ ...window.__lc.doc(), name: 'Test logo', updatedAt: Date.now() }));
  await page.waitForTimeout(900);
  check((await page.evaluate(() => window.__lc.ui().mode)) === 'classic', 'LogoCircle starts in Classic mode');
  await page.getByRole('button', { name: 'Menu' }).click();
  await page.getByText('PhotoCircle Mix (experimental)').click();
  await page.waitForURL(/\/photo/);
  await page.waitForFunction(() => window.__pcm?.mix().screen === 'start');
  check(
    (await page.evaluate(() => document.documentElement.dataset.pmVersion)) === 'main' && new URL(page.url()).search === '',
    'the menu entry is there in Classic mode and opens the main version, with a clean address',
  );
  check(await page.getByRole('heading', { name: 'PhotoCircle Mix' }).isVisible(), 'the first screen is called PhotoCircle Mix');
  const order = await page.getByRole('radiogroup', { name: 'Mode' }).getByRole('radio').allTextContents();
  check(
    order.join(',') === 'Standard,Advanced' && (await page.getByRole('radiogroup', { name: 'PhotoCircle Mix version' }).count()) === 0,
    `the top bar has ${order.join(' | ')}, and no version switch`,
  );
  await snap(page, 'desktop-01-start');

  // A first photo.
  const beach = await makeBeach(page, 2400, 1600);
  await choose(page, () => page.getByRole('button', { name: 'Add photos' }).click(), [{ name: 'beach.jpg', mimeType: 'image/jpeg', buffer: beach }]);
  let s = await state(page);
  check(s.screen === 'editor' && s.doc.layers.length === 1 && s.doc.w === 2400, 'a photo starts a mix the size of the photo');
  await settle(page);

  // Top left is the PhotoCircle Mix menu, not a way out.
  await page.getByRole('button', { name: 'Menu' }).click();
  await page.getByText('Back to LogoCircle').waitFor();
  check(/\/photo/.test(page.url()) && (await page.getByText('New mix').isVisible()), 'the logo button opens the PhotoCircle Mix menu and stays on the page');
  await snap(page, 'desktop-02-menu');
  await page.keyboard.press('Escape');
  await settle(page);

  // My mixes, and back to the photo that was open.
  const docId = s.doc.id;
  await page.getByRole('button', { name: 'My mixes' }).click();
  await page.waitForFunction(() => window.__pcm.mix().screen === 'library');
  check(await page.getByText('Open now').isVisible(), 'My mixes marks the mix that is open');
  await snap(page, 'desktop-03-library');
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  s = await state(page);
  check(s.screen === 'editor' && s.doc.id === docId && s.doc.layers.length === 1, 'Back returns to the photo that was open');

  // The dock.
  const dock = await page.getByRole('toolbar', { name: 'Tools' }).locator('button.tool > span').allTextContents();
  check(dock.join(',') === 'Move,Add,Fill,Cut,Adjust,Blend,Crop,More', `the dock reads ${dock.join(', ')}`);

  // Standard has all three ways of moving, and keeps Cut to the essentials.
  await page.getByRole('button', { name: 'Move', exact: true }).hover();
  await page.getByRole('menu', { name: 'Move' }).waitFor();
  const plain = await page.getByRole('menu', { name: 'Move' }).getByRole('menuitem').allTextContents();
  check(plain.map((m) => m.replace(/[A-Z]$/, '')).join(',') === 'Move,Pan,Select', `Standard: Move lists ${plain.join(', ')}`);
  await page.mouse.move(700, 300);
  await tool(page, 'Cut');
  check(
    (await chip(page, 'Review first').count()) === 0 && (await page.getByRole('radio', { name: 'Faded' }).count()) === 0 && (await chip(page, 'Auto').count()) === 1,
    'Standard: Cut out has Auto, and no Review first or view switch',
  );
  check((await page.getByRole('slider', { name: 'Brush size' }).count()) === 1 && (await page.getByRole('slider', { name: 'Softness' }).count()) === 0, 'Smart brush has a size and no softness');
  // The tool's name leads its line, so a symbol is never a guess.
  const named = async () =>
    (await page
      .locator('.pmm-msg .hint-pill b')
      .textContent()
      .catch(() => '')) ?? '';
  const line = async () =>
    (await page
      .locator('.pmm-msg .hint-pill')
      .textContent()
      .catch(() => '')) ?? '';
  await page.waitForFunction(() => window.__pcm.mix().ai === 'ready', null, { timeout: 120000 });
  await settle(page, 200);
  check((await named()) === 'Smart brush' && (await line()) === 'Smart brushClick or brush to keep.', `the line under the top bar names the tool and says the least it can (“${await line()}”)`);
  const ops = page.getByRole('radiogroup', { name: 'Keep or remove' }).getByRole('radio');
  check(
    (await ops.count()) === 2 && (await ops.nth(0).textContent()) === '' && (await ops.nth(0).getAttribute('aria-label')) === 'Keep' && (await ops.nth(1).getAttribute('aria-label')) === 'Remove',
    'Keep and Remove are a plus and a minus, each still named',
  );
  await ops.nth(1).click();
  check(/to remove\.$/.test(await line()) && (await page.evaluate(() => window.__pcm.mix().cutOp)) === 'remove', 'the minus says remove in that line');
  await ops.nth(0).click();
  await page.getByRole('radio', { name: 'Brush', exact: true }).click();
  check(
    (await page.getByRole('slider', { name: 'Softness' }).count()) === 1 && (await page.locator('.pmm-panel .pmm-row').count()) <= 2,
    'Brush has a feather slider in Standard too, and the panel is two rows above its buttons',
  );
  await page.getByRole('radio', { name: 'Smart brush' }).click();
  await chip(page, 'Done').click();
  await page.getByRole('radio', { name: 'Advanced' }).click();

  // A second photo, from Add.
  const flower = await makeFlower(page, 1200, 1200);
  await page.getByRole('toolbar', { name: 'Tools' }).getByRole('button', { name: 'Add', exact: true }).hover();
  await choose(page, () => page.getByRole('menuitem', { name: 'Photo', exact: true }).click(), [{ name: 'flower.png', mimeType: 'image/png', buffer: flower }]);
  s = await state(page);
  check(s.doc.layers.length === 2 && s.sel === s.doc.layers[1].id, 'Add brings in a second photo, on top and selected');
  await settle(page);
  const flowerId = s.doc.layers[1].id;
  const beachId = s.doc.layers[0].id;

  // Move only moves what is picked: a drag on another layer looks around, a click picks, and then a drag moves.
  await page.evaluate((id) => window.__pcm.select(id), beachId);
  let grab = await layerPoint(page, flowerId, 0.5, 0.5);
  let was = await state(page);
  await drag(page, [grab, { x: grab.x + 80, y: grab.y + 30 }]);
  s = await state(page);
  check(s.doc.layers[1].x === was.doc.layers[1].x && s.sel === beachId && Math.abs(s.view.x - was.view.x - 80) < 2, 'dragging a layer that is not picked moves nothing: it looks around');
  await page.keyboard.press('0');
  await settle(page);
  grab = await layerPoint(page, flowerId, 0.5, 0.5);
  await page.mouse.click(grab.x, grab.y);
  check((await state(page)).sel === flowerId, 'a click picks it');
  was = await state(page);
  await drag(page, [grab, { x: grab.x + 80, y: grab.y + 30 }]);
  s = await state(page);
  check(s.doc.layers[1].x > was.doc.layers[1].x + 20 && s.view.x === was.view.x, 'and then a drag moves it');
  await page.keyboard.press('Control+z');
  await settle(page);
  check(
    (await page.locator('.pmm-overlay .pmm-turn').count()) === 1 && (await page.locator('.pmm-overlay circle.pmm-handle').count()) === 4,
    'the knob that turns a layer looks different from its four corners',
  );

  // The mode button flips between Pan and the way of moving used last.
  const modeButton = page.getByRole('toolbar', { name: 'Tools' }).locator('.tool-group button.tool').first();
  await page.mouse.move(700, 300);
  await modeButton.click();
  check((await state(page)).view !== null && (await page.evaluate(() => window.__pcm.mix().moveMode)) === 'pan', 'clicking the Move button switches to Pan');
  await modeButton.click();
  check((await page.evaluate(() => window.__pcm.mix().moveMode)) === 'move', 'clicking it again goes back to Move');
  await page.keyboard.press('s');
  await modeButton.click();
  await modeButton.click();
  check((await page.evaluate(() => window.__pcm.mix().moveMode)) === 'pick', 'or to Select, when that was used last');
  await page.keyboard.press('v');
  await page.mouse.move(700, 300);
  await settle(page);

  // Move has a list: Move, Pan, Select.
  await page.getByRole('button', { name: 'Move', exact: true }).hover();
  await page.getByRole('menu', { name: 'Move' }).waitFor();
  const modes = await page.getByRole('menu', { name: 'Move' }).getByRole('menuitem').allTextContents();
  check(modes.map((m) => m.replace(/[A-Z]$/, '')).join(',') === 'Move,Pan,Select', `Move opens a list: ${modes.join(', ')}`);
  await snap(page, 'desktop-04-move-menu');
  await page.getByRole('menuitem', { name: /^Pan/ }).click();
  let c = await layerPoint(page, flowerId, 0.5, 0.5);
  const before = await state(page);
  await drag(page, [c, { x: c.x + 90, y: c.y + 40 }]);
  s = await state(page);
  check(s.doc.layers[1].x === before.doc.layers[1].x && Math.abs(s.view.x - before.view.x - 90) < 2, 'Pan drags the view and leaves the layer where it is');
  await page.keyboard.press('0');
  await settle(page);
  await page.keyboard.press('s');
  c = await layerPoint(page, flowerId, 0.5, 0.5);
  await page.mouse.click(c.x, c.y);
  const first = (await state(page)).sel;
  await page.waitForTimeout(450);
  await page.mouse.click(c.x, c.y);
  const second = (await state(page)).sel;
  check(first !== second && [first, second].includes(beachId) && [first, second].includes(flowerId), 'Select picks a layer, and the one underneath on the next click');
  await drag(page, [c, { x: c.x + 60, y: c.y + 10 }]);
  check((await state(page)).doc.layers[1].x === before.doc.layers[1].x, 'Select never moves a layer');
  await page.keyboard.press('0');
  await page.keyboard.press('v');
  await page.evaluate((id) => window.__pcm.mix().sel !== id && window.__pcm.select(id), flowerId);
  c = await layerPoint(page, flowerId, 0.5, 0.5);
  await drag(page, [c, { x: c.x + 120, y: c.y - 60 }]);
  s = await state(page);
  check(Math.abs(s.doc.layers[1].x - before.doc.layers[1].x) > 50, 'Move drags the layer');
  await page.keyboard.press('Control+z');

  // Right-click on a layer.
  c = await layerPoint(page, flowerId, 0.5, 0.5);
  await page.mouse.click(c.x, c.y, { button: 'right' });
  const menu = page.locator('.ctx-menu');
  await menu.waitFor();
  const items = await menu.locator('.menu-item').allTextContents();
  check(
    ['Edit', 'Move from anywhere', 'Duplicate', 'Flip and turn', 'Order', 'Merge with…', 'Delete'].every((w) => items.some((t) => t.startsWith(w))) && items.length <= 9,
    `right-click on a layer is a short list with the rest folded away: ${items.join(', ')}`,
  );
  await menu.getByText('Order').hover();
  const sub = page.locator('.ctx-sub');
  await sub.waitFor();
  const orderItems = await sub.locator('.menu-item').allTextContents();
  check(orderItems.join(',') === 'Move up,Move down,To the top,To the bottom', `Order folds out to ${orderItems.join(', ')}`);
  await snap(page, 'desktop-05-right-click');

  // Cutting the corner from a heading to its open side list crosses other rows: they must not take over on the way,
  // and must still wake if the pointer stops on one. The moves are made inside the page, in one go, so that slow
  // test machines cannot turn "passing through" into "stopped".
  const aimed = await page.evaluate(async () => {
    const rows = [...document.querySelectorAll('.ctx-menu:not(.ctx-sub) > div > .menu-item')];
    const rowOf = (name) => rows.find((r) => r.textContent.startsWith(name));
    const move = (x, y) => document.elementFromPoint(x, y)?.dispatchEvent(new PointerEvent('pointermove', { clientX: x, clientY: y, pointerType: 'mouse', bubbles: true }));
    const label = () => document.querySelector('.ctx-sub')?.getAttribute('aria-label') ?? null;
    const settle = (ms) => new Promise((r) => setTimeout(r, ms));
    const flip = rowOf('Flip and turn').getBoundingClientRect();
    const start = { x: flip.left + 28, y: flip.top + flip.height / 2 };
    move(start.x, start.y);
    move(start.x + 3, start.y);
    await settle(80);
    const opened = label();
    const panel = document.querySelector('.ctx-sub').getBoundingClientRect();
    const end = { x: panel.left + 20, y: panel.bottom - 14 };
    // In a straight line to the far end of the list, noting the rows crossed.
    const crossed = new Set();
    let lastRow = rowOf('Flip and turn');
    for (let i = 1; i <= 16; i++) {
      const x = start.x + ((end.x - start.x) * i) / 16;
      const y = start.y + ((end.y - start.y) * i) / 16;
      const under = document.elementFromPoint(x, y)?.closest('.ctx-menu:not(.ctx-sub) .menu-item');
      if (under) lastRow = under;
      if (under && under !== rowOf('Flip and turn')) crossed.add(under.textContent.replace(/(Ctrl D|Del)$/, ''));
      move(x, y);
    }
    // Arriving on the list, as a real pointer would: off the last row, onto the list.
    const list = document.querySelector('.ctx-sub');
    const hop = { clientX: end.x, clientY: end.y, pointerType: 'mouse', bubbles: true };
    lastRow?.dispatchEvent(new PointerEvent('pointerout', { ...hop, relatedTarget: list }));
    list.dispatchEvent(new PointerEvent('pointerover', { ...hop, relatedTarget: lastRow }));
    await settle(150);
    const arrived = label();
    // Again, but this time stopping on the row below on the way.
    move(start.x, start.y);
    move(start.x + 3, start.y);
    await settle(80);
    const order = rowOf('Order').getBoundingClientRect();
    const t = (order.top + order.height / 2 - start.y) / (end.y - start.y);
    move(start.x + (end.x - start.x) * t, start.y + (end.y - start.y) * t);
    const passing = label();
    await settle(150);
    return { opened, crossed: [...crossed], arrived, passing, stopped: label() };
  });
  check(
    aimed.opened === 'Flip and turn' && aimed.crossed.includes('Order') && aimed.arrived === 'Flip and turn',
    `cutting the corner to an open side list crosses ${aimed.crossed.join(', ')} and the list stays (${aimed.arrived})`,
  );
  check(aimed.passing === 'Flip and turn' && aimed.stopped === 'Order', `a row the pointer stops on, on the way, takes over after a moment (${aimed.passing} then ${aimed.stopped})`);
  await menu.getByText('Duplicate').click();
  check((await state(page)).doc.layers.length === 3, 'Duplicate from the right-click menu');
  await page.evaluate(() => window.__pcm.set({ notice: null }));
  const redoButton = page.locator('.pmm-top').getByRole('button', { name: 'Redo' });
  const noRedo = (await state(page)).redo === 0 && (await redoButton.count()) === 0;
  await page.keyboard.press('Control+z');
  check(noRedo && (await redoButton.count()) === 1, 'the Redo arrow is only there when there is something to redo');
  // Right-click on empty canvas.
  const stage = await page.locator('.pmm-stage').boundingBox();
  const above = await layerPoint(page, beachId, 0.5, 0);
  await page.mouse.click(above.x, above.y - 24, { button: 'right' });
  await menu.waitFor();
  const beside = await menu.locator('.menu-item').allTextContents();
  check(
    ['Add', 'View', 'Canvas size'].every((w) => beside.includes(w)),
    `right-click beside the picture offers ${beside.join(', ')}`,
  );
  await page.keyboard.press('Escape');
  // A right-drag still moves the view, without a menu.
  const v0 = (await state(page)).view;
  await page.mouse.move(stage.x + 40, stage.y + 300);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(stage.x + 100, stage.y + 330, { steps: 4 });
  await page.mouse.up({ button: 'right' });
  check(Math.abs((await state(page)).view.x - v0.x - 60) < 2 && !(await menu.isVisible()), 'dragging with the right button moves the view and opens no menu');
  await page.keyboard.press('0');
  await settle(page);

  // --- Cut out -----------------------------------------------------------------------------
  await page.evaluate((id) => window.__pcm.select(id), flowerId);
  await tool(page, 'Cut');
  await page.waitForFunction(() => window.__pcm.mix().ai === 'ready', null, { timeout: 120000 });
  const how = await page
    .getByRole('radiogroup', { name: 'How to cut' })
    .getByRole('radio')
    .evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')));
  check(how.join(',') === 'Smart brush,Smart lasso,Brush', `cut-out modes: ${how.join(', ')}`);
  await settle(page);

  // Smart brush: brush across the flower.
  const a = await layerPoint(page, flowerId, 0.36, 0.5);
  const b = await layerPoint(page, flowerId, 0.64, 0.5);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, a.y + 4, { steps: 8 });
  await snap(page, 'desktop-06-smart-brush-stroke');
  check((await page.locator('.pmm-trail-band').count()) === 1 && (await page.locator('.pmm-trail .pmm-line').count()) === 0, 'brushing shows a wide band with a rim, and no line down its middle');
  await page.mouse.move(b.x, b.y, { steps: 8 });
  await page.mouse.up();
  await page.waitForFunction((id) => !!window.__pcm.doc().layers.find((l) => l.id === id).mask && !window.__pcm.mix().busy, flowerId, { timeout: 60000 });
  await snap(page, 'desktop-07-smart-applied-flash');
  let l = (await state(page)).doc.layers[1];
  let m = await maskInfo(page, l.mask, [
    [0.5, 0.5],
    [0.5, 0.3],
    [0.05, 0.05],
    [0.95, 0.95],
  ]);
  check(m.at[0] > 200 && m.at[1] > 200 && m.at[2] < 40 && m.at[3] < 40, `Smart brush kept the flower and not the grass (${(m.share * 100).toFixed(1)}% kept)`);
  check(l.feather === 0, 'nothing softens the whole cut-out after the fact');

  // The two views.
  await page.waitForTimeout(1100);
  const corner = await layerPoint(page, flowerId, 0.06, 0.06);
  let px = await screenPixel(page, corner.x, corner.y);
  check(px[0] > px[1] + 40, `removed parts show red (${px.slice(0, 3)})`);
  await snap(page, 'desktop-08-view-red');
  await page.getByRole('radio', { name: 'Faded' }).click();
  await page.waitForTimeout(250);
  px = await screenPixel(page, corner.x, corner.y);
  check(!(px[0] > px[1] + 40), `Faded shows them as a ghost instead (${px.slice(0, 3)})`);
  await snap(page, 'desktop-09-view-faded');
  await page.getByRole('radio', { name: 'Red' }).click();

  // Undo in the panel, and Reset by that name.
  await chip(page, 'Undo').click();
  check((await state(page)).doc.layers[1].mask === null, 'Undo in the panel takes the cut-out back');
  await page.keyboard.press('Control+Shift+z');
  check(!!(await state(page)).doc.layers[1].mask, 'and redo brings it back');
  check(
    (await chip(page, 'Reset').count()) === 1 && (await page.getByText('Keep all').count()) === 0 && (await page.getByText('Start over').count()) === 0,
    'the way back to the whole photo is called Reset',
  );
  await chip(page, 'Reset').click();
  check((await state(page)).doc.layers[1].mask === null, 'Reset removes the cut-out');

  // Tooltips.
  await chip(page, 'Invert').hover();
  await page.getByText('Swap kept and removed').waitFor({ timeout: 3000 });
  check(true, 'buttons in the panel explain themselves on hover');
  await page.mouse.move(stage.x + 20, stage.y + 200);

  // Review first: nothing changes until Apply.
  await chip(page, 'Review first').click();
  const mid = await layerPoint(page, flowerId, 0.5, 0.5);
  await page.mouse.click(mid.x, mid.y);
  await page.waitForFunction(() => window.__pcm.mix().pending === 'cut', null, { timeout: 60000 });
  s = await state(page);
  check(s.doc.layers[1].mask === null, 'Review first: what Smart found waits, and the layer is untouched');
  await settle(page, 200);
  px = await screenPixel(page, mid.x, mid.y - 60);
  await snap(page, 'desktop-10-review-pending');
  check(await chip(page, 'Apply').isVisible(), 'Apply and Discard take the place of the other buttons');
  await chip(page, 'Discard').click();
  s = await state(page);
  check(s.doc.layers[1].mask === null && (await page.evaluate(() => window.__pcm.mix().pending)) === null, 'Discard drops it');
  await page.mouse.click(mid.x, mid.y);
  await page.waitForFunction(() => window.__pcm.mix().pending === 'cut', null, { timeout: 60000 });
  await page.keyboard.press('Enter');
  await page.waitForFunction((id) => !!window.__pcm.doc().layers.find((l) => l.id === id).mask, flowerId);
  check(true, 'Apply (Enter) makes the cut-out');
  await chip(page, 'Review first').click();
  await chip(page, 'Reset').click();

  // Auto on a drawing it cannot recognise: it says so and changes nothing. (Real photos are tried by hand: see the dev log.)
  await chip(page, 'Auto').click();
  await page.waitForFunction(() => !window.__pcm.mix().busy && !!window.__pcm.mix().notice, null, { timeout: 60000 });
  const said = await page.evaluate(() => window.__pcm.mix().notice?.text ?? '');
  check(/No clear subject/.test(said) && (await state(page)).doc.layers[1].mask === null, `Auto says when it finds no subject ("${said}")`);

  // Smart lasso: a loop around the flower; nothing outside the loop.
  await page.getByRole('radio', { name: 'Smart lasso' }).click();
  const loop = [];
  for (let i = 0; i <= 28; i++) {
    const t = (i / 28) * Math.PI * 2;
    loop.push(await layerPoint(page, flowerId, 0.5 + Math.cos(t) * 0.36, 0.5 + Math.sin(t) * 0.36));
  }
  await page.mouse.move(loop[0].x, loop[0].y);
  await page.mouse.down();
  for (const p of loop.slice(1, 20)) await page.mouse.move(p.x, p.y, { steps: 2 });
  await snap(page, 'desktop-11-lasso-stroke');
  check((await page.locator('.pmm-loop').count()) === 1, 'the lasso shows as a closed, shaded loop');
  for (const p of loop.slice(20)) await page.mouse.move(p.x, p.y, { steps: 2 });
  await page.mouse.up();
  await page.waitForFunction((id) => !!window.__pcm.doc().layers.find((l) => l.id === id).mask && !window.__pcm.mix().busy, flowerId, { timeout: 60000 });
  l = (await state(page)).doc.layers[1];
  m = await maskInfo(page, l.mask, [
    [0.5, 0.5],
    [0.5, 0.28],
    [0.04, 0.5],
    [0.93, 0.93],
  ]);
  check(m.at[0] > 200 && m.at[1] > 200 && m.at[2] < 40 && m.at[3] < 40, `Smart lasso kept the flower inside the loop (${(m.share * 100).toFixed(1)}% kept)`);
  await chip(page, 'Reset').click();

  // Brush, crisp and soft: softness is the brush's, for the strokes that follow.
  await page.getByRole('radio', { name: 'Brush', exact: true }).click();
  await settle(page);
  const edge = async (softness) => {
    await page.evaluate((v) => window.__pcm.mix() && window.__pcm.set({ soft: v, brush: 60 }), softness);
    const p0 = await layerPoint(page, flowerId, 0.3, 0.5);
    const p1 = await layerPoint(page, flowerId, 0.7, 0.5);
    await drag(page, [p0, p1], 10);
    const layer = (await state(page)).doc.layers[1];
    const k = (await state(page)).view.k * layer.scale;
    const half = 30 / k / layer.h; // the brush's radius, as a fraction of the photo
    const info = await maskInfo(page, layer.mask, [
      [0.5, 0.5],
      [0.5, 0.5 - half * 0.75],
      [0.5, 0.5 - half * 1.4],
    ]);
    await chip(page, 'Reset').click();
    return info.at;
  };
  const crisp = await edge(0);
  const softEdge = await edge(100);
  check(crisp[0] === 255 && crisp[1] === 255 && crisp[2] === 0, `a crisp brush is all or nothing (${crisp})`);
  check(softEdge[0] > 225 && softEdge[1] > 15 && softEdge[1] < 235 && softEdge[2] < 30, `a soft brush fades at its edge (${softEdge})`);
  await page.evaluate(() => window.__pcm.set({ soft: 0, brush: 36 }));
  // Snap pulls a rough hand-made edge onto the flower's own edge.
  const q0 = await layerPoint(page, flowerId, 0.3, 0.5);
  const q1 = await layerPoint(page, flowerId, 0.7, 0.5);
  await page.evaluate(() => window.__pcm.set({ brush: 150 }));
  await drag(page, [q0, q1], 10);
  const rough = (await state(page)).doc.layers[1].mask;
  await chip(page, 'Snap').click();
  const snapped = (await state(page)).doc.layers[1].mask;
  check(!!snapped && snapped !== rough, 'Snap redraws the edge of a cut-out');
  await chip(page, 'Reset').click();
  await page.evaluate(() => window.__pcm.set({ brush: 36 }));
  await snap(page, 'desktop-12-brush-panel');
  await chip(page, 'Done').click();
  check((await state(page)).tool === null, 'Done goes back to moving');

  // --- Fill ------------------------------------------------------------------------------------
  await page.evaluate((id) => window.__pcm.editLayer({ hidden: true }, { id }), flowerId);
  await page.evaluate((id) => window.__pcm.select(id), beachId);
  await tool(page, 'Fill');
  const rockBefore = await photoColour(page, (await state(page)).doc.layers[0].src, 0.78, 0.82);
  const r0 = await layerPoint(page, beachId, 0.735, 0.82);
  const r1 = await layerPoint(page, beachId, 0.825, 0.82);
  await page.evaluate(() => window.__pcm.set({ brush: 46 }));
  await page.mouse.move(r0.x, r0.y);
  await page.mouse.down();
  await page.mouse.move(r1.x, r1.y, { steps: 8 });
  await snap(page, 'desktop-13-fill-marking');
  await page.mouse.up();
  await page.waitForFunction((src) => window.__pcm.doc().layers[0].src !== src && !window.__pcm.mix().busy, (await state(page)).doc.layers[0].src, { timeout: 60000 });
  await snap(page, 'desktop-14-fill-done-flash');
  let rockAfter = await photoColour(page, (await state(page)).doc.layers[0].src, 0.78, 0.82);
  check(rockBefore[0] < 80 && rockAfter[0] > 180, `Fill replaced the rock with sand (was ${rockBefore}, now ${rockAfter})`);
  await chip(page, 'Undo').click();
  // Smart: a click on a thing marks all of it, a little past its edge, and fills it.
  await page.getByRole('radiogroup', { name: 'How to mark' }).getByRole('radio', { name: 'Smart' }).click();
  check((await page.locator('.pmm-msg .hint-pill b').textContent()) === 'Smart fill', 'Fill has a Smart way of marking');
  const ballAt = await layerPoint(page, beachId, 0.36, 0.6);
  const srcSmart = (await state(page)).doc.layers[0].src;
  const ballBefore = await photoColour(page, srcSmart, 0.36, 0.6);
  await page.mouse.click(ballAt.x, ballAt.y);
  await page.waitForFunction((src) => window.__pcm.doc().layers[0].src !== src && !window.__pcm.mix().busy, srcSmart, { timeout: 60000 });
  const ballAfter = await photoColour(page, (await state(page)).doc.layers[0].src, 0.36, 0.6);
  const skyKept = await photoColour(page, (await state(page)).doc.layers[0].src, 0.8, 0.15);
  check(
    ballBefore[0] > 200 && ballBefore[2] < 110 && ballAfter[0] - ballAfter[2] < 110 && skyKept[2] > 200,
    `Smart fill takes the whole ball away from one click (was ${ballBefore}, now ${ballAfter})`,
  );
  await snap(page, 'desktop-14b-smart-fill');
  await chip(page, 'Undo').click();
  await page.getByRole('radiogroup', { name: 'How to mark' }).getByRole('radio', { name: 'Brush' }).click();
  // Review first: mark, add to it, then Fill.
  await chip(page, 'Review first').click();
  const srcBefore = (await state(page)).doc.layers[0].src;
  await drag(page, [r0, { x: (r0.x + r1.x) / 2, y: r0.y }], 6);
  check((await page.evaluate(() => window.__pcm.mix().pending)) === 'fill' && (await state(page)).doc.layers[0].src === srcBefore, 'Review first: brushing only marks');
  await drag(page, [{ x: (r0.x + r1.x) / 2, y: r0.y }, r1], 6);
  await snap(page, 'desktop-15-fill-review');
  await chip(page, 'Fill').click();
  await page.waitForFunction((src) => window.__pcm.doc().layers[0].src !== src && !window.__pcm.mix().busy, srcBefore, { timeout: 60000 });
  rockAfter = await photoColour(page, (await state(page)).doc.layers[0].src, 0.78, 0.82);
  check(rockAfter[0] > 180, `pressing Fill then removes what was marked (${rockAfter})`);
  await chip(page, 'Review first').click();
  await chip(page, 'Done').click();
  await page.evaluate((id) => window.__pcm.editLayer({ hidden: false }, { id }), flowerId);
  await page.evaluate((id) => window.__pcm.select(id), flowerId);

  // --- Adjust holds Looks; long rows come a set at a time --------------------------------------------
  /** Turn a long row forward to its end (pages or a sliding row), and say whether its last choice is then in reach. */
  const pageToEnd = async (row) => {
    const next = page.locator(row).locator('xpath=..').locator('.pmm-nav[aria-label="More"], .pmm-page[data-side="on"]');
    for (let i = 0; i < 12 && (await next.count()) && (await next.isEnabled()); i++) {
      await next.click();
      await page.waitForTimeout(500);
    }
    return page.evaluate((row) => {
      const el = document.querySelector(row);
      const all = el?.matches('.pmm-pages') ? [...el.querySelectorAll('.pmm-cell:not([data-filler])')] : [...(el?.children ?? [])];
      const last = all.at(-1)?.getBoundingClientRect();
      const box = el?.getBoundingClientRect();
      return !!last && !!box && last.right <= box.right + 1 && last.left >= box.left - 1;
    }, row);
  };
  /** A paged row: are its buttons all one size, and is none of them half shown? */
  const evenRow = (row) =>
    page.evaluate((row) => {
      const el = document.querySelector(row);
      const box = el.getBoundingClientRect();
      const cells = [...el.querySelectorAll('.pmm-cell')].map((c) => c.getBoundingClientRect());
      const cut = cells.filter((c) => (c.left < box.left - 1 && c.right > box.left + 1) || (c.left < box.right - 1 && c.right > box.right + 1));
      return { same: new Set(cells.map((c) => Math.round(c.width * 2))).size === 1, cut: cut.length, count: cells.length };
    }, row);
  await tool(page, 'Adjust');
  check(await page.getByRole('radio', { name: 'Looks' }).isVisible(), 'Adjust has two pages: Light and color, and Looks');
  await page.locator('.pmm-panel').getByRole('button', { name: 'Clarity' }).click();
  await page.getByRole('textbox', { name: 'Clarity value' }).fill('60');
  await page.keyboard.press('Enter');
  check((await state(page)).doc.layers[1].adjust.clarity === 60, 'Clarity is one of the sliders');
  await chip(page, 'Reset').click();
  await chip(page, 'Match colors').click();
  const matched = (await state(page)).doc.layers[1].adjust;
  check(
    ['exposure', 'contrast', 'saturation', 'warmth'].some((k) => matched[k] !== 0),
    `Match colors sets the sliders from the layers underneath (${JSON.stringify(matched)})`,
  );
  await chip(page, 'Reset').click();
  await page.getByRole('radio', { name: 'Looks' }).click();
  await settle(page);
  const looks = await page.locator('.pmm-look').count();
  // A row pages while two pages hold it, and slides when it would take more: either way there is an arrow for the rest.
  const lookPages = await page.locator('.pmm-looks.pmm-pages .pmm-cell[data-snap]').count();
  const lookArrow = await page.locator('.pmm-looks').locator('xpath=..').locator('.pmm-nav[aria-label="More"], .pmm-page[data-side="on"]').count();
  check(looks === 15 && lookPages <= 2 && lookArrow === 1, `${looks} looks, ${lookPages ? `on ${lookPages} pages` : 'on a row that slides'}, with an arrow for more`);
  await snap(page, 'desktop-16-looks');
  check(await pageToEnd('.pmm-looks'), 'the arrow goes through to the last look');
  await page.locator('.pmm-look', { hasText: 'Teal & orange' }).click();
  check((await state(page)).doc.layers[1].look?.id === 'teal', 'a look from the last page applies');
  await page.keyboard.press('Control+z');
  await tool(page, 'Blend');
  await snap(page, 'desktop-17-blend');
  const blendRow = await evenRow('.pmm-panel .pmm-chips.pmm-pages');
  const blendPages = await page.locator('.pmm-panel .pmm-chips.pmm-pages .pmm-cell[data-snap]').count();
  check(
    blendRow.same && blendRow.cut === 0 && blendPages === 2 && (await pageToEnd('.pmm-panel .pmm-chips.pmm-pages')),
    `blend modes are same-size buttons on ${blendPages} pages, none half shown, and every one can be reached`,
  );
  await chip(page, 'Done').click();

  // --- Undo: a stay in a tool is one edit from outside, and its own history inside ------------------------
  await page.evaluate((id) => window.__pcm.select(id), flowerId);
  await tool(page, 'Adjust');
  const adj = async () => (await layerOf(page, 1)).adjust;
  const undoButton = page.locator('.pmm-top').getByRole('button', { name: 'Undo' });
  check(await undoButton.isDisabled(), 'in a tool, Undo has nothing to take back until something is done there');
  const depth0 = (await state(page)).undo;
  await page.keyboard.press('Control+z');
  check((await state(page)).undo === depth0 && (await state(page)).tool === 'adjust', 'and Ctrl+Z does not reach back past the start of the tool');
  for (const [name, value] of [
    ['Clarity', '60'],
    ['Contrast', '30'],
  ]) {
    await page.locator('.pmm-panel').getByRole('button', { name }).click();
    await page.getByRole('textbox', { name: `${name} value` }).fill(value);
    await page.keyboard.press('Enter');
  }
  await page.locator('.pmm-panel').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('Control+z');
  let tone = await adj();
  check(tone.clarity === 60 && tone.contrast === 0, 'in the tool, Undo takes back one change at a time');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  tone = await adj();
  check(tone.clarity === 0 && tone.contrast === 0 && (await state(page)).undo === depth0, 'and stops where the tool was picked up');
  await page.keyboard.press('Control+Shift+z');
  await page.keyboard.press('Control+Shift+z');
  await chip(page, 'Done').click();
  await page.keyboard.press('Control+z');
  tone = await adj();
  check(tone.clarity === 0 && tone.contrast === 0, 'outside the tool, one Undo takes back everything done in it');
  await page.keyboard.press('Control+Shift+z');
  tone = await adj();
  check(tone.clarity === 60 && tone.contrast === 30, 'and one Redo brings it all back');
  await fromMore(page, 'Undo one step');
  tone = await adj();
  check(tone.clarity === 60 && tone.contrast === 0, 'More has the plain Undo, one step at a time');
  await page.keyboard.press('Control+z');
  check((await adj()).clarity === 0, 'after which Undo steps as usual');

  // --- Canvas size: straighten, and a size that is typed -----------------------------------------------
  await more(page);
  // (Undo one step is listed only while it differs from the Undo button, as it does right after the checks above.)
  const top = (await page.getByRole('menu', { name: 'More' }).locator('.menu-item:not(.menu-inner)').allTextContents()).filter((t) => t !== 'Undo one step');
  check(top.join(',') === 'Layer,Flip and turn,View,Canvas size,Save picture,Project file,My mixes,Settings', `More is a short list: ${top.join(', ')}`);
  await page.getByRole('menu', { name: 'More' }).getByRole('menuitem', { name: 'Layer', exact: true }).click();
  const inner = await page.getByRole('menu', { name: 'More' }).locator('.menu-item.menu-inner').allTextContents();
  check(inner.map((t) => t.replace(/(Ctrl D|Del)$/, '')).join(',') === 'Duplicate,Move up,Move down,Merge with…,Fit to picture,Delete', `Layer folds out to ${inner.join(', ')}`);
  await snap(page, 'desktop-18a-more');
  await page.getByRole('menu', { name: 'More' }).getByRole('menuitem', { name: 'Canvas size', exact: true }).click();
  await settle(page, 400);
  check((await state(page)).tool === 'canvas' && (await named()) === 'Canvas size', 'Canvas size is in More, and is about the whole picture');
  const rot0 = (await state(page)).doc.layers.map((l) => l.rot);
  await nudge(page, 'Straighten', 'ArrowRight', 6);
  await page.locator('.pmm-panel').click({ position: { x: 5, y: 5 } });
  s = await state(page);
  check(s.doc.angle === 3 && s.doc.layers.every((l, i) => Math.abs(l.rot - rot0[i] - (3 * Math.PI) / 180) < 1e-6), 'Straighten turns every layer together (3°)');
  await snap(page, 'desktop-18-crop');
  await chip(page, 'Reset').click();
  check(!(await state(page)).doc.angle, 'Reset puts the picture straight again');
  const size0 = await state(page);
  await page.getByRole('textbox', { name: 'Width' }).fill(String(size0.doc.w + 200));
  await page.keyboard.press('Enter');
  s = await state(page);
  check(
    s.doc.w === size0.doc.w + 200 && s.doc.h === size0.doc.h && Math.abs(s.doc.layers[0].x - size0.doc.layers[0].x - 100) < 1,
    `a typed width makes the canvas ${s.doc.w} wide, with the picture still in the middle`,
  );
  await page.keyboard.press('Control+z');
  check((await state(page)).doc.w === size0.doc.w, 'and Undo puts the canvas back');
  await chip(page, 'Done').click();

  // --- Crop is for the picked layer --------------------------------------------------------------------
  await page.evaluate((id) => window.__pcm.select(id), flowerId);
  await tool(page, 'Crop');
  check((await named()) === 'Crop' && (await line()) === 'CropDrag corners.', `Crop says only “${await line()}”`);
  const whole = await layerOf(page, 1);
  const undoAtCrop = (await state(page)).undo;
  const corner0 = await layerSpot(page, flowerId, 0, 0);
  const from = await layerPoint(page, flowerId, 1, 1);
  const to = await layerPoint(page, flowerId, 0.5, 0.6);
  await drag(page, [from, to]);
  const boxed = await page.evaluate(() => window.__pcm.mix().layerCrop);
  check(
    boxed && Math.abs(boxed.w - whole.w / 2) < 3 && Math.abs(boxed.h - whole.h * 0.6) < 3 && (await state(page)).doc.w === size0.doc.w,
    'dragging a corner draws a box on the layer, and the canvas is left alone',
  );
  await snap(page, 'desktop-18b-layer-crop');
  // Only Apply crops: leaving with a box drawn leaves the layer as it was.
  await chip(page, 'Cancel').click();
  await settle(page, 300);
  check((await state(page)).tool === null && (await layerOf(page, 1)).src === whole.src, 'leaving Crop without Apply crops nothing');
  await tool(page, 'Crop');
  await drag(page, [await layerPoint(page, flowerId, 1, 1), await layerPoint(page, flowerId, 0.5, 0.6)]);
  await chip(page, 'Apply').click();
  await page.waitForFunction((src) => window.__pcm.doc().layers[1].src !== src && window.__pcm.mix().tool === null, whole.src);
  const cropped = await layerOf(page, 1);
  const corner1 = await layerSpot(page, flowerId, 0, 0);
  check(
    Math.abs(cropped.w - whole.w / 2) < 3 && Math.abs(cropped.h - whole.h * 0.6) < 3 && Math.hypot(corner1.x - corner0.x, corner1.y - corner0.y) < 2,
    `Apply crops the layer to ${cropped.w} × ${cropped.h}, and what is left stays where it was`,
  );
  // Crop again, smaller; Reset then brings back the layer as it was before any crop, where it was.
  await tool(page, 'Crop');
  await drag(page, [await layerPoint(page, flowerId, 1, 1), await layerPoint(page, flowerId, 0.5, 0.5)]);
  await chip(page, 'Apply').click();
  await page.waitForFunction((w) => window.__pcm.doc().layers[1].w < w - 10 && window.__pcm.mix().tool === null, cropped.w);
  await tool(page, 'Crop');
  await chip(page, 'Reset').click();
  const back = await layerOf(page, 1);
  const corner2 = await layerSpot(page, flowerId, 0, 0);
  check(
    back.src === whole.src && back.w === whole.w && back.h === whole.h && !back.uncropped && Math.hypot(corner2.x - corner0.x, corner2.y - corner0.y) < 2,
    'Reset in Crop restores the layer as it was before it was cropped, in the same place',
  );
  await chip(page, 'Done').click();
  for (let i = 0; i < 6 && (await state(page)).undo > undoAtCrop; i++) await page.keyboard.press('Control+z');
  check((await layerOf(page, 1)).w === whole.w && (await layerOf(page, 1)).src === whole.src, 'Undo takes the crops back too');

  // --- Warp bends the picked layer: a button in Crop ----------------------------------------------------------
  await tool(page, 'Crop');
  check((await page.locator('.pmm-panel').getByRole('button', { name: 'Warp', exact: true }).count()) === 1, 'Crop has a Warp button');
  await tool(page, 'Warp');
  check((await page.getByRole('toolbar', { name: 'Tools' }).getByRole('button', { name: 'Crop', exact: true }).getAttribute('aria-pressed')) === 'true', 'in Warp, Crop stays lit in the dock');
  await page.locator('.pmm-panel').getByRole('button', { name: 'Crop', exact: true }).click();
  await settle(page, 300);
  check((await page.evaluate(() => window.__pcm.mix().tool)) === 'crop', 'Warp has a button back to Crop');
  await tool(page, 'Warp');
  check((await named()) === 'Warp' && (await line()) === 'WarpDrag points.', `Warp says only “${await line()}”`);
  const flat = await layerOf(page, 1);
  const undoAtWarp = (await state(page)).undo;
  const foot0 = await layerSpot(page, flowerId, 0, 1);
  const points = await page.locator('.pmm-warp .pmm-handle').evaluateAll((cs) => cs.map((c) => ((r) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 }))(c.getBoundingClientRect())));
  check(points.length === 9, `Warp lays ${points.length} points over the layer`);
  await drag(page, [points[1], { x: points[1].x, y: points[1].y - 50 }]);
  check((await page.evaluate(() => window.__pcm.mix().warpGrid)) !== null && (await layerOf(page, 1)).src === flat.src, 'dragging a point bends the layer on screen, not yet for real');
  await snap(page, 'desktop-18c-warp');
  await chip(page, 'Apply').click();
  await page.waitForFunction((src) => window.__pcm.doc().layers[1].src !== src && window.__pcm.mix().tool === null, flat.src, { timeout: 30000 });
  const bent = await layerOf(page, 1);
  const foot1 = await layerSpot(page, flowerId, 0, 1);
  check(
    bent.unwarped && bent.h > flat.h + 5 && Math.abs(bent.w - flat.w) < 3 && Math.hypot(foot1.x - foot0.x, foot1.y - foot0.y) < 2,
    `Apply bends the layer: it grows to ${bent.w} × ${bent.h} to hold the bulge, and its foot stays put`,
  );
  // Warp again starts from the same points; Reset makes the layer flat again, where it was.
  await tool(page, 'Warp');
  await chip(page, 'Reset').click();
  await page.waitForFunction((src) => window.__pcm.doc().layers[1].src === src, flat.src);
  const unbent = await layerOf(page, 1);
  const foot2 = await layerSpot(page, flowerId, 0, 1);
  check(unbent.w === flat.w && unbent.h === flat.h && !unbent.unwarped && Math.hypot(foot2.x - foot0.x, foot2.y - foot0.y) < 2, 'Reset in Warp makes the layer flat again, in the same place');
  await chip(page, 'Done').click();
  for (let i = 0; i < 6 && (await state(page)).undo > undoAtWarp; i++) await page.keyboard.press('Control+z');
  check((await layerOf(page, 1)).src === flat.src && (await state(page)).undo === undoAtWarp, 'Undo takes the warp back too');

  // --- Layers: drag to reorder, merge down ------------------------------------------------------------
  const buttons = page.locator('.pmm-strip-list .pmm-layer');
  const upper = await buttons.nth(0).boundingBox();
  const lower = await buttons.nth(1).boundingBox();
  await drag(
    page,
    [
      { x: upper.x + upper.width / 2, y: upper.y + upper.height / 2 },
      { x: lower.x + lower.width / 2, y: lower.y + lower.height / 2 + 6 },
    ],
    8,
  );
  s = await state(page);
  check(s.doc.layers[0].id === flowerId && s.doc.layers.length === 2, 'dragging a layer down the strip puts it behind the other');
  await page.keyboard.press('Control+z');
  check((await state(page)).doc.layers[1].id === flowerId, 'Undo puts the order back');
  await page.evaluate((id) => window.__pcm.select(id), flowerId);
  await fromMore(page, 'Merge with…', 'Layer');
  await page.waitForFunction(() => window.__pcm.doc().layers.length === 1 && !window.__pcm.mix().busy, null, { timeout: 60000 });
  const merged = await layerOf(page, 0);
  const midColour = await photoColour(page, merged.src, 0.5, 0.5);
  check(merged.kind === 'photo' && !merged.mask && merged.w >= s.doc.w - 2, `Merge, with two layers, makes them one without asking (${merged.w} × ${merged.h}, middle ${midColour})`);
  await page.keyboard.press('Control+z');
  await page.waitForFunction(() => window.__pcm.doc().layers.length === 2);
  check((await state(page)).doc.layers[1].id === flowerId, 'Undo brings both layers back');

  // --- Add: text and a shape ------------------------------------------------------------------------
  await page.getByRole('toolbar', { name: 'Tools' }).getByRole('button', { name: 'Add', exact: true }).hover();
  await page.getByRole('menuitem', { name: 'Text', exact: true }).click();
  await page.waitForFunction(() => window.__pcm.doc().layers.length === 3);
  let words = (await state(page)).doc.layers[2];
  check(words.kind === 'text' && words.text.content === 'Your text', 'Add, Text puts words on the picture');
  await page.getByRole('textbox', { name: 'Words' }).fill('Beach day');
  await page.waitForFunction(() => window.__pcm.doc().layers[2].text.content === 'Beach day');
  // Font, color, border and lining up each sit behind a button, and take the row when pressed.
  const folded = await page.locator('.pmm-folds .chip').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')));
  check(folded.join(',') === 'Font,Color,Border,Line up', `the text panel is the words and ${folded.length} buttons: ${folded.join(', ')}`);
  await fold(page, 'Font');
  await page.getByRole('radio', { name: 'Anton' }).click();
  await page.waitForFunction(() => window.__pcm.doc().layers[2].text.font === 'anton');
  await fold(page, 'Line up');
  await page.getByRole('radio', { name: 'Left', exact: true }).click();
  await page.waitForFunction(() => window.__pcm.doc().layers[2].text.align === 'left');
  await fold(page, 'Color');
  await page.getByRole('radiogroup', { name: 'Text color' }).getByRole('radio', { name: '#f59e0b' }).click();
  await page.waitForFunction(() => window.__pcm.doc().layers[2].text.color !== '#ffffff');
  const redrawn = (await state(page)).doc.layers[2];
  check(redrawn.src !== words.src && redrawn.name === 'Beach day', 'typing, a font and a color redraw the words');
  await settle(page, 500);
  await snap(page, 'desktop-20-text');
  await page.getByRole('toolbar', { name: 'Tools' }).getByRole('button', { name: 'Add', exact: true }).hover();
  await page.getByRole('menuitem', { name: 'Shape', exact: true }).click();
  await page.waitForFunction(() => window.__pcm.doc().layers.length === 4);
  await fold(page, 'Shape');
  await page.getByRole('radio', { name: 'Star' }).click();
  check((await state(page)).doc.layers[3].shape?.type === 'star', 'Add, Shape puts a shape on the picture, and its kind can change');
  const kinds = page.getByRole('radiogroup', { name: 'Shape', exact: true }).getByRole('radio');
  const kindNames = await kinds.evaluateAll((els) => els.map((el) => `${el.getAttribute('aria-label')}:${el.textContent}:${el.querySelectorAll('svg').length}`));
  check(kindNames.length === 8 && kindNames.every((k) => /^\w+::1$/.test(k)), `the shapes are shown as shapes, each still named (${kindNames.join(' ')})`);
  // A border: how thick in the picture's pixels, and its color.
  const plainStar = await layerOf(page, 3);
  await fold(page, 'Border');
  await nudge(page, 'Border thickness', 'ArrowRight', 8);
  let star = await layerOf(page, 3);
  check(
    star.shape.border && Math.round(star.shape.border.width * star.scale) === 8 && star.w > plainStar.w && Math.abs(star.x - plainStar.x) < 0.01,
    `a shape takes a border (8 px on the picture, ${star.shape.border?.color}), growing outwards from where it sits`,
  );
  await page.getByRole('radiogroup', { name: 'Border color' }).getByRole('radio', { name: '#22c55e' }).click();
  check((await layerOf(page, 3)).shape.border.color === '#22c55e', 'the border has its own color');
  // The star's top point is 20 pixels down its own picture; the border's rounded tip sits just above that.
  star = await layerOf(page, 3);
  const edgePx = await photoColour(page, star.src, 0.5, (20 + star.shape.border.width * 0.45) / star.h);
  check(edgePx[1] > edgePx[0] + 40 && edgePx[1] > edgePx[2] + 40, `and it is drawn round the shape (${edgePx})`);
  await snap(page, 'desktop-21-shape');
  // No color: only the border is left, and what is under shows through. Undo fills it again.
  await fold(page, 'Color');
  await page.getByRole('radiogroup', { name: 'Shape color' }).getByRole('radio', { name: 'None' }).click();
  const hollow = await layerOf(page, 3);
  const clear = await page.evaluate(
    async ([id]) => {
      const c = await window.__pcm.ensureAsset(id);
      return c.getContext('2d').getImageData(Math.round(c.width / 2), Math.round(c.height * 0.55), 1, 1).data[3];
    },
    [hollow.src],
  );
  check(hollow.shape.color === '' && hollow.shape.border?.color === '#22c55e' && clear === 0, `a shape can have no color: only its border shows (alpha ${clear} in the middle)`);
  await page.keyboard.press('Control+z');
  check((await layerOf(page, 3)).shape.color === star.shape.color, 'and Undo fills it again');
  await page.evaluate((id) => window.__pcm.select(id), words.id);
  await settle(page);
  await fold(page, 'Border');
  for (let i = 0; i < 4; i++) {
    await nudge(page, 'Border thickness', 'ArrowRight', 1);
    await page.waitForFunction((n) => Math.round((window.__pcm.doc().layers[2].text.border?.width ?? 0) * window.__pcm.doc().layers[2].scale) === n, i + 1);
  }
  await tool(page, 'Blend');
  await chip(page, 'Done').click();
  const lettered = await layerOf(page, 2);
  check(lettered.text.border && Math.round(lettered.text.border.width * lettered.scale) === 4, 'text takes a border too, and keeps it when the panel is left');
  await page.evaluate((id) => window.__pcm.select(id), star.id);

  // Merge with more than two layers: the screen dims and asks which one.
  await fromMore(page, 'Merge with…', 'Layer');
  const asking = page.getByRole('group', { name: 'Merge with which layer?' });
  await asking.waitFor();
  const offered = await asking.getByRole('button').evaluateAll((els) => els.map((el) => `${el.getAttribute('aria-label')}${el.disabled ? ' (off)' : ''}`));
  check(
    (await page.locator('.pmm-merge-scrim').isVisible()) &&
      offered.length === 4 &&
      offered.filter((o) => o.startsWith('Merge with ')).length === 3 &&
      offered.filter((o) => o.endsWith('(off)')).length === 1,
    `Merge dims the screen and offers the other layers: ${offered.join(' | ')}`,
  );
  await snap(page, 'desktop-21b-merge-pick');
  await page.keyboard.press('Escape');
  check((await page.locator('.pmm-merge-scrim').count()) === 0 && (await state(page)).doc.layers.length === 4, 'Escape calls the merge off');
  await fromMore(page, 'Merge with…', 'Layer');
  await asking.getByRole('button', { name: 'Merge with Beach day' }).click();
  await page.waitForFunction(() => window.__pcm.doc().layers.length === 3 && !window.__pcm.mix().busy, null, { timeout: 60000 });
  s = await state(page);
  check(s.doc.layers[2].kind === 'photo' && s.doc.layers[2].id === words.id && s.sel === words.id, 'picking one merges the two into a single layer, where the picked one was');
  await page.keyboard.press('Control+z');
  await page.waitForFunction(() => window.__pcm.doc().layers.length === 4);

  // No limit on layers: only a word of warning.
  for (let i = 0; i < 6; i++) await page.keyboard.press('Control+d');
  s = await state(page);
  const warned = await page.evaluate(() => window.__pcm.mix().notice?.text ?? '');
  check(s.doc.layers.length === 10 && /layers/.test(warned), `a mix can hold more than 8 layers, with a warning ("${warned}")`);
  for (let i = 0; i < 80 && (await state(page)).doc.layers.length > 2; i++) await page.keyboard.press('Control+z');
  check((await state(page)).doc.layers.length === 2, 'undo takes them all back, the text and shape too');

  // --- Project file -----------------------------------------------------------------------------------
  await more(page);
  await page.getByRole('menuitem', { name: 'Project file', exact: true }).click();
  const [fileDownload] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: 'Save project file' }).click()]);
  const filePath = await fileDownload.path();
  check(/\.pcmix\.json$/.test(fileDownload.suggestedFilename()), `saves a project file (${fileDownload.suggestedFilename()})`);
  await more(page);
  await page.getByRole('menuitem', { name: 'Project file', exact: true }).click();
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('menuitem', { name: 'Open project file' }).click()]);
  await picker.setFiles(filePath);
  await page.waitForFunction((id) => window.__pcm.mix().screen === 'editor' && window.__pcm.doc() && window.__pcm.doc().id !== id && !window.__pcm.mix().busy, docId, { timeout: 30000 });
  s = await state(page);
  check(s.doc.layers.length === 2 && s.doc.name === 'beach', 'opening the file brings the mix back as a copy');
  await page.getByRole('button', { name: 'My mixes' }).click();
  await page.waitForFunction(() => window.__pcm.mix().screen === 'library');
  await page.locator(`[data-project="${docId}"] .pmm-card-open`).click();
  await page.waitForFunction((id) => window.__pcm.mix().screen === 'editor' && window.__pcm.doc()?.id === id, docId);
  await settle(page, 600);

  // --- Save, reload, start again -----------------------------------------------------------------
  await page.getByRole('button', { name: 'Save picture' }).click();
  await page.getByRole('radio', { name: 'PNG', exact: true }).click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save', exact: true }).click()]);
  check(/\.png$/.test(download.suggestedFilename()), `saves ${download.suggestedFilename()}`);
  await page.waitForTimeout(1200);
  await page.reload();
  await page.waitForFunction(() => window.__pcm?.mix().screen === 'editor');
  s = await state(page);
  check(s.doc.id === docId && s.doc.layers.length === 2, 'a reload comes back to the same mix');
  await page.getByRole('button', { name: 'Menu' }).click();
  await page.getByText('New mix').click();
  await page.waitForFunction(() => window.__pcm.mix().screen === 'start');
  check(await page.locator('.pmm-recent-item').first().isVisible(), 'New mix goes to the first screen, with the last mix under Recent');
  await snap(page, 'desktop-19-start-recent');
  await page.getByRole('button', { name: 'My mixes' }).first().click();
  await page.waitForFunction(() => window.__pcm.mix().screen === 'library');
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  check((await state(page)).screen === 'start', 'from My mixes with nothing open, Back goes to the first screen');
  await page.locator(`.pmm-recent-item[data-project="${docId}"]`).click();
  await page.waitForFunction(() => window.__pcm.mix().screen === 'editor');
  check((await state(page)).doc.id === docId, 'Recent opens the mix again');

  // Settings: methods, and the earlier versions as plain links.
  await page.getByRole('button', { name: 'Menu' }).click();
  await page.getByText('Settings', { exact: true }).click();
  await page.getByRole('radiogroup', { name: 'Fill method' }).waitFor();
  check(await page.getByRole('link', { name: 'version A' }).isVisible(), 'Settings lets you pick methods, and (in Advanced) links to versions A and B');
  const app = page.getByTestId('desktop-link');
  check(
    (await app.getAttribute('href')) === 'https://github.com/lightkuro/LogoCircle/releases' &&
      (await page.getByTestId('generative').count()) === 0 &&
      (await page.getByRole('toolbar', { name: 'Tools' }).getByRole('button', { name: 'Generate' }).count()) === 0,
    'Settings links to the desktop app, and a browser is offered no generative tools',
  );
  await snap(page, 'desktop-22-settings');
  await page.getByRole('link', { name: 'version A' }).click();
  await page.waitForFunction(() => document.documentElement.dataset.pmVersion === 'a');
  check(true, 'the link opens version A');
  check(errors.length === 0, `no errors on the page${errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''}`);
  await context.close();
}

/** A phone on its side: nothing is cut off, and the picture gets the room beside the tool's panel. */
async function sideways(browser) {
  console.log('Phone on its side (iPhone 13)');
  const context = await browser.newContext({ ...devices['iPhone 13 landscape'] });
  const page = await context.newPage();
  page.__tag = 'phone';
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${BASE}/photo`);
  await page.waitForFunction(() => window.__pcm?.mix().screen === 'start');
  const beach = await makeBeach(page, 1200, 900);
  await choose(page, () => page.getByRole('button', { name: 'Add photos' }).tap(), [{ name: 'beach.jpg', mimeType: 'image/jpeg', buffer: beach }]);
  await settle(page, 500);
  const vp = page.viewportSize();
  const onScreen = async (selector) => {
    const b = await page.locator(selector).boundingBox();
    return !!b && b.x >= 0 && b.y >= 0 && b.x + b.width <= vp.width && b.y + b.height <= vp.height;
  };
  /** How much of the screen's height the picture has. */
  const pictureShare = async () => {
    const s = await state(page);
    return (s.doc.h * s.view.k) / vp.height;
  };
  check((await onScreen('.pmm-dock')) && (await allReachable(page, '.pmm-dock button.tool')).bad.length === 0, 'on its side, the bar of tools is all on the screen');
  await snap(page, 'side-01-editor');
  for (const name of ['Adjust', 'Cut', 'Fill', 'Blend', 'Crop', 'Warp']) {
    await tool(page, name);
    await settle(page, 500);
    // Choices further along a row are a swipe away by design: the row's arrows stand for them here.
    const controls = await allReachable(
      page,
      '.pmm-panel .chip:not(.pmm-pages .chip):not(.pmm-paged .chip), .pmm-panel .seg button, .pmm-panel .pmm-iconseg-b, .pmm-panel .pmm-nav, .pmm-panel .pmm-page',
    );
    const share = await pictureShare();
    const s = await state(page);
    const panel = await page.locator('.pmm-panel').boundingBox();
    const left = s.view.x + (await page.locator('.pmm-stage').boundingBox()).x;
    check(
      (await onScreen('.pmm-panel')) && controls.bad.length === 0 && share > 0.5 && left >= panel.x + panel.width,
      `${name}: the panel is all on the screen (${controls.count} controls), with the picture beside it at ${Math.round(share * 100)}% of the height`,
    );
    if (name === 'Adjust') await snap(page, 'side-02-adjust');
  }
  await page.locator('.pmm-panel').getByRole('button', { name: 'Done', exact: true }).tap();
  check(errors.length === 0, `no errors on the page${errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''}`);
  await context.close();
}

async function phone(browser) {
  console.log('Phone (iPhone 13)');
  const context = await browser.newContext({ ...devices['iPhone 13'] });
  const page = await context.newPage();
  page.__tag = 'phone';
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${BASE}/photo`);
  await page.waitForFunction(() => window.__pcm?.mix().screen === 'start');
  await snap(page, 'phone-01-start');
  const beach = await makeBeach(page, 1600, 1200);
  await choose(page, () => page.getByRole('button', { name: 'Add photos' }).tap(), [{ name: 'beach.jpg', mimeType: 'image/jpeg', buffer: beach }]);
  await settle(page, 500);
  const vp = page.viewportSize();
  const dock = await page.locator('.pmm-dock').boundingBox();
  const tools = await allReachable(page, '.pmm-dock button.tool');
  check(dock.x >= 0 && dock.x + dock.width <= vp.width && tools.count === 7 && tools.bad.length === 0, `all ${tools.count} tools fit across the phone`);
  const top = await page.locator('.pmm-top').boundingBox();
  check(top.x >= 0 && top.x + top.width <= vp.width, 'the top bars fit');
  await snap(page, 'phone-02-editor');

  await tool(page, 'Cut');
  await page.waitForFunction(() => window.__pcm.mix().ai === 'ready', null, { timeout: 120000 });
  await settle(page, 500);
  const panel = await allReachable(page, '.pmm-panel .chip, .pmm-panel .seg button, .pmm-panel .pmm-iconseg-b');
  check(panel.bad.length === 0, `every cut-out control fits (${panel.count})${panel.bad.length ? ': not ' + panel.bad : ''}`);
  const tall = await page.evaluate(() => document.querySelector('.pmm-panel').getBoundingClientRect().height / innerHeight);
  check(tall < 0.27, `the Cut panel leaves the picture room (${Math.round(tall * 100)}% of the screen's height)`);
  // The tool in hand has the bar's place; the picture gets the room, and Done brings the bar back.
  check((await page.locator('.pmm-dock').count()) === 0 && (await chip(page, 'Done').count()) === 1, 'in a tool the bar of tools makes room, and Done is right there');
  await snap(page, 'phone-03-cut-panel');
  // Cut shows the layer on its own; the checkerboard button brings the rest of the picture back round it.
  const solo = page.locator('.pmm-strip [data-solo]');
  check((await solo.getAttribute('aria-pressed')) === 'true', 'Cut starts with only this layer in view');
  await solo.tap();
  check((await page.evaluate(() => window.__pcm.mix().solo)) === false, 'the checkerboard button switches the rest of the picture on and off');
  await solo.tap();
  // Pan, beside the layers: one finger then looks around, and the tool waits.
  const panButton = page.locator('.pmm-strip [data-mode="pan"]');
  await panButton.tap();
  const view0 = (await state(page)).view;
  const mid0 = await layerPoint(page, (await state(page)).doc.layers[0].id, 0.5, 0.5);
  const cdp0 = await context.newCDPSession(page);
  await cdp0.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: mid0.x, y: mid0.y }] });
  for (let i = 1; i <= 6; i++) await cdp0.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: mid0.x + i * 8, y: mid0.y + i * 5 }] });
  await cdp0.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await settle(page, 200);
  const view1 = (await state(page)).view;
  check(
    Math.abs(view1.x - view0.x - 48) < 4 && !(await state(page)).doc.layers[0].mask && (await page.locator('.pmm-msg .hint-pill b').textContent()) === 'Pan',
    'with Pan on, a finger in a tool moves the view and cuts nothing',
  );
  await panButton.tap();
  await page.keyboard.press('0');
  await settle(page, 400);
  const id = (await state(page)).doc.layers[0].id;
  const ball = await layerPoint(page, id, 0.36, 0.6);
  await page.touchscreen.tap(ball.x, ball.y);
  await page.waitForFunction(() => !!window.__pcm.doc().layers[0].mask && !window.__pcm.mix().busy, null, { timeout: 60000 });
  const m = await maskInfo(page, (await state(page)).doc.layers[0].mask, [
    [0.36, 0.6],
    [0.8, 0.2],
  ]);
  check(m.at[0] > 200 && m.at[1] < 40, 'a tap with Smart keeps the ball');
  await snap(page, 'phone-04-cut-smart');
  await tool(page, 'Adjust');
  await snap(page, 'phone-05-adjust');
  await page.getByRole('radio', { name: 'Looks' }).tap();
  await settle(page);
  await snap(page, 'phone-06-looks');
  await tool(page, 'Fill');
  await snap(page, 'phone-07-fill');
  await page.locator('.pmm-panel').getByRole('button', { name: 'Done' }).tap();

  check((await page.locator('.pmm-dock').count()) === 1, 'Done brings the bar of tools back');
  // The Move button is beside the layers. Tapped, it flips to Pan and back; held, it opens its list.
  const modeButton = page.locator('.pmm-strip [data-mode]');
  await modeButton.tap();
  check((await page.evaluate(() => window.__pcm.mix().moveMode)) === 'pan' && (await page.locator('.pmm-msg .hint-pill b').textContent()) === 'Pan', 'tapping Move switches to Pan, and says so');
  await modeButton.tap();
  check((await page.evaluate(() => window.__pcm.mix().moveMode)) === 'move', 'tapping again goes back to Move');
  const touch = await context.newCDPSession(page);
  const press = async (x, y, ms, during) => {
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await page.waitForTimeout(ms);
    const seen = during ? await during() : undefined;
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    return seen;
  };
  const mb = await modeButton.boundingBox();
  await press(mb.x + mb.width / 2, mb.y + mb.height / 2, 650);
  check(
    (await page.getByRole('menuitem', { name: /^Select/ }).isVisible()) && (await page.evaluate(() => window.__pcm.mix().moveMode)) === 'move',
    'holding it opens Move, Pan and Select, and changes nothing by itself',
  );
  await snap(page, 'phone-08-move-menu');
  await page.getByRole('menuitem', { name: /^Select/ }).tap();
  check((await page.evaluate(() => window.__pcm.mix().moveMode)) === 'pick', 'Select can be picked with a finger');
  await page.evaluate(() => window.__pcm.set({ moveMode: 'move' }));

  // A finger held on the picture opens the menu a right-click opens, and lifting the finger leaves it open.
  const menus = () => page.evaluate(() => [...document.querySelectorAll('[role=menu]')].map((m) => m.textContent).filter((t) => t.includes('Duplicate')).length);
  const spot = await layerPoint(page, id, 0.36, 0.6);
  const whileHeld = await press(spot.x, spot.y, 750, menus);
  await settle(page, 300);
  const afterLift = await menus();
  check(whileHeld === 1 && afterLift === 1, `holding a finger on the picture opens its menu (${whileHeld} while held, ${afterLift} after lifting)`);
  await snap(page, 'phone-08b-hold-menu');
  await page.keyboard.press('Escape');
  await settle(page);
  if ((await menus()) > 0) await page.touchscreen.tap(8, 300);
  await settle(page);

  // No list hangs off the side of the screen.
  await page.getByRole('toolbar', { name: 'Tools' }).getByRole('button', { name: 'Add' }).tap();
  const listBox = await page.getByRole('menu', { name: 'Add' }).boundingBox();
  check(listBox.x >= 0 && listBox.x + listBox.width <= vp.width, `the Add list is all on the screen (${Math.round(listBox.x)} to ${Math.round(listBox.x + listBox.width)} of ${vp.width})`);
  await snap(page, 'phone-08c-add-list');
  // Whatever puts a list off the screen, it is brought back: here it is pushed off by hand.
  const pushed = await page.evaluate(async () => {
    const m = document.querySelector('[role=menu][aria-label=Add]');
    m.style.marginLeft = '-260px';
    const off = m.getBoundingClientRect().left;
    window.dispatchEvent(new Event('resize'));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const r = m.getBoundingClientRect();
    return { off, left: r.left, right: r.right };
  });
  check(
    pushed.off < 0 && pushed.left >= 0 && pushed.right <= vp.width,
    `a list pushed off the screen (to ${Math.round(pushed.off)}) comes back (${Math.round(pushed.left)} to ${Math.round(pushed.right)})`,
  );
  await page.touchscreen.tap(vp.width / 2, 200);
  await settle(page);
  // On the narrowest and on a wide phone, the first and the last list of the bar both fit.
  for (const width of [320, 430]) {
    await page.setViewportSize({ width, height: vp.height });
    await settle(page, 300);
    for (const name of ['Add', 'More']) {
      await page.getByRole('toolbar', { name: 'Tools' }).getByRole('button', { name }).tap();
      await settle(page, 300);
      const b = await page.getByRole('menu', { name }).boundingBox();
      check(b.x >= 0 && b.x + b.width <= width && b.y >= 0, `${width} wide: the ${name} list is all on the screen (${Math.round(b.x)} to ${Math.round(b.x + b.width)})`);
      await page.touchscreen.tap(width / 2, 200);
      await settle(page);
    }
  }
  await page.setViewportSize(vp);
  await settle(page, 300);
  await page.getByRole('toolbar', { name: 'Tools' }).getByRole('button', { name: 'Add' }).tap();
  await page.touchscreen.tap(vp.width / 2, 200);
  await settle(page);

  // Settings can keep the bar of tools there while a tool is in hand.
  await page.evaluate(() => window.__pcm.set({ sheet: 'settings' }));
  await page.getByRole('radio', { name: 'Always there' }).tap();
  await page.evaluate(() => window.__pcm.set({ sheet: null }));
  await page.evaluate(() => window.__pcm.select(window.__pcm.doc().layers[0].id));
  await settle(page, 500);
  await tool(page, 'Adjust');
  check((await page.locator('.pmm-dock').count()) === 1 && (await page.locator('.pmm-panel').count()) === 1, 'Settings can keep the bar of tools under the tool in hand');
  await tool(page, 'Adjust');
  await page.evaluate(() => window.__pcm.set({ sheet: 'settings' }));
  await page.getByRole('radio', { name: 'Makes room' }).tap();
  await page.evaluate(() => window.__pcm.set({ sheet: null }));
  await settle(page, 500);

  // Text on a phone.
  await page.getByRole('toolbar', { name: 'Tools' }).getByRole('button', { name: 'Add' }).tap();
  await page.getByRole('menuitem', { name: 'Text', exact: true }).tap();
  await page.waitForFunction(() => window.__pcm.doc().layers.length === 2);
  await settle(page, 500);
  const words = await allReachable(page, '.pmm-panel .pmm-words, .pmm-panel .pmm-folds .chip');
  const textTall = await page.evaluate(() => document.querySelector('.pmm-panel').getBoundingClientRect().height / innerHeight);
  check(words.count === 5 && words.bad.length === 0 && textTall < 0.18, `the words box and its four buttons fit, in ${Math.round(textTall * 100)}% of the screen's height`);
  await fold(page, 'Font');
  const arrows = () => page.locator('.pmm-fold .pmm-page').evaluateAll((els) => els.filter((el) => el.querySelector('svg')?.getBoundingClientRect().width > 0).map((el) => el.dataset.side));
  const atStart = await arrows();
  check(
    (await page.locator('.pmm-fold .pmm-chips.pmm-paged').count()) === 1 && (await page.locator('.pmm-fold .pmm-font').count()) > 8 && atStart.join() === 'on',
    `the fonts are too many for two pages, so that row slides, with an arrow on the side that has more (${atStart.join()})`,
  );
  await page.locator('.pmm-fold .pmm-page[data-side="on"]').tap();
  await settle(page, 600);
  const further = await arrows();
  check(further.includes('back') && further.includes('on'), `part way along, there is an arrow at each end (${further.join()})`);
  await fold(page, 'Line up');
  const lined = page.getByRole('radiogroup', { name: 'Line up' }).getByRole('radio');
  await lined.nth(2).tap();
  await page.waitForFunction(() => window.__pcm.doc().layers[1].text.align === 'right');
  check((await lined.count()) === 3, 'one button opens the three ways to line the words up');
  await page.locator('.pmm-fold-back').tap();
  await snap(page, 'phone-08b-text');

  // The menu (with the mode switch), My mixes, and back.
  await page.getByRole('button', { name: 'Menu' }).tap();
  await page.getByText('Back to LogoCircle').waitFor();
  await settle(page);
  check(await page.getByRole('dialog').getByRole('radio', { name: 'Advanced' }).isVisible(), 'on a phone the mode switch is in the menu');
  await snap(page, 'phone-09-menu');
  await page.getByRole('dialog').getByText('My mixes').tap();
  await page.waitForFunction(() => window.__pcm.mix().screen === 'library');
  await settle(page);
  await snap(page, 'phone-10-library');
  await page.getByRole('button', { name: 'Back', exact: true }).tap();
  check((await state(page)).screen === 'editor', 'Back returns to the photo');
  check(errors.length === 0, `no errors on the page${errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''}`);
  await context.close();
}

async function expand(browser) {
  console.log('Expand (Advanced)');
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await context.newPage();
  page.__tag = 'desktop';
  await page.goto(`${BASE}/photo`);
  await page.waitForFunction(() => window.__pcm?.mix().screen === 'start');
  const beach = await makeBeach(page, 800, 600);
  await choose(page, () => page.getByRole('button', { name: 'Add photos' }).click(), [{ name: 'small.jpg', mimeType: 'image/jpeg', buffer: beach }]);
  await settle(page);
  await fromMore(page, 'Canvas size');
  check((await page.getByRole('slider', { name: 'Expand by' }).count()) === 0, 'Standard has no Expand');
  await page.getByRole('radio', { name: 'Advanced' }).click();
  await nudge(page, 'Expand by', 'ArrowLeft', 1);
  const before = await photoColour(page, (await state(page)).doc.layers[0].src, 0.5, 0.2);
  await chip(page, 'Expand').click();
  await page.waitForFunction(() => window.__pcm.doc().w > 800 && !window.__pcm.mix().busy, null, { timeout: 120000 });
  const s = await state(page);
  const l = s.doc.layers[0];
  check(s.doc.w === 960 && s.doc.h === 720 && l.w === 960 && l.h === 720, `Expand by 10% makes the picture ${s.doc.w} × ${s.doc.h}`);
  // The new top edge is sky like the sky it grew from, and the photo itself is untouched.
  const edge = await photoColour(page, l.src, 0.5, 0.03);
  const same = await photoColour(page, l.src, 0.5, (0.2 * 600 + 60) / 720);
  check(edge[2] > 150 && edge[2] > edge[0] && same.every((v, i) => Math.abs(v - before[i]) <= 3), `the new edge is filled in to match (${edge}), and the photo is unchanged`);
  await settle(page, 600);
  await snap(page, 'desktop-23-expand');
  await page.keyboard.press('Control+z');
  check((await state(page)).doc.w === 800, 'undo puts it back');
  await context.close();
}

/**
 * A roomy desktop window: a column down the left for the picked layer, the tool in hand above the
 * dock, the mode named above the middle of the dock, and the column can be hidden.
 */
async function roomy(browser) {
  console.log('Desktop, roomy (1440 × 900)');
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.__tag = 'desktop';
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${BASE}/photo`);
  await page.waitForFunction(() => window.__pcm?.mix().screen === 'start');
  const beach = await makeBeach(page, 1600, 1000);
  await choose(page, () => page.getByRole('button', { name: 'Add photos' }).click(), [{ name: 'beach.jpg', mimeType: 'image/jpeg', buffer: beach }]);
  await settle(page, 600);
  const dock = page.getByRole('toolbar', { name: 'Tools' });
  const side = page.locator('.pmm-sidebar');
  const mode = page.getByTestId('mode');
  const bar = page.locator('.pmm-bottom .pmm-panel');

  const names = await dock.locator('button.tool > span').allTextContents();
  check(names.join(',') === 'Move,Pan,Select,Add,Fill,Cut,Adjust,Blend,Crop,More', `the dock has Move, Pan and Select each, and one Add: ${names.join(', ')}`);
  const column = await side.boundingBox();
  const beachId = (await state(page)).doc.layers[0].id;
  const left = await layerPoint(page, beachId, 0, 0.5);
  const head = side.locator('.pmm-insp-head');
  check(
    (await side.getByRole('region', { name: 'Photo' }).count()) === 1 && left.x > column.x + column.width && /1600 × 1000 px/.test((await head.textContent()) ?? ''),
    'a picked photo has its panel in the column, headed with its size, and the picture stands clear of it',
  );
  const dockBox = await dock.boundingBox();
  const line = await mode.boundingBox();
  check(
    (await mode.locator('b').textContent()) === 'Move' &&
      Math.abs(line.x + line.width / 2 - (dockBox.x + dockBox.width / 2)) < 3 &&
      line.y + line.height <= dockBox.y &&
      (await page.locator('.pmm-msg .hint-pill').count()) === 0,
    'the mode in hand is named above the middle of the dock, not over the picture',
  );

  // Lists from the dock fit without scroll bars.
  await dock.getByRole('button', { name: 'More', exact: true }).hover();
  const list = page.getByRole('menu', { name: 'More' });
  await list.waitFor();
  const fit = await page.locator('.pmm-dock .flyout').evaluate((el) => el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth);
  check(fit, 'More fits without scrolling');
  await page.mouse.move(800, 400);
  await settle(page, 300);

  // A pressed button that is on stays the color of on.
  const moveButton = dock.getByRole('button', { name: 'Move', exact: true });
  const colour = () => moveButton.evaluate((el) => getComputedStyle(el).backgroundColor);
  const on = await colour();
  const box = await moveButton.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  const pressed = await colour();
  await page.mouse.up();
  check(on === pressed, `pressing Move, which is on, keeps its color (${on} → ${pressed})`);
  await dock.getByRole('button', { name: 'Pan', exact: true }).click();
  check((await page.evaluate(() => window.__pcm.mix().moveMode)) === 'pan' && (await mode.locator('b').textContent()) === 'Pan', 'Pan has its own button, and the line above the dock says Pan');
  await moveButton.click();

  // A second photo, from Add.
  const flower = await makeFlower(page, 400, 400);
  await choose(page, () => addFromDock(page, 'Photo'), [{ name: 'flower.png', mimeType: 'image/png', buffer: flower }]);
  await settle(page, 500);
  let s = await state(page);
  const flowerId = s.doc.layers[1].id;
  check(s.doc.layers.length === 2 && s.sel === flowerId, 'Add › Photo adds a photo');

  // Move from anywhere: from the right-click menu, a drag far from the layer moves it.
  let c = await layerPoint(page, flowerId, 0.5, 0.5);
  await page.mouse.click(c.x, c.y, { button: 'right' });
  await page.locator('.ctx-menu').waitFor();
  await page.locator('.ctx-menu').getByText('Move from anywhere').click();
  await settle(page, 200);
  check(
    (await page.evaluate(() => window.__pcm.mix().moveAnywhere)) && (await mode.locator('b').textContent()) === 'Move from anywhere',
    'right-click › Move from anywhere turns it on, and the line above the dock says so',
  );
  const far = await layerPoint(page, beachId, 0.1, 0.85);
  let was = await state(page);
  await drag(page, [far, { x: far.x + 90, y: far.y - 40 }]);
  s = await state(page);
  check(
    s.sel === flowerId && s.doc.layers[1].x > was.doc.layers[1].x + 30 && s.doc.layers[0].x === was.doc.layers[0].x && s.view.x === was.view.x,
    'then a drag on another part of the picture moves the picked layer, and nothing else',
  );
  await page.keyboard.press('Escape');
  check(!(await page.evaluate(() => window.__pcm.mix().moveAnywhere)), 'Escape stops it');
  const button = side.getByRole('button', { name: 'Move from anywhere' });
  await button.click();
  check((await page.evaluate(() => window.__pcm.mix().moveAnywhere)) && (await button.getAttribute('aria-pressed')) === 'true', 'the photo panel has it as a button too');
  await mode.getByRole('button', { name: 'Stop' }).click();
  check(!(await page.evaluate(() => window.__pcm.mix().moveAnywhere)), 'and Stop above the dock ends it');
  await page.keyboard.press('Control+z');
  await settle(page, 300);

  // The column's own buttons: hide, flip, order.
  await side.getByRole('button', { name: 'Flip sideways' }).click();
  await side.getByRole('button', { name: 'Hide', exact: true }).click();
  s = await state(page);
  check(s.doc.layers[1].flipX && s.doc.layers[1].hidden, 'the column flips and hides the picked layer');
  await side.getByRole('button', { name: 'Show', exact: true }).click();
  await side.getByRole('button', { name: 'Move down' }).click();
  s = await state(page);
  check(!s.doc.layers.find((l) => l.id === flowerId).hidden && s.doc.layers[0].id === flowerId, 'shows it again, and moves it down');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await settle(page, 300);

  // Crop: the tool is above the dock while the column keeps the layer. The size can be typed, and the workspace dims.
  await page.evaluate((id) => window.__pcm.select(id), flowerId);
  await dock.getByRole('button', { name: 'Crop', exact: true }).click();
  await page.getByRole('radio', { name: 'Square' }).click();
  const width = bar.getByRole('textbox', { name: 'Crop width' });
  await width.fill('120');
  await page.keyboard.press('Enter');
  await settle(page, 300);
  const crop = await page.evaluate(() => window.__pcm.mix().layerCrop);
  const height = await bar.getByRole('textbox', { name: 'Crop height' }).inputValue();
  const flowerScale = (await layerOf(page, 1)).scale;
  check(
    near(crop.w * flowerScale, 120, 1) && near(crop.h, crop.w, 0.5) && height === '120' && (await side.getByRole('region', { name: 'Photo' }).count()) === 1,
    `Crop sits above the dock with the photo still in the column; typing the width makes the box ${Math.round(crop.w * flowerScale)} wide, and Square keeps the height (${height})`,
  );
  const dim = await page.locator('.pmm-crop-dim').getAttribute('d');
  check(/^M-20000,-20000/.test(dim ?? '') && (await page.locator('.pmm-crop-whole').count()) === 1, "outside the box, the whole workspace is dimmed, with the layer's edge outlined");
  await snap(page, 'roomy-01-crop');
  await bar.getByRole('button', { name: 'Cancel', exact: true }).click();

  // Text: every setting in view under its name, none folded away.
  await addFromDock(page, 'Text');
  await settle(page, 600);
  const sections = await side.locator('.pmm-section-title').allTextContents();
  check(
    ['Font', 'Color', 'Border', 'Arrange', 'Order'].every((n) => sections.includes(n)) && (await side.locator('.pmm-folds').count()) === 0 && (await side.locator('.pmm-font-grid button').count()) > 8,
    `Text shows its settings as sections (${sections.join(', ')}), with the fonts all in view`,
  );
  await snap(page, 'roomy-02-text');

  // Nothing picked: the column shows the canvas.
  await page.evaluate(() => window.__pcm.select(null));
  await settle(page, 300);
  check(/Canvas/.test((await side.textContent()) ?? '') && (await side.getByRole('button', { name: 'Change size' }).count()) === 1, 'with nothing picked, the column shows the canvas and its size');

  // Hidden: the picture takes the room, and the picked text's settings go above the dock.
  await page.evaluate((id) => window.__pcm.select(id), beachId);
  const fitted = (await state(page)).view;
  await page.getByRole('button', { name: 'Hide side panel' }).click();
  await settle(page, 500);
  const wider = (await state(page)).view;
  check((await side.count()) === 0 && wider.k > fitted.k, `hiding the column gives the picture the room (${fitted.k.toFixed(3)} → ${wider.k.toFixed(3)})`);
  const textId = (await state(page)).doc.layers.find((l) => l.kind === 'text').id;
  await page.evaluate((id) => window.__pcm.select(id), textId);
  await settle(page, 300);
  check((await bar.locator('.pmm-folds').count()) === 1, "with it hidden, the text's settings sit above the dock");
  await page.reload();
  await page.waitForFunction(() => window.__pcm?.mix().screen === 'editor');
  await settle(page, 600);
  check((await side.count()) === 0 && (await page.getByRole('button', { name: 'Show side panel' }).count()) === 1, 'and it stays hidden after a reload');
  await page.getByRole('button', { name: 'Show side panel' }).click();
  await settle(page, 300);
  check((await side.count()) === 1, 'Show side panel brings it back');

  // Cut out sits above the dock, compact.
  await page.evaluate((id) => window.__pcm.select(id), beachId);
  await dock.getByRole('button', { name: 'Cut', exact: true }).click();
  await settle(page, 400);
  check(
    (await bar.getByRole('radiogroup', { name: /./ }).count()) > 0 && (await side.getByRole('region', { name: 'Photo' }).count()) === 1,
    'Cut out sits above the dock, the photo stays in the column',
  );
  await snap(page, 'roomy-03-cut');
  await bar.getByRole('button', { name: 'Done', exact: true }).click();

  check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
  await context.close();
}

/** A mix that does not start from a photo: a size and a background color, which is never picked by a click on the picture. */
async function blank(browser) {
  console.log('Blank start and backgrounds (1280 × 860)');
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await context.newPage();
  page.__tag = 'desktop';
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${BASE}/photo`);
  await page.waitForFunction(() => window.__pcm?.mix().screen === 'start');
  const starts = await page.locator('.pmm-start-actions button').allTextContents();
  check(starts.join(',') === 'Add photos,Add a logo,Background color', `the first screen offers ${starts.join(', ')}`);

  // Background color: a size, then a color.
  await page.getByRole('button', { name: 'Background color' }).click();
  const sheet = page.getByRole('dialog', { name: 'New mix' });
  await sheet.waitFor();
  await sheet.getByRole('radio', { name: /Portrait/ }).click();
  // The boxes fill in on the next render: give them a moment rather than read them at once.
  await page.waitForFunction(() => document.querySelector('[role="dialog"] input[aria-label="Height"]')?.value === '1350', null, { timeout: 2000 }).catch(() => undefined);
  const cardW = await sheet.getByRole('textbox', { name: 'Width' }).inputValue();
  const cardH = await sheet.getByRole('textbox', { name: 'Height' }).inputValue();
  check(cardW === '1080' && cardH === '1350', `a size card fills in the size (${cardW} × ${cardH})`);
  await sheet.getByRole('radio', { name: '#0ea5e9' }).click();
  await sheet.getByRole('button', { name: 'Start', exact: true }).click();
  await page.waitForFunction(() => window.__pcm.mix().screen === 'editor');
  await settle(page, 600);
  let s = await state(page);
  check(
    s.doc.w === 1080 && s.doc.h === 1350 && s.doc.layers.length === 1 && s.doc.layers[0].kind === 'background' && s.doc.layers[0].color === '#0ea5e9',
    `Start makes a ${s.doc.w} × ${s.doc.h} mix with a blue background`,
  );
  const bgId = s.doc.layers[0].id;
  const middle = await layerPoint(page, bgId, 0.5, 0.5);
  const px = await screenPixel(page, middle.x, middle.y);
  check(px[2] > 200 && px[0] < 60, `the picture shows the background color (${px.slice(0, 3)})`);
  await page.mouse.click(middle.x, middle.y);
  check((await state(page)).sel === null, 'a click on the background picks nothing');
  const corner = await page.evaluate(() => {
    const d = window.__pcm.doc();
    return { w: d.w, h: d.h };
  });

  // A photo on it is the picture: as large as fits, above the background.
  const flower = await makeFlower(page, 2160, 2700);
  await choose(page, () => addFromDock(page, 'Photo'), [{ name: 'flower.png', mimeType: 'image/png', buffer: flower }]);
  await settle(page, 500);
  s = await state(page);
  const shown = s.doc.layers[1];
  check(
    s.doc.layers.map((l) => l.kind).join(',') === 'background,photo' && near(shown.w * shown.scale, s.doc.w, 2) && near(shown.h * shown.scale, s.doc.h, 2) && s.doc.w === corner.w,
    'a photo goes on top, as large as fits, and the size stays',
  );

  // Picked from the list: its color, and no moving, cutting, filling or cropping.
  await page.locator(`.pmm-strip-list .pmm-layer[data-layer="${bgId}"]`).click();
  await settle(page, 300);
  const dock = page.getByRole('toolbar', { name: 'Tools' });
  const off = await Promise.all(['Fill', 'Cut', 'Crop'].map((n) => dock.getByRole('button', { name: n, exact: true }).isDisabled()));
  check((await state(page)).sel === bgId && (await page.getByTestId('background-panel').count()) === 1 && off.every(Boolean), 'picked from the list, it shows its colors; Fill, Cut and Crop are off');
  await page.getByTestId('background-panel').getByRole('radio', { name: '#ec4899' }).click();
  s = await state(page);
  check(s.doc.layers[0].color === '#ec4899' && s.sel === bgId, 'a swatch changes its color');
  const before = s.doc.layers[0];
  const edge = await layerPoint(page, s.doc.layers[1].id, 0.02, 0.5);
  await drag(page, [
    { x: edge.x - 4, y: edge.y },
    { x: edge.x + 60, y: edge.y + 40 },
  ]);
  s = await state(page);
  check(s.doc.layers[0].x === before.x && s.doc.layers[0].y === before.y && s.sel === bgId, 'a drag does not move it');
  await page.keyboard.press('ArrowRight');
  check((await state(page)).doc.layers[0].x === before.x, 'nor does an arrow key');
  await page.keyboard.press('0');

  // Add › Background puts another under everything, picked.
  await addFromDock(page, 'Background');
  s = await state(page);
  check(s.doc.layers.length === 3 && s.doc.layers[0].kind === 'background' && s.sel === s.doc.layers[0].id && s.doc.layers[0].id !== bgId, 'Add › Background goes under everything, picked');
  await snap(page, 'blank-01-background');

  // New mix from My mixes: the same choices as the first screen.
  await page.getByRole('button', { name: 'My mixes' }).click();
  await page.waitForFunction(() => window.__pcm.mix().screen === 'library');
  await page.getByRole('button', { name: /New mix/ }).click();
  await page.waitForFunction(() => window.__pcm.mix().screen === 'start');
  check(await page.getByRole('button', { name: 'Background color' }).isVisible(), 'New mix in My mixes goes to the first screen, not straight to a file');

  // A logo starts with the size remembered and nothing under it, then asks which logo.
  await page.getByRole('button', { name: 'Add a logo' }).click();
  await sheet.waitFor();
  const none = await sheet.getByRole('radio', { name: 'None' }).getAttribute('aria-checked');
  await sheet.getByRole('button', { name: 'Choose logo' }).click();
  await page.waitForFunction(() => window.__pcm.mix().sheet === 'logos');
  s = await state(page);
  check(
    none === 'true' && s.doc.w === 1080 && s.doc.h === 1350 && s.doc.layers.length === 0,
    `a logo start keeps the size chosen last (${s.doc.w} × ${s.doc.h}), with no background, then lists the logos`,
  );

  check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
  await context.close();
}

/** The downloaded tools, end to end: install from Settings, choose them, and use them. Slow (large downloads, no GPU here), so only with E2E_ONLY=extras. */
async function extras(browser) {
  console.log('Downloaded tools');
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await context.newPage();
  page.__tag = 'desktop';
  await page.goto(`${BASE}/photo`);
  await page.waitForFunction(() => window.__pcm?.mix().screen === 'start');
  const beach = await makeBeach(page, 800, 600);
  await choose(page, () => page.getByRole('button', { name: 'Add photos' }).click(), [{ name: 'small.jpg', mimeType: 'image/jpeg', buffer: beach }]);
  await settle(page);
  const openSettings = async () => {
    await page.getByRole('button', { name: 'Menu' }).click();
    await page.getByText('Settings', { exact: true }).click();
    await page.getByRole('radiogroup', { name: 'Fill method' }).waitFor();
  };
  await openSettings();
  await page.getByRole('radiogroup', { name: 'Fill method' }).getByRole('radio', { name: 'Smart fill' }).click();
  check((await page.evaluate(() => window.__pcm.mix().fillMethod)) === 'built-in', 'a tool that is not downloaded cannot be chosen');
  await snap(page, 'extras-01-settings');
  for (const name of ['Smart fill', 'Select subject']) {
    await page.getByRole('button', { name: `Download ${name}` }).click();
    await page.getByRole('button', { name: `Remove ${name}` }).waitFor({ timeout: 300000 });
  }
  check(true, 'Smart fill and Select subject download and install from Settings');
  await page.getByRole('radiogroup', { name: 'Fill method' }).getByRole('radio', { name: 'Smart fill' }).click();
  await page.getByRole('radiogroup', { name: 'Auto cut-out method' }).getByRole('radio', { name: 'Select subject' }).click();
  await page.waitForFunction(() => window.__pcm.tools().fill && window.__pcm.tools().auto);
  check(true, 'once installed they can be chosen, and the tools switch over');
  await snap(page, 'extras-02-installed');
  await page.keyboard.press('Escape');
  await settle(page);

  await tool(page, 'Fill');
  const id = (await state(page)).doc.layers[0].id;
  const src = (await state(page)).doc.layers[0].src;
  const before = await photoColour(page, src, 0.78, 0.82);
  await page.evaluate(() => window.__pcm.set({ brush: 40 }));
  await drag(page, [await layerPoint(page, id, 0.73, 0.82), await layerPoint(page, id, 0.83, 0.82)], 8);
  await page.waitForFunction((s) => window.__pcm.doc().layers[0].src !== s && !window.__pcm.mix().busy, src, { timeout: 300000 });
  const after = await photoColour(page, (await state(page)).doc.layers[0].src, 0.78, 0.82);
  check(before[0] < 80 && after[0] > 170 && after[0] > after[2], `Fill with Smart fill removes the rock (was ${before}, now ${after})`);
  await snap(page, 'extras-03-smart-fill');
  await page.locator('.pmm-panel').getByRole('button', { name: 'Done' }).click();

  await tool(page, 'Cut');
  await chip(page, 'Auto').click();
  await page.waitForFunction(() => !!window.__pcm.doc().layers[0].mask && !window.__pcm.mix().busy, null, { timeout: 300000 });
  const m = await maskInfo(page, (await state(page)).doc.layers[0].mask, [
    [0.36, 0.6],
    [0.8, 0.15],
  ]);
  check(m.at[0] > 200 && m.at[1] < 40, `Auto with Select subject keeps the ball and not the sky (${(m.share * 100).toFixed(1)}% kept)`);
  await page.waitForTimeout(1100);
  await snap(page, 'extras-04-select-subject');

  // A reload: the tools are still installed and still chosen.
  await page.reload();
  await page.waitForFunction(() => window.__pcm?.mix().screen === 'editor');
  await page.waitForFunction(() => window.__pcm.tools().fill && window.__pcm.tools().auto, null, { timeout: 20000 });
  check(true, 'after a reload the downloaded tools are still in use');
  await context.close();
}

let server;
if (!process.env.E2E_URL) server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { cwd: join(here, '..'), stdio: 'ignore' });
await waitForServer();
const browser = await chromium.launch();
try {
  const only = process.env.E2E_ONLY;
  if (!only || only === 'desktop') await desktop(browser);
  if (!only || only === 'desktop' || only === 'roomy') await roomy(browser);
  if (!only || only === 'desktop' || only === 'blank') await blank(browser);
  if (!only || only === 'phone') await phone(browser);
  if (!only || only === 'phone' || only === 'side') await sideways(browser);
  if (!only || only === 'expand') await expand(browser);
  if (only === 'extras') await extras(browser);
} catch (e) {
  console.log('  FAIL', e.message.split('\n').slice(0, 6).join('\n'));
  failures++;
} finally {
  await browser.close();
  server?.kill();
}
console.log(failures ? `${failures} failed (${checks} checks)` : `${checks} of ${checks} checks passed. Screenshots: ${shots}`);
process.exit(failures ? 1 : 0);
