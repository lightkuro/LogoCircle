// PhotoCircle Mix, desktop app: the main process.
//
// The app is the website's own build (see scripts/prepare.mjs), served from the disk under
// app://mix/. On top of that it answers requests under app://mix/_native/, which the editor
// uses in place of the browser's storage and runtime for its downloadable tools: the app keeps
// their model files in a folder (models.js) and runs them with the native ONNX Runtime in a
// separate process (engine-host.js, engine.js), on every processor core and without a
// browser's memory limit. Photos never leave the computer; the only thing the app fetches from
// the internet is a model file, when Download is clicked in Settings, and (updates.js) the list
// of releases and a new installer, when Check for updates is clicked there.
import { app, BrowserWindow, Menu, net, protocol, session, shell } from 'electron';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEngine } from './engine-host.js';
import { createGenerative } from './generative.js';
import { createModels, ModelError } from './models.js';
import { createUpdates } from './updates.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const WEB = path.join(root, 'web');
const ORIGIN = 'app://mix';

// Tests keep their data apart from a real installation.
if (process.env.PCM_USER_DATA) app.setPath('userData', process.env.PCM_USER_DATA);

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, codeCache: true } }]);

const pins = JSON.parse(readFileSync(path.join(root, 'packs.json'), 'utf8'));
/**
 * Every tool the app can run. A desktop pack with a browser pack's id takes its place (a larger,
 * better file of the same model); the others are tools only the app has. Keep in step with
 * src/photomix/main/extras/packs.ts.
 */
const PACKS = [...pins.packs.map((p) => pins.desktop.find((d) => d.id === p.id) ?? p), ...pins.desktop.filter((d) => !pins.packs.some((p) => p.id === d.id))];

const logical = os.availableParallelism();
/** Threads for a model: every core, counting a core with two threads once. */
const THREADS = Math.max(1, Math.min(16, logical <= 4 ? logical : Math.ceil(logical / 2)));

let models;
let engine;
let updates;
let generative;
let win = null;
/** What ran the last tool, for Settings and for tests. */
let lastRun = null;

// --- The site, from the disk -------------------------------------------------------------------

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
};

async function page(pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel.endsWith('/')) rel += 'index.html';
  const tries = path.extname(rel) ? [rel] : [`${rel}.html`, '/index.html'];
  for (const name of tries) {
    const file = path.join(WEB, path.normalize(name));
    // Nothing outside the site's folder is ever served.
    if (!file.startsWith(WEB + path.sep)) break;
    try {
      const body = await readFile(file);
      return new Response(body, { headers: { 'content-type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream', 'cache-control': 'no-cache' } });
    } catch {
      /* try the next name */
    }
  }
  return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain' } });
}

// --- The tools' side door ----------------------------------------------------------------------

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

/** The inputs of a model, from a request body: a JSON header (its length first, four bytes) and then the numbers. */
function readFeeds(body) {
  const view = new DataView(body);
  const headBytes = view.getUint32(0, true);
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(body, 4, headBytes)));
  let at = 4 + headBytes;
  return head.feeds.map((f) => {
    const length = Number(f.length);
    if (!Number.isInteger(length) || length < 0 || at + length * 4 > body.byteLength) throw new ModelError('failed', 'The request does not add up.');
    const data = new Float32Array(body, at, length);
    at += length * 4;
    return { name: String(f.name ?? ''), dims: f.dims.map(Number), data };
  });
}

/** A generative job from a request body: a JSON header (its length first, four bytes), then each picture's PNG bytes. */
function readJob(body) {
  const headBytes = new DataView(body).getUint32(0, true);
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(body, 4, headBytes)));
  let at = 4 + headBytes;
  const refs = (head.refs ?? []).map((length) => {
    const n = Number(length);
    if (!Number.isInteger(n) || n <= 0 || at + n > body.byteLength) throw new ModelError('failed', 'The request does not add up.');
    const bytes = Buffer.from(body, at, n);
    at += n;
    return bytes;
  });
  const kind = head.kind === 'edit' ? 'edit' : 'generate';
  return { request: { kind, prompt: String(head.prompt ?? ''), width: Number(head.width) || 1024, height: Number(head.height) || 1024, seed: Number.isInteger(head.seed) ? head.seed : -1 }, refs };
}

/** The generative tools: `gen` and everything under `gen/`. */
async function gen(request, name, id, ticket) {
  const posted = request.method === 'POST';
  if (name === 'gen' && !posted) return json(await generative.status());
  if (name === 'gen/progress' && !posted) return json(generative.progress());
  if (!posted) return json({ code: 'failed', error: 'Not found.' }, 404);
  if (name === 'gen/settings') return (await generative.setSettings(await request.json()), json(await generative.status()));
  if (name === 'gen/install') return (generative.install(id), json({}));
  if (name === 'gen/cancel') return (generative.cancel(id), json({}));
  if (name === 'gen/remove') return (await generative.remove(id), json({}));
  if (name === 'gen/tidy') return (await generative.tidy(), json({}));
  if (name === 'gen/stop') return (generative.stop(ticket), json({}));
  if (name === 'gen/log') {
    if (!process.env.PCM_NO_EXTERNAL) void shell.openPath(generative.logFile);
    return json({ file: generative.logFile });
  }
  if (name === 'gen/run') {
    const { request: job, refs } = readJob(await request.arrayBuffer());
    const out = await generative.run(id, job, refs, ticket);
    return new Response(out.png, { headers: { 'content-type': 'image/png', 'cache-control': 'no-store', 'x-gen-info': JSON.stringify({ seconds: out.seconds }) } });
  }
  return json({ code: 'failed', error: 'Not found.' }, 404);
}

