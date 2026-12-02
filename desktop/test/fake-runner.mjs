// Stands in for the generative runner (`sd-cli`) in tests: takes the same arguments, prints
// progress the same way, and writes a picture that shows which job it was asked to do, so a
// test can tell the app sent the right thing and used the answer the right way.
//
//   no picture given         → a flat blue picture of the size asked for
//   "…RGBA image…" (cut out) → the picture given, see-through outside a circle in the middle
//   "…red marked area…" or "…flat grey areas…" (fill, expand) → the picture given, green where it was marked
//   any other edit           → the picture given, with its colours inverted
//   words with FAIL          → fails, saying it ran out of memory
//   words with SLOW          → takes a second per step (to test Stop)
//
// FAKE_RUNNER_LOG: a file to append each run's arguments to, as a JSON line.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { deflateSync, inflateSync } from 'node:zlib';

const args = process.argv.slice(2);
const one = (name, fallback = '') => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const refs = args.flatMap((a, i) => (a === '-r' ? [args[i + 1]] : []));
const words = one('-p');
const W = Number(one('-W', '512'));
const H = Number(one('-H', '512'));
const steps = Number(one('--steps', '4'));
if (process.env.FAKE_RUNNER_LOG) appendFileSync(process.env.FAKE_RUNNER_LOG, `${JSON.stringify(args)}\n`);

function decode(file) {
  const b = readFileSync(file);
  let at = 8;
  let width = 0;
  let height = 0;
  let type = 6;
  const data = [];
  while (at < b.length) {
    const length = b.readUInt32BE(at);
    const name = b.toString('latin1', at + 4, at + 8);
    const body = b.subarray(at + 8, at + 8 + length);
    if (name === 'IHDR') [width, height, type] = [body.readUInt32BE(0), body.readUInt32BE(4), body[9]];
    if (name === 'IDAT') data.push(body);
    at += 12 + length;
  }
  const n = type === 6 ? 4 : 3;
  const raw = inflateSync(Buffer.concat(data));
  const stride = width * n;
  const px = Buffer.alloc(width * height * 4, 255);
  const line = Buffer.alloc(stride);
  const prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const v = raw[y * (stride + 1) + 1 + x];
      const a = x >= n ? line[x - n] : 0;
      const up = prev[x];
      const c = x >= n ? prev[x - n] : 0;
      const p = a + up - c;
      const paeth = Math.abs(p - a) <= Math.abs(p - up) && Math.abs(p - a) <= Math.abs(p - c) ? a : Math.abs(p - up) <= Math.abs(p - c) ? up : c;
      line[x] = (v + [0, a, up, (a + up) >> 1, paeth][f]) & 255;
    }
    for (let x = 0; x < width; x++) for (let k = 0; k < n; k++) px[(y * width + x) * 4 + k] = line[x * n + k];
    line.copy(prev);
  }
  return { width, height, px };
}

function encode(px, width, height) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) px.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  const table = [];
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  const crc = (b) => {
    let c = 0xffffffff;
    for (const v of b) c = table[(c ^ v) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (name, body) => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(body.length);
    const both = Buffer.concat([Buffer.from(name), body]);
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc(both));
    return Buffer.concat([head, both, tail]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

console.log('[INFO ] loading model');
if (/FAIL/.test(words)) {
  console.error('[ERROR] ggml_extend.hpp - failed to allocate buffer: out of memory');
  process.exit(1);
}
// As the real runner does: a bar of the same length before sampling (reading the picture in tiles), then the sampling itself.
if (refs.length) for (let i = 1; i <= steps; i++) process.stdout.write(`\r  |${'='.repeat(i)}| ${i}/${steps} - 0.01s/it`);
console.log('\n[I] sampling started: method=euler, steps=' + steps);
for (let i = 1; i <= steps; i++) {
  await sleep(/SLOW/.test(words) ? 1000 : Math.min(60, 500 / steps));
  process.stdout.write(`\r  |${'='.repeat(i)}${' '.repeat(steps - i)}| ${i}/${steps} - 0.10s/it`);
}
console.log('\n[I] sampling completed, taking 0.5s');

const out = Buffer.alloc(W * H * 4);
const from = refs.length ? decode(refs[0]) : null;
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const o = (y * W + x) * 4;
    let px = [40, 90, 220, 255];
    if (from) {
      const s = (Math.min(from.height - 1, Math.floor((y * from.height) / H)) * from.width + Math.min(from.width - 1, Math.floor((x * from.width) / W))) * 4;
      if (/RGBA image with transparency/.test(words)) {
        const inside = ((x - W / 2) / (W * 0.3)) ** 2 + ((y - H / 2) / (H * 0.3)) ** 2 <= 1;
        px = [from.px[s], from.px[s + 1], from.px[s + 2], inside ? 255 : 0];
      } else if (/red marked area|flat grey areas/.test(words)) {
        // As a real model does: the marked part is made anew (green here), the rest comes back as it was.
        const [r, g, b] = [from.px[s], from.px[s + 1], from.px[s + 2]];
        const marked = /red marked area/.test(words) ? r > 200 && g < 110 && b < 110 : Math.abs(r - 128) < 3 && Math.abs(g - 128) < 3 && Math.abs(b - 128) < 3;
        px = marked ? [0, 200, 0, 255] : [r, g, b, 255];
      } else px = [255 - from.px[s], 255 - from.px[s + 1], 255 - from.px[s + 2], 255];
    }
    out.set(px, o);
  }
}
writeFileSync(one('-o'), encode(out, W, H));
console.log('[INFO ] save result image');
