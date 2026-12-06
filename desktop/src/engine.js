// The engine: a process of its own that runs one model at a time with the native ONNX Runtime.
//
// It holds the last two models used, so going back and forth between cutting out and filling
// does not load them again (the fill model takes about ten seconds to load). Memory arenas are off:
// with them the runtime keeps every scratch buffer of the largest run for good (measured: the
// fine cut-out model then holds 8 to 12 GB), without them it gives the memory back after each
// run and is hardly slower.
//
// On the processor by default. When asked for the graphics card it tries the card's provider
// first (DirectML on Windows, WebGPU elsewhere), goes back to the processor if the model will
// not load there or answers with nonsense, and then stays on the processor.
import { createRequire } from 'node:module';

const ort = createRequire(import.meta.url)('onnxruntime-node');

/** Loaded models, most recently used last. */
const held = [];
const KEEP = 2;
let gpuBroken = false;

const gpuProviders = () => (process.platform === 'win32' ? ['dml', 'webgpu'] : ['webgpu']);

async function sessionFor(job, gpu) {
  const key = `${job.file}|${gpu ? 'gpu' : 'cpu'}`;
  const at = held.findIndex((h) => h.key === key);
  if (at >= 0) {
    const [h] = held.splice(at, 1);
    held.push(h);
    return h;
  }
  // Room first: the oldest goes, and so does the same model loaded the other way.
  for (let i = held.length - 1; i >= 0; i--) {
    if (held.length >= KEEP ? i === 0 : held[i].key.startsWith(`${job.file}|`))
      await held
        .splice(i, 1)[0]
        .session.release()
        .catch(() => undefined);
  }
  let last;
  for (const provider of [...(gpu ? gpuProviders() : []), 'cpu']) {
    try {
      const session = await ort.InferenceSession.create(job.file, {
        executionProviders: [provider],
        graphOptimizationLevel: 'all',
        enableCpuMemArena: false,
        enableMemPattern: false,
        intraOpNumThreads: job.threads,
        logSeverityLevel: 3,
      });
      const h = { key, session, provider };
      held.push(h);
      return h;
    } catch (e) {
      last = e;
      if (provider !== 'cpu') gpuBroken = true;
    }
  }
  throw last;
}

function allFinite(data) {
  for (let i = 0; i < data.length; i += 997) if (!Number.isFinite(data[i])) return false;
  return true;
}

async function run(job) {
  for (;;) {
    const gpu = job.gpu && !gpuBroken;
    const t0 = performance.now();
    const h = await sessionFor(job, gpu);
    const loadMs = performance.now() - t0;
    const feeds = {};
    for (const f of job.feeds) feeds[f.name || h.session.inputNames[0]] = new ort.Tensor('float32', f.data, f.dims);
    const name = h.session.outputNames[0];
    try {
      const t1 = performance.now();
      const out = (await h.session.run(feeds, [name]))[name];
      const runMs = performance.now() - t1;
      if (!allFinite(out.data)) throw new Error('the model answered with numbers that are not numbers');
      return { data: out.data, dims: [...out.dims], provider: h.provider, loadMs: Math.round(loadMs), runMs: Math.round(runMs) };
    } catch (e) {
      if (h.provider === 'cpu') throw e;
      gpuBroken = true;
    }
  }
}

let queue = Promise.resolve();

process.title = 'PhotoCircle Mix tools';
const reply = (msg) => process.send?.(msg);
// The app went away without stopping the engine: go too.
process.on('disconnect', () => process.exit(0));

process.on('message', (job) => {
  queue = queue.then(async () => {
    try {
      // A check that the native runtime loads at all on this computer.
      if (job.check) return void reply({ id: job.id, ok: true, runtime: ort.env.versions?.common ?? 'unknown', backends: ort.listSupportedBackends?.().map((b) => b.name) ?? [] });
      const result = await run(job);
      reply({ id: job.id, ok: true, ...result });
    } catch (e) {
      const text = e instanceof Error ? e.message : String(e);
      const memory = /bad_alloc|allocate|out of memory/i.test(text);
      reply({
        id: job.id,
        ok: false,
        code: 'failed',
        error: memory ? 'Not enough free memory for this tool. Close other programs, or try a smaller photo.' : `The tool failed: ${text}`,
      });
    }
  });
});
