// End-to-end run of PhotoCircle Mix's extras: the optional, downloadable tools.
//
//   npm run build && node e2e/photomix-extras.mjs
//
// Builds the test harness (src/photomix/main/extras/harness.tsx) into dist/extras-harness/, which
// no page loads and the next `npm run build` clears, serves dist with `vite preview` on port 4395
// (set E2E_URL to use a server that is already running), imports the harness on /photo, installs
// each pack through the real download path, and runs each tool on real photographs. It checks the downloads (progress,
// cancel and carry on, a damaged part, a reload, the pinned-source fallback), the tools'
// results, and the list component, and prints sizes, timings and peak memory.
//
// Photographs (Wikimedia Commons, downloaded on first run into EXTRAS_PHOTOS, never into git):
//   woman.jpg    "Woman with hat in red dress, North Beach SF" by Radomianin, CC BY-SA 4.0
//                https://commons.wikimedia.org/wiki/File:Woman_with_hat_in_red_dress,_North_Beach_SF.jpg
//   poodle.jpg   "Toy Poodle wearing clothes in Tokyo" by Basile Morin, CC BY-SA 4.0
//                https://commons.wikimedia.org/wiki/File:Toy_Poodle_wearing_clothes_in_Tokyo.jpg
//   bicycle.jpg  "Parked bicycle with graffitied building facade and doors in Amsterdam" by Basile Morin, CC BY-SA 4.0
//                https://commons.wikimedia.org/wiki/File:Parked_bicycle_with_graffitied_building_facade_and_doors_in_Amsterdam.jpg
//   beach.jpg    "Girl-on-beach" by Joaquim Alves Gaspar, CC BY-SA 2.5
//                https://commons.wikimedia.org/wiki/File:Girl-on-beach.jpg
//
// Before-and-after pictures go to EXTRAS_SHOTS, or e2e/shots/photomix-extras.
// EXTRAS_SKIP=outside,threads,webgpu,large leaves out the slow or network-bound parts.
import { execSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const shots = process.env.EXTRAS_SHOTS || join(here, 'shots', 'photomix-extras');
const photoDir = process.env.EXTRAS_PHOTOS || join(tmpdir(), 'photomix-extras-photos');
mkdirSync(shots, { recursive: true });
mkdirSync(photoDir, { recursive: true });
const PORT = 4395;
const BASE = process.env.E2E_URL || `http://localhost:${PORT}`;
const skip = new Set((process.env.EXTRAS_SKIP || '').split(',').filter(Boolean));

const THUMB = 'https://thumb.wikimedia.org/wikipedia/commons/thumb';
const PHOTOS = {
  woman: {
    url: `${THUMB}/3/3c/Woman_with_hat_in_red_dress%2C_North_Beach_SF.jpg/1280px-Woman_with_hat_in_red_dress%2C_North_Beach_SF.jpg`,
    // Where the subject is, as shares of the photo: points that must be in or out, and a tap for the built-in cut-out.
    inside: [
      [0.4, 0.68],
      [0.41, 0.3],
      [0.42, 0.52],
    ],
    outside: [
      [0.9, 0.5],
      [0.7, 0.2],
      [0.2, 0.15],
      [0.85, 0.9],
    ],
    tap: [0.4, 0.68],
    // Things to remove, as polygons in 1280-wide pixels.
    holes: {
      cone: [
        [
          [720, 478],
          [800, 478],
          [800, 602],
          [720, 602],
        ],
      ],
      meter: [
        [
          [24, 388],
          [212, 388],
          [212, 800],
          [170, 800],
          [170, 965],
          [96, 965],
          [96, 800],
          [40, 800],
          [24, 640],
        ],
      ],
    },
  },
  poodle: {
    url: `${THUMB}/6/6f/Toy_Poodle_wearing_clothes_in_Tokyo.jpg/1280px-Toy_Poodle_wearing_clothes_in_Tokyo.jpg`,
    // The host serves 3840 px; the test shrinks it to 2560 px, the editor's working size.
    large: `${THUMB}/6/6f/Toy_Poodle_wearing_clothes_in_Tokyo.jpg/3840px-Toy_Poodle_wearing_clothes_in_Tokyo.jpg`,
    inside: [
      [0.5, 0.42],
      [0.68, 0.28],
      [0.32, 0.45],
      [0.64, 0.75],
    ],
    outside: [
      [0.08, 0.1],
      [0.93, 0.1],
      [0.08, 0.92],
      [0.93, 0.9],
      [0.45, 0.85],
    ],
    tap: [0.5, 0.42],
    holes: {},
  },
  bicycle: {
    url: `${THUMB}/3/36/Parked_bicycle_with_graffitied_building_facade_and_doors_in_Amsterdam.jpg/1280px-Parked_bicycle_with_graffitied_building_facade_and_doors_in_Amsterdam.jpg`,
    // A bicycle is mostly air, so it is checked by where the mask lies rather than by points.
    box: [0.33, 0.58, 0.76, 0.97],
    outside: [
      [0.1, 0.5],
      [0.9, 0.5],
      [0.5, 0.2],
    ],
    tap: [0.54, 0.69],
    holes: {
      bicycle: [
        [
          [430, 565],
          [640, 590],
          [820, 572],
          [965, 690],
          [965, 940],
          [430, 940],
        ],
      ],
    },
  },
  beach: {
    url: `${THUMB}/4/41/Girl-on-beach.jpg/1280px-Girl-on-beach.jpg`,
    inside: [
      [0.42, 0.5],
      [0.44, 0.36],
    ],
    outside: [
      [0.85, 0.2],
      [0.8, 0.8],
      [0.1, 0.2],
    ],
    tap: [0.42, 0.5],
    holes: {
      girl: [
        [
          [432, 300],
          [625, 300],
          [625, 760],
          [432, 760],
        ],
        [
          [25, 515],
          [150, 500],
          [345, 600],
          [460, 650],
          [520, 760],
          [410, 755],
          [200, 655],
          [35, 585],
        ],
      ],
    },
  },
};

let failures = 0;
let checks = 0;
const check = (ok, what) => {
  checks++;
  console.log(`${ok ? '  ok  ' : '  FAIL'} ${what}`);
  if (!ok) failures++;
};
const note = (what) => console.log(`  ..   ${what}`);
const mb = (n) => `${(n / 1e6).toFixed(1)} MB`;
const secs = (ms) => `${(ms / 1000).toFixed(1)} s`;
const report = [];
const measured = (line) => {
  report.push(line);
  console.log(`  ##   ${line}`);
};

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

async function photoFile(name, url = PHOTOS[name].url, file = `${name}.jpg`) {
  const to = join(photoDir, file);
  if (!existsSync(to)) {
    const res = await fetch(url, { headers: { 'User-Agent': 'photomix-extras-e2e/1.0 (test script)' } });
    if (!res.ok) throw new Error(`could not download ${file}: HTTP ${res.status}`);
    writeFileSync(to, Buffer.from(await res.arrayBuffer()));
    await new Promise((r) => setTimeout(r, 1500));
  }
  return readFileSync(to).toString('base64');
}

// --- Peak memory: the largest process under the browser, sampled while tools run -----------------

function tree(pid) {
  try {
    const kids = execSync(`ps -o pid= --ppid ${pid}`, { encoding: 'utf8' })
      .split('\n')
      .map((s) => Number(s.trim()))
      .filter(Boolean);
    return [pid, ...kids.flatMap(tree)];
  } catch {
    return [pid];
  }
}
let browserPidCache = 0;
function browserPid(tag) {
  if (browserPidCache) return browserPidCache;
  try {
    // "[-]" keeps the search from matching its own command line.
    browserPidCache = Number(execSync(`pgrep -o -f "[-]-pcx-tag=${tag}"`, { encoding: 'utf8' }).trim().split('\n')[0]) || 0;
  } catch {
    browserPidCache = 0;
  }
  return browserPidCache;
}
function watchMemory(tag) {
  const pid = browserPid(tag);
  let peak = 0;
  const timer = setInterval(() => {
    for (const p of tree(pid)) {
      try {
        const rss = Number(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${p}/status`, 'utf8'))?.[1] ?? 0) * 1024;
        if (rss > peak) peak = rss;
      } catch {
        /* gone */
      }
    }
  }, 200);
  return () => {
    clearInterval(timer);
    return peak;
  };
}

// --- In the page ---------------------------------------------------------------------------

/** The harness as a small build of its own, next to the site's build, so the site's chunks are exactly what gets deployed. */
async function buildHarness() {
  if (!existsSync(join(root, 'dist', 'photo.html'))) throw new Error('no build in dist: run `npm run build` first');
  const { build } = await import('vite');
  await build({
    configFile: false,
    root,
    base: '/extras-harness/',
    publicDir: false,
    logLevel: 'warn',
    resolve: { alias: { '@': join(root, 'src') } },
    build: {
      outDir: join(root, 'dist', 'extras-harness'),
      emptyOutDir: true,
      target: 'es2022',
      rollupOptions: { input: join(root, 'src/photomix/main/extras/harness.tsx'), preserveEntrySignatures: 'strict' },
    },
  });
}
const harnessFile = (ext = 'js') => {
  const f = readdirSync(join(root, 'dist', 'extras-harness', 'assets')).find((n) => n.startsWith('harness-') && n.endsWith(`.${ext}`));
  if (!f) throw new Error(`no harness .${ext} was built`);
  return `/extras-harness/assets/${f}`;
};

async function openHarness(context, { isolated = false } = {}) {
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log('   [pageerror]', e.message.slice(0, 300)));
  if (isolated) {
    // Cross-origin isolation, as a host could turn it on with two headers. It gives WebAssembly its threads.
    await page.route('**/*', async (route) => {
      if (!route.request().url().startsWith(BASE)) return route.continue();
      const res = await route.fetch();
      await route.fulfill({ response: res, headers: { ...res.headers(), 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp' } });
    });
  }
  await page.goto(`${BASE}/photo`);
  await page.waitForLoadState('networkidle');
  await page.evaluate(
    async ([src, css]) => {
      // A page that imports the list through the app gets its styles with it; a chunk imported by hand does not.
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = css;
      document.head.append(link);
      const h = await import(src);
      window.pcx = h;
      // Helpers the checks share.
      window.pcxLoad = async (b64, maxSide = 1e9) => {
        const bmp = await createImageBitmap(await (await fetch(`data:image/jpeg;base64,${b64}`)).blob());
        const k = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
        const c = new OffscreenCanvas(Math.round(bmp.width * k), Math.round(bmp.height * k));
        const g = c.getContext('2d', { willReadFrequently: true });
        g.imageSmoothingQuality = 'high';
        g.drawImage(bmp, 0, 0, c.width, c.height);
        return g.getImageData(0, 0, c.width, c.height);
      };
      window.pcxHole = (w, h, polygons, scale) => {
        const c = new OffscreenCanvas(w, h);
        const g = c.getContext('2d');
        g.fillStyle = '#fff';
        for (const poly of polygons) {
          g.beginPath();
          poly.forEach(([x, y], i) => (i ? g.lineTo(x * scale, y * scale) : g.moveTo(x * scale, y * scale)));
          g.closePath();
          g.fill();
        }
        const d = g.getImageData(0, 0, w, h).data;
        const hole = new Uint8Array(w * h);
        for (let i = 0; i < hole.length; i++) hole[i] = d[i * 4];
        return hole;
      };
      window.pcxJpeg = async (canvas, q = 0.9) => {
        const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: q });
        const buf = new Uint8Array(await blob.arrayBuffer());
        let s = '';
        for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
        return btoa(s);
      };
      /** Several pictures side by side, each with a caption, scaled to `height`. */
      window.pcxSheet = async (panels, height = 560) => {
        const ws = panels.map((p) => Math.round((p.image.width / p.image.height) * height));
        const c = new OffscreenCanvas(
          ws.reduce((a, b) => a + b + 8, -8),
          height + 30,
        );
        const g = c.getContext('2d');
        g.fillStyle = '#18181b';
        g.fillRect(0, 0, c.width, c.height);
        let x = 0;
        for (let i = 0; i < panels.length; i++) {
          const src = new OffscreenCanvas(panels[i].image.width, panels[i].image.height);
          src.getContext('2d').putImageData(panels[i].image, 0, 0);
          g.imageSmoothingQuality = 'high';
          g.drawImage(src, x, 30, ws[i], height);
          g.fillStyle = '#fff';
          g.font = '600 16px system-ui, sans-serif';
          g.fillText(panels[i].label, x + 6, 21);
          x += ws[i] + 8;
        }
        return window.pcxJpeg(c);
      };
      /** A rectangle of a picture. */
      window.pcxCrop = (image, x, y, w, h) => {
        x = Math.max(0, Math.min(image.width - 1, Math.round(x)));
        y = Math.max(0, Math.min(image.height - 1, Math.round(y)));
        w = Math.min(image.width - x, Math.round(w));
        h = Math.min(image.height - y, Math.round(h));
        const out = new ImageData(w, h);
        for (let r = 0; r < h; r++) out.data.set(image.data.subarray(((y + r) * image.width + x) * 4, ((y + r) * image.width + x + w) * 4), r * w * 4);
        return out;
      };
      /** The photo with everything off the mask faded to a checkerboard. */
      window.pcxCutOut = (image, mask) => {
        const out = new ImageData(image.width, image.height);
        for (let i = 0; i < mask.length; i++) {
          const x = i % image.width;
          const y = (i / image.width) | 0;
          const bg = ((x >> 4) + (y >> 4)) & 1 ? 235 : 255;
          const a = mask[i] / 255;
          for (let c = 0; c < 3; c++) out.data[i * 4 + c] = image.data[i * 4 + c] * a + bg * (1 - a);
          out.data[i * 4 + 3] = 255;
        }
        return out;
      };
      window.pcxPaste = (image, part) => {
        const out = new ImageData(new Uint8ClampedArray(image.data), image.width, image.height);
        if (part) for (let r = 0; r < part.data.height; r++) out.data.set(part.data.data.subarray(r * part.data.width * 4, (r + 1) * part.data.width * 4), ((part.y + r) * image.width + part.x) * 4);
        return out;
      };
    },
    [harnessFile('js'), harnessFile('css')],
  );
  return page;
}

const save = (name, b64) => writeFileSync(join(shots, name), Buffer.from(b64, 'base64'));

/** Run Select subject on a photo; returns facts about the mask and saves a comparison sheet. */
async function subjectOn(page, name, b64, { compare = true, sheet = true, maxSide = 1e9 } = {}) {
  const spec = PHOTOS[name.replace(/-(large|webgpu)$/, '')];
  const r = await page.evaluate(
    async ({ b64, spec, compare, sheet, maxSide }) => {
      const image = await window.pcxLoad(b64, maxSide);
      const { api, lastRun, builtInCutOut } = window.pcx;
      const marks = [];
      const t0 = performance.now();
      const res = await api.selectSubject(image, (f) => marks.push(f));
      const ms = performance.now() - t0;
      const { mask, w, h } = res;
      const at = ([x, y]) => mask[Math.min(h - 1, Math.round(y * h)) * w + Math.min(w - 1, Math.round(x * w))];
      let on = 0;
      let soft = 0;
      let inBox = 0;
      const box = spec.box;
      for (let i = 0; i < mask.length; i++) {
        if (mask[i] > 127) {
          on++;
          if (box) {
            const x = (i % w) / w;
            const y = ((i / w) | 0) / h;
            if (x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3]) inBox++;
          }
        } else if (mask[i] > 0) soft++;
      }
      const out = {
        ms,
        info: lastRun(),
        size: [image.width, image.height],
        maskSize: [w, h, mask.length],
        cover: on / mask.length,
        soft: soft / mask.length,
        inBox: box ? inBox / Math.max(1, on) : null,
        inside: (spec.inside || []).map(at),
        outside: (spec.outside || []).map(at),
        progress: { n: marks.length, rising: marks.every((v, i) => i === 0 || v >= marks[i - 1] - 1e-9), last: marks[marks.length - 1] },
      };
      if (sheet) {
        const panels = [{ label: 'Photo', image }];
        if (compare) {
          try {
            const t1 = performance.now();
            const old = await builtInCutOut(image, spec.tap[0], spec.tap[1]);
            out.builtInMs = performance.now() - t1;
            let oldOn = 0;
            for (let i = 0; i < old.mask.length; i++) if (old.mask[i] > 127) oldOn++;
            out.builtInCover = oldOn / old.mask.length;
            panels.push({ label: 'Built-in Cut out, one tap', image: window.pcxCutOut(image, old.mask) });
          } catch (e) {
            out.builtInError = String(e.message || e);
          }
        }
        panels.push({ label: 'Select subject', image: window.pcxCutOut(image, mask) });
        out.sheet = await window.pcxSheet(panels);
        // The edge up close: the top quarter of the subject's box.
        let x0 = w,
          y0 = h,
          x1 = 0,
          y1 = 0;
        for (let i = 0; i < mask.length; i++) {
          if (mask[i] < 128) continue;
          const x = i % w,
            y = (i / w) | 0;
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
        const side = Math.max(160, Math.round(Math.max(x1 - x0, y1 - y0) * 0.45));
        const cut = window.pcxCutOut(image, mask);
        out.detail = await window.pcxSheet(
          [
            { label: 'Photo, close up', image: window.pcxCrop(image, (x0 + x1) / 2 - side / 2, y0 - side * 0.1, side, side) },
            { label: 'Select subject, close up', image: window.pcxCrop(cut, (x0 + x1) / 2 - side / 2, y0 - side * 0.1, side, side) },
          ],
          640,
        );
      }
      return out;
    },
    { b64, spec, compare, sheet, maxSide },
  );
  if (r.sheet) save(`subject-${name}.jpg`, r.sheet);
  if (r.detail) save(`subject-${name}-detail.jpg`, r.detail);
  return r;
}

/** Run Smart fill (and the built-in Fill) on one marked thing; saves a comparison sheet. */
async function fillOn(page, name, hole, b64, { compare = true, shots: keep = compare } = {}) {
  const polygons = PHOTOS[name].holes[hole];
  const r = await page.evaluate(
    async ({ b64, polygons, compare }) => {
      const image = await window.pcxLoad(b64);
      const { api, lastRun, builtInFill } = window.pcx;
      const w = image.width;
      const h = image.height;
      const marks = window.pcxHole(w, h, polygons, w / 1280);
      const before = new Uint8ClampedArray(image.data);
      const progress = [];
      const t0 = performance.now();
      const res = await api.smartFill(image, marks, (f) => progress.push(f));
      const ms = performance.now() - t0;
      // What changed, and where.
      const after = window.pcxPaste(image, res);
      let x0 = w,
        y0 = h,
        x1 = 0,
        y1 = 0,
        holePixels = 0,
        holeChanged = 0,
        farChanged = 0,
        opaque = true;
      const inRect = (x, y) => x >= res.x && y >= res.y && x < res.x + res.data.width && y < res.y + res.data.height;
      for (let i = 0; i < marks.length; i++) {
        const x = i % w,
          y = (i / w) | 0;
        const diff = Math.abs(after.data[i * 4] - before[i * 4]) + Math.abs(after.data[i * 4 + 1] - before[i * 4 + 1]) + Math.abs(after.data[i * 4 + 2] - before[i * 4 + 2]);
        if (marks[i] > 127) {
          holePixels++;
          if (diff > 0) holeChanged++;
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
        if (diff > 0 && !inRect(x, y)) farChanged++;
        if (after.data[i * 4 + 3] !== 255) opaque = false;
      }
      // How far from a mark a changed pixel can be: the seam must stay thin.
      let seam = 0;
      for (let y = res.y; y < res.y + res.data.height; y++) {
        for (let x = res.x; x < res.x + res.data.width; x++) {
          const i = y * w + x;
          if (marks[i] > 127) continue;
          const diff = Math.abs(after.data[i * 4] - before[i * 4]) + Math.abs(after.data[i * 4 + 1] - before[i * 4 + 1]) + Math.abs(after.data[i * 4 + 2] - before[i * 4 + 2]);
          if (diff === 0) continue;
          let d = 1;
          search: for (; d < 40; d++) {
            for (let k = -d; k <= d; k++) {
              const near = (xx, yy) => xx >= 0 && yy >= 0 && xx < w && yy < h && marks[yy * w + xx] > 127;
              if (near(x + k, y - d) || near(x + k, y + d) || near(x - d, y + k) || near(x + d, y + k)) break search;
            }
          }
          if (d > seam) seam = d;
        }
      }
      const out = {
        ms,
        info: lastRun(),
        rect: [res.x, res.y, res.data.width, res.data.height],
        hole: [x0, y0, x1 - x0 + 1, y1 - y0 + 1],
        holeShare: holePixels / marks.length,
        holeChanged: holeChanged / holePixels,
        farChanged,
        seam,
        opaque,
        untouchedInput: before.every((v, i) => v === image.data[i]),
        progress: { n: progress.length, rising: progress.every((v, i) => i === 0 || v >= progress[i - 1] - 1e-9), last: progress[progress.length - 1] },
      };
      // The marks, drawn on the photo.
      const shown = new ImageData(new Uint8ClampedArray(before), w, h);
      for (let i = 0; i < marks.length; i++) {
        if (marks[i] <= 127) continue;
        shown.data[i * 4] = shown.data[i * 4] * 0.45 + 255 * 0.55;
        shown.data[i * 4 + 1] *= 0.45;
        shown.data[i * 4 + 2] *= 0.45;
      }
      const panels = [{ label: 'Photo, marked', image: shown }];
      let old = null;
      if (compare) {
        const t1 = performance.now();
        old = window.pcxPaste(image, builtInFill(image, marks));
        out.builtInMs = performance.now() - t1;
        panels.push({ label: 'Built-in Fill', image: old });
      }
      panels.push({ label: 'Smart fill', image: after });
      out.sheet = await window.pcxSheet(panels, 480);
      const pad = 60;
      const cx = Math.max(0, x0 - pad),
        cy = Math.max(0, y0 - pad),
        cw = x1 - x0 + 1 + pad * 2,
        ch = y1 - y0 + 1 + pad * 2;
      const close = [{ label: 'Photo', image: window.pcxCrop(new ImageData(new Uint8ClampedArray(before), w, h), cx, cy, cw, ch) }];
      if (old) close.push({ label: 'Built-in Fill', image: window.pcxCrop(old, cx, cy, cw, ch) });
      close.push({ label: 'Smart fill', image: window.pcxCrop(after, cx, cy, cw, ch) });
      out.detail = await window.pcxSheet(close, 600);
      return out;
    },
    { b64, polygons, compare },
  );
  if (keep) {
    save(`fill-${name}-${hole}.jpg`, r.sheet);
    save(`fill-${name}-${hole}-detail.jpg`, r.detail);
  }
  return r;
}

// --- The run ---------------------------------------------------------------------------------

await buildHarness();
const preview = process.env.E2E_URL ? null : spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { cwd: root, stdio: 'ignore' });
const tag = `${process.pid}-${Date.now()}`;
let browser;
try {
  await waitForServer();
  browser = await chromium.launch({ args: [`--pcx-tag=${tag}`] });
  const photos = {};
  for (const name of Object.keys(PHOTOS)) photos[name] = await photoFile(name);

  const pinned = JSON.parse(readFileSync(join(root, 'src/photomix/main/extras/packs.json'), 'utf8'));
  const sizeOf = (id) => pinned.packs.find((p) => p.id === id).files.reduce((n, f) => n + f.bytes, 0);
  const runtimeBytes = (v) => pinned.runtime.variants[v].reduce((n, f) => n + f.bytes, 0);
  const siteManifest = await (await fetch(`${BASE}/photomix/extras/manifest.json`)).json();
  const onSite = (files) => files.every((f) => siteManifest.files[f.sha256]?.length === f.parts.length);
  check(onSite(pinned.runtime.variants.wasm) && onSite(pinned.runtime.variants.webgpu), 'the build put both runtime builds on this site');
  for (const p of pinned.packs) check(onSite(p.files), `the build put ${p.id} on this site`);
  measured(
    `Download sizes: Select subject ${mb(sizeOf('select-subject'))}, Smart fill ${mb(sizeOf('smart-fill'))}; runtime ${mb(runtimeBytes('wasm'))} (WebAssembly) or ${mb(runtimeBytes('webgpu'))} (WebGPU), once`,
  );

  // ---- 1. Nothing loads until asked; tools refuse without their pack ----
  console.log('\nBefore anything is installed');
  let context = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
  let page = await openHarness(context);
  const seen = [];
  page.on('request', (r) => seen.push(r.url()));
  const workers = () => page.workers().filter((w) => /runtime\.worker/.test(w.url())).length;
  {
    const r = await page.evaluate(async () => {
      const { api } = window.pcx;
      // Count the requests for persistent storage (a headless browser may still say no).
      window.pcxPersistAsked = 0;
      const ask = navigator.storage.persist.bind(navigator.storage);
      navigator.storage.persist = () => {
        window.pcxPersistAsked++;
        return ask();
      };
      const img = new ImageData(64, 64);
      const fails = async (fn) => {
        try {
          await fn();
          return 'resolved';
        } catch (e) {
          return `${e.name}:${e.code}:${e.message}`;
        }
      };
      return {
        isolated: self.crossOriginIsolated,
        gpu: !!(navigator.gpu && (await navigator.gpu.requestAdapter())),
        packs: api.PACKS,
        status: await api.packStatus(),
        space: await api.spaceUsed(),
        subject: await fails(() => api.selectSubject(img)),
        fill: await fails(() => api.smartFill(img, new Uint8Array(64 * 64).fill(255))),
        unknown: await fails(() => api.installPack('nope')),
        plan: await api.downloadPlan('smart-fill'),
      };
    });
    note(`this browser: crossOriginIsolated ${r.isolated}, WebGPU ${r.gpu}`);
    check(
      r.packs.length === 2 && r.packs.every((p) => p.id && p.name && p.gives && p.bytes > 1e6 && p.licence && p.from && p.link),
      'two packs, each with a name, a line, a size, a licence and a source',
    );
    check(Object.values(r.status).every((s) => !s.installed && s.bytes === 0) && r.space.total === 0, 'nothing installed, no space used');
    check(/^ExtrasError:not-installed:Select subject is not downloaded/.test(r.subject), `Select subject refuses clearly: "${r.subject.split(':').pop()}"`);
    check(/^ExtrasError:not-installed:Smart fill is not downloaded/.test(r.fill), `Smart fill refuses clearly: "${r.fill.split(':').pop()}"`);
    check(/^ExtrasError:unknown-pack/.test(r.unknown), 'an unknown pack id is refused');
    check(
      r.plan.outside === null && r.plan.available && r.plan.runtime === runtimeBytes('wasm') && r.plan.bytes === sizeOf('smart-fill') + runtimeBytes('wasm'),
      `the plan for Smart fill: ${mb(r.plan.bytes)} from this site, ${mb(r.plan.runtime)} of it the runtime`,
    );
    check(!seen.some((u) => /\/photomix\/extras\/.*\.p\d\d$/.test(u)) && workers() === 0, 'no model or runtime file was fetched, and no worker started');
  }

  // ---- 2. A damaged part is refused ----
  console.log('\nDownloads');
  {
    let hits = 0;
    await page.route(/\/photomix\/extras\/smart-fill\/.*\.p01$/, async (route) => {
      hits++;
      const res = await route.fetch();
      const body = Buffer.from(await res.body());
      body[1000] ^= 0xff;
      await route.fulfill({ response: res, body });
    });
    const r = await page.evaluate(async () => {
      const { api } = window.pcx;
      try {
        await api.installPack('smart-fill');
        return { ok: true };
      } catch (e) {
        return { code: e.code, message: e.message, status: (await api.packStatus())['smart-fill'] };
      }
    });
    await page.unroute(/\/photomix\/extras\/smart-fill\/.*\.p01$/);
    check(r.code === 'checksum' && hits === 3, `a part with one flipped byte is refused after ${hits} tries: "${r.message}"`);
    check(r.status && !r.status.installed, 'the pack is not installed after a damaged download');
  }

  // ---- 3. Install with progress; what was already stored is not fetched again ----
  {
    const before = seen.length;
    const r = await page.evaluate(async () => {
      const { api } = window.pcx;
      const marks = [];
      let changes = 0;
      const off = api.onPacksChanged(() => changes++);
      const stored = (await api.packStatus())['smart-fill'].bytes;
      const t0 = performance.now();
      await api.installPack('smart-fill', (f) => marks.push(f));
      const ms = performance.now() - t0;
      off();
      return {
        ms,
        stored,
        changes,
        first: marks[0],
        last: marks[marks.length - 1],
        n: marks.length,
        rising: marks.every((v, i) => i === 0 || v >= marks[i - 1] - 1e-9),
        status: await api.packStatus(),
        space: await api.spaceUsed(),
        persisted: await navigator.storage.persisted(),
        asked: window.pcxPersistAsked,
      };
    });
    const parts = seen.slice(before).filter((u) => /\.p\d\d$/.test(u));
    check(r.status['smart-fill'].installed && r.status['smart-fill'].bytes === sizeOf('smart-fill'), `Smart fill installed (${mb(r.status['smart-fill'].bytes)}) in ${secs(r.ms)} from this site`);
    check(r.n > 5 && r.rising && r.last === 1 && r.first > 0, `progress rose from ${Math.round(r.first * 100)}% to 100% in ${r.n} steps (the good parts of the damaged try were kept)`);
    check(r.stored > 0 && !parts.some((u) => /smart-fill\/.*\.p00$/.test(u)), 'parts stored by the failed try were not fetched again');
    check(r.space.total === sizeOf('smart-fill') + runtimeBytes('wasm') && r.space.runtime === runtimeBytes('wasm'), `space used: ${mb(r.space.total)}, ${mb(r.space.runtime)} of it the runtime`);
    check(r.changes >= 1, 'listeners heard that the packs changed');
    check(!r.status['select-subject'].installed, 'the other pack is still not installed');
    check(r.asked >= 1, `persistent storage was asked for with the first pack (granted here: ${r.persisted}; a headless browser may refuse)`);
  }

  // ---- 4. Cancel, then carry on ----
  {
    const asked = await page.evaluate(() => window.pcxPersistAsked);
    const r = await page.evaluate(async () => {
      const { api } = window.pcx;
      const stop = new AbortController();
      let at = 0;
      const outcome = await api
        .installPack(
          'select-subject',
          (f) => {
            at = f;
            if (f > 0.3) stop.abort();
          },
          stop.signal,
        )
        .then(
          () => 'resolved',
          (e) => `${e.code}:${e.message}`,
        );
      return { outcome, at, status: (await api.packStatus())['select-subject'] };
    });
    check(r.outcome === 'cancelled:Download stopped.', `cancel at ${Math.round(r.at * 100)}% rejects with "${r.outcome}"`);
    check(!r.status.installed && r.status.bytes > 0 && r.status.bytes < sizeOf('select-subject'), `the stopped download kept ${mb(r.status.bytes)}`);
    const before = seen.length;
    const again = await page.evaluate(async () => {
      const { api } = window.pcx;
      const marks = [];
      const t0 = performance.now();
      await api.installPack('select-subject', (f) => marks.push(f));
      return { ms: performance.now() - t0, first: marks[0], status: (await api.packStatus())['select-subject'], asked: window.pcxPersistAsked };
    });
    const fetched = seen.slice(before).filter((u) => /select-subject\/.*\.p\d\d$/.test(u)).length;
    const total = pinned.packs[0].files[0].parts.length;
    check(again.asked === asked, 'and not asked for again with the second pack');
    check(again.status.installed && fetched < total && again.first > 0.1, `carried on: fetched ${fetched} of ${total} parts, starting at ${Math.round(again.first * 100)}%`);
  }

  // ---- 5. A reload keeps everything ----
  await page.reload();
  await page.close();
  page = await openHarness(context);
  {
    const r = await page.evaluate(async () => ({ status: await window.pcx.api.packStatus(), space: await window.pcx.api.spaceUsed() }));
    check(r.status['select-subject'].installed && r.status['smart-fill'].installed, 'both packs are still installed after a reload');
    check(r.space.total === sizeOf('select-subject') + sizeOf('smart-fill') + runtimeBytes('wasm'), `space used: ${mb(r.space.total)}`);
  }

  // ---- 6. Select subject on real photos ----
  console.log('\nSelect subject (WebAssembly, one thread: this page is not cross-origin isolated)');
  {
    const stopWatch = watchMemory(tag);
    const first = await subjectOn(page, 'poodle', photos.poodle);
    check(first.info.backend === 'wasm' && first.info.threads === 1, `ran on ${first.info.backend}, ${first.info.threads} thread`);
    measured(`Select subject, WebAssembly 1 thread, 1280 px photo: first result ${secs(first.ms)} (start runtime and load model ${secs(first.info.loadMs)}, model ${secs(first.info.runMs)})`);
    const facts = { poodle: first };
    const laterMs = [];
    for (const name of ['woman', 'bicycle', 'beach']) {
      facts[name] = await subjectOn(page, name, photos[name]);
      laterMs.push(facts[name].ms);
    }
    measured(`Select subject, WebAssembly 1 thread: later results ${laterMs.map(secs).join(', ')}`);
    for (const [name, r] of Object.entries(facts)) {
      const spec = PHOTOS[name];
      check(r.maskSize[0] === r.size[0] && r.maskSize[1] === r.size[1] && r.maskSize[2] === r.size[0] * r.size[1], `${name}: mask is one byte per pixel of the photo`);
      if (spec.inside)
        check(
          r.inside.every((v) => v === 255),
          `${name}: points on the subject are selected (${r.inside.join(', ')})`,
        );
      check(
        r.outside.every((v) => v === 0),
        `${name}: points on the background are not (${r.outside.join(', ')})`,
      );
      if (spec.box) check(r.inBox > 0.9, `${name}: ${Math.round(r.inBox * 100)}% of the mask lies where the subject is`);
      check(r.cover > 0.01 && r.cover < 0.6, `${name}: mask covers ${(r.cover * 100).toFixed(1)}% of the photo, ${(r.soft * 100).toFixed(2)}% soft edge`);
      check(r.progress.n > 3 && r.progress.rising && r.progress.last === 1, `${name}: progress rose to 100% in ${r.progress.n} steps`);
      if (r.builtInMs) note(`${name}: built-in Cut out with one tap took ${secs(r.builtInMs)} and covers ${(r.builtInCover * 100).toFixed(1)}%`);
      if (r.builtInError) note(`${name}: built-in Cut out failed here: ${r.builtInError}`);
    }
    const peak = stopWatch();
    measured(`Select subject: peak memory of the tab's process ${mb(peak)} (includes the page and the built-in cut-out used for comparison)`);
    const none = await page.evaluate(async () => {
      const flat = new ImageData(640, 480);
      flat.data.fill(128);
      for (let i = 3; i < flat.data.length; i += 4) flat.data[i] = 255;
      return window.pcx.api.selectSubject(flat).then(
        (r) => `resolved ${r.mask.some((v) => v > 0)}`,
        (e) => `${e.code}:${e.message}`,
      );
    });
    check(/^no-subject:/.test(none), `a flat grey picture: "${none}"`);
  }

  // ---- 7. Smart fill on real photos ----
  console.log('\nSmart fill (WebAssembly, one thread)');
  {
    const stopWatch = watchMemory(tag);
    const runs = [];
    for (const [name, hole] of [
      ['woman', 'cone'],
      ['beach', 'girl'],
      ['bicycle', 'bicycle'],
      ['woman', 'meter'],
    ]) {
      const r = await fillOn(page, name, hole, photos[name]);
      runs.push(r);
      const [rx, ry, rw, rh] = r.rect;
      const [hx, hy, hw, hh] = r.hole;
      check(rx <= hx && ry <= hy && rx + rw >= hx + hw && ry + rh >= hy + hh, `${name}/${hole}: the changed rectangle ${rw}×${rh} at ${rx},${ry} holds the marks (${hw}×${hh})`);
      check(r.holeChanged > 0.97, `${name}/${hole}: ${(r.holeChanged * 100).toFixed(1)}% of marked pixels changed`);
      check(r.farChanged === 0 && r.seam <= 16, `${name}/${hole}: nothing changed outside the rectangle, and no further than ${r.seam} px from a mark`);
      check(r.opaque && r.untouchedInput, `${name}/${hole}: result is solid, and the caller's picture was not altered`);
      check(r.progress.rising && r.progress.last === 1, `${name}/${hole}: progress rose to 100%`);
      note(`${name}/${hole}: marks are ${(r.holeShare * 100).toFixed(1)}% of the photo; Smart fill ${secs(r.ms)} (model ${secs(r.info.runMs)}), built-in Fill ${secs(r.builtInMs)}`);
    }
    measured(
      `Smart fill, WebAssembly 1 thread, 1280 px photo: first result ${secs(runs[0].ms)} (start runtime and load model ${secs(runs[0].info.loadMs)}, model ${secs(runs[0].info.runMs)}); later results ${runs
        .slice(1)
        .map((r) => secs(r.ms))
        .join(', ')}`,
    );
    measured(`Smart fill: peak memory of the tab's process ${mb(stopWatch())} (includes the built-in Fill used for comparison)`);
    const empty = await page.evaluate(async () =>
      window.pcx.api.smartFill(new ImageData(64, 64), new Uint8Array(64 * 64)).then(
        () => 'resolved',
        (e) => `${e.code}:${e.message}`,
      ),
    );
    check(/^nothing-marked:/.test(empty), `no marks: "${empty}"`);
    const two = await page.evaluate(async (b64) => {
      const image = await window.pcxLoad(b64);
      // Two small marks far apart: each is filled on its own, at the photo's own resolution.
      const marks = window.pcxHole(
        image.width,
        image.height,
        [
          [
            [100, 100],
            [140, 100],
            [140, 140],
            [100, 140],
          ],
          [
            [1100, 800],
            [1150, 800],
            [1150, 850],
            [1100, 850],
          ],
        ],
        image.width / 1280,
      );
      const t0 = performance.now();
      const res = await window.pcx.api.smartFill(image, marks);
      return { ms: performance.now() - t0, rect: [res.x, res.y, res.data.width, res.data.height], run: window.pcx.lastRun().runMs };
    }, photos.beach);
    check(two.rect[2] > 1000 && two.rect[3] > 700, `two marks far apart come back as one rectangle ${two.rect[2]}×${two.rect[3]} (${secs(two.ms)}, two model runs)`);
  }
  // ---- 7b. Expand: the hole is a frame around the whole picture ----
  console.log('\nSmart fill on a frame around the picture (Expand)');
  {
    const r = await page.evaluate(async (b64) => {
      const { api, lastRun, builtInFill } = window.pcx;
      // A real photo at 960 × 720 whose outer 80 pixels are empty and see-through, as Expand hands it over.
      const whole = await window.pcxLoad(b64, 960);
      const w = whole.width;
      const h = whole.height;
      const image = new ImageData(new Uint8ClampedArray(whole.data), w, h);
      const marks = new Uint8Array(w * h);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          if (x >= 80 && x < w - 80 && y >= 80 && y < h - 80) continue;
          marks[y * w + x] = 255;
          image.data.fill(0, (y * w + x) * 4, (y * w + x) * 4 + 4);
        }
      }
      const t0 = performance.now();
      const res = await api.smartFill(image, marks);
      const ms = performance.now() - t0;
      const after = window.pcxPaste(image, res);
      let solid = true,
        innerChanged = 0,
        frameSum = 0,
        frameCount = 0,
        innerSum = 0,
        innerCount = 0,
        dark = 0;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          if (after.data[i + 3] !== 255) solid = false;
          const lum = 0.299 * after.data[i] + 0.587 * after.data[i + 1] + 0.114 * after.data[i + 2];
          if (marks[y * w + x]) {
            frameSum += lum;
            frameCount++;
            if (lum < 40) dark++;
          } else {
            innerSum += lum;
            innerCount++;
            const deep = x >= 96 && x < w - 96 && y >= 96 && y < h - 96;
            if (deep && (after.data[i] !== whole.data[i] || after.data[i + 1] !== whole.data[i + 1] || after.data[i + 2] !== whole.data[i + 2])) innerChanged++;
          }
        }
      }
      const t1 = performance.now();
      const old = window.pcxPaste(image, builtInFill(image, marks));
      const builtInMs = performance.now() - t1;
      const sheet = await window.pcxSheet(
        [
          { label: 'The real photo', image: whole },
          { label: 'Handed over: frame empty', image },
          { label: 'Built-in Fill', image: old },
          { label: 'Smart fill', image: after },
        ],
        420,
      );
      return {
        ms,
        builtInMs,
        info: lastRun(),
        size: [w, h],
        rect: [res.x, res.y, res.data.width, res.data.height],
        solid,
        innerChanged,
        frame: frameSum / frameCount,
        inner: innerSum / innerCount,
        dark: dark / frameCount,
        sheet,
      };
    }, photos.beach);
    save('fill-beach-expand.jpg', r.sheet);
    check(
      r.size[0] === 960 && r.size[1] === 720 && r.rect.join() === '0,0,960,720',
      `a ${r.size.join('×')} picture with an 80 px empty frame comes back whole (${r.rect[2]}×${r.rect[3]} at ${r.rect[0]},${r.rect[1]})`,
    );
    check(r.solid && r.innerChanged === 0, 'the frame is solid right to the corners, and the middle is the photo, untouched');
    check(Math.abs(r.frame - r.inner) < 30 && r.dark < 0.02, `the frame is as bright as the middle (${r.frame.toFixed(0)} against ${r.inner.toFixed(0)}), not the black it was handed`);
    note(`Expand by 80 px on 960×720: Smart fill ${secs(r.ms)} (one model run), built-in Fill ${secs(r.builtInMs)}`);
  }
  await page.close();

  // ---- 8. The same on a 2560 px photo, alone, for time and memory at the editor's working size ----
  if (!skip.has('large')) {
    console.log('\nA 2560 px photo');
    const large = await photoFile('poodle-large', PHOTOS.poodle.large, 'poodle-large.jpg');
    page = await openHarness(context);
    let stopWatch = watchMemory(tag);
    const r = await subjectOn(page, 'poodle-large', large, { compare: false, maxSide: 2560 });
    check(r.size[0] === 2560 && r.inside.every((v) => v === 255) && r.outside.every((v) => v === 0), `Select subject on ${r.size[0]}×${r.size[1]}: subject in, background out`);
    measured(`Select subject, WebAssembly 1 thread, 2560 px photo, fresh page: ${secs(r.ms)} (model ${secs(r.info.runMs)}); peak memory of the tab's process ${mb(stopWatch())}`);
    await page.close();
    page = await openHarness(context);
    stopWatch = watchMemory(tag);
    const f = await page.evaluate(async (b64) => {
      const image = await window.pcxLoad(b64, 2560);
      const marks = window.pcxHole(
        image.width,
        image.height,
        [
          [
            [120, 180],
            [318, 180],
            [318, 380],
            [120, 380],
          ],
        ],
        image.width / 1280,
      );
      const t0 = performance.now();
      const res = await window.pcx.api.smartFill(image, marks);
      const after = window.pcxPaste(image, res);
      const sheet = await window.pcxSheet(
        [
          { label: 'Photo (2560 px), close up', image: window.pcxCrop(image, 100, 180, 800, 800) },
          { label: 'Smart fill (tail removed)', image: window.pcxCrop(after, 100, 180, 800, 800) },
        ],
        640,
      );
      return { ms: performance.now() - t0, info: window.pcx.lastRun(), rect: [res.x, res.y, res.data.width, res.data.height], sheet };
    }, large);
    save('fill-poodle-large-tail-detail.jpg', f.sheet);
    measured(
      `Smart fill, WebAssembly 1 thread, 2560 px photo, fresh page: ${secs(f.ms)} (load ${secs(f.info.loadMs)}, model ${secs(f.info.runMs)}); peak memory of the tab's process ${mb(stopWatch())}`,
    );
    await page.close();
  }

  // ---- 9. With cross-origin isolation the same tools use threads ----
  if (!skip.has('threads')) {
    console.log('\nWith cross-origin isolation (WebAssembly threads)');
    page = await openHarness(context, { isolated: true });
    const iso = await page.evaluate(() => self.crossOriginIsolated);
    check(iso, 'the page is cross-origin isolated when its host sends the two headers');
    const a = await subjectOn(page, 'poodle', photos.poodle, { sheet: false });
    const b = await subjectOn(page, 'woman', photos.woman, { sheet: false });
    check(a.info.threads > 1 && a.inside.every((v) => v === 255), `Select subject ran on ${a.info.threads} threads`);
    measured(`Select subject, WebAssembly ${a.info.threads} threads: first result ${secs(a.ms)}, later ${secs(b.ms)} (model ${secs(b.info.runMs)})`);
    const f1 = await fillOn(page, 'woman', 'cone', photos.woman, { compare: false });
    const f2 = await fillOn(page, 'beach', 'girl', photos.beach, { compare: false });
    check(f1.info.threads > 1 && f1.holeChanged > 0.97, `Smart fill ran on ${f1.info.threads} threads`);
    measured(`Smart fill, WebAssembly ${f1.info.threads} threads: first result ${secs(f1.ms)} (load ${secs(f1.info.loadMs)}), later ${secs(f2.ms)} (model ${secs(f2.info.runMs)})`);
    await page.close();
  }

  // ---- 10. The list, as a Settings sheet would show it ----
  console.log('\nThe list');
  page = await openHarness(context);
  {
    await page.evaluate(() => window.pcx.mount());
    const row = (id) => page.locator(`[data-testid="extra-${id}"]`);
    await row('select-subject').locator('.pcx-tag').waitFor();
    check((await row('select-subject').getAttribute('data-installed')) === 'true' && (await row('smart-fill').getAttribute('data-installed')) === 'true', 'both rows say Installed');
    check((await row('smart-fill').getByRole('button', { name: 'Remove Smart fill' }).count()) === 1, 'an installed row offers Remove');
    const spaceLine = () => page.locator('[data-testid="extras-space"]').innerText();
    note(`"${await spaceLine()}"`);
    await page.screenshot({ path: join(shots, 'list-installed.png') });
    await row('smart-fill').getByRole('button', { name: 'Remove Smart fill' }).click();
    await row('smart-fill').getByRole('button', { name: 'Download Smart fill' }).waitFor();
    check((await row('smart-fill').getAttribute('data-installed')) === 'false', 'Remove makes the row offer Download again');
    check(/Space used: 19\d MB/.test(await spaceLine()), `after Remove: "${await spaceLine()}"`);
    const text = await row('smart-fill').innerText();
    check(/Smart fill/.test(text) && /37 MB/.test(text) && /Apache-2\.0/.test(text) && !/runtime, once/.test(text), `the row reads: ${JSON.stringify(text.replace(/\n+/g, ' | '))}`);
    // Slow the download down so its progress and Cancel can be seen.
    // Hold the later parts back, so the download can be seen under way and stopped part-way.
    await page.route(/\/photomix\/extras\/smart-fill\/.*\.p0[2-4]$/, async (route) => {
      await new Promise((r) => setTimeout(r, 2500));
      await route.continue().catch(() => undefined);
    });
    await row('smart-fill').getByRole('button', { name: 'Download Smart fill' }).click();
    const bar = row('smart-fill').getByRole('progressbar');
    await bar.waitFor();
    await page.waitForFunction(() => Number(document.querySelector('[data-testid="extra-smart-fill"] [role="progressbar"]')?.getAttribute('aria-valuenow')) >= 45);
    await page.screenshot({ path: join(shots, 'list-downloading.png') });
    check((await row('smart-fill').getByRole('button', { name: 'Cancel' }).count()) === 1, `a download shows a progress bar (${await bar.getAttribute('aria-valuenow')}%) and Cancel`);
    await row('smart-fill').getByRole('button', { name: 'Cancel' }).click();
    await row('smart-fill').getByRole('button', { name: 'Download Smart fill' }).waitFor();
    await row('smart-fill')
      .getByText(/Stopped at/)
      .waitFor({ timeout: 5000 })
      .catch(() => undefined);
    const stopped = await row('smart-fill').innerText();
    check(/Stopped at \d+ MB/.test(stopped) && (await row('smart-fill').locator('[role="alert"]').count()) === 0, `Cancel leaves: ${JSON.stringify(stopped.replace(/\n+/g, ' | '))}`);
    await page.screenshot({ path: join(shots, 'list-stopped.png') });
    await page.unroute(/\/photomix\/extras\/smart-fill\/.*\.p0[2-4]$/);
    await row('smart-fill').getByRole('button', { name: 'Download Smart fill' }).click();
    await row('smart-fill').locator('.pcx-tag').waitFor({ timeout: 60000 });
    check(true, 'Download carries on and ends at Installed');
    // A phone-sized, dark view.
    await page.setViewportSize({ width: 390, height: 780 });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.screenshot({ path: join(shots, 'list-phone-dark.png') });
    const fits = await page.evaluate(() => [...document.querySelectorAll('.pcx-row')].every((r) => r.scrollWidth <= r.clientWidth + 1));
    check(fits, 'rows fit a 390 px wide screen');
    await page.emulateMedia({ colorScheme: 'light' });
    await page.setViewportSize({ width: 1280, height: 900 });
  }

  // ---- 11. Remove everything ----
  {
    const r = await page.evaluate(async () => {
      const { api } = window.pcx;
      await api.removePack('smart-fill');
      const mid = await api.spaceUsed();
      await api.removePack('select-subject');
      return {
        mid,
        status: await api.packStatus(),
        space: await api.spaceUsed(),
        caches: await caches.keys(),
        subject: await api.selectSubject(new ImageData(8, 8)).then(
          () => 'resolved',
          (e) => e.code,
        ),
      };
    });
    check(r.mid.runtime > 0 && r.space.total === 0 && Object.values(r.status).every((s) => !s.installed && s.bytes === 0), 'removing the last pack removes the runtime too: no space used');
    check(!r.caches.some((n) => n.startsWith('photomix-extras')) && r.subject === 'not-installed', 'the storage is gone, and the tool refuses again');
    await page.locator('[data-testid="extra-select-subject"]').getByRole('button', { name: 'Download Select subject' }).waitFor();
    const text = await page.locator('[data-testid="extra-select-subject"]').innerText();
    check(/179 MB \+ 15 MB runtime, once/.test(text), `with nothing installed the row names the runtime: ${JSON.stringify(text.replace(/\n+/g, ' | '))}`);
    await page.screenshot({ path: join(shots, 'list-empty.png') });
  }
  await page.close();
  await context.close();

  // ---- 12. When the build could not fetch a pack, it comes from its pinned source ----
  if (!skip.has('outside')) {
    console.log('\nA pack this site does not carry (downloads from the pinned source)');
    context = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
    const lama = pinned.packs.find((p) => p.id === 'smart-fill').files[0];
    page = await openHarness(context);
    // The site's list of files, as if the build had not been able to fetch this pack.
    await page.route('**/photomix/extras/manifest.json', async (route) => {
      const res = await route.fetch();
      const m = await res.json();
      delete m.files[lama.sha256];
      await route.fulfill({ response: res, json: m });
    });
    const outside = [];
    page.on('request', (r) => {
      if (!r.url().startsWith(BASE) && /^https?:/.test(r.url())) outside.push({ host: new URL(r.url()).host, range: r.headers().range });
    });
    const plan = await page.evaluate(() => window.pcx.api.downloadPlan('smart-fill'));
    check(plan.outside === 'huggingface.co' && plan.available, `the plan names the outside host: ${plan.outside}`);
    await page.evaluate(() => window.pcx.mount());
    await page
      .locator('[data-testid="extra-smart-fill"]')
      .getByText(/Downloads from/)
      .waitFor({ timeout: 5000 })
      .catch(() => undefined);
    const text = await page.locator('[data-testid="extra-smart-fill"]').innerText();
    check(/Downloads from huggingface\.co, not from this site\./.test(text), `the list says where the download comes from: ${JSON.stringify(text.replace(/\n+/g, ' | '))}`);
    await page.evaluate(() => window.pcx.unmount());
    await page.screenshot({ path: join(shots, 'list-outside.png') });
    const r = await page.evaluate(async () => {
      const { api } = window.pcx;
      const t0 = performance.now();
      const outcome = await api.installPack('smart-fill').then(
        () => 'installed',
        (e) => `${e.code}:${e.message}`,
      );
      return { outcome, ms: performance.now() - t0, status: (await api.packStatus())['smart-fill'] };
    });
    if (r.outcome !== 'installed' && /download-failed/.test(r.outcome)) {
      note(`SKIPPED: the pinned source could not be reached from here (${r.outcome})`);
    } else {
      check(r.outcome === 'installed' && r.status.installed, `installed from the pinned source in ${secs(r.ms)}`);
      const ranged = outside.filter((o) => o.host === 'huggingface.co' && /^bytes=\d+-\d+$/.test(o.range || ''));
      check(ranged.length === lama.parts.length, `${ranged.length} parts were asked for by byte range, each checked against its pinned SHA-256`);
      const f = await fillOn(page, 'woman', 'cone', photos.woman, { compare: false });
      check(f.holeChanged > 0.97, 'Smart fill works from the files of the pinned source');
    }
    await page.close();
    await context.close();
  }

  // ---- 13. WebGPU, on a software adapter: does the WebGPU build start and answer correctly? ----
  if (!skip.has('webgpu')) {
    console.log('\nWebGPU build of the runtime (software adapter: correctness only, not speed)');
    const gpuBrowser = await chromium.launch({ args: ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader', '--enable-unsafe-swiftshader'] });
    try {
      context = await gpuBrowser.newContext({ serviceWorkers: 'block' });
      page = await openHarness(context);
      const r = await page.evaluate(async () => {
        const { api } = window.pcx;
        const gpu = !!(navigator.gpu && (await navigator.gpu.requestAdapter()));
        const plan = await api.downloadPlan('select-subject');
        await api.installPack('select-subject');
        return { gpu, plan, space: await api.spaceUsed() };
      });
      if (!r.gpu) note('SKIPPED: no WebGPU adapter here, not even a software one');
      else {
        check(
          r.plan.webgpu && r.plan.runtime === runtimeBytes('webgpu') && r.space.runtime === runtimeBytes('webgpu'),
          `with WebGPU the WebGPU build of the runtime is downloaded (${mb(r.space.runtime)})`,
        );
        // On WebAssembly inside the WebGPU build (as when WebGPU is turned off): fast enough to check here.
        const forced = await page.evaluate(async (b64) => {
          const { api, lastRun } = window.pcx;
          api.setBackend('wasm');
          const image = await window.pcxLoad(b64);
          const t0 = performance.now();
          const res = await api.selectSubject(image);
          let on = 0;
          for (let i = 0; i < res.mask.length; i++) if (res.mask[i] > 127) on++;
          api.setBackend('auto');
          return { ms: performance.now() - t0, info: lastRun(), cover: on / res.mask.length };
        }, photos.poodle);
        check(
          forced.info.backend === 'wasm' && forced.cover > 0.1 && forced.cover < 0.5,
          `the WebGPU build also runs on WebAssembly when asked to (${secs(forced.ms)}, mask ${(forced.cover * 100).toFixed(1)}%)`,
        );
        if (process.env.EXTRAS_GPU_RUN) {
          // Very slow on a software adapter (minutes): only on request.
          const real = await subjectOn(page, 'poodle-webgpu', photos.poodle, { compare: false });
          check(
            real.info.backend === 'webgpu' && real.inside.every((v) => v === 255) && real.outside.every((v) => v === 0),
            `Select subject on WebGPU (software): ${secs(real.ms)}, mask ${(real.cover * 100).toFixed(1)}%`,
          );
          measured(`Select subject on a software WebGPU adapter: ${secs(real.ms)} (correctness only)`);
          await page.evaluate(() => window.pcx.api.installPack('smart-fill'));
          const filled = await fillOn(page, 'woman', 'cone', photos.woman, { compare: false });
          save('fill-woman-cone-webgpu-detail.jpg', filled.detail);
          check(filled.info.backend === 'webgpu' && filled.holeChanged > 0.97 && filled.farChanged === 0, `Smart fill on WebGPU (software): ${secs(filled.ms)}`);
          measured(`Smart fill on a software WebGPU adapter: ${secs(filled.ms)} (correctness only)`);
        }
      }
      await context.close();
    } finally {
      await gpuBrowser.close();
    }
  }

  console.log('\nMeasured');
  for (const line of report) console.log(`  ${line}`);
  writeFileSync(join(shots, 'measured.txt'), report.join('\n') + '\n');
} catch (e) {
  failures++;
  console.error('  FAIL (stopped):', e);
} finally {
  await browser?.close();
  preview?.kill();
}

console.log(`\n${checks - failures} of ${checks} checks passed.`);
process.exit(failures ? 1 : 0);
