// Puts the optional PhotoCircle Mix tools ("extras") on this site, before `dev` and `build`.
//
//   node scripts/fetch-extras.mjs          fetch what is missing, write the manifest
//   node scripts/fetch-extras.mjs --pin    also rewrite the part hashes in packs.json (after changing a pin)
//   EXTRAS_FETCH=0 ...                     no network: only list what is already here
//
// The pins (exact URLs, sizes, SHA-256) live in src/photomix/main/extras/packs.json. For every
// pinned file this checks the copy under public/photomix/extras/ (git-ignored), downloads and
// verifies it when it is missing or wrong, cuts anything over 24 MiB into 8 MiB parts (the host
// takes no file over 25 MiB), and writes manifest.json listing what this site now holds. The
// runtime's own files are copied from node_modules the same way.
//
// It never fails the build. A source that cannot be reached leaves that file out of the
// manifest, and the editor then downloads it from the pinned source instead.
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const PINS = join(root, 'src/photomix/main/extras/packs.json');
const OUT = join(root, 'public/photomix/extras');
const TMP = join(root, 'node_modules/.cache/photomix-extras');

// Keep in step with src/photomix/main/extras/parts.ts (a test compares the two).
const SPLIT_OVER = 24 * 1024 * 1024;
const PART_BYTES = 8 * 1024 * 1024;
/** Give up on a download that sends nothing for this long. */
const STALL_MS = 30_000;

const pinning = process.argv.includes('--pin');
const offline = process.env.EXTRAS_FETCH === '0';
const mb = (n) => `${(n / 1e6).toFixed(1)} MB`;
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

function partSizes(bytes) {
  if (bytes <= SPLIT_OVER) return [bytes];
  const sizes = [];
  for (let at = 0; at < bytes; at += PART_BYTES) sizes.push(Math.min(PART_BYTES, bytes - at));
  return sizes;
}

const partPath = (folder, file, i) => `${folder}/${file.name}.${file.sha256.slice(0, 12)}.p${String(i).padStart(2, '0')}`;

/** True when every part of this file is already here and hashes to its pin. */
function present(folder, file) {
  const sizes = partSizes(file.bytes);
  if (!Array.isArray(file.parts) || file.parts.length !== sizes.length) return false;
  return sizes.every((size, i) => {
    const p = join(OUT, partPath(folder, file, i));
    return existsSync(p) && statSync(p).size === size && sha256(readFileSync(p)) === file.parts[i];
  });
}

/** Download to a file, resuming a part-finished one. Rejects on a bad status or a stall. */
async function download(url, to) {
  mkdirSync(dirname(to), { recursive: true });
  const part = `${to}.part`;
  let have = existsSync(part) ? statSync(part).size : 0;
  const ctl = new AbortController();
  let stall = setTimeout(() => ctl.abort(), STALL_MS);
  try {
    let res = await fetch(url, { signal: ctl.signal, redirect: 'follow', headers: have ? { Range: `bytes=${have}-` } : {} });
    if (have && res.status !== 206) {
      // The source would not resume: start over.
      have = 0;
      if (res.status !== 200) res = await fetch(url, { signal: ctl.signal, redirect: 'follow' });
    }
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    const out = createWriteStream(part, { flags: have ? 'a' : 'w' });
    for await (const chunk of res.body) {
      clearTimeout(stall);
      stall = setTimeout(() => ctl.abort(), STALL_MS);
      if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
    }
    await new Promise((resolve, reject) => out.end((e) => (e ? reject(e) : resolve())));
    renameSync(part, to);
  } finally {
    clearTimeout(stall);
  }
}

/** The whole file's bytes, verified against its pin. From node_modules for the runtime, else from the pinned URL. */
async function obtain(file, npmDir) {
  if (npmDir) {
    const buf = readFileSync(join(npmDir, file.name));
    if (pinning) {
      file.bytes = buf.length;
      file.sha256 = sha256(buf);
    }
    if (buf.length !== file.bytes || sha256(buf) !== file.sha256) throw new Error('the installed package does not match its pin (run with --pin after an upgrade)');
    return buf;
  }
  const cached = join(TMP, file.sha256);
  const ok = () => existsSync(cached) && statSync(cached).size === file.bytes && sha256(readFileSync(cached)) === file.sha256;
  if (!ok()) {
    if (offline) throw new Error('not here, and EXTRAS_FETCH=0');
    console.log(`  downloading ${file.name} (${mb(file.bytes)}) from ${new URL(file.url).host}`);
    await download(file.url, cached);
    if (!ok()) {
      rmSync(cached, { force: true });
      throw new Error('downloaded file does not match its pinned size and SHA-256');
    }
  }
  return readFileSync(cached);
}

