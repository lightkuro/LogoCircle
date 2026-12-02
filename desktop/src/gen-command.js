// How a generative job becomes a command line for the runner (stable-diffusion.cpp's `sd-cli`).
// Nothing here touches the disk or starts anything, so all of it can be tested, and the smoke
// test in CI runs real models through exactly these functions.
//
// A model is a set of parts (the denoiser, its text encoder, sometimes that encoder's vision
// part and tokenizer, a decoder), each a pinned file in generative.json. The denoiser and the
// text encoder come at several precisions; the smallest (4-bit) is the default.

export const PRECISIONS = ['q4', 'q8', 'full'];
export const MEMORY_MODES = ['fit', 'card', 'encoder-cpu', 'cpu'];

/** What the app uses when a setting is not set. `fit` is what lets a 6 GB graphics card run every model. */
export const DEFAULT_SETTINGS = {
  /** Precision of the denoiser: `q4` (smallest), `q8`, or `full`. */
  precision: 'q4',
  /** Precision of the text encoder: `q4` or `q8`. */
  encoder: 'q4',
  /**
   * `fit`: one part on the graphics card at a time, and whatever does not fit stays in system memory.
   * `card`: everything on the graphics card at once (fastest; needs the memory for all of it).
   * `encoder-cpu`: the text encoder runs on the processor, the rest on the card.
   * `cpu`: no graphics card at all.
   */
  memory: 'fit',
  /** Graphics memory the runner may plan with, in GB. 0: whatever is free. */
  maxVram: 0,
  /** Processor threads. 0: the runner decides. */
  threads: 0,
  /** Steps and guidance per model id, when changed from the model's own: `{ flux: { steps: 6 } }`. */
  perModel: {},
  /** Largest side of a picture a job works on, in pixels. */
  size: 1024,
  /** Extra options handed to the runner as they are, for trying things. */
  extra: '',
};

/** The settings with every gap filled and every value in range. */
export function cleanSettings(given = {}) {
  const s = { ...DEFAULT_SETTINGS, ...given };
  if (!PRECISIONS.includes(s.precision)) s.precision = 'q4';
  if (s.encoder !== 'q8') s.encoder = 'q4';
  if (!MEMORY_MODES.includes(s.memory)) s.memory = 'fit';
  s.maxVram = Math.max(0, Math.min(256, Number(s.maxVram) || 0));
  s.threads = Math.max(0, Math.min(256, Math.round(Number(s.threads) || 0)));
  s.size = Math.max(256, Math.min(2048, Math.round(Number(s.size) || 1024)));
  s.perModel = s.perModel && typeof s.perModel === 'object' ? s.perModel : {};
  s.extra = String(s.extra ?? '');
  return s;
}

/** The ids of the files a model needs at these settings, each once. */
export function filesOf(model, settings) {
  const s = cleanSettings(settings);
  const p = model.parts;
  const ids = [p.diffusion[s.precision] ?? p.diffusion.q4, p.llm[s.encoder] ?? p.llm.q4, p.llm_vision, p.tokenizer, p.vae, p.editLora];
  return [...new Set(ids.filter(Boolean))];
}

/** A size the model accepts: each side a multiple of `align`, the longer one at most `max`, the shape kept. */
export function fitSize(width, height, align, max) {
  const k = Math.min(1, max / Math.max(width, height));
  const snap = (v) => Math.max(align * 4, Math.round((v * k) / align) * align);
  return { width: snap(width), height: snap(height) };
}

/** Split a line of extra options the way a shell would, without running one: spaces separate, quotes group. */
export function splitOptions(text) {
  const out = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (let m; (m = re.exec(text)); ) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

const memoryArgs = (s) => {
  const cap = s.maxVram > 0 ? ['--max-vram', String(s.maxVram)] : [];
  if (s.memory === 'card') return ['--auto-fit', 'off'];
  if (s.memory === 'encoder-cpu') return ['--backend', 'te=cpu', '--auto-fit', 'on', ...cap];
  if (s.memory === 'cpu') return ['--backend', 'cpu'];
  // Decoding the finished picture in tiles keeps that last step small too (it needs gigabytes otherwise).
  return ['--offload-to-cpu', '--auto-fit', 'on', '--vae-tiling', ...cap];
};

/**
 * The runner's arguments for one job.
 *
 * `job`: `{ kind: 'generate' | 'edit', prompt, refs?: string[], width, height, seed?, out }`.
 * An edit hands the picture (or pictures) to change as `refs`; fills, expanding and cutting out
 * by text are edits too, with the picture prepared and the answer used differently by the editor.
 * `pathOf(fileId)` says where a pinned file is on the disk.
 */
export function buildArgs(model, job, settings, pathOf) {
  const s = cleanSettings(settings);
  const p = model.parts;
  const own = s.perModel[model.id] ?? {};
  const steps = model.run.fixedSteps ? model.run.steps : Math.max(1, Math.min(150, Math.round(Number(own.steps) || model.run.steps)));
  const cfg = Number.isFinite(Number(own.cfg)) && own.cfg !== '' && own.cfg !== undefined ? Number(own.cfg) : model.run.cfg;
  const editing = job.kind === 'edit';
  const { width, height } = fitSize(job.width, job.height, model.run.align, s.size);
  let prompt = String(job.prompt ?? '');
  const args = ['--diffusion-model', pathOf(p.diffusion[s.precision] ?? p.diffusion.q4), '--vae', pathOf(p.vae), '--llm', pathOf(p.llm[s.encoder] ?? p.llm.q4)];
  // The encoder's vision part is what lets it look at the picture being edited.
  if (editing && p.llm_vision) args.push('--llm_vision', pathOf(p.llm_vision));
  if (p.tokenizer) args.push('--tokenizer', pathOf(p.tokenizer));
  if (editing && p.editLora) {
    const file = pathOf(p.editLora);
    const cut = Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\'));
    args.push('--lora-model-dir', file.slice(0, cut));
    prompt += `<lora:${file.slice(cut + 1).replace(/\.safetensors$/, '')}:1.0>`;
  }
  if (editing) for (const ref of job.refs ?? []) args.push('-r', ref);
  args.push('-p', prompt, '--steps', String(steps), '--cfg-scale', String(cfg));
  if (model.run.sampler) args.push('--sampling-method', model.run.sampler);
  args.push(...model.run.args, '-W', String(width), '-H', String(height), '--seed', String(Number.isInteger(job.seed) ? job.seed : -1));
  args.push(...memoryArgs(s));
  if (s.threads > 0) args.push('-t', String(s.threads));
  args.push(...splitOptions(s.extra), '-o', job.out);
  return args;
}

/** Progress from a line of the runner's output: sampling prints a bar ending `| step/steps - …`. Null for any other line. */
export function progressOf(line, steps) {
  const m = /\|\s*(\d+)\/(\d+)\s+-/.exec(line);
  if (!m) return null;
  const [at, of] = [Number(m[1]), Number(m[2])];
  if (of !== steps || at > of) return null;
  return at / of;
}
