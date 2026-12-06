// The desktop app, end to end, in a real window.
//
//   npm run build && (cd desktop && npm install && npm run prepare-web && npm test)
//
// Starts the app (Electron, through Playwright) with its own data folder, and checks: the
// editor loads from the disk with no service worker; Settings lists the tools and what they
// need; Check for updates finds a newer release, refuses a damaged installer and downloads a good one;
// the generative tools install and remove models (small stand-in files) and make, change, fill and
// cut out through a stand-in runner (test/fake-runner.mjs); a tool downloads, stops, carries on and rejects a damaged file; each tool runs natively
// on a picture; mixes, tools and choices are still there after a restart; Remove deletes the
// files. On Linux without a display, run it under `xvfb-run -a`.
//
// DESKTOP_QUICK=1 stops after the checks that need no model (the app starts, the native runtime
// loads, Settings is right): that is what the installer builds run on each system.
//
// The models are large (about 610 MB together), so the app is pointed at a small local server
// instead of the pinned source. The server serves DESKTOP_MODELS (default: a cache folder under
// node_modules); a file that is missing there is fetched from its pinned URL first and checked.
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
// Playwright drives the app. Either package will do; neither needs a browser for this.
const { _electron } = (() => {
  try {
    return require('playwright');
  } catch {
    return require('playwright-core');
  }
})();
const quick = process.env.DESKTOP_QUICK === '1';

const here = dirname(fileURLToPath(import.meta.url));
const appDir = join(here, '..');
const shots = process.env.E2E_SHOTS || join(here, 'shots');
const modelDir = process.env.DESKTOP_MODELS || join(appDir, 'node_modules', '.cache', 'models');
mkdirSync(shots, { recursive: true });
mkdirSync(modelDir, { recursive: true });

const pins = JSON.parse(readFileSync(join(appDir, 'packs.json'), 'utf8'));
const PACKS = [...pins.packs.map((p) => pins.desktop.find((d) => d.id === p.id) ?? p), ...pins.desktop.filter((d) => !pins.packs.some((p) => p.id === d.id))];
const fileOf = (id) => PACKS.find((p) => p.id === id).files[0];

let failures = 0;
let checks = 0;
const check = (ok, what) => {
  checks++;
  console.log(`${ok ? '  ok  ' : '  FAIL'} ${what}`);
  if (!ok) failures++;
};

// --- The local model server ----------------------------------------------------------------------

async function haveModels() {
  for (const pack of PACKS) {
    const file = pack.files[0];
    const to = join(modelDir, file.name);
    if (existsSync(to) && statSync(to).size === file.bytes) continue;
    console.log(`  fetching ${file.name} (${Math.round(file.bytes / 1e6)} MB) from ${new URL(file.url).host}`);
    const res = await fetch(file.url);
    if (!res.ok) throw new Error(`${file.url}: HTTP ${res.status}`);
    const bytes = Buffer.from(await res.arrayBuffer());
    if (createHash('sha256').update(bytes).digest('hex') !== file.sha256) throw new Error(`${file.name}: does not match its pin`);
    writeFileSync(to, bytes);
  }
}

/** What the server does differently for a file, by name: `slow` trickles it, `damaged` flips its first byte. */
const acts = {};

// The server also stands in for GitHub's list of releases. The app must pick 9.0.0: 9.9.9 is a
// draft, 9.9.8 a pre-release, v9.9.7 a release of something else, and 0.0.1 is older than the app.
const SUFFIX = process.platform === 'win32' ? '-win-x64.exe' : process.platform === 'darwin' ? (process.arch === 'arm64' ? '-mac-arm64.dmg' : '-mac-x64.dmg') : '-linux-amd64.deb';
const installer = Buffer.alloc(300_000, 7);
const installerName = `PhotoCircle-Mix-9.0.0${SUFFIX}`;
/** `old`: nothing newer than the app is published. `damaged`: the installer does not match its listed hash. */
let releasesAct = 'old';
function releases(base) {
  const one = (tag, extra = {}) => ({
    tag_name: tag,
    draft: false,
    prerelease: false,
    html_url: `${base}/release/${tag}`,
    assets: [{ name: installerName, size: installer.length, digest: `sha256:${createHash('sha256').update(installer).digest('hex')}`, browser_download_url: `${base}/installer/${installerName}` }],
    ...extra,
  });
  const old = [one('desktop-v0.0.1'), one('v9.9.7')];
  return releasesAct === 'old' ? old : [...old, one('desktop-v9.9.9', { draft: true }), one('desktop-v9.9.8', { prerelease: true }), one('desktop-v9.0.0')];
}
/** Requests seen, as `name range`. */
const seen = [];

