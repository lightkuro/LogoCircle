// End-to-end run of Photo Mix, version B: a real flow on a desktop and on a phone, with an
// actual on-device cut-out, a fill, an export and a reload.
//
//   npm run build && node e2e/photomix-b.mjs
//
// Serves the build with `vite preview` on port 4290 (set E2E_URL to use a server that is
// already running). Screenshots go to E2E_SHOTS, or e2e/shots/photomix-b.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');

const here = dirname(fileURLToPath(import.meta.url));
const shots = process.env.E2E_SHOTS || join(here, 'shots', 'photomix-b');
mkdirSync(shots, { recursive: true });
const PORT = 4290;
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
    const s = window.__pmb.mix();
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
const idle = (page, timeout = 60000) => page.waitForFunction(() => !window.__pmb.mix().busy, null, { timeout });
const layerOf = async (page, i) => (await state(page)).doc.layers[i];

/** Screen position of a point given as a fraction (0 to 1) across a layer's own picture. */
const layerPoint = (page, layerId, u, v) =>
  page.evaluate(
    ([id, u, v]) => {
      const s = window.__pmb.mix();
      const l = s.hist.present.layers.find((x) => x.id === id);
      const cos = Math.cos(l.rot);
      const sin = Math.sin(l.rot);
      const sx = l.scale * (l.flipX ? -1 : 1);
      const sy = l.scale * (l.flipY ? -1 : 1);
      const px = (u - 0.5) * l.w;
      const py = (v - 0.5) * l.h;
      const x = l.x + cos * sx * px - sin * sy * py;
      const y = l.y + sin * sx * px + cos * sy * py;
      const r = document.querySelector('.pmb-stage').getBoundingClientRect();
      return { x: r.left + x * s.view.k + s.view.x, y: r.top + y * s.view.k + s.view.y };
    },
    [layerId, u, v],
  );

/** Share of a stored mask that is kept, and whether given spots (fractions) are kept. */
const maskInfo = (page, maskId, spots = []) =>
  page.evaluate(
    async ([id, spots]) => {
      const c = await window.__pmb.ensureAsset(id);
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
      const c = await window.__pmb.ensureAsset(id);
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
  await page.waitForFunction(() => window.__pmb.mix().screen === 'editor' && !window.__pmb.mix().busy);
}

/** Press a slider's thumb and nudge it with the keyboard. */
async function nudge(page, label, key, times) {
  await page.getByRole('slider', { name: label }).focus();
  for (let i = 0; i < times; i++) await page.keyboard.press(key);
}

const settle = (page, ms = 350) => page.waitForTimeout(ms);
/** Pick a tool, and give the picture a moment to settle between the bars again. */
async function tool(page, name) {
  const button = page.getByRole('toolbar', { name: 'Tools' }).getByRole('button', { name });
  if (page.__tag === 'phone') await button.tap();
  else await button.click();
  await settle(page, 400);
}

/**
 * Save the picture (in the worker's own arithmetic) and compare it, pixel for pixel, with what
 * the screen's canvas draws for the same project.
 */
const parity = (page) =>
  page.evaluate(async () => {
    const doc = window.__pmb.doc();
    for (let i = 0; i < 150 && !window.__pmb.drawThumb(doc, 32).complete; i++) await new Promise((r) => setTimeout(r, 100));
    const { blob, w, h } = await window.__pmb.exportImage(doc, 1, 'png', 1);
    const bmp = await createImageBitmap(blob);
    const read = (src) => {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const g = c.getContext('2d', { willReadFrequently: true });
      g.drawImage(src, 0, 0, w, h);
      return g.getImageData(0, 0, w, h).data;
    };
    const a = read(bmp);
    const b = read(window.__pmb.drawThumb(doc, Math.max(w, h)).canvas);
    let sum = 0;
    let off = 0;
    for (let i = 0; i < a.length; i += 4) {
      const d = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]), Math.abs(a[i + 3] - b[i + 3]));
      sum += d;
      if (d > 24) off++;
    }
    return { mean: sum / (a.length / 4), off: off / (a.length / 4), w, h };
  });

async function exportPicture(page, format) {
  await page.getByRole('button', { name: 'Save picture' }).click();
  await page.getByRole('radio', { name: format, exact: true }).click();
  await settle(page, 400);
  await snap(page, `${page.__tag}-export-${format.toLowerCase()}`);
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), page.getByRole('button', { name: 'Save', exact: true }).click()]);
  const path = await download.path();
  return { name: download.suggestedFilename(), buffer: readFileSync(path) };
}

// --- Desktop ------------------------------------------------------------------------------------