async function native(request, url) {
  const name = url.pathname.slice('/_native/'.length);
  const id = url.searchParams.get('id') ?? '';
  const posted = request.method === 'POST';
  if (name === 'gen' || name.startsWith('gen/')) return gen(request, name, id, url.searchParams.get('job') ?? '');
  if (name === 'info' && !posted)
    return json({ version: app.getVersion(), platform: process.platform, threads: THREADS, memoryGb: Math.round(os.totalmem() / 2 ** 30), folder: models.folder, lastRun });
  if (name === 'packs' && !posted) return json(await models.status());
  if (name === 'check' && !posted) return json(await engine.check());
  if (name === 'update' && !posted) return json(await updates.check());
  if (name === 'update/status' && !posted) return json(updates.status());
  if (name === 'update/start' && posted) return (updates.start(), json({}));
  if (name === 'update/cancel' && posted) return (updates.cancel(), json({}));
  if (name === 'update/apply' && posted) return json(await updates.apply());
  if (!posted) return json({ code: 'failed', error: 'Not found.' }, 404);
  if (name === 'install') return (models.install(id), json({}));
  if (name === 'cancel') return (models.cancel(id), json({}));
  if (name === 'remove') {
    // The model may be in use: let go of it before its file is deleted.
    await engine.stop();
    await models.remove(id);
    return json({});
  }
  if (name === 'release') return (await engine.stop(), json({}));
  if (name === 'run') {
    const pack = url.searchParams.get('pack') ?? '';
    const file = await models.fileOf(pack);
    const feeds = readFeeds(await request.arrayBuffer());
    const out = await engine.run({ file, gpu: url.searchParams.get('gpu') === '1', threads: THREADS, feeds });
    const info = { provider: out.provider, threads: out.provider === 'cpu' ? THREADS : 1, loadMs: out.loadMs, runMs: out.runMs, dims: out.dims };
    lastRun = { pack, provider: info.provider, loadMs: info.loadMs, runMs: info.runMs };
    return new Response(Buffer.from(out.data.buffer, out.data.byteOffset, out.data.byteLength), {
      headers: { 'content-type': 'application/octet-stream', 'cache-control': 'no-store', 'x-run-info': JSON.stringify(info) },
    });
  }
  return json({ code: 'failed', error: 'Not found.' }, 404);
}

async function handle(request) {
  const url = new URL(request.url);
  if (url.host !== 'mix') return new Response('Not found', { status: 404 });
  if (!url.pathname.startsWith('/_native/')) return page(url.pathname);
  // Only the app's own pages may use the side door.
  const origin = request.headers.get('origin');
  if (origin && origin !== ORIGIN) return json({ code: 'failed', error: 'Not allowed.' }, 403);
  try {
    return await native(request, url);
  } catch (e) {
    return json({ code: e instanceof ModelError ? e.code : 'failed', error: e instanceof Error ? e.message : String(e) }, 500);
  }
}

// --- The window ----------------------------------------------------------------------------------

const boundsFile = () => path.join(app.getPath('userData'), 'window.json');

function savedBounds() {
  try {
    const b = JSON.parse(readFileSync(boundsFile(), 'utf8'));
    if (Number.isFinite(b.width) && Number.isFinite(b.height)) return b;
  } catch {
    /* first start */
  }
  return { width: 1360, height: 900 };
}

function createWindow() {
  const bounds = savedBounds();
  win = new BrowserWindow({
    ...bounds,
    minWidth: 380,
    minHeight: 520,
    show: false,
    title: 'PhotoCircle Mix',
    backgroundColor: '#f3f3f1',
    autoHideMenuBar: true,
    icon: process.platform === 'linux' ? path.join(WEB, 'icons', 'icon-512.png') : undefined,
    webPreferences: PAGE,
  });
  if (bounds.maximized) win.maximize();
  win.once('ready-to-show', () => win.show());
  win.on('close', () => {
    try {
      mkdirSync(app.getPath('userData'), { recursive: true });
      writeFileSync(boundsFile(), JSON.stringify({ ...win.getNormalBounds(), maximized: win.isMaximized() }));
    } catch {
      /* the size is only a convenience */
    }
  });
  win.on('closed', () => (win = null));
  void win.loadURL(`${ORIGIN}/photo`);
}