function startServer() {
  const server = createServer((req, res) => {
    const base = `http://${req.headers.host}`;
    if (req.url === '/releases.json') return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(releases(base)));
    if (req.url === `/installer/${installerName}`) {
      const body = Buffer.from(installer);
      if (releasesAct === 'damaged') body[0] ^= 0xff;
      return void res.writeHead(200, { 'content-length': body.length, 'content-type': 'application/octet-stream' }).end(body);
    }
    const name = decodeURIComponent(req.url.slice(1));
    if (fakeFiles[name]) return void res.writeHead(200, { 'content-length': fakeFiles[name].length, 'content-type': 'application/octet-stream' }).end(fakeFiles[name]);
    const file = join(modelDir, name);
    if (name.includes('/') || !existsSync(file)) return void res.writeHead(404).end();
    const size = statSync(file).size;
    const m = /^bytes=(\d+)-$/.exec(req.headers.range ?? '');
    const start = m ? Number(m[1]) : 0;
    seen.push(`${name} ${req.headers.range ?? 'whole'}`);
    res.writeHead(m ? 206 : 200, { 'content-length': size - start, 'content-type': 'application/octet-stream', ...(m ? { 'content-range': `bytes ${start}-${size - 1}/${size}` } : {}) });
    const stream = createReadStream(file, { start, highWaterMark: 256 * 1024 });
    let first = start === 0;
    stream.on('data', (chunk) => {
      if (first && acts[name] === 'damaged') chunk[0] ^= 0xff;
      first = false;
      if (!res.write(chunk) || acts[name] === 'slow') {
        stream.pause();
        if (acts[name] === 'slow') setTimeout(() => stream.resume(), 40);
        else res.once('drain', () => stream.resume());
      }
    });
    stream.on('end', () => res.end());
    res.on('close', () => stream.destroy());
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

// --- Generative: stand-in model files and a stand-in runner -----------------------------------------

// The real list, with every file swapped for a few kilobytes of its own, so installs, shared
// files and removal behave as they do with the real 5 to 10 GB.
const genDoc = JSON.parse(readFileSync(join(appDir, 'generative.json'), 'utf8'));
const fakeFiles = {};
for (const [id, file] of Object.entries(genDoc.files)) {
  const bytes = Buffer.alloc(40_000 + Object.keys(fakeFiles).length * 1000, id);
  fakeFiles[file.name] = bytes;
  genDoc.files[id] = { ...file, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
}

// --- The app -------------------------------------------------------------------------------------

const userData = mkdtempSync(join(tmpdir(), 'pcm-desktop-test-'));
const downloads = join(userData, 'saved');
mkdirSync(downloads);
const genDocFile = join(userData, 'generative-test.json');
writeFileSync(genDocFile, JSON.stringify(genDoc));
const runnerLog = join(userData, 'runner-args.jsonl');
/** The arguments of every run of the stand-in runner so far. */
const runs = () =>
  existsSync(runnerLog)
    ? readFileSync(runnerLog, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l))
    : [];
const argAfter = (args, flag) => args[args.indexOf(flag) + 1];

async function launch(source) {
  const app = await _electron.launch({
    // DESKTOP_APP: the program of a built app (release/…-unpacked/…), to test what the installers carry.
    executablePath: process.env.DESKTOP_APP || require(join(appDir, 'node_modules', 'electron')),
    // Linux containers and CI have no user namespaces for Chromium's sandbox.
    args: [...(process.platform === 'linux' ? ['--no-sandbox'] : []), ...(process.env.DESKTOP_APP ? [] : [appDir])],
    env: {
      ...process.env,
      PCM_USER_DATA: userData,
      PCM_DOWNLOADS: downloads,
      PCM_MODEL_SOURCE: source,
      PCM_UPDATE_SOURCE: `${source}/releases.json`,
      PCM_NO_EXTERNAL: '1',
      PCM_GENERATIVE_DOC: genDocFile,
      PCM_SD_BIN: join(here, 'fake-runner.mjs'),
      FAKE_RUNNER_LOG: runnerLog,
    },
  });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // (The test asks for things that are refused on purpose; the browser logs each of those.)
  page.on('console', (m) => m.type() === 'error' && !m.text().startsWith('Failed to load resource') && errors.push(m.text()));
  await page.waitForFunction(() => window.__pcm && window.__pcm.mix().screen !== 'loading', null, { timeout: 30000 });
  return { app, page, errors };
}

/** Wait until `test()` says yes. (Playwright's own waitForFunction does not wait for an async test.) */
async function until(test, timeout = 30000) {
  const end = Date.now() + timeout;
  while (!(await test())) {
    if (Date.now() > end) throw new Error('waited too long');
    await new Promise((r) => setTimeout(r, 100));
  }
}

const snap = (page, name) => page.screenshot({ path: join(shots, `${name}.png`) });
const settle = (page, ms = 350) => page.waitForTimeout(ms);
const native = (page, path, method = 'GET') => page.evaluate(async ([path, method]) => (await fetch(`/_native/${path}`, { method })).json(), [path, method]);

async function openSettings(page) {
  await page.getByRole('button', { name: 'Menu' }).click();
  await page.getByText('Settings', { exact: true }).click();
  await page.getByRole('radiogroup', { name: 'Fill method' }).waitFor();
}

/** A beach: sky, sea, sand, a big orange ball (to cut out) and a small dark rock (to fill away). The same picture as e2e/photomix-main.mjs draws. */
async function makeBeach(page, w, h) {
  const b64 = await page.evaluate(
    ([w, h]) => {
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
      for (let i = 0; i < (w * h) / 900; i++) {
        g.fillStyle = `rgba(120, 90, 40, ${0.05 + ((i * 37) % 10) / 100})`;
        g.fillRect((i * 7919) % w, h * 0.64 + ((i * 104729) % (h * 0.36)), 3, 2);
      }
      const r = h * 0.17;
      const ball = g.createRadialGradient(w * 0.36 - r * 0.3, h * 0.6 - r * 0.3, r * 0.1, w * 0.36, h * 0.6, r);
      ball.addColorStop(0, '#ffb35c');
      ball.addColorStop(1, '#e2571c');
      g.fillStyle = ball;
      g.beginPath();
      g.arc(w * 0.36, h * 0.6, r, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#2a2622';
      g.beginPath();
      g.ellipse(w * 0.78, h * 0.82, w * 0.028, h * 0.022, 0, 0, Math.PI * 2);
      g.fill();
      return c.toDataURL('image/jpeg', 0.92).split(',')[1];
    },
    [w, h],
  );
  return Buffer.from(b64, 'base64');
}

const doc = (page) => page.evaluate(() => window.__pcm.doc());

/** Screen position of a point given as a fraction (0 to 1) across a layer's own picture. */
const layerPoint = (page, layerId, u, v) =>
  page.evaluate(
    ([id, u, v]) => {
      const s = window.__pcm.mix();
      const l = s.hist.present.layers.find((x) => x.id === id);
      const x = l.x + l.scale * (u - 0.5) * l.w;
      const y = l.y + l.scale * (v - 0.5) * l.h;
      const r = document.querySelector('.pmm-stage').getBoundingClientRect();
      return { x: r.left + x * s.view.k + s.view.x, y: r.top + y * s.view.k + s.view.y };
    },
    [layerId, u, v],
  );

/** Share of a stored mask that is kept, and how much given spots (fractions) are kept. */
const maskInfo = (page, maskId, spots) =>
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

async function tool(page, name) {
  await page.getByRole('toolbar', { name: 'Tools' }).getByRole('button', { name }).click();
  await settle(page, 400);
}
const chip = (page, name) => page.locator('.pmm-panel').getByRole('button', { name, exact: true });
const method = (page, group, name) => page.getByRole('radiogroup', { name: group }).getByRole('radio', { name });
const row = (page, id) => page.getByTestId(`extra-${id}`);
const installedOnDisk = (id) => {
  const f = join(userData, 'models', id, fileOf(id).name);
  return existsSync(f) && statSync(f).size === fileOf(id).bytes;
};

/** Auto cut-out on the open picture; returns the mask's facts and how long the tool took. */
async function autoCut(page) {
  const before = (await doc(page)).layers[0].mask ?? null;
  const t0 = Date.now();
  await page.evaluate(() => window.__pcm.set({ notice: null }));
  await chip(page, 'Auto').click();
  // Done when the mask changes, or when the app says why it could not (a note, and no change).
  await page.waitForFunction((m) => !window.__pcm.mix().busy && ((window.__pcm.doc().layers[0].mask ?? null) !== m || window.__pcm.mix().notice), before, { timeout: 300000 });
  const ms = Date.now() - t0;
  if ((await doc(page)).layers[0].mask === before) throw new Error(`Auto cut-out changed nothing: “${await page.evaluate(() => window.__pcm.mix().notice?.text)}”`);
  const m = await maskInfo(page, (await doc(page)).layers[0].mask, [
    [0.36, 0.6],
    [0.8, 0.15],
    [0.78, 0.9],
  ]);
  return { ...m, ms };
}

/** The generative tools, from Settings to each feature. Starts and ends in the editor with no sheet open. */
async function generative(page) {
  console.log('Generative');
  const genFolder = join(userData, 'models', 'generative');
  const onDisk = (id) => existsSync(join(genFolder, genDoc.files[id].name));
  const gen = page.getByTestId('generative');
  const genRow = (id) => page.getByTestId(`gen-${id}`);
  const dock = page.getByRole('toolbar', { name: 'Tools' });
  await openSettings(page);
  await gen.waitFor();
  check((await dock.getByRole('button', { name: 'Generate' }).count()) === 0 && (await gen.locator('.pcx-rows').count()) === 0, 'is off until it is turned on');
  await gen.getByRole('radiogroup', { name: 'Generative tools' }).getByRole('radio', { name: 'On' }).click();
  await genRow('moss').waitFor();
  const listed = await gen.locator('.pcx-name').allTextContents();
  check(
    listed.length === 4 && /Research only/.test(listed[0]) && /Research only/.test(listed[1]) && !/Research only/.test(listed[2]),
    `lists four models and marks the two under a research licence (${listed.map((n) => n.replace('Research only', '').trim()).join(', ')})`,
  );
  check(
    (await gen.getByLabel('Model for quick work').inputValue()) === 'flux' && (await gen.getByLabel('Model for high quality').inputValue()) === 'qwen-turbo',
    'starts with FLUX.2 klein for quick work and Qwen-Image 2.1 Turbo for high quality',
  );

  await page.getByRole('button', { name: 'Download FLUX.2 klein 4B' }).click();
  await page.getByRole('button', { name: 'Remove FLUX.2 klein 4B' }).waitFor({ timeout: 60000 });
  check(['flux-q4', 'flux-te-q4', 'flux2-vae'].every(onDisk), 'a model downloads all its parts');

  await page.getByRole('button', { name: 'Download Qwen-Image 2.1 Turbo' }).click();
  const warn = genRow('qwen-turbo').getByRole('group');
  await warn.waitFor();
  check(
    /research or evaluation only/.test(await warn.textContent()) && (await warn.getByRole('button', { name: 'Download' }).isDisabled()) && !onDisk('qwen-turbo-q4'),
    'a research-licence model warns first and downloads nothing until the box is ticked',
  );
  await warn.getByRole('checkbox').check();
  await warn.getByRole('button', { name: 'Download' }).click();
  await page.getByRole('button', { name: 'Remove Qwen-Image 2.1 Turbo' }).waitFor({ timeout: 60000 });
  check(['qwen-turbo-q4', 'qwen-te-q4', 'qwen-vision', 'qwen-vae'].every(onDisk), 'then downloads');

  // The full-length Qwen shares all but one file with Turbo.
  const shared = (await genRow('qwen').textContent()).includes('is here already');
  await page.getByRole('button', { name: 'Download Qwen-Image 2.1', exact: true }).click();
  await genRow('qwen').getByRole('checkbox').check();
  await genRow('qwen').getByRole('group').getByRole('button', { name: 'Download' }).click();
  await page.getByRole('button', { name: 'Remove Qwen-Image 2.1', exact: true }).waitFor({ timeout: 60000 });
  await page.getByRole('button', { name: 'Remove Qwen-Image 2.1', exact: true }).click();
  await page.getByRole('button', { name: 'Download Qwen-Image 2.1', exact: true }).waitFor();
  check(shared && !onDisk('qwen-q4') && ['qwen-te-q4', 'qwen-vision', 'qwen-vae', 'qwen-turbo-q4'].every(onDisk), 'removing a model keeps the files another installed model uses');

  const advanced = page.getByTestId('gen-advanced');
  await advanced.locator('summary').click();
  await advanced.getByRole('radiogroup', { name: 'Model precision' }).getByRole('radio', { name: '8-bit' }).click();
  await page.getByRole('button', { name: 'Download FLUX.2 klein 4B' }).waitFor();
  check(true, 'another precision is another download');
  await advanced.getByRole('radiogroup', { name: 'Model precision' }).getByRole('radio', { name: '4-bit' }).click();
  await page.getByRole('button', { name: 'Remove FLUX.2 klein 4B' }).waitFor();
  await advanced.getByLabel('How models use memory').selectOption('card');
  await advanced.getByLabel('Processor threads').fill('3');
  await advanced.getByLabel('Processor threads').blur();
  await until(async () => (await native(page, 'gen')).settings.threads === 3);
  check(
    (await advanced.getByLabel('Qwen-Image 2.1 Turbo: steps').isDisabled()) && !(await advanced.getByLabel('FLUX.2 klein 4B: guidance').isDisabled()),
    'Advanced has each installed model’s steps and guidance (fixed where the model fixes them)',
  );
  await snap(page, '08-generative-settings');
  await page.keyboard.press('Escape');
  await settle(page);

  // Make a picture.
  const layers = async () => (await doc(page)).layers;
  const before = (await layers()).length;
  await dock.getByRole('button', { name: 'Generate' }).click();
  const panel = page.getByTestId('gen-panel');
  await panel.getByLabel('What to make').fill('a blue square');
  await panel.getByRole('button', { name: 'Generate' }).click();
  await page.waitForFunction((n) => window.__pcm.doc().layers.length === n + 1 && !window.__pcm.mix().busy, before, { timeout: 60000 });
  let run = runs().at(-1);
  const made = (await layers()).at(-1);
  const blue = await photoColour(page, made.src, 0.5, 0.5);
  check(blue[2] > 180 && blue[0] < 90, `Generate adds the picture the model made as a layer (${blue})`);
  check(
    /flux-2-klein-4b-Q4_0\.gguf$/.test(argAfter(run, '--diffusion-model')) &&
      argAfter(run, '--auto-fit') === 'off' &&
      !run.includes('--offload-to-cpu') &&
      argAfter(run, '-t') === '3' &&
      argAfter(run, '--steps') === '4',
    'with the quick model, run the way Advanced says',
  );

  // Change that layer by words, with the high-quality model.
  await panel.getByRole('radio', { name: 'Change layer' }).click();
  await panel.getByRole('radio', { name: 'High quality' }).click();
  await panel.getByLabel('What to make').fill('turn it around');
  await panel.getByRole('button', { name: 'Generate' }).click();
  await page.waitForFunction((src) => window.__pcm.doc().layers.at(-1).src !== src && !window.__pcm.mix().busy, made.src, { timeout: 60000 });
  run = runs().at(-1);
  const turned = await photoColour(page, (await layers()).at(-1).src, 0.5, 0.5);
  check(turned[0] > 180 && turned[2] < 90, `Change layer redraws it from the model’s answer (${turned})`);
  check(
    /qwen-image-2\.1-turbo-Q4_K_M\.gguf$/.test(argAfter(run, '--diffusion-model')) && run.includes('--llm_vision') && run.includes('-r') && argAfter(run, '--steps') === '8',
    'with the high-quality model, which is shown the picture',
  );

  // A failure is said plainly and nothing changes.
  const kept = (await layers()).at(-1).src;
  await panel.getByLabel('What to make').fill('FAIL please');
  await panel.getByRole('button', { name: 'Generate' }).click();
  await page.waitForFunction(() => /Not enough memory/.test(document.querySelector('.pmm-msg')?.textContent ?? ''), null, { timeout: 30000 });
  check((await layers()).at(-1).src === kept && !(await page.evaluate(() => window.__pcm.mix().busy)), 'when the model runs out of memory the app says so and changes nothing');

  // Stop ends a job: in its first moment, before the model has even been started, and in the middle of its steps.
  const jobsBefore = runs().length;
  await panel.getByLabel('What to make').fill('SLOW picture');
  await panel.getByRole('button', { name: 'Generate' }).click();
  await page.locator('.pmm-msg').getByRole('button', { name: 'Stop' }).click({ timeout: 30000 });
  await page.waitForFunction(() => !window.__pcm.mix().busy, null, { timeout: 30000 });
  await settle(page, 1500);
  check((await layers()).at(-1).src === kept && (await native(page, 'gen/progress')).running === false && runs().length === jobsBefore, 'Stop pressed at once means the model is never started');
  await panel.getByRole('button', { name: 'Generate' }).click();
  await until(async () => (await native(page, 'gen/progress')).stage === 'steps');
  await page.locator('.pmm-msg').getByRole('button', { name: 'Stop' }).click();
  await page.waitForFunction(() => !window.__pcm.mix().busy, null, { timeout: 30000 });
  const after = { same: (await layers()).at(-1).src === kept, running: (await native(page, 'gen/progress')).running, jobs: runs().length - jobsBefore };
  check(after.same && after.running === false && after.jobs === 1, `Stop pressed part-way ends it (${JSON.stringify(after)})`);
  await panel.getByRole('button', { name: 'Done' }).click();

  // Fill with words: only the marked part changes.
  const id = (await layers()).at(-1).id;
  await page.evaluate((id) => window.__pcm.select(id), id);
  await tool(page, 'Fill');
  await chip(page, 'Generative').click();
  await page.locator('.pmm-panel').getByLabel('What goes there').fill('a green ball');
  await page.evaluate(() => window.__pcm.set({ brush: 30 }));
  // The panel grew a row, so the picture re-fits: wait until it has stopped moving before working out where to click.
  await page.waitForFunction(
    () => {
      const v = JSON.stringify(window.__pcm.mix().view);
      const same = window.__steady?.v === v;
      if (!same) window.__steady = { v, at: performance.now() };
      return same && performance.now() - window.__steady.at > 600;
    },
    null,
    { polling: 100, timeout: 15000 },
  );
  const a = await layerPoint(page, id, 0.45, 0.5);
  const b = await layerPoint(page, id, 0.55, 0.5);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 6 });
  await page.mouse.up();
  await chip(page, 'Fill').waitFor();
  check((await layers()).at(-1).src === kept, 'with Generative on, the marks wait for the Fill button');
  await chip(page, 'Fill').click();
  await page.waitForFunction((src) => window.__pcm.doc().layers.at(-1).src !== src && !window.__pcm.mix().busy, kept, { timeout: 60000 });
  run = runs().at(-1);
  const filled = (await layers()).at(-1).src;
  const [inside, outside] = [await photoColour(page, filled, 0.5, 0.5), await photoColour(page, filled, 0.15, 0.2)];
  check(
    inside[1] > 150 && inside[0] < 90 && outside.every((v, i) => Math.abs(v - turned[i]) <= 3),
    `Fill takes the marked part from the model and leaves the rest (inside ${inside}, outside ${outside})`,
  );
  check(/Inside the red marked area, put: a green ball/.test(argAfter(run, '-p')), 'and passes the words on');
  await page.locator('.pmm-panel').getByRole('button', { name: 'Done' }).click();

  // Cut out by words: the model's transparency becomes the mask.
  await tool(page, 'Cut');
  await page.locator('.pmm-panel').getByLabel('What to cut out').fill('the ball');
  await chip(page, 'Cut out by words').click();
  await page.waitForFunction(() => !!window.__pcm.doc().layers.at(-1).mask && !window.__pcm.mix().busy, null, { timeout: 60000 });
  run = runs().at(-1);
  const cut = await maskInfo(page, (await layers()).at(-1).mask, [
    [0.5, 0.5],
    [0.05, 0.05],
  ]);
  check(cut.at[0] > 200 && cut.at[1] < 40 && cut.share > 0.15 && cut.share < 0.45, `Cut out by words keeps what the model kept (${(cut.share * 100).toFixed(0)}% of the layer)`);
  check(/Extract the ball from the photograph/.test(argAfter(run, '-p')) && /RGBA image with transparency/.test(argAfter(run, '-p')), 'asking the model in the words its makers give');
  await page.locator('.pmm-panel').getByRole('button', { name: 'Done' }).click();
  await settle(page);
  await snap(page, '09-generative-done');
}

async function main() {
  if (!quick) await haveModels();
  const server = await startServer();
  const source = `http://127.0.0.1:${server.address().port}`;
  let { app, page, errors } = await launch(source);
  try {
    console.log('The app');
    check(page.url().startsWith('app://mix/photo'), `opens PhotoCircle Mix from the disk (${page.url()})`);
    check((await page.evaluate(() => window.__pcm.mix().screen)) === 'start', 'shows the start screen');
    const sw = await page.evaluate(async () => ({
      // The app's own address scheme has no service workers at all: asking is refused.
      regs: await navigator.serviceWorker.getRegistrations().then(
        (r) => r.length,
        () => 0,
      ),
      tag: !!document.querySelector('script[src*="registerSW"]'),
    }));
    check(sw.regs === 0 && !sw.tag, 'registers no service worker');
    const info = await native(page, 'info');
    const version = JSON.parse(readFileSync(join(appDir, 'package.json'), 'utf8')).version;
    check(info.version === version && info.threads >= 1 && info.memoryGb >= 1, `says what it is: version ${info.version}, ${info.threads} threads, ${info.memoryGb} GB`);
    const runtime = await native(page, 'check');
    check(/^\d+\.\d+/.test(runtime.runtime) && runtime.backends.includes('cpu'), `the native runtime loads (ONNX Runtime ${runtime.runtime}; can use ${runtime.backends.join(', ')})`);
    check((await page.evaluate(async () => (await fetch('/_native/remove?id=select-subject')).status)) === 404, 'changes nothing on a plain GET');
    check((await page.evaluate(async () => (await fetch('/..%2fpackage.json')).status)) === 404, 'serves nothing from outside its site folder');
    const windows = app.windows().length;
    await page.evaluate(() => window.open('https://example.com/'));
    await settle(page, 500);
    check(app.windows().length === windows && page.url().startsWith('app://mix/'), 'opens no window for a web link');
    const [privacy] = await Promise.all([app.waitForEvent('window'), page.evaluate(() => void window.open('/privacy'))]);
    await privacy.waitForLoadState('load');
    check(privacy.url() === 'app://mix/privacy' && (await privacy.title()).length > 0, `opens its own privacy page in a small window (“${await privacy.title()}”)`);
    await privacy.close();
    await snap(page, '01-start');

    console.log('Settings');
    const beach = await makeBeach(page, 800, 600);
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Add photos' }).click()]);
    await chooser.setFiles([{ name: 'beach.jpg', mimeType: 'image/jpeg', buffer: beach }]);
    await page.waitForFunction(() => window.__pcm.mix().screen === 'editor' && !window.__pcm.mix().busy);
    await page.getByRole('radiogroup', { name: 'Mode' }).getByRole('radio', { name: 'Advanced' }).click();
    await openSettings(page);
    await row(page, 'subject-fine').waitFor();
    const names = await page.locator('.pcx-name').allTextContents();
    check(names.join('|') === 'Select subject|Smart fill|Fine cut-out|BEN3', `lists the four tools (${names.join(', ')})`);
    check((await row(page, 'smart-fill').textContent()).includes('208 MB'), 'Smart fill is the full-precision file here (208 MB)');
    check((await row(page, 'subject-fine').textContent()).includes('7 GB'), 'Fine cut-out says how much memory it needs');
    const ben3Row = await row(page, 'subject-ben3').textContent();
    check(ben3Row.includes('3 GB') && ben3Row.includes('434 MB') && ben3Row.includes('DINOv3'), 'BEN3 says its size, the memory it needs and both licences');
    check(
      (await page.getByRole('region', { name: 'Extra tools' }).textContent()).includes('on this computer') &&
        !(await page.getByRole('region', { name: 'Extra tools' }).textContent()).includes('runtime'),
      'says downloads are kept on this computer, with no runtime to fetch',
    );
    check((await page.getByRole('radiogroup', { name: 'Auto cut-out method' }).getByRole('radio').count()) === 4, 'Auto cut-out has four ways');
    check((await page.getByTestId('about-desktop').textContent()).includes(`Desktop app ${version}`), 'says which version of the app this is');
    await method(page, 'Auto cut-out method', 'Fine cut-out').click();
    check((await page.evaluate(() => window.__pcm.mix().autoMethod)) === 'built-in', 'a tool that is not downloaded cannot be chosen');
    await snap(page, '02-settings');

    console.log('Updates');
    const update = page.getByTestId('update');
    const at = (state) => page.waitForFunction((s) => document.querySelector('[data-testid="update"]')?.dataset.at === s, state, { timeout: 30000 });
    await update.getByRole('button', { name: 'Check for updates' }).click();
    await at('none');
    check((await update.textContent()).includes(`Version ${version} is the newest`), 'Check for updates says so when nothing newer is published');
    releasesAct = 'damaged';
    await update.getByRole('button', { name: 'Check for updates' }).click();
    await at('found');
    check(
      (await update.textContent()).includes('Version 9.0.0 is available'),
      `finds the newest published release, not the draft or the pre-release (“${(await update.locator('.pmm-note').textContent()).trim()}”)`,
    );
    await update.getByRole('button', { name: 'Download and install' }).click();
    await at('failed');
    check(/damaged/.test(await update.getByRole('alert').textContent()) && !existsSync(join(downloads, installerName)), 'refuses an installer that does not match its listed hash, and keeps nothing');
    releasesAct = 'new';
    await update.getByRole('button', { name: 'Check for updates' }).click();
    await at('found');
    await update.getByRole('button', { name: 'Download and install' }).click();
    await at('done');
    const got = join(downloads, installerName);
    check(existsSync(got) && readFileSync(got).equals(installer), `downloads the installer for this system into Downloads (${installerName})`);
    const said = (await update.getByRole('status').textContent()).trim();
    check(said.length > 20 && (await native(page, 'info')).version === version, `and says what happens next (“${said}”)`);
    rmSync(got);
    await update.scrollIntoViewIfNeeded();
    await snap(page, '02b-update');
    if (quick) {
      await page.keyboard.press('Escape');
      await settle(page);
      await generative(page);
      check(errors.length === 0, `no errors in the window${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);
      return;
    }

    console.log('Downloads');
    await page.getByRole('button', { name: 'Download Select subject' }).click();
    await page.getByRole('button', { name: 'Remove Select subject' }).waitFor({ timeout: 120000 });
    check(installedOnDisk('select-subject'), 'Select subject downloads into the app folder');

    // Stop a download part-way, then carry on.
    acts[fileOf('subject-fine').name] = 'slow';
    await page.getByRole('button', { name: 'Download Fine cut-out' }).click();
    await page.waitForFunction(() => Number(document.querySelector('[data-testid="extra-subject-fine"] [role="progressbar"]')?.getAttribute('aria-valuenow')) >= 2, null, { timeout: 120000 });
    await snap(page, '03-downloading');
    await row(page, 'subject-fine').getByRole('button', { name: 'Cancel' }).click();
    await page.getByRole('button', { name: 'Download Fine cut-out' }).waitFor();
    await page.waitForFunction(() => document.querySelector('[data-testid="extra-subject-fine"]')?.textContent.includes('Stopped at'), null, { timeout: 10000 });
    const stopped = (await native(page, 'packs'))['subject-fine'];
    check(!stopped.installed && stopped.bytes > 0 && stopped.bytes < fileOf('subject-fine').bytes, `Cancel stops it and keeps what came (${Math.round(stopped.bytes / 1e6)} MB)`);
    delete acts[fileOf('subject-fine').name];
    await page.getByRole('button', { name: 'Download Fine cut-out' }).click();
    await page.getByRole('button', { name: 'Remove Fine cut-out' }).waitFor({ timeout: 120000 });
    check(installedOnDisk('subject-fine') && seen.some((s) => s.startsWith(fileOf('subject-fine').name) && /bytes=[1-9]/.test(s)), 'Download again carries on from there and the file checks out');
    // With no way picked, Auto cut-out turns to Fine cut-out once it is downloaded.
    await page.waitForFunction(() => window.__pcm.tools().auto, null, { timeout: 15000 });
    check(
      (await method(page, 'Auto cut-out method', 'Fine cut-out').getAttribute('aria-checked')) === 'true' && !(await page.evaluate(() => window.__pcm.mix().autoPicked)),
      'with no way picked, Auto cut-out uses Fine cut-out once it is downloaded',
    );

    // A damaged file is refused.
    acts[fileOf('smart-fill').name] = 'damaged';
    await page.getByRole('button', { name: 'Download Smart fill' }).click();
    await row(page, 'smart-fill').getByRole('alert').waitFor({ timeout: 120000 });
    const refused = await row(page, 'smart-fill').getByRole('alert').textContent();
    check(/damaged/.test(refused) && !installedOnDisk('smart-fill') && !(await native(page, 'packs'))['smart-fill'].installed, `a damaged download is refused (“${refused}”)`);
    delete acts[fileOf('smart-fill').name];
    await page.getByRole('button', { name: 'Download Smart fill' }).click();
    await page.getByRole('button', { name: 'Remove Smart fill' }).waitFor({ timeout: 120000 });
    check(installedOnDisk('smart-fill'), 'the same download then goes through');
    await page.getByRole('button', { name: 'Download BEN3' }).click();
    await page.getByRole('button', { name: 'Remove BEN3' }).waitFor({ timeout: 180000 });
    check(installedOnDisk('subject-ben3'), 'BEN3 downloads and checks out');
    check((await method(page, 'Auto cut-out method', 'Fine cut-out').getAttribute('aria-checked')) === 'true', 'BEN3 is only an option: Fine cut-out stays the default');
    await snap(page, '04-installed');

    console.log('Tools');
    await method(page, 'Fill method', 'Smart fill').click();
    await method(page, 'Auto cut-out method', 'Select subject').click();
    await page.waitForFunction(() => window.__pcm.tools().fill && window.__pcm.tools().auto);
    await page.keyboard.press('Escape');
    await settle(page);

    await tool(page, 'Fill');
    const id = (await doc(page)).layers[0].id;
    const src = (await doc(page)).layers[0].src;
    const rockBefore = await photoColour(page, src, 0.78, 0.82);
    await page.evaluate(() => window.__pcm.set({ brush: 40 }));
    const a = await layerPoint(page, id, 0.73, 0.82);
    const b = await layerPoint(page, id, 0.83, 0.82);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 8 });
    const t0 = Date.now();
    await page.mouse.up();
    await page.waitForFunction((s) => window.__pcm.doc().layers[0].src !== s && !window.__pcm.mix().busy, src, { timeout: 300000 });
    const fillMs = Date.now() - t0;
    const rockAfter = await photoColour(page, (await doc(page)).layers[0].src, 0.78, 0.82);
    const ranFill = (await native(page, 'info')).lastRun;
    check(
      rockBefore[0] < 80 && rockAfter[0] > 170 && rockAfter[0] > rockAfter[2],
      `Smart fill removes the rock (was ${rockBefore}, now ${rockAfter}; ${fillMs} ms in all, the model ${ranFill.runMs} ms on ${ranFill.provider})`,
    );
    await snap(page, '05-smart-fill');
    await page.locator('.pmm-panel').getByRole('button', { name: 'Done' }).click();

    await tool(page, 'Cut');
    const plain = await autoCut(page);
    const ranQuick = (await native(page, 'info')).lastRun;
    check(
      plain.at[0] > 200 && plain.at[1] < 40 && ranQuick.pack === 'select-subject',
      `Select subject keeps the ball and not the sky (${(plain.share * 100).toFixed(1)}% kept; ${plain.ms} ms in all, the model ${ranQuick.runMs} ms on ${ranQuick.provider})`,
    );
    await page.waitForTimeout(1100);
    await snap(page, '06-select-subject');

    await openSettings(page);
    await method(page, 'Auto cut-out method', 'Fine cut-out').click();
    check((await page.evaluate(() => window.__pcm.mix().autoMethod)) === 'best', 'Fine cut-out can be chosen once it is downloaded');
    await page.keyboard.press('Escape');
    await settle(page);
    const fine = await autoCut(page);
    const ranFine = (await native(page, 'info')).lastRun;
    check(
      fine.at[0] > 200 && fine.at[1] < 40 && ranFine.pack === 'subject-fine',
      `Fine cut-out keeps the ball and not the sky (${(fine.share * 100).toFixed(1)}% kept; ${fine.ms} ms in all, the model ${ranFine.runMs} ms on ${ranFine.provider})`,
    );
    await page.waitForTimeout(1100);
    await snap(page, '07-fine-cut-out');

    await openSettings(page);
    await method(page, 'Auto cut-out method', 'BEN3').click();
    check((await page.evaluate(() => window.__pcm.mix().autoMethod)) === 'ben3', 'BEN3 can be chosen once it is downloaded');
    await page.keyboard.press('Escape');
    await settle(page);
    const ben3 = await autoCut(page);
    const ranBen3 = (await native(page, 'info')).lastRun;
    check(
      ben3.at[0] > 200 && ben3.at[1] < 40 && ranBen3.pack === 'subject-ben3',
      `BEN3 keeps the ball and not the sky (${(ben3.share * 100).toFixed(1)}% kept; ${ben3.ms} ms in all, the model ${ranBen3.runMs} ms on ${ranBen3.provider})`,
    );
    await page.waitForTimeout(1100);
    await snap(page, '07b-ben3');

    // The graphics card, where there is one: the result must be right either way.
    await openSettings(page);
    await page.getByRole('radiogroup', { name: 'Run downloaded tools on the graphics card' }).getByRole('radio', { name: 'Try it' }).click();
    await method(page, 'Auto cut-out method', 'Select subject').click();
    await page.keyboard.press('Escape');
    await settle(page);
    const card = await autoCut(page);
    const ranCard = (await native(page, 'info')).lastRun;
    check(card.at[0] > 200 && card.at[1] < 40, `with the graphics card turned on the result is still right (ran on ${ranCard.provider}, ${ranCard.runMs} ms)`);
    await openSettings(page);
    await page.getByRole('radiogroup', { name: 'Run downloaded tools on the graphics card' }).getByRole('radio', { name: 'Off' }).click();
    await page.keyboard.press('Escape');

    // A request that makes no sense fails cleanly and the app carries on.
    const bad = await page.evaluate(async () => {
      const head = new TextEncoder().encode(JSON.stringify({ feeds: [{ name: '', dims: [1, 3, 8, 8], length: 192 }] }));
      const body = new Uint8Array(4 + head.length + ((4 - (head.length % 4)) % 4) + 192 * 4);
      new DataView(body.buffer).setUint32(0, body.length - 4 - 192 * 4, true);
      body.set(head, 4);
      body.fill(32, 4 + head.length, body.length - 192 * 4);
      const res = await fetch('/_native/run?pack=select-subject&gpu=0', { method: 'POST', body });
      return { status: res.status, data: await res.json() };
    });
    check(
      bad.status === 500 && bad.data.code === 'failed' && (await native(page, 'info')).version === version,
      `a wrong request is refused and the app carries on (“${String(bad.data.error).slice(0, 60)}…”)`,
    );

    await generative(page);

    console.log('Saving and restarting');
    await page.getByRole('button', { name: 'Save picture' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click();
    for (let i = 0; i < 40 && !readdirSync(downloads).some((f) => statSync(join(downloads, f)).size > 0); i++) await settle(page, 250);
    const saved = readdirSync(downloads);
    const savedBytes = saved.length ? statSync(join(downloads, saved[0])).size : 0;
    check(saved.length === 1 && savedBytes > 2000, `Save picture writes a file (${saved[0]}, ${savedBytes} bytes)`);
    await page.keyboard.press('Escape');
    // Time for the mix to be saved.
    await settle(page, 1200);
    check(errors.length === 0, `no errors in the window${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);
    await app.close();

    ({ app, page, errors } = await launch(source));
    const again = await page.evaluate(() => ({ projects: window.__pcm.mix().projects.length, auto: window.__pcm.mix().autoMethod, fill: window.__pcm.mix().fillMethod }));
    check(again.projects === 1, 'the mix is still there after a restart');
    await page.waitForFunction(() => window.__pcm.tools().fill && window.__pcm.tools().auto, null, { timeout: 20000 });
    check(again.fill === 'pack', 'so are the tools and the choices');

    console.log('Removing');
    if ((await page.evaluate(() => window.__pcm.mix().screen)) !== 'editor') await page.locator('[data-project]').first().click();
    await page.waitForFunction(() => window.__pcm.mix().screen === 'editor');
    await openSettings(page);
    await page.getByRole('button', { name: 'Remove Select subject' }).click();
    await page.getByRole('button', { name: 'Download Select subject' }).waitFor();
    check(!existsSync(join(userData, 'models', 'select-subject')), 'Remove deletes the files');
    await page.waitForFunction(() => !window.__pcm.tools().auto);
    check(true, 'and Auto cut-out goes back to the built-in way');
    check(errors.length === 0, `no errors in the window${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);
  } catch (e) {
    console.log('  FAIL', e.message.split('\n').slice(0, 8).join('\n'));
    failures++;
    await snap(page, 'failure').catch(() => undefined);
  } finally {
    await app.close().catch(() => undefined);
    server.close();
    rmSync(userData, { recursive: true, force: true });
    console.log(failures ? `${failures} failed (${checks} checks)` : `${checks} of ${checks} checks passed. Screenshots: ${shots}`);
    process.exit(failures ? 1 : 0);
  }
}

await main();
