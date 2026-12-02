// How generative jobs become commands for the runner, and which files a model needs.
//   node --test test/generative.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { buildArgs, cleanSettings, filesOf, fitSize, progressOf, splitOptions } from '../src/gen-command.js';

const doc = JSON.parse(readFileSync(new URL('../generative.json', import.meta.url), 'utf8'));
const model = (id) => doc.models.find((m) => m.id === id);
const pathOf = (id) => `/m/${doc.files[id].name}`;
const after = (args, flag) => args[args.indexOf(flag) + 1];
const gen = { kind: 'generate', prompt: 'a cat', width: 1024, height: 1024, out: '/t/out.png' };
const edit = { kind: 'edit', prompt: 'make it night', refs: ['/t/in.png'], width: 1280, height: 965, out: '/t/out.png' };

test('every model names files that are pinned, with a size and a SHA-256', () => {
  for (const m of doc.models) {
    for (const precision of ['q4', 'q8', 'full']) {
      for (const encoder of ['q4', 'q8']) {
        for (const id of filesOf(m, { precision, encoder })) {
          const f = doc.files[id];
          assert.ok(f, `${m.id}: ${id}`);
          assert.match(f.sha256, /^[0-9a-f]{64}$/);
          assert.ok(f.bytes > 1000);
          assert.match(f.url, /^https:\/\/huggingface\.co\/[^/]+\/[^/]+\/resolve\/[0-9a-f]{40}\//, 'pinned to a commit');
        }
      }
    }
  }
});

test('the two Qwen models share everything but the denoiser, and FLUX shares its decoder with MOSS', () => {
  const [turbo, full] = [filesOf(model('qwen-turbo'), {}), filesOf(model('qwen'), {})];
  assert.deepEqual(
    turbo.filter((f) => full.includes(f)),
    ['qwen-te-q4', 'qwen-vision', 'qwen-vae'],
  );
  assert.ok(filesOf(model('flux'), {}).includes('flux2-vae') && filesOf(model('moss'), {}).includes('flux2-vae'));
});

test('the default download of each model is what the app says it is', () => {
  const gib = (id) => filesOf(model(id), {}).reduce((n, f) => n + doc.files[f].bytes, 0) / 2 ** 30;
  assert.ok(gib('flux') > 4.5 && gib('flux') < 5.5);
  assert.ok(gib('qwen-turbo') > 9.5 && gib('qwen-turbo') < 11);
  assert.ok(gib('moss') > 9.5 && gib('moss') < 10.5);
});

test('by default a job is run to fit a small graphics card', () => {
  const args = buildArgs(model('qwen-turbo'), gen, {}, pathOf);
  assert.ok(args.includes('--offload-to-cpu') && args.includes('--vae-tiling'));
  assert.equal(after(args, '--auto-fit'), 'on');
  assert.ok(!args.includes('--max-vram'));
  assert.equal(after(args, '--diffusion-model'), '/m/qwen-image-2.1-turbo-Q4_K_M.gguf');
});

test('Turbo keeps its 8 steps whatever the settings say; its guidance can still be changed', () => {
  const args = buildArgs(model('qwen-turbo'), gen, { perModel: { 'qwen-turbo': { steps: 30, cfg: 4 } } }, pathOf);
  assert.equal(after(args, '--steps'), '8');
  assert.equal(after(args, '--cfg-scale'), '4');
  assert.equal(after(args, '--sigmas'), 'qwen-image-2.1-turbo');
});

test('steps and guidance of the other models can be changed, within reason', () => {
  assert.equal(after(buildArgs(model('moss'), gen, {}, pathOf), '--steps'), '50');
  assert.equal(after(buildArgs(model('moss'), gen, { perModel: { moss: { steps: 20 } } }, pathOf), '--steps'), '20');
  assert.equal(after(buildArgs(model('moss'), gen, { perModel: { moss: { steps: 9999 } } }, pathOf), '--steps'), '150');
  assert.equal(after(buildArgs(model('qwen'), gen, { perModel: { qwen: { cfg: 0 } } }, pathOf), '--cfg-scale'), '0');
});

test('the memory setting picks the runner’s options', () => {
  const m = model('flux');
  const of = (settings) => buildArgs(m, gen, settings, pathOf);
  assert.ok(!of({ memory: 'card' }).includes('--offload-to-cpu'));
  assert.equal(after(of({ memory: 'card' }), '--auto-fit'), 'off');
  assert.equal(after(of({ memory: 'encoder-cpu' }), '--backend'), 'te=cpu');
  assert.equal(after(of({ memory: 'cpu' }), '--backend'), 'cpu');
  assert.equal(after(of({ memory: 'fit', maxVram: 6 }), '--max-vram'), '6');
  assert.equal(after(of({ threads: 8 }), '-t'), '8');
});

test('precision picks other files', () => {
  assert.equal(after(buildArgs(model('flux'), gen, { precision: 'q8', encoder: 'q8' }, pathOf), '--diffusion-model'), '/m/flux-2-klein-4b-Q8_0.gguf');
  assert.equal(after(buildArgs(model('flux'), gen, { precision: 'q8', encoder: 'q8' }, pathOf), '--llm'), '/m/Qwen3-4B-Q8_0.gguf');
  assert.equal(after(buildArgs(model('moss'), gen, { precision: 'full' }, pathOf), '--diffusion-model'), '/m/MOSS-Image-SFT-BF16.gguf');
});

test('an edit hands over the picture, and the parts that let the model look at it', () => {
  const qwen = buildArgs(model('qwen-turbo'), edit, {}, pathOf);
  assert.equal(after(qwen, '-r'), '/t/in.png');
  assert.equal(after(qwen, '--llm_vision'), '/m/mmproj-Qwen3VL-8B-Instruct-F16.gguf');
  assert.ok(!buildArgs(model('qwen-turbo'), gen, {}, pathOf).includes('--llm_vision'));
  const moss = buildArgs(model('moss'), edit, {}, pathOf);
  assert.equal(after(moss, '--lora-model-dir'), '/m');
  assert.equal(after(moss, '-p'), 'make it night<lora:armV5-moss-edit-lora:1.0>');
  assert.equal(after(moss, '--tokenizer'), '/m/tokenizer_qwen3.5.json');
  assert.ok(!buildArgs(model('flux'), edit, {}, pathOf).includes('--llm_vision'));
});

test('sizes are made to suit the model and the working size', () => {
  assert.deepEqual(fitSize(1280, 965, 32, 1024), { width: 1024, height: 768 });
  assert.deepEqual(fitSize(640, 480, 16, 1024), { width: 640, height: 480 });
  assert.deepEqual(fitSize(4000, 100, 16, 1024), { width: 1024, height: 64 });
  const args = buildArgs(model('qwen-turbo'), edit, { size: 768 }, pathOf);
  assert.deepEqual([after(args, '-W'), after(args, '-H')], ['768', '576']);
});

test('extra options are passed as they are, and never as one string', () => {
  assert.deepEqual(splitOptions(`--flash-attn on  --foo "a b" 'c d'`), ['--flash-attn', 'on', '--foo', 'a b', 'c d']);
  const args = buildArgs(model('flux'), gen, { extra: '--flash-attn on' }, pathOf);
  assert.equal(after(args, '--flash-attn'), 'on');
  assert.equal(args.at(-2), '-o');
});

test('settings out of range are put back in range', () => {
  const s = cleanSettings({ precision: 'q99', encoder: 'x', memory: 'moon', maxVram: -3, threads: 9999, size: 99999 });
  assert.deepEqual([s.precision, s.encoder, s.memory, s.maxVram, s.threads, s.size], ['q4', 'q4', 'fit', 0, 256, 2048]);
});

test('progress is read from the step counter, not from other numbers', () => {
  assert.equal(progressOf('  |====>     | 3/8 - 2.50s/it', 8), 3 / 8);
  assert.equal(progressOf('  |==========| 8/8 - 2.50s/it', 8), 1);
  assert.equal(progressOf('loading tensors 120/1933', 8), null);
  assert.equal(progressOf('[INFO ] flux compute buffer size: 650.00 MB', 8), null);
  assert.equal(progressOf('saved to /tmp/2026/12/01/out.png', 8), null);
  // Lines from a real run of FLUX.2 klein (4 steps).
  assert.equal(progressOf('  |============>                                     | 1/4 - 137.59s/it - ETA 06:52', 4), 0.25);
  assert.equal(progressOf('[V] conditioning cache stored (1/4) --- conditioning_cache.h:131', 4), null);
  assert.equal(progressOf('  |##################################################| 140/140 - 946.43MB/s', 4), null);
});