const PAGE = { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false };

// Every window only ever shows the app. Links to the web open in the browser; a link to one of
// the app's own pages that asks for a new tab (the privacy page) gets a small window.
app.on('web-contents-created', (_event, contents) => {
  const outside = (url) => {
    // (Tests must not start a browser.)
    if (/^https?:\/\//.test(url) && !process.env.PCM_NO_EXTERNAL) void shell.openExternal(url);
  };
  contents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(`${ORIGIN}/`)) return { action: 'allow', overrideBrowserWindowOptions: { width: 760, height: 820, autoHideMenuBar: true, backgroundColor: '#f3f3f1', webPreferences: PAGE } };
    outside(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event, url) => {
    if (url.startsWith(`${ORIGIN}/`)) return;
    event.preventDefault();
    outside(url);
  });
});

function buildMenu() {
  const mac = process.platform === 'darwin';
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(mac ? [{ role: 'appMenu' }] : []),
      { label: 'File', submenu: [mac ? { role: 'close' } : { role: 'quit' }] },
      // macOS needs an Edit menu for copy and paste to work in text boxes at all; elsewhere the window
      // handles those keys itself, as a browser does. Undo and redo are the editor's own.
      ...(mac ? [{ label: 'Edit', submenu: [{ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] }] : []),
      {
        label: 'View',
        submenu: [
          { role: 'reload' },
          { role: 'togglefullscreen' },
          { type: 'separator' },
          { role: 'resetZoom' },
          { role: 'zoomIn' },
          { role: 'zoomOut' },
          { type: 'separator' },
          { role: 'toggleDevTools' },
        ],
      },
      { role: 'windowMenu' },
      {
        role: 'help',
        submenu: [
          { label: 'PhotoCircle Mix on the web', click: () => void shell.openExternal('https://logo.kurolight.dev/photo') },
          { label: 'Open the downloads folder', click: () => (mkdirSync(models.folder, { recursive: true }), void shell.openPath(models.folder)) },
        ],
      },
    ]),
  );
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });

  void app.whenReady().then(() => {
    models = createModels({
      folder: process.env.PCM_MODELS_DIR || path.join(app.getPath('userData'), 'models'),
      packs: PACKS,
      fetch: (url, init) => net.fetch(url, init),
      // Tests download from a local server instead of the pinned source.
      source: process.env.PCM_MODEL_SOURCE || null,
    });
    engine = createEngine({ entry: path.join(here, 'engine.js') });
    const exe = process.platform === 'win32' ? 'sd-cli.exe' : 'sd-cli';
    generative = createGenerative({
      // (Tests bring a list of small stand-in files.)
      doc: JSON.parse(readFileSync(process.env.PCM_GENERATIVE_DOC || path.join(root, 'generative.json'), 'utf8')),
      folder: path.join(process.env.PCM_MODELS_DIR || path.join(app.getPath('userData'), 'models'), 'generative'),
      stateFile: path.join(app.getPath('userData'), 'generative.json'),
      // The runner ships beside the app; tests and people trying their own build can point elsewhere.
      // (The build makes it for Apple silicon only, so an Intel Mac counts as having none.)
      runner: process.env.PCM_SD_BIN || path.join(app.isPackaged ? process.resourcesPath : root, process.platform === 'darwin' && process.arch !== 'arm64' ? 'no-runner' : 'runner', exe),
      work: path.join(app.getPath('userData'), 'generative-work'),
      fetch: (url, init) => net.fetch(url, init),
      source: process.env.PCM_MODEL_SOURCE || null,
    });
    updates = createUpdates({
      current: app.getVersion(),
      folder: process.env.PCM_DOWNLOADS || app.getPath('downloads'),
      fetch: (url, init) => net.fetch(url, init),
      open: (file) => shell.openPath(file),
      reveal: (file) => shell.showItemInFolder(file),
      quit: () => app.quit(),
      // Tests read a local list of releases, and start nothing.
      source: process.env.PCM_UPDATE_SOURCE || null,
      dry: !!process.env.PCM_NO_EXTERNAL,
    });
    protocol.handle('app', handle);
    // The editor needs the clipboard (Paste); nothing else is granted.
    session.defaultSession.setPermissionRequestHandler((_wc, permission, done) => done(permission === 'clipboard-read' || permission === 'clipboard-sanitized-write'));
    // Tests save pictures to a folder instead of answering a dialog.
    if (process.env.PCM_DOWNLOADS) {
      session.defaultSession.on('will-download', (_e, item) => item.setSavePath(path.join(process.env.PCM_DOWNLOADS, item.getFilename())));
    }
    buildMenu();
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
  app.on('before-quit', () => {
    void engine?.stop();
    generative?.stop();
  });
}

// A packaged app without its site cannot do anything useful: say so rather than show a blank window.
if (!existsSync(path.join(WEB, 'photo.html'))) {
  console.error('The site is missing from the app (desktop/web). Run `npm run build` in the repository root, then `npm run prepare-web` in desktop/.');
}