async function desktop(browser) {
  console.log('\nDesktop 1440×900');
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const page = await ctx.newPage();
  page.__tag = 'desktop';
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));

  // In from LogoCircle: the menu opens PhotoCircle Mix (the main version; this run then picks B), saving the logo first.
  await page.goto(`${BASE}/`);
  await page.getByRole('radio', { name: 'Advanced' }).click();
  await page.getByRole('button', { name: 'Menu' }).click();
  await page.getByText('PhotoCircle Mix (experimental)').click();
  await page.waitForURL(/\/photo/);
  // The main version no longer shows the version switch: B is reached by its address.
  await page.goto(`${BASE}/photo?v=b`);
  await page.waitForFunction(() => window.__pmb?.mix().screen === 'home');
  check(page.url().includes('v=b'), 'reached from the LogoCircle menu, version B picked');
  check(await page.getByRole('link', { name: 'Back to LogoCircle' }).isVisible(), 'home has a way back to LogoCircle');
  check(await page.getByRole('radiogroup', { name: 'PhotoCircle Mix version' }).isVisible(), 'home shows the A/B switch');
  await snap(page, 'desktop-01-home-empty');

  // A new project from a photo.
  const beach = await makeBeach(page, 1600, 1200);
  await choose(page, () => page.getByRole('button', { name: /New mix/ }).click(), [{ name: 'beach day.jpg', mimeType: 'image/jpeg', buffer: beach }]);
  let s = await state(page);
  check(s.doc.w === 1600 && s.doc.h === 1200 && s.doc.layers.length === 1, 'new mix takes the size of its first photo');
  check(s.doc.name === 'beach day', 'and its name');
  await settle(page);
  await snap(page, 'desktop-02-editor');
  const base = s.doc.layers[0].id;

  // A second photo, by dropping a file on the page.
  const flower = await makeFlower(page, 1200, 1200);
  const dt = await page.evaluateHandle(
    ([b64]) => {
      const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
      const data = new DataTransfer();
      data.items.add(new File([bytes], 'flower.png', { type: 'image/png' }));
      return data;
    },
    [flower.toString('base64')],
  );
  await page.dispatchEvent('.pmb', 'dragenter', { dataTransfer: dt });
  check(await page.locator('.pmb-veil').isVisible(), 'dragging a file over the page shows where it will land');
  await page.dispatchEvent('.pmb', 'drop', { dataTransfer: dt });
  await page.waitForFunction(() => window.__pmb.doc().layers.length === 2 && !window.__pmb.mix().busy);
  s = await state(page);
  const top = s.doc.layers[1].id;
  check(s.sel === top && s.doc.layers[1].scale < 1, 'a dropped photo becomes a smaller layer on top, selected');
  await settle(page);
  await snap(page, 'desktop-03-two-layers');

  // Cut out, Smart: one click on the flower.
  await tool(page, 'Cut out');
  await page.waitForFunction(() => window.__pmb.mix().ai === 'ready', null, { timeout: 90000 });
  check(true, 'the cut-out model loaded on the device');
  let p = await layerPoint(page, top, 0.5, 0.5);
  await page.mouse.click(p.x, p.y);
  await page.waitForFunction((id) => !!window.__pmb.doc().layers.find((l) => l.id === id).mask && !window.__pmb.mix().busy, top, { timeout: 60000 });
  let layer = await layerOf(page, 1);
  let m = await maskInfo(page, layer.mask, [
    [0.5, 0.5],
    [0.05, 0.05],
    [0.95, 0.95],
  ]);
  check(m.at[0] > 200 && m.at[1] < 40 && m.at[2] < 40, `Smart cut-out kept the middle of the flower and dropped the corners (${m.at})`);
  // one more click on a petal, in case the first found only the middle
  if (m.share < 0.12) {
    p = await layerPoint(page, top, 0.5 + 0.17, 0.5);
    await page.mouse.click(p.x, p.y);
    await page.waitForFunction(([id, old]) => window.__pmb.doc().layers.find((l) => l.id === id).mask !== old && !window.__pmb.mix().busy, [top, layer.mask], { timeout: 60000 });
    layer = await layerOf(page, 1);
    m = await maskInfo(page, layer.mask, [[0.5 + 0.17, 0.5]]);
  }
  check(m.share > 0.03 && m.share < 0.6, `the mask covers the subject, not the photo (${(m.share * 100).toFixed(1)}%)`);
  await settle(page, 500);
  await snap(page, 'desktop-04-cut-smart');
  const smartMask = layer.mask;
  const smartShare = m.share;

  // Brush: take a stripe away by hand, then undo it.
  await page.getByRole('radio', { name: 'Brush' }).click();
  await page.getByRole('radio', { name: 'Remove' }).click();
  const a = await layerPoint(page, top, 0.3, 0.5);
  const b = await layerPoint(page, top, 0.7, 0.5);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, a.y, { steps: 6 });
  await snap(page, 'desktop-05-cut-brush-midstroke');
  await page.mouse.move(b.x, b.y, { steps: 6 });
  await page.mouse.up();
  await page.waitForFunction(([id, old]) => window.__pmb.doc().layers.find((l) => l.id === id).mask !== old, [top, smartMask]);
  layer = await layerOf(page, 1);
  m = await maskInfo(page, layer.mask, [[0.5, 0.5]]);
  check(m.at[0] < 40 && m.share < smartShare, 'the brush removed a stripe through the middle');
  await page.keyboard.press('Control+z');
  layer = await layerOf(page, 1);
  check(layer.mask === smartMask, 'undo brings the stripe back');
  await page.keyboard.press('Control+Shift+z');
  check((await layerOf(page, 1)).mask !== smartMask, 'redo takes it away again');
  await page.keyboard.press('Control+z');

  // Soften the edge; invert and back.
  await nudge(page, 'Soften the edge', 'ArrowRight', 30);
  await settle(page, 700);
  layer = await layerOf(page, 1);
  check(layer.feather > 0, `Soften sets a feather (${layer.feather.toFixed(1)} px)`);
  await page.getByRole('button', { name: 'Invert' }).click();
  await page.waitForFunction(([id, old]) => window.__pmb.doc().layers.find((l) => l.id === id).mask !== old, [top, smartMask]);
  m = await maskInfo(page, (await layerOf(page, 1)).mask, [
    [0.5, 0.5],
    [0.05, 0.05],
  ]);
  check(m.at[0] < 40 && m.at[1] > 200, 'Invert swaps what is kept');
  await page.keyboard.press('Control+z');
  await page.getByRole('button', { name: 'Done' }).click();
  await settle(page, 700);
  s = await state(page);
  check(s.tool === null && s.doc.layers[1].mask === smartMask, 'Done leaves the cut-out in place');
  await snap(page, 'desktop-06-cut-done');

  // Move, resize and turn the cut-out.
  p = await layerPoint(page, top, 0.5, 0.5);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move(p.x + 180, p.y - 60, { steps: 8 });
  await page.mouse.up();
  layer = await layerOf(page, 1);
  check(layer.x > 800 + 100 && layer.y < 600, 'dragging moves the layer');
  const before = layer.scale;
  const corner = await layerPoint(page, top, 1, 1);
  const centre = await layerPoint(page, top, 0.5, 0.5);
  await page.mouse.move(corner.x, corner.y);
  await page.mouse.down();
  await page.mouse.move(centre.x + (corner.x - centre.x) * 0.6, centre.y + (corner.y - centre.y) * 0.6, { steps: 6 });
  await page.mouse.up();
  layer = await layerOf(page, 1);
  check(near(layer.scale / before, 0.6, 0.05), 'a corner handle resizes it');
  s = await state(page);
  check(s.undo >= 3, 'each of those is one undo step');

  // Combine.
  await tool(page, 'Combine');
  await page.getByRole('radio', { name: 'Multiply' }).click();
  await nudge(page, 'Opacity', 'ArrowLeft', 20);
  await settle(page);
  layer = await layerOf(page, 1);
  check(layer.blend === 'multiply' && near(layer.opacity, 0.8, 0.01), 'Combine sets the blend mode and the opacity');
  await snap(page, 'desktop-07-combine');
  let same = await parity(page);
  check(
    same.mean < 1 && same.off < 0.004,
    `Multiply at 80% with a soft-edged cut-out: the saved picture matches the screen (mean difference ${same.mean.toFixed(3)} of 255, ${(same.off * 100).toFixed(2)}% of pixels off)`,
  );
  for (const mode of ['Screen', 'Overlay', 'Soft light', 'Difference', 'Luminosity']) {
    await page.getByRole('radio', { name: mode }).click();
    same = await parity(page);
    check(same.mean < 1 && same.off < 0.004, `${mode}: saved matches screen (${same.mean.toFixed(3)}, ${(same.off * 100).toFixed(2)}%)`);
  }
  await page.getByRole('radio', { name: 'Normal' }).click();
  await nudge(page, 'Opacity', 'End', 1);

  // Turn it with the handle above it: it settles on a quarter turn when close.
  await tool(page, 'Combine');
  layer = await layerOf(page, 1);
  const hub = await layerPoint(page, top, 0.5, 0.5);
  const topMid = await layerPoint(page, top, 0.5, 0);
  const grip = { x: topMid.x, y: topMid.y - 30 };
  const reach = hub.y - grip.y;
  await page.mouse.move(grip.x, grip.y);
  await page.mouse.down();
  await page.mouse.move(hub.x + reach * 0.7, hub.y - reach * 0.7, { steps: 5 });
  await page.mouse.move(hub.x + reach, hub.y + 2, { steps: 5 });
  await page.mouse.up();
  layer = await layerOf(page, 1);
  check(near(layer.rot, Math.PI / 2, 1e-6), 'the handle above a layer turns it, and it settles on a quarter turn');
  same = await parity(page);
  check(same.mean < 1, `turned and shrunk: saved matches screen (${same.mean.toFixed(3)})`);
  await page.keyboard.press('Control+z');
  check((await layerOf(page, 1)).rot === 0, 'undo turns it back');

  // Looks and Adjust, on the beach.
  await page.locator(`[data-layer="${base}"]`).click();
  await tool(page, 'Looks');
  await page.getByRole('button', { name: 'Sunset' }).click();
  await settle(page, 900);
  layer = await layerOf(page, 0);
  check(layer.look?.id === 'sunset' && layer.look.amount === 1, 'a look is one tap');
  await snap(page, 'desktop-08-looks');
  await tool(page, 'Adjust');
  await page.getByRole('button', { name: 'Contrast' }).click();
  await nudge(page, 'Contrast', 'ArrowRight', 25);
  await page.getByRole('button', { name: 'Warmth' }).click();
  await nudge(page, 'Warmth', 'ArrowRight', 15);
  await settle(page, 900);
  layer = await layerOf(page, 0);
  check(layer.adjust.contrast === 25 && layer.adjust.warmth === 15, 'Adjust sliders set their values');
  await snap(page, 'desktop-09-adjust');
  same = await parity(page);
  check(same.mean < 1 && same.off < 0.004, `with a look and adjustments: saved matches screen (${same.mean.toFixed(3)}, ${(same.off * 100).toFixed(2)}%)`);

  // Brush the adjustment on: only where painted.
  await page.getByRole('button', { name: 'Brush it on' }).click();
  const f1 = await layerPoint(page, base, 0.1, 0.15);
  const f2 = await layerPoint(page, base, 0.9, 0.15);
  await page.mouse.move(f1.x, f1.y);
  await page.mouse.down();
  await page.mouse.move(f2.x, f2.y, { steps: 10 });
  await page.mouse.up();
  await page.waitForFunction((id) => !!window.__pmb.doc().layers.find((l) => l.id === id).fxMask, base);
  layer = await layerOf(page, 0);
  m = await maskInfo(page, layer.fxMask, [
    [0.5, 0.15],
    [0.5, 0.8],
  ]);
  check(m.at[0] > 200 && m.at[1] < 40, 'brushing a look on keeps it to where the brush went');
  await settle(page, 900);
  await snap(page, 'desktop-10-adjust-painted');
  await page.getByRole('button', { name: 'Brush it on' }).click();
  await page.getByRole('button', { name: 'Everywhere' }).click();
  check((await layerOf(page, 0)).fxMask === null, 'Everywhere puts it back on the whole layer');

  // Fill: brush the rock away.
  await tool(page, 'Fill');
  layer = await layerOf(page, 0);
  const rockBefore = await photoColour(page, layer.src, 0.78, 0.82);
  const sand = await photoColour(page, layer.src, 0.9, 0.82);
  const r1 = await layerPoint(page, base, 0.74, 0.82);
  const r2 = await layerPoint(page, base, 0.82, 0.82);
  await page.mouse.move(r1.x, r1.y);
  await page.mouse.down();
  await page.mouse.move(r2.x, r2.y, { steps: 8 });
  await snap(page, 'desktop-11-fill-marking');
  await page.mouse.up();
  await page.waitForFunction(([id, old]) => window.__pmb.doc().layers.find((l) => l.id === id).src !== old && !window.__pmb.mix().busy, [base, layer.src], { timeout: 90000 });
  const filled = await layerOf(page, 0);
  const rockAfter = await photoColour(page, filled.src, 0.78, 0.82);
  const dist = (x, y) => Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
  check(dist(rockBefore, sand) > 150 && dist(rockAfter, sand) < 40, `Fill replaced the rock with sand (was ${rockBefore}, now ${rockAfter}, sand ${sand})`);
  await settle(page, 900);
  await snap(page, 'desktop-12-fill-done');
  await page.keyboard.press('Control+z');
  check((await layerOf(page, 0)).src === layer.src, 'undo brings the rock back');
  await page.keyboard.press('Control+Shift+z');
  await page.getByRole('button', { name: 'Done' }).click();

  // Flip, from the layer's own menu.
  await page.locator(`[data-layer="${top}"]`).click();
  await page.locator(`[data-layer="${top}"]`).click();
  await settle(page, 400);
  await snap(page, 'desktop-13-layer-menu');
  await page.getByRole('button', { name: 'Flip sideways' }).click();
  check((await layerOf(page, 1)).flipX === true, 'the layer menu flips a layer');
  await page.locator(`[data-layer="${top}"]`).click();
  await page.getByRole('button', { name: 'Duplicate' }).click();
  s = await state(page);
  check(s.doc.layers.length === 3 && s.doc.layers[2].src === s.doc.layers[1].src && s.sel === s.doc.layers[2].id, 'and duplicates one, sharing its picture');
  await page.keyboard.press('Delete');
  check((await state(page)).doc.layers.length === 2, 'Delete removes the selected layer');

  // A logo from LogoCircle.
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByRole('button', { name: 'Logo from LogoCircle' }).click();
  await page.locator('.pmb-logo').first().waitFor();
  await settle(page, 400);
  await snap(page, 'desktop-14-logos');
  await page.locator('.pmb-logo').first().click();
  await page.waitForFunction(() => window.__pmb.doc().layers.length === 3 && !window.__pmb.mix().busy);
  layer = await layerOf(page, 2);
  check(layer.kind === 'logo' && layer.w > 200, 'a saved logo comes in as a layer');
  // tuck it into a corner
  p = await layerPoint(page, layer.id, 0.5, 0.5);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move(p.x - 300, p.y - 210, { steps: 6 });
  await page.mouse.up();
  await settle(page, 600);
  await snap(page, 'desktop-15-with-logo');

  // Crop to a square.
  await tool(page, 'Crop');
  await page.getByRole('radio', { name: 'Square' }).click();
  s = await state(page);
  check(s.doc.crop && near(s.doc.crop.w, s.doc.crop.h, 0.5) && near(s.doc.crop.h, 1200, 0.5), 'Square crops to the largest square');
  await settle(page, 500);
  await snap(page, 'desktop-16-crop');
  const handle = await page.evaluate(() => {
    const s = window.__pmb.mix();
    const c = s.hist.present.crop;
    const r = document.querySelector('.pmb-stage').getBoundingClientRect();
    return { x: r.left + (c.x + c.w) * s.view.k + s.view.x, y: r.top + (c.y + c.h) * s.view.k + s.view.y, k: s.view.k };
  });
  await page.mouse.move(handle.x, handle.y);
  await page.mouse.down();
  await page.mouse.move(handle.x - 200 * handle.k, handle.y - 150 * handle.k, { steps: 6 });
  await page.mouse.up();
  s = await state(page);
  check(near(s.doc.crop.w, s.doc.crop.h, 1) && s.doc.crop.w < 1100, `dragging a corner keeps it square (${Math.round(s.doc.crop.w)} × ${Math.round(s.doc.crop.h)})`);
  await page.getByRole('button', { name: 'Done' }).click();
  await settle(page, 700);
  await snap(page, 'desktop-17-cropped');
  const crop = s.doc.crop;

  // Save as PNG and JPG.
  const png = await exportPicture(page, 'PNG');
  let pic = await readPicture(page, png.buffer, 'image/png', [[0.02, 0.02]]);
  check(png.name === 'beach day.png' && pic.w === Math.round(crop.w) && pic.h === Math.round(crop.h), `PNG saved at full size (${pic.w} × ${pic.h})`);
  const jpg = await exportPicture(page, 'JPG');
  pic = await readPicture(page, jpg.buffer, 'image/jpeg', [[0.02, 0.02]]);
  check(
    jpg.name === 'beach day.jpg' && pic.w === Math.round(crop.w) && jpg.buffer.length < png.buffer.length,
    `JPG saved, and smaller (${Math.round(jpg.buffer.length / 1024)} KB against ${Math.round(png.buffer.length / 1024)} KB)`,
  );
  check(pic.at[0][2] > pic.at[0][0], 'the saved picture has the sky in its top corner');

  // What is on screen and what is saved agree.
  same = await parity(page);
  check(same.mean < 1 && same.w === Math.round(crop.w), `cropped, with a logo: saved matches screen (${same.mean.toFixed(3)})`);

  // It is all still there after a reload.
  await settle(page, 1200);
  const docBefore = (await state(page)).doc;
  await page.reload();
  await page.waitForFunction(() => window.__pmb?.mix().screen === 'editor');
  s = await state(page);
  check(s.doc.id === docBefore.id && s.doc.layers.length === 3, 'after a reload the same mix opens');
  check(
    JSON.stringify(s.doc.layers) === JSON.stringify(docBefore.layers) && JSON.stringify(s.doc.crop) === JSON.stringify(docBefore.crop),
    'with every layer, cut-out, look and the crop as they were',
  );
  await page.waitForFunction(() => window.__pmb.doc().layers.every((l) => window.__pmb.getCanvas(l.src)), null, { timeout: 20000 });
  m = await maskInfo(page, s.doc.layers[1].mask, [[0.5, 0.5]]);
  check(m.at[0] > 200, 'and the cut-out mask was stored');
  await settle(page, 1200);
  await snap(page, 'desktop-18-after-reload');

  // The list of mixes.
  await page.getByRole('button', { name: 'My mixes' }).click();
  await page.waitForFunction(() => window.__pmb.mix().screen === 'home');
  check((await page.locator('.pmb-card').count()) === 1, 'My mixes lists the project');
  await page.locator('img.pmb-card-thumb').first().waitFor();
  await settle(page, 400);
  await snap(page, 'desktop-19-my-mixes');
  await page.getByRole('button', { name: 'More for beach day' }).click();
  await page.getByRole('button', { name: 'Delete' }).click();
  check((await page.locator('.pmb-card').count()) === 0, 'Delete removes it from the list');
  await page.getByRole('button', { name: 'Undo' }).click();
  await page.locator('.pmb-card').first().waitFor();
  check((await page.locator('.pmb-card').count()) === 1, 'and Undo brings it back');
  await page.getByRole('button', { name: 'Open beach day' }).click();
  await page.waitForFunction(() => window.__pmb.mix().screen === 'editor');
  check((await state(page)).doc.layers.length === 3, 'it opens again from the list');

  // Paste starts a new mix from the list.
  await page.getByRole('button', { name: 'My mixes' }).click();
  await page.waitForFunction(() => window.__pmb.mix().screen === 'home');
  await page.evaluate((b64) => {
    const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
    const data = new DataTransfer();
    data.items.add(new File([bytes], 'image.png', { type: 'image/png' }));
    window.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true }));
  }, flower.toString('base64'));
  await page.waitForFunction(() => window.__pmb.mix().screen === 'editor' && !window.__pmb.mix().busy);
  s = await state(page);
  check(s.doc.layers.length === 1 && s.doc.w === 1200 && s.doc.id !== docBefore.id, 'pasting a picture on the list starts a new mix');
  await settle(page, 1200);
  await page.getByRole('button', { name: 'My mixes' }).click();
  await page.waitForFunction(() => window.__pmb.mix().screen === 'home');
  check((await page.locator('.pmb-card').count()) === 2, 'and both mixes are listed');
  await page.getByRole('button', { name: 'Open beach day' }).click();
  await page.waitForFunction(() => window.__pmb.mix().screen === 'editor');

  // Dark theme.
  await page.emulateMedia({ colorScheme: 'dark' });
  await tool(page, 'Adjust');
  await settle(page, 900);
  await snap(page, 'desktop-20-dark');
  await page.emulateMedia({ colorScheme: 'light' });

  check(errors.length === 0, `no page errors${errors.length ? ': ' + errors.join(' | ') : ''}`);
  await ctx.close();
}

