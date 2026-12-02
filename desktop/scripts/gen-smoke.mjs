// Runs real generative jobs through the same command builder the app uses, to check the
// commands against the real runner and real models. Meant for CI (see
// .github/workflows/generative-smoke.yml): the models are 5 to 10 GB and slow without a graphics card.
//
//   node scripts/gen-smoke.mjs --runner <sd-cli> --models <dir> --out <dir> --model flux
//        [--jobs '<json>'] [--settings '<json>'] [--photo <png>] [--marked <png>] [--blank <png>]
//
// It downloads the model's files (checked against their pins), runs each job, and writes the
// pictures, one log per job and summary.json to --out. A job that fails does not stop the rest.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync, createWriteStream } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildArgs, filesOf, progressOf } from '../src/gen-command.js';

const here = dirname(fileURLToPath(import.meta.url));
const doc = JSON.parse(readFileSync(join(here, '..', 'generative.json'), 'utf8'));

const opt = {};
for (let i = 2; i < process.argv.length; i += 2) opt[process.argv[i].replace(/^--/, '')] = process.argv[i + 1];
const model = doc.models.find((m) => m.id === opt.model);
if (!model || !opt.runner || !opt.models || !opt.out) {
  console.error(`usage: --runner <sd-cli> --models <dir> --out <dir> --model <${doc.models.map((m) => m.id).join('|')}>`);
  process.exit(2);
}
const settings = opt.settings ? JSON.parse(opt.settings) : {};
mkdirSync(opt.models, { recursive: true });
mkdirSync(opt.out, { recursive: true });
const pathOf = (id) => join(opt.models, doc.files[id].name);

function sha256(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(file)
      .on('data', (c) => hash.update(c))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('hex')));
  });
}

const run = (cmd, args, log) =>
  new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const out = log ? createWriteStream(log) : null;
    let last = 0;
    const take = (chunk) => {
      out?.write(chunk);
      for (const line of String(chunk).split(/[\r\n]+/)) {
        const p = log ? progressOf(line, child.steps) : null;
        if (p !== null && p !== last) (console.log(`    step ${Math.round(p * child.steps)}/${child.steps}`), (last = p));
      }
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    child.on('error', (e) => resolve({ code: -1, error: e.message }));
    child.on('close', (code) => (out?.end(), resolve({ code })));
    run.last = child;
  });

async function fetchFile(id) {
  const file = doc.files[id];
  const to = pathOf(id);
  if (existsSync(to) && statSync(to).size === file.bytes) return;
  console.log(`  downloading ${file.name} (${(file.bytes / 2 ** 30).toFixed(2)} GiB)`);
  const { code } = await run('curl', ['-sSL', '--retry', '5', '--retry-delay', '5', '-C', '-', '-o', to, file.url]);
  if (code !== 0 || statSync(to).size !== file.bytes || (await sha256(to)) !== file.sha256) throw new Error(`${file.name}: download failed or does not match its pin`);
}

const RGBA = (what) => `This is an RGBA image with transparency. ${what}. The image has alpha channel and the background is transparent.`;
const DEFAULT_JOBS = [
  { name: 'generate', kind: 'generate', prompt: 'a red apple on a wooden table, soft daylight, photograph', width: 512, height: 512, seed: 42 },
  { name: 'edit', kind: 'edit', ref: 'photo', prompt: 'Make it night, with warm street lamps on.', seed: 42 },
  { name: 'fill-marked', kind: 'edit', ref: 'marked', prompt: 'Remove the traffic cone inside the red rectangle and show the pavement and wall behind it. Remove the red rectangle.', seed: 42 },
  { name: 'fill-blank', kind: 'edit', ref: 'blank', prompt: 'Fill the flat grey rectangle with the pavement and wall that belong there, so it matches its surroundings.', seed: 42 },
  ...(model.can.includes('cutout') ? [{ name: 'cutout', kind: 'edit', ref: 'photo', prompt: RGBA('Extract the woman from the photograph'), seed: 42 }] : []),
];

/** Width and height of a PNG, from its header. */
function pngSize(file) {
  const b = readFileSync(file);
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
}

const jobs = opt.jobs ? JSON.parse(opt.jobs) : DEFAULT_JOBS;
const summary = { model: model.id, settings, files: filesOf(model, settings).map((id) => doc.files[id].name), jobs: [] };
try {
  for (const id of filesOf(model, settings)) await fetchFile(id);
  for (const job of jobs) {
    const out = join(opt.out, `${model.id}-${job.name}.png`);
    const ref = job.ref ? opt[job.ref] : null;
    if (job.ref && !(ref && existsSync(ref))) {
      summary.jobs.push({ name: job.name, skipped: `no --${job.ref} picture` });
      continue;
    }
    const size = ref ? pngSize(ref) : { width: job.width, height: job.height };
    const args = buildArgs(model, { ...job, ...size, refs: ref ? [ref] : [], out }, { ...settings, ...(job.settings ?? {}) }, pathOf);
    console.log(`\n== ${job.name}\n  ${opt.runner} ${args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ')}`);
    const t0 = Date.now();
    const pending = run(opt.runner, [...args, '-v'], join(opt.out, `${model.id}-${job.name}.log`));
    run.last.steps = Number(args[args.indexOf('--steps') + 1]);
    const { code, error } = await pending;
    const seconds = Math.round((Date.now() - t0) / 1000);
    const made = existsSync(out) ? { ...pngSize(out), bytes: statSync(out).size, colorType: readFileSync(out)[25] } : null;
    console.log(`  exit ${code}${error ? ` (${error})` : ''} after ${seconds} s; ${made ? `${made.width}x${made.height}, PNG colour type ${made.colorType}` : 'no picture'}`);
    summary.jobs.push({ name: job.name, args, code, seconds, made });
  }
} catch (e) {
  summary.error = e.message;
  console.error(e.message);
}
writeFileSync(join(opt.out, `${model.id}-summary.json`), JSON.stringify(summary, null, 2));
const bad = summary.error || summary.jobs.some((j) => !j.skipped && (j.code !== 0 || !j.made));
process.exit(bad ? 1 : 0);
