// Run after a build: everything LogoCircle's page loads to start must be in the copy its offline
// worker keeps (the list in dist/sw.js). If one file is not, the page still works while that file
// can be fetched, and then shows nothing at all once a later release has taken the file away.
//
//   node scripts/check-offline.mjs
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const read = (file) => readFileSync(join(dist, file), 'utf8');

/** What the offline worker keeps. */
const kept = new Set([...read('sw.js').matchAll(/\{url:"([^"]+)"/g)].map((m) => m[1]));

/** The scripts and stylesheets the page names, then every script those import to start (not the ones fetched later, on use). */
const html = read('index.html');
const needed = new Set([...html.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)="\/(assets\/[^"]+\.(?:js|css))"/g)].map((m) => m[1]));
for (const file of needed) {
  if (!file.endsWith('.js') || !existsSync(join(dist, file))) continue;
  for (const m of read(file).matchAll(/(?:\bfrom|\bimport)\s*["'](\.\.?\/[^"']+\.js)["']/g)) needed.add(posix.join(posix.dirname(file), m[1]));
}

const missing = [...needed].filter((f) => !kept.has(f));
const gone = [...needed].filter((f) => !existsSync(join(dist, f)));
if (!kept.has('index.html')) missing.push('index.html');
if (missing.length || gone.length) {
  if (missing.length) console.error(`LogoCircle's page needs files its offline copy leaves out:\n  ${missing.join('\n  ')}\nSee workbox.globIgnores and codeSplitting in vite.config.ts.`);
  if (gone.length) console.error(`LogoCircle's page names files that are not in the build:\n  ${gone.join('\n  ')}`);
  process.exit(1);
}
console.log(`Offline copy: all ${needed.size} files LogoCircle's page starts with are kept.`);