/** Make sure one file is on this site. Returns its part paths, or null when it could not be had. */
async function place(folder, file, npmDir) {
  try {
    if (!pinning && present(folder, file)) return partSizes(file.bytes).map((_, i) => partPath(folder, file, i));
    const buf = await obtain(file, npmDir);
    const sizes = partSizes(buf.length);
    const paths = [];
    const hashes = [];
    let at = 0;
    for (let i = 0; i < sizes.length; i++) {
      const piece = buf.subarray(at, at + sizes[i]);
      at += sizes[i];
      hashes.push(sha256(piece));
      const rel = partPath(folder, file, i);
      mkdirSync(dirname(join(OUT, rel)), { recursive: true });
      writeFileSync(join(OUT, rel), piece);
      paths.push(rel);
    }
    if (pinning) file.parts = hashes;
    else if (JSON.stringify(hashes) !== JSON.stringify(file.parts)) throw new Error('part hashes in packs.json are out of date (run with --pin)');
    if (!npmDir) rmSync(join(TMP, file.sha256), { force: true });
    return paths;
  } catch (e) {
    console.warn(`  WARNING: ${folder}/${file.name} is not on this site: ${e?.cause?.message ?? e?.message ?? e}`);
    return null;
  }
}

function listFiles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? listFiles(join(dir, d.name)) : [join(dir, d.name)]));
}

async function main() {
  const pins = JSON.parse(readFileSync(PINS, 'utf8'));
  const manifest = { v: 1, files: {} };
  const missing = [];
  mkdirSync(OUT, { recursive: true });

  // The runtime comes from the installed package, so it always matches package-lock.json.
  const npmDir = join(root, 'node_modules', pins.runtime.package, 'dist');
  const installed = JSON.parse(readFileSync(join(npmDir, '..', 'package.json'), 'utf8')).version;
  if (pinning) pins.runtime.version = installed;
  if (installed !== pins.runtime.version) console.warn(`  WARNING: ${pins.runtime.package} ${installed} is installed but ${pins.runtime.version} is pinned (run with --pin)`);
  const groups = [
    ...Object.entries(pins.runtime.variants).map(([variant, files]) => ({ label: `runtime (${variant})`, folder: `ort-${pins.runtime.version}`, files, npmDir })),
    ...pins.packs.map((p) => ({ label: p.id, folder: p.id, files: p.files, npmDir: null })),
  ];
  for (const g of groups) {
    let bytes = 0;
    let whole = true;
    for (const file of g.files) {
      const paths = await place(g.folder, file, g.npmDir);
      if (paths) manifest.files[file.sha256] = paths;
      else whole = false;
      bytes += file.bytes;
    }
    console.log(`extras: ${g.label}: ${whole ? `on this site (${mb(bytes)})` : 'NOT on this site'}`);
    if (!whole) missing.push(g.label);
  }

  // Credits, served next to the files they are for.
  const notice = [
    'PhotoCircle Mix: optional tools ("extras")',
    '',
    'The files in this folder are parts of the models and of the runtime below, cut into pieces for hosting.',
    '',
    `Runtime: ${pins.runtime.package} ${pins.runtime.version}, ${pins.runtime.licence} licence, https://github.com/microsoft/onnxruntime`,
    ...pins.packs.flatMap((p) => ['', `${p.name}: ${p.from}`, `  Licence: ${p.licence}`, `  Home: ${p.link}`, ...p.files.map((f) => `  File: ${f.url} (SHA-256 ${f.sha256})`)]),
    '',
  ].join('\n');
  writeFileSync(join(OUT, 'NOTICE.txt'), notice);

  // Drop anything left from older pins, so it is not deployed.
  const keep = new Set([...Object.values(manifest.files).flat(), 'NOTICE.txt'].map((p) => join(OUT, p)));
  for (const f of listFiles(OUT)) if (!keep.has(f)) rmSync(f, { force: true });
  writeFileSync(join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 1) + '\n');
  if (pinning) {
    writeFileSync(PINS, JSON.stringify(pins, null, 2) + '\n');
    console.log(`extras: pins rewritten in ${relative(root, PINS)}`);
  }
  if (missing.length) {
    console.warn(`extras: WARNING: not on this site: ${missing.join(', ')}.`);
    console.warn('extras: the build carries on. The editor will download these from their pinned source instead, or cannot offer them (runtime).');
  }
}

try {
  await main();
} catch (e) {
  // Never fail the build: without a manifest every pack falls back to its pinned source.
  console.warn(`extras: WARNING: could not prepare the optional tools: ${e?.message ?? e}`);
  try {
    mkdirSync(OUT, { recursive: true });
    if (!existsSync(join(OUT, 'manifest.json'))) writeFileSync(join(OUT, 'manifest.json'), JSON.stringify({ v: 1, files: {} }) + '\n');
  } catch {
    /* nothing more to do */
  }
}
process.exitCode = 0;
