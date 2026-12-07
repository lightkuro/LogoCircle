// Puts the built website where the desktop app serves it from.
//
//   node scripts/prepare.mjs
//
// Copies ../dist (run `npm run build` in the repository's root first) to ./web, without the
// parts the app does not use: the downloadable tools' files (the app fetches models from their
// pinned source and has its own runtime) and the service worker (the app is always offline-ready).
// Also copies the pins of the downloadable tools to ./packs.json for the app's own use.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(here, '..', 'dist');
const web = join(here, 'web');

if (!existsSync(join(dist, 'photo.html'))) {
  console.error('No build in ../dist. Run `npm run build` in the repository root first.');
  process.exit(1);
}

rmSync(web, { recursive: true, force: true });
cpSync(dist, web, {
  recursive: true,
  // The models for browsers (about 250 MB) and the test harness stay out.
  filter: (from) => !from.startsWith(join(dist, 'photomix', 'extras')) && !from.startsWith(join(dist, 'extras-harness')),
});

// No service worker: nothing to cache when every file is already on the disk.
for (const name of readdirSync(web)) {
  if (/^(sw\.js|sw-takeover\.js|registerSW\.js|workbox-.*\.js)(\.map)?$/.test(name)) rmSync(join(web, name));
  if (name.endsWith('.html')) {
    const file = join(web, name);
    writeFileSync(file, readFileSync(file, 'utf8').replace(/<script[^>]*registerSW\.js[^>]*><\/script>/g, ''));
  }
}

cpSync(join(here, '..', 'src', 'photomix', 'main', 'extras', 'packs.json'), join(here, 'packs.json'));
// The generative runner is built separately (see .github/workflows/desktop.yml); the folder must exist either way.
mkdirSync(join(here, 'runner'), { recursive: true });

let bytes = 0;
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const s = statSync(p);
    if (s.isDirectory()) walk(p);
    else bytes += s.size;
  }
};
walk(web);
console.log(`desktop/web ready: ${(bytes / 1e6).toFixed(1)} MB`);