// --- Phone ----------------------------------------------------------------------------------------

async function phone(browser) {
  console.log('\nPhone (iPhone 13)');
  const ctx = await browser.newContext({ ...devices['iPhone 13'], acceptDownloads: true });
  const page = await ctx.newPage();
  page.__tag = 'phone';
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${BASE}/photo?v=b`);
  await page.waitForFunction(() => window.__pmb?.mix().screen === 'home');
  await snap(page, 'phone-01-home');
  const vw = page.viewportSize().width;

  // A phone-sized photo is brought in at a working size.
  const big = await makeBeach(page, 4032, 3024);
  await choose(page, () => page.getByRole('button', { name: /New mix/ }).tap(), [{ name: 'IMG_0042.jpg', mimeType: 'image/jpeg', buffer: big }]);
  let s = await state(page);
  check(s.doc.w === 2048 && s.doc.h === 1536, `a 12 megapixel photo is worked on at ${s.doc.w} × ${s.doc.h}`);
  await settle(page, 500);
  await snap(page, 'phone-02-editor');
  const base = s.doc.layers[0].id;

  // Everything in the bars is on screen and big enough to hit.
  const boxes = await page.evaluate(() =>
    [...document.querySelectorAll('.pmb-top .ib, .pmb-top .seg button, .pmb-dock .tool, .pmb-strip .ib, .pmb-strip .pmb-layer')].map((el) => ({
      r: el.getBoundingClientRect().toJSON(),
      name: el.getAttribute('aria-label') || el.textContent,
    })),
  );
  check(boxes.length >= 12 && boxes.every((b) => b.r.left >= 0 && b.r.right <= vw && b.r.width >= 36 && b.r.height >= 32), 'every bar control is on screen and finger-sized');
  check(await page.getByRole('radiogroup', { name: 'PhotoCircle Mix version' }).isVisible(), 'the A/B switch is in the top bar');
  check((await page.getByRole('link', { name: 'Back to LogoCircle' }).getAttribute('href')) === '/', 'so is the way back to LogoCircle');

  // The picture is fitted between the bars.
  const fit = await page.evaluate(() => {
    const s = window.__pmb.mix();
    const d = s.hist.present;
    const top = document.querySelector('.pmb-top').getBoundingClientRect().bottom;
    const bottom = document.querySelector('.pmb-bottom').getBoundingClientRect().top;
    return { top: s.view.y - top, bottom: bottom - (s.view.y + d.h * s.view.k), left: s.view.x, right: innerWidth - (s.view.x + d.w * s.view.k) };
  });
  check(fit.top > 0 && fit.bottom > 0 && fit.left > 0 && fit.right > 0, 'the photo sits clear of the bars');

  // Add a second photo from the + menu and cut it out with a tap.
  const flower = await makeFlower(page, 1200, 1200);
  await page.getByRole('button', { name: 'Add', exact: true }).tap();
  await settle(page, 250);
  await snap(page, 'phone-03-add-menu');
  await choose(page, () => page.getByRole('button', { name: 'Photo', exact: true }).tap(), [{ name: 'flower.png', mimeType: 'image/png', buffer: flower }]);
  await page.waitForFunction(() => window.__pmb.doc().layers.length === 2);
  s = await state(page);
  const top = s.doc.layers[1].id;
  await tool(page, 'Cut out');
  await page.waitForFunction(() => window.__pmb.mix().ai === 'ready', null, { timeout: 90000 });
  await settle(page, 400);
  await snap(page, 'phone-04-cut-panel');
  let p = await layerPoint(page, top, 0.5, 0.5);
  await page.touchscreen.tap(p.x, p.y);
  await page.waitForFunction((id) => !!window.__pmb.doc().layers.find((l) => l.id === id).mask && !window.__pmb.mix().busy, top, { timeout: 60000 });
  let layer = await layerOf(page, 1);
  let m = await maskInfo(page, layer.mask, [
    [0.5, 0.5],
    [0.05, 0.05],
  ]);
  check(m.at[0] > 200 && m.at[1] < 40, 'a tap cuts the flower out on the phone too');
  await settle(page, 500);
  await snap(page, 'phone-05-cut-smart');

  // Two fingers zoom and pan, and never paint.
  const client = await ctx.newCDPSession(page);
  const maskBefore = layer.mask;
  const k0 = (await state(page)).view.k;
  const touch = (type, pts) => client.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
  await touch('touchStart', [[150, 380]]);
  await touch('touchMove', [
    [150, 380],
    [240, 380],
  ]);
  for (let i = 1; i <= 6; i++) {
    await touch('touchMove', [
      [150 - i * 12, 380],
      [240 + i * 12, 380],
    ]);
  }
  await touch('touchEnd', []);
  await settle(page, 200);
  s = await state(page);
  check(s.view.k > k0 * 1.5, `pinching zooms in (${(s.view.k / k0).toFixed(2)}×)`);
  check(s.doc.layers[1].mask === maskBefore, 'and the finger that landed first painted nothing');
  await snap(page, 'phone-06-zoomed');
  // out of the tool, a double tap puts the picture back in view; so does the button that appeared with the zoom
  await page.getByRole('button', { name: 'Done' }).tap();
  check(await page.getByRole('button', { name: 'Fit to screen' }).isVisible(), 'a Fit button appears once the view has moved');
  await page.touchscreen.tap(200, 300);
  await page.touchscreen.tap(200, 300);
  await settle(page, 300);
  s = await state(page);
  const fitK = await page.evaluate(() => window.__pmb.mix().fitted);
  check(fitK && s.view.k < k0 * 1.3, 'a double tap fits the picture again');

  // A look on the photo underneath, picked from the layer buttons.
  await page.locator(`[data-layer="${base}"]`).tap();
  await tool(page, 'Looks');
  await page.getByRole('button', { name: 'Faded' }).tap();
  await settle(page, 900);
  check((await layerOf(page, 0)).look?.id === 'faded', 'Looks works with taps');
  await snap(page, 'phone-07-looks');
  await tool(page, 'Adjust');
  await snap(page, 'phone-08-adjust');
  await tool(page, 'Combine');
  await snap(page, 'phone-09-combine');

  // Fill with a finger.
  await tool(page, 'Fill');
  layer = await layerOf(page, 0);
  const r1 = await layerPoint(page, base, 0.75, 0.82);
  const r2 = await layerPoint(page, base, 0.81, 0.82);
  await touch('touchStart', [[r1.x, r1.y]]);
  for (let i = 1; i <= 5; i++) await touch('touchMove', [[r1.x + ((r2.x - r1.x) * i) / 5, r1.y]]);
  await touch('touchEnd', []);
  await page.waitForFunction(([id, old]) => window.__pmb.doc().layers.find((l) => l.id === id).src !== old && !window.__pmb.mix().busy, [base, layer.src], { timeout: 120000 });
  const after = await photoColour(page, (await layerOf(page, 0)).src, 0.78, 0.82);
  const sand = await photoColour(page, layer.src, 0.9, 0.82);
  check(Math.hypot(after[0] - sand[0], after[1] - sand[1], after[2] - sand[2]) < 45, `Fill removed the rock on the phone (${after} against sand ${sand})`);
  await settle(page, 900);
  await snap(page, 'phone-10-fill-done');
  await page.getByRole('button', { name: 'Done' }).tap();

  // Crop, then save.
  await tool(page, 'Crop');
  await page.getByRole('radio', { name: '16:9' }).tap();
  await settle(page, 500);
  await snap(page, 'phone-11-crop');
  s = await state(page);
  check(near(s.doc.crop.w / s.doc.crop.h, 16 / 9, 0.01), 'crop shapes work');
  await page.getByRole('button', { name: 'Done' }).tap();
  await settle(page, 500);
  await page.getByRole('button', { name: 'Save picture' }).tap();
  await page.getByRole('radio', { name: 'Half' }).tap();
  await page.getByRole('radio', { name: 'JPG', exact: true }).tap();
  await settle(page, 500);
  await snap(page, 'phone-12-save-sheet');
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 90000 }), page.getByRole('button', { name: 'Save', exact: true }).tap()]);
  const pic = await readPicture(page, readFileSync(await download.path()), 'image/jpeg');
  check(pic.w === 1024 && pic.h === 576, `the phone saves a half-size JPG (${pic.w} × ${pic.h})`);

  // Reload: still there.
  await settle(page, 1200);
  await page.reload();
  await page.waitForFunction(() => window.__pmb?.mix().screen === 'editor');
  s = await state(page);
  check(s.doc.layers.length === 2 && !!s.doc.layers[1].mask && s.doc.layers[0].look?.id === 'faded', 'the mix is still there after a reload');
  await settle(page, 1200);
  await snap(page, 'phone-13-after-reload');
  const same = await parity(page);
  check(same.mean < 1, `on the phone too, saved matches screen (${same.mean.toFixed(3)})`);

  // Held sideways: the tools and their panel share the bottom row, and nothing falls off the screen.
  await page.setViewportSize({ width: 844, height: 390 });
  await tool(page, 'Adjust');
  await settle(page, 600);
  await snap(page, 'phone-14-sideways');
  const side = await page.evaluate(() => [...document.querySelectorAll('.pmb-top .ib, .pmb-dock .tool, .pmb-panel, .pmb-strip')].map((el) => el.getBoundingClientRect().toJSON()));
  check(
    side.every((r) => r.left >= 0 && r.top >= 0 && r.right <= 844 && r.bottom <= 390),
    'sideways, every control is still on screen',
  );
  await page.setViewportSize(devices['iPhone 13'].viewport);
  await settle(page, 400);

  await page.getByRole('button', { name: 'My mixes' }).tap();
  await page.waitForFunction(() => window.__pmb.mix().screen === 'home');
  await page.locator('img.pmb-card-thumb').first().waitFor();
  await settle(page, 400);
  await snap(page, 'phone-15-my-mixes');

  check(errors.length === 0, `no page errors${errors.length ? ': ' + errors.join(' | ') : ''}`);
  await ctx.close();
}

// --- Run ----------------------------------------------------------------------------------------------

let server = null;
if (!process.env.E2E_URL) {
  server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { cwd: join(here, '..'), stdio: 'ignore', detached: true });
}
let browser;
try {
  await waitForServer();
  browser = await chromium.launch();
  const only = process.env.E2E_ONLY;
  if (only !== 'phone') await desktop(browser);
  if (only !== 'desktop') await phone(browser);
} catch (e) {
  failures++;
  console.error('\nStopped:', e);
} finally {
  await browser?.close();
  if (server) {
    try {
      process.kill(-server.pid);
    } catch {
      /* already gone */
    }
  }
}
console.log(`\n${checks - Math.min(failures, checks)} of ${checks} checks passed${failures ? `, ${failures} failed` : ''}. Screenshots: ${shots}`);
process.exit(failures ? 1 : 0);
