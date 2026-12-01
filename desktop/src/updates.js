// Updates: only when asked. "Check for updates" in Settings looks at this repository's published
// releases on GitHub, and if one is newer than the app, downloads the installer for this system
// into the Downloads folder, checks it, and starts it. Nothing is checked in the background.
//
// The installers are not signed, so nothing can replace the running app silently on every system.
// What "start it" means therefore differs: Windows runs the installer and the app closes; macOS
// opens the disk image to drag from; Linux opens the .deb in the system's installer, or, for an
// AppImage (which is not installed anywhere), shows the new file.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { chmod, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { ModelError } from './models.js';

const RELEASES = 'https://api.github.com/repos/lightkuro/LogoCircle/releases?per_page=30';
/** Installers are only ever taken from this repository's releases. */
const FROM = 'https://github.com/lightkuro/LogoCircle/releases/download/';
const TAG = /^desktop-v(\d+)\.(\d+)\.(\d+)$/;
const STALL_MS = 45_000;

const parts = (version) => version.split('.').map(Number);
/** Is version `a` newer than `b`? Both as `1.2.3`. */
export function newer(a, b) {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}

/** The ending of the installer's file name for this system. `appImage`: the app runs from an AppImage. */
export function installerSuffix(platform, arch, appImage) {
  if (platform === 'win32') return '-win-x64.exe';
  if (platform === 'darwin') return arch === 'arm64' ? '-mac-arm64.dmg' : '-mac-x64.dmg';
  return appImage ? '-linux-x86_64.AppImage' : '-linux-amd64.deb';
}

/**
 * The newest published release of the desktop app in GitHub's list, with the installer for this
 * system. Drafts and pre-releases do not count. Null when there is none.
 */
export function pickRelease(releases, suffix) {
  let best = null;
  for (const r of Array.isArray(releases) ? releases : []) {
    const m = TAG.exec(r?.tag_name ?? '');
    if (!m || r.draft || r.prerelease) continue;
    const version = `${m[1]}.${m[2]}.${m[3]}`;
    if (best && !newer(version, best.version)) continue;
    const asset = (r.assets ?? []).find((a) => typeof a.name === 'string' && a.name.endsWith(suffix));
    best = {
      version,
      page: r.html_url,
      asset: asset ? { name: path.basename(asset.name), bytes: asset.size, url: asset.browser_download_url, sha256: /^sha256:([0-9a-f]{64})$/.exec(asset.digest ?? '')?.[1] ?? null } : null,
    };
  }
  return best;
}

function sha256(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(file)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('hex')));
  });
}

/**
 * `current`: the app's version. `folder`: where installers are saved. `fetch`: the app's fetch.
 * `open(file)` and `reveal(file)`: hand a file to the system. `quit()`: close the app.
 * `source`: tests point this at a local list of releases; the "only from this repository" rule
 * is then off. `dry`: tests download and check, but start nothing.
 */
