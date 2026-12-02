// The generative tools' side of the app: which models are on the disk, getting and removing
// them, and running a job.
//
// A job is one run of the runner program (stable-diffusion.cpp's `sd-cli`, shipped with the app):
// started for the job and gone when it ends, so nothing of a model stays in memory afterwards.
// The command line is built by gen-command.js from generative.json and the settings; this file
// does the files and the process.
//
// Models share files (two versions of a model use one text encoder; two models one decoder),
// so files are kept flat in one folder under their pinned names, and a file goes only when no
// model that is still installed uses it.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_SETTINGS, buildArgs, cleanSettings, filesOf, progressOf } from './gen-command.js';
import { ModelError, fetchPinned } from './models.js';

const size = async (file) => {
  try {
    return (await stat(file)).size;
  } catch {
    return -1;
  }
};

/** Every file a model can use, at any precision. */
function allFilesOf(model) {
  const ids = [];
  for (const part of Object.values(model.parts)) ids.push(...(typeof part === 'string' ? [part] : Object.values(part)));
  return [...new Set(ids)];
}

/**
 * `doc`: generative.json. `folder`: where model files go. `stateFile`: settings and the list of
 * installed models. `runner`: the runner program. `work`: a folder for a job's pictures and log.
 * `source`: tests fetch `<source>/<file name>` instead of the pinned address.
 */
