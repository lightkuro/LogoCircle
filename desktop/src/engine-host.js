// The main process's side of the engine: starts it when a tool is first used, hands it one job
// at a time, and stops it after a few idle minutes, which is what gives a model's memory
// (up to several gigabytes) back. The engine is a separate process so that a model running out
// of memory, or a graphics driver crashing, cannot take the app and its unsaved work with it.
import { utilityProcess } from 'electron';
import { ModelError } from './models.js';

const IDLE_MS = 180_000;

export function createEngine({ entry }) {
  let child = null;
  let idle;
  let seq = 0;
  const waiting = new Map();
  /** Set when the engine died during a job on the graphics card: the processor from then on. */
  let gpuCrashed = false;
  let queue = Promise.resolve();

  function start() {
    if (child) return child;
    const made = utilityProcess.fork(entry, [], { serviceName: 'PhotoCircle Mix tools' });
    made.on('message', (msg) => {
      const w = waiting.get(msg.id);
      if (!w) return;
      waiting.delete(msg.id);
      if (msg.ok) w.resolve(msg);
      else w.reject(new ModelError(msg.code ?? 'failed', msg.error));
    });
    made.on('exit', () => {
      if (child === made) child = null;
      for (const [id, w] of [...waiting]) {
        waiting.delete(id);
        w.reject(new ModelError('crashed', 'The tool stopped unexpectedly, most likely out of memory. Close other programs, or try a smaller photo.'));
      }
    });
    child = made;
    return made;
  }

  function send(job) {
    return new Promise((resolve, reject) => {
      const id = ++seq;
      waiting.set(id, { resolve, reject });
      start().postMessage({ id, ...job });
    });
  }

  function kill() {
    clearTimeout(idle);
    const c = child;
    child = null;
    c?.kill();
  }

  async function runOne(job) {
    clearTimeout(idle);
    try {
      const gpu = job.gpu && !gpuCrashed;
      try {
        return await send({ ...job, gpu });
      } catch (e) {
        if (!(gpu && e instanceof ModelError && e.code === 'crashed')) throw e;
        // The graphics card's driver took the engine down: once more on the processor, and stay there.
        gpuCrashed = true;
        return await send({ ...job, gpu: false });
      }
    } catch (e) {
      if (e instanceof ModelError && e.code === 'crashed') throw new ModelError('failed', e.message);
      throw e;
    } finally {
      idle = setTimeout(kill, IDLE_MS);
    }
  }

  return {
    /** Run a model: `{ file, gpu, threads, feeds }` → `{ data, dims, provider, loadMs, runMs }`. One at a time. */
    run(job) {
      const result = queue.then(() => runOne(job));
      queue = result.catch(() => undefined);
      return result;
    },
    /** Start the engine and ask what it is: proves the native runtime loads on this computer. */
    check() {
      const result = queue.then(() => send({ check: true }));
      queue = result.catch(() => undefined);
      return result.then(({ runtime, backends }) => ({ runtime, backends }));
    },
    /** Stop the engine now (after the running job), giving its memory back. The next job starts it again. */
    async stop() {
      await queue;
      kill();
    },
  };
}