export function createUpdates({ current, folder, fetch, open, reveal, quit, source, dry }) {
  const suffix = installerSuffix(process.platform, process.arch, !!process.env.APPIMAGE);
  /** The release the last check found, when it is newer than the app. */
  let found = null;
  /** The download: `{ stop, fraction }` while it runs, then `{ file }` or `{ error }`. */
  let job = null;

  async function download(asset, run) {
    if (!source && !asset.url.startsWith(FROM)) throw new ModelError('download-failed', 'The update does not come from this app’s own releases, so it was not downloaded.');
    const to = path.join(folder, asset.name);
    const part = `${to}.part`;
    const res = await fetch(asset.url, { signal: run.stop.signal, redirect: 'follow', headers: { accept: 'application/octet-stream' } });
    if (!res.ok || !res.body) throw new ModelError('download-failed', `Download failed (GitHub answered ${res.status}). Try again.`);
    const out = createWriteStream(part);
    const reader = res.body.getReader();
    let have = 0;
    let stall;
    try {
      for (;;) {
        const waiting = new Promise((_, reject) => (stall = setTimeout(() => reject(new ModelError('download-failed', 'The download stalled. Try again.')), STALL_MS)));
        const { done, value } = await Promise.race([reader.read(), waiting]);
        clearTimeout(stall);
        if (done) break;
        have += value.byteLength;
        if (have > asset.bytes) throw new ModelError('checksum', 'The update is larger than GitHub said. It was not kept.');
        if (!out.write(value)) await new Promise((r) => out.once('drain', r));
        run.fraction = have / asset.bytes;
      }
    } finally {
      clearTimeout(stall);
      void reader.cancel().catch(() => undefined);
      await new Promise((resolve) => out.end(resolve));
    }
    const size = (await stat(part)).size;
    if (size !== asset.bytes || (asset.sha256 && (await sha256(part)) !== asset.sha256)) {
      await rm(part, { force: true });
      throw new ModelError('checksum', 'The update was damaged on the way (it does not match what GitHub lists). Try again.');
    }
    await rename(part, to);
    return to;
  }

  return {
    /** Ask GitHub. Answers `{ current, latest, newer, bytes, page }`; `latest` is null when nothing is published. */
    async check() {
      let list;
      try {
        const res = await fetch(source || RELEASES, { headers: { accept: 'application/vnd.github+json' }, cache: 'no-store' });
        if (!res.ok) throw new Error(String(res.status));
        list = await res.json();
      } catch {
        throw new ModelError('download-failed', 'Could not reach GitHub to look for updates. Check the connection and try again.');
      }
      const latest = pickRelease(list, suffix);
      found = latest && newer(latest.version, current) ? latest : null;
      // A new check starts afresh, unless a download is running.
      if (!job?.stop) job = null;
      return { current, latest: latest?.version ?? null, newer: !!found, bytes: found?.asset?.bytes ?? 0, page: latest?.page ?? null, installer: !!found?.asset };
    },

    /** Start downloading the installer the last check found. */
    start() {
      if (!found?.asset) throw new ModelError('failed', 'There is no installer for this system in that release. Open the release page instead.');
      if (job?.stop) return;
      const run = { stop: new AbortController(), fraction: 0 };
      job = run;
      download(found.asset, run).then(
        (file) => job === run && (job = { file, version: found.version }),
        (e) => {
          if (job !== run) return;
          if (run.stop.signal.aborted) job = null;
          else if (e?.code === 'ENOSPC') job = { error: 'The disk is full. Free some space and try again.' };
          else job = { error: e instanceof ModelError ? e.message : 'Download failed. Check the connection and try again.' };
        },
      );
    },

    cancel() {
      job?.stop?.abort();
    },

    /** Where the download stands: `{ downloading }`, `{ ready, name }`, `{ error }`, or `{}`. */
    status() {
      if (!job) return {};
      if (job.stop) return { downloading: job.fraction };
      if (job.error) return { error: job.error };
      return { ready: true, name: path.basename(job.file) };
    },

    /** Start the downloaded installer, the way this system allows. Answers `{ next, quits }`: what happens now, in words. */
    async apply() {
      if (!job?.file) throw new ModelError('failed', 'The update is not downloaded yet.');
      const file = job.file;
      const name = path.basename(file);
      if (process.platform === 'win32') {
        if (!dry) {
          spawn(file, [], { detached: true, stdio: 'ignore' }).unref();
          // Time for the answer to reach the window; the installer needs the app closed.
          setTimeout(quit, 1200);
        }
        return { next: 'The installer is starting. PhotoCircle Mix closes now; your mixes and downloads are kept.', quits: true };
      }
      if (process.platform === 'darwin') {
        if (!dry) await open(file);
        return { next: `${name} is open. Quit PhotoCircle Mix, then drag the new one into Applications and choose Replace.`, quits: false };
      }
      if (file.endsWith('.AppImage')) {
        await chmod(file, 0o755);
        if (!dry) reveal(file);
        return { next: `The new version is in your Downloads folder as ${name}. Close this one and run that file from now on.`, quits: false };
      }
      if (!dry) {
        const failed = await open(file);
        if (failed) reveal(file);
      }
      return { next: `${name} is in your Downloads folder and should now be open in your software installer. Install it, then start PhotoCircle Mix again.`, quits: false };
    },
  };
}