export function createGenerative({ doc, folder, stateFile, runner, work, fetch, source }) {
  const models = new Map(doc.models.map((m) => [m.id, m]));
  const pathOf = (id) => path.join(folder, doc.files[id].name);
  const have = async (id) => (await size(pathOf(id))) === doc.files[id].bytes;
  const logFile = path.join(work, 'last-run.log');

  let state = { settings: cleanSettings({}), kept: [] };
  try {
    const saved = JSON.parse(readFileSync(stateFile, 'utf8'));
    state = { settings: cleanSettings(saved.settings), kept: Array.isArray(saved.kept) ? saved.kept.filter((id) => models.has(id)) : [] };
  } catch {
    /* first start */
  }
  const save = async () => {
    await mkdir(path.dirname(stateFile), { recursive: true });
    await writeFile(stateFile, JSON.stringify(state, null, 2));
  };

  const find = (id) => {
    const model = models.get(id);
    if (!model) throw new ModelError('unknown-pack', `No model called "${id}".`);
    return model;
  };

  /** Downloads running, by model id. */
  const downloads = new Map();
  /** A file being fetched right now, so two models never fetch the same one twice. */
  const fetching = new Map();
  const failed = new Map();
  /** The job that is running, if any. */
  let job = null;
  /** Jobs that were stopped before they got here: Stop can be pressed while the request is still on its way. */
  const stoppedEarly = new Set();

  function fetchFile(id, signal, onBytes) {
    const running = fetching.get(id);
    if (running) return running;
    const file = doc.files[id];
    const url = source ? `${source.replace(/\/$/, '')}/${file.name}` : file.url;
    const p = fetchPinned({ file, to: pathOf(id), url, fetch, signal, onBytes }).finally(() => fetching.delete(id));
    fetching.set(id, p);
    return p;
  }

  async function download(model, run) {
    const ids = filesOf(model, state.settings);
    const total = ids.reduce((n, id) => n + doc.files[id].bytes, 0);
    let before = 0;
    for (const id of ids) {
      await fetchFile(id, run.stop.signal, (got) => (run.fraction = Math.max(0, Math.min(1, (before + got) / total))));
      // (A file another model was already fetching counts once it is whole.)
      if (!(await have(id))) throw new ModelError('download-failed', 'Download stopped. Try again; it carries on where it stopped.');
      before += doc.files[id].bytes;
      run.fraction = before / total;
    }
  }

  async function modelStatus(model) {
    const ids = filesOf(model, state.settings);
    let bytes = 0;
    let need = 0;
    for (const id of ids) {
      const file = doc.files[id];
      if (await have(id)) bytes += file.bytes;
      else {
        const part = Math.max(0, await size(`${pathOf(id)}.part`));
        bytes += part;
        need += file.bytes - Math.min(part, file.bytes);
      }
    }
    const run = downloads.get(model.id);
    const why = failed.get(model.id);
    return {
      id: model.id,
      name: model.name,
      by: model.by,
      gives: model.gives,
      licence: model.licence,
      licenceUrl: model.licenceUrl,
      restricted: !!model.restricted,
      can: model.can,
      steps: model.run.steps,
      fixedSteps: !!model.run.fixedSteps,
      cfg: model.run.cfg,
      installed: need === 0,
      kept: state.kept.includes(model.id),
      bytes,
      size: ids.reduce((n, id) => n + doc.files[id].bytes, 0),
      need,
      ...(run ? { downloading: run.fraction } : {}),
      ...(why && !run ? { error: why.message } : {}),
    };
  }

  /** Files on the disk that no installed model uses at the current settings (other precisions, mostly). */
  async function spare() {
    const wanted = new Set(state.kept.flatMap((id) => filesOf(find(id), state.settings).map((f) => doc.files[f].name)));
    const out = [];
    let names = [];
    try {
      names = await readdir(folder);
    } catch {
      /* nothing downloaded yet */
    }
    for (const name of names) if (!wanted.has(name.replace(/\.part$/, ''))) out.push({ name, bytes: Math.max(0, await size(path.join(folder, name))) });
    return out;
  }

  return {
    folder,
    logFile,

    async status() {
      const extra = await spare();
      return {
        runner: existsSync(runner),
        folder,
        settings: state.settings,
        defaults: cleanSettings({}),
        busy: !!job,
        spare: extra.reduce((n, f) => n + f.bytes, 0),
        models: await Promise.all(doc.models.map(modelStatus)),
      };
    },

    /** Change settings. Only known keys are taken; everything is put in range. */
    async setSettings(given) {
      const next = { ...state.settings };
      for (const key of Object.keys(DEFAULT_SETTINGS)) if (given && key in given) next[key] = given[key];
      state.settings = cleanSettings(next);
      await save();
    },

    /** Start downloading a model's files (the ones not here yet). */
    install(id) {
      const model = find(id);
      if (downloads.has(id)) return;
      failed.delete(id);
      if (!state.kept.includes(id)) state.kept.push(id);
      const run = { stop: new AbortController(), fraction: 0 };
      downloads.set(id, run);
      run.done = save()
        .then(() => download(model, run))
        .catch((e) => {
          if (run.stop.signal.aborted) return;
          if (e?.code === 'ENOSPC') return failed.set(id, new ModelError('storage-full', 'The disk is full. Free some space and try again.'));
          failed.set(id, e instanceof ModelError ? e : new ModelError('download-failed', 'Download failed. Check the connection and try again; it carries on where it stopped.'));
        })
        .finally(() => downloads.delete(id));
    },

    cancel(id) {
      find(id);
      downloads.get(id)?.stop.abort();
    },

    /** Take a model off the disk: every file of it that no other installed model uses. */
    async remove(id) {
      const model = find(id);
      const run = downloads.get(id);
      if (run) {
        run.stop.abort();
        await run.done;
      }
      failed.delete(id);
      state.kept = state.kept.filter((k) => k !== id);
      await save();
      const shared = new Set(state.kept.flatMap((k) => allFilesOf(find(k))));
      for (const file of allFilesOf(model)) {
        if (shared.has(file)) continue;
        await rm(pathOf(file), { force: true });
        await rm(`${pathOf(file)}.part`, { force: true });
      }
    },

    /** Delete the files no installed model uses at the current settings. */
    async tidy() {
      for (const f of await spare()) await rm(path.join(folder, f.name), { force: true });
    },

    /**
     * Run one job: `{ kind, prompt, width, height, seed }` with the pictures to edit as PNG bytes
     * in `refs`. Answers the PNG the model made. One job at a time.
     */
    async run(id, request, refs, ticket = '') {
      const model = find(id);
      if (ticket && stoppedEarly.delete(ticket)) throw new ModelError('cancelled', 'Stopped.');
      if (job) throw new ModelError('failed', 'Another picture is still being made. Wait for it, or stop it.');
      if (!existsSync(runner)) throw new ModelError('failed', 'This build of the app has no generative runner.');
      for (const file of filesOf(model, state.settings)) if (!(await have(file))) throw new ModelError('not-installed', `${model.name} is not downloaded for these settings. Download it in Settings.`);
      if (request.kind === 'edit' && refs.length === 0) throw new ModelError('failed', 'There is no picture to edit.');
      const current = { ticket, stage: 'loading', fraction: 0, started: Date.now(), stopped: false, child: null };
      job = current;
      const dir = path.join(work, 'job');
      try {
        await rm(dir, { recursive: true, force: true });
        await mkdir(dir, { recursive: true });
        const paths = [];
        for (const [i, bytes] of refs.entries()) {
          paths.push(path.join(dir, `in-${i}.png`));
          await writeFile(paths[i], bytes);
        }
        const out = path.join(dir, 'out.png');
        const args = buildArgs(model, { ...request, refs: paths, out }, state.settings, pathOf);
        const steps = Number(args[args.indexOf('--steps') + 1]);
        // (Stop may have come while the pictures were being written.)
        if (current.stopped) throw new ModelError('cancelled', 'Stopped.');
        // (Tests stand a script in for the runner; the app runs it as plain Node.)
        const script = /\.m?js$/.test(runner);
        const child = spawn(script ? process.execPath : runner, script ? [runner, ...args] : args, {
          cwd: dir,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
          env: script ? { ...process.env, ELECTRON_RUN_AS_NODE: '1' } : process.env,
        });
        current.child = child;
        let log = `${runner} ${args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ')}\n\n`;
        // The runner says when sampling starts and ends. Reading a picture in and writing one out
        // in tiles print the same kind of bar, so bars only count between those two lines (or, if a
        // future runner words them differently and neither is ever seen, any bar counts).
        let phase = 'unknown';
        const take = (chunk) => {
          const text = String(chunk);
          if (log.length < 2_000_000) log += text;
          for (const line of text.split(/[\r\n]+/)) {
            if (/sampling started/.test(line)) {
              phase = 'sampling';
              current.stage = 'steps';
              current.fraction = 0;
            } else if (/sampling completed/.test(line)) {
              phase = 'done';
              current.stage = 'finishing';
              current.fraction = 1;
            }
            if (phase === 'done') continue;
            const p = progressOf(line, steps);
            // Before the runner has said that sampling started, a bar may belong to something else: never go back on it.
            if (p === null || (phase === 'unknown' && p < current.fraction)) continue;
            current.stage = p >= 1 ? 'finishing' : 'steps';
            current.fraction = p;
          }
        };
        child.stdout.on('data', take);
        child.stderr.on('data', take);
        const code = await new Promise((resolve) => {
          child.on('error', (e) => ((log += `\n${e.message}\n`), resolve(-1)));
          child.on('close', resolve);
        });
        await writeFile(logFile, log).catch(() => undefined);
        if (current.stopped) throw new ModelError('cancelled', 'Stopped.');
        if (code !== 0 || (await size(out)) <= 0) {
          const memory = /out of memory|bad_alloc|failed to allocate|ErrorOutOfDeviceMemory|not enough memory/i.test(log);
          throw new ModelError(
            'failed',
            memory
              ? 'Not enough memory for this. In Settings › Generative › Advanced, keep "Fit in memory" on, lower the working size, or use a smaller precision.'
              : 'The model did not finish. The log (Settings › Generative › Advanced) says why.',
          );
        }
        return { png: await readFile(out), seconds: Math.round((Date.now() - current.started) / 1000) };
      } finally {
        job = null;
        await rm(dir, { recursive: true, force: true }).catch(() => undefined);
      }
    },

    /** How the running job is doing: `{ running, stage, fraction, seconds }`. */
    progress() {
      if (!job) return { running: false };
      return { running: true, stage: job.stage, fraction: job.fraction, seconds: Math.round((Date.now() - job.started) / 1000) };
    },

    /**
     * Stop a job. `ticket` names it (the editor makes one up per job), so a Stop that gets here
     * before its job does is remembered and the job never starts. Without a ticket: whatever runs.
     */
    stop(ticket = '') {
      if (job && (!ticket || job.ticket === ticket)) {
        job.stopped = true;
        job.child?.kill();
        return;
      }
      if (!ticket) return;
      stoppedEarly.add(ticket);
      // Forgotten after a while, in case its job never comes.
      setTimeout(() => stoppedEarly.delete(ticket), 60_000).unref?.();
    },
  };
}
