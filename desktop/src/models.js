// Where the downloadable tools' model files live, and how they get there.
//
// Each pack has one model file, pinned in packs.json by exact URL (with a commit hash in it),
// size and SHA-256. A download goes to `<folder>/<pack id>/<name>.part`, carries on from where
// it stopped, and becomes `<name>` only after its size and SHA-256 matched. So a pack is
// installed exactly when its file is there under its final name.
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';

/** An error with a code the editor understands (see src/photomix/main/extras/errors.ts). */
export class ModelError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const size = async (file) => {
  try {
    return (await stat(file)).size;
  } catch {
    return -1;
  }
};

function sha256(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(file)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('hex')));
  });
}

/** Give up on a download that sends nothing for this long. */
const STALL_MS = 45_000;

/**
 * Download one pinned file to `to`, by way of `to + '.part'`: carries on a part-finished download
 * by byte range, and keeps the file only if its size and SHA-256 match the pin. Does nothing when
 * the file is already there. `onBytes(have)` hears how much of it is on the disk so far.
 */
export async function fetchPinned({ file, to, url, fetch, signal, onBytes }) {
  if ((await size(to)) === file.bytes) return;
  await mkdir(path.dirname(to), { recursive: true });
  const part = `${to}.part`;
  let have = Math.max(0, await size(part));
  if (have > file.bytes) have = 0;
  if (have < file.bytes) {
    let res = await fetch(url, { signal, redirect: 'follow', headers: have ? { Range: `bytes=${have}-` } : {} });
    if (have && res.status !== 206) {
      // The source would not carry on from the middle: start over.
      have = 0;
      if (res.status !== 200) res = await fetch(url, { signal, redirect: 'follow' });
    }
    if (!res.ok || !res.body) throw new ModelError('download-failed', `Download failed (${new URL(url).host} answered ${res.status}). Try again; it carries on where it stopped.`);
    onBytes(have);
    const out = createWriteStream(part, { flags: have ? 'a' : 'w' });
    const reader = res.body.getReader();
    let stall;
    try {
      for (;;) {
        const waiting = new Promise((_, reject) => (stall = setTimeout(() => reject(new ModelError('download-failed', 'The download stalled. Try again; it carries on where it stopped.')), STALL_MS)));
        const { done, value } = await Promise.race([reader.read(), waiting]);
        clearTimeout(stall);
        if (done) break;
        have += value.byteLength;
        if (have > file.bytes) throw new ModelError('checksum', `${file.name}: larger than expected.`);
        if (!out.write(value)) await new Promise((r) => out.once('drain', r));
        onBytes(have);
      }
    } finally {
      clearTimeout(stall);
      void reader.cancel().catch(() => undefined);
      await new Promise((resolve) => out.end(resolve));
    }
  }
  if ((await size(part)) !== file.bytes || (await sha256(part)) !== file.sha256) {
    await rm(part, { force: true });
    throw new ModelError('checksum', `${file.name}: download damaged (it does not match its pinned SHA-256). Try again.`);
  }
  await rename(part, to);
}

export function createModels({ folder, packs, fetch, source }) {
  /** Downloads that are running, by pack id. */
  const running = new Map();
  /** Why each pack's last download stopped, until the next one starts. */
  const failed = new Map();

  const find = (id) => {
    const pack = packs.find((p) => p.id === id);
    if (!pack) throw new ModelError('unknown-pack', `No tool called "${id}".`);
    return pack;
  };
  const place = (pack, file) => path.join(folder, pack.id, file.name);
  const urlOf = (file) => (source ? `${source.replace(/\/$/, '')}/${file.name}` : file.url);

  const fetchFile = (pack, file, signal, onBytes) => fetchPinned({ file, to: place(pack, file), url: urlOf(file), fetch, signal, onBytes });

  async function download(pack, run) {
    const total = pack.files.reduce((n, f) => n + f.bytes, 0);
    let before = 0;
    for (const file of pack.files) {
      // `have` is how much of this file is on the disk so far.
      await fetchFile(pack, file, run.stop.signal, (have) => (run.fraction = Math.max(0, Math.min(1, (before + have) / total))));
      before += file.bytes;
      run.fraction = before / total;
    }
  }

  return {
    folder,

    /** What is installed, stored and downloading, per pack id. */
    async status() {
      const out = {};
      for (const pack of packs) {
        let bytes = 0;
        let whole = true;
        for (const file of pack.files) {
          const done = await size(place(pack, file));
          if (done === file.bytes) bytes += done;
          else {
            whole = false;
            bytes += Math.max(0, await size(`${place(pack, file)}.part`));
          }
        }
        const run = running.get(pack.id);
        const why = failed.get(pack.id);
        out[pack.id] = { installed: whole, bytes, ...(run ? { downloading: run.fraction } : {}), ...(why && !run ? { error: why.message, errorCode: why.code } : {}) };
      }
      return out;
    },

    /** Start downloading a pack. Does nothing when it is already downloading. */
    install(id) {
      const pack = find(id);
      if (running.has(id)) return;
      failed.delete(id);
      const run = { stop: new AbortController(), fraction: 0 };
      running.set(id, run);
      run.done = download(pack, run)
        .catch((e) => {
          if (run.stop.signal.aborted) return failed.set(id, new ModelError('cancelled', 'Download stopped.'));
          if (e?.code === 'ENOSPC') return failed.set(id, new ModelError('storage-full', 'The disk is full. Free some space and try again.'));
          failed.set(id, e instanceof ModelError ? e : new ModelError('download-failed', 'Download failed. Check the connection and try again; it carries on where it stopped.'));
        })
        .finally(() => running.delete(id));
    },

    cancel(id) {
      find(id);
      running.get(id)?.stop.abort();
    },

    /** Delete a pack's files, a stopped download included. */
    async remove(id) {
      const pack = find(id);
      const run = running.get(id);
      if (run) {
        run.stop.abort();
        await run.done;
      }
      failed.delete(id);
      await rm(path.join(folder, pack.id), { recursive: true, force: true });
    },

    /** The installed model file of a pack. */
    async fileOf(id) {
      const pack = find(id);
      const file = pack.files[0];
      if ((await size(place(pack, file))) !== file.bytes) throw new ModelError('not-installed', `${pack.name} is not downloaded. Download it in Settings.`);
      return place(pack, file);
    },
  };
}
