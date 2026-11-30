import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkBytes, sha256Hex } from './checksum';
import { PACKS, RUNTIME, VARIANTS, allFiles, packFiles, runtimeFiles } from './packs';
import {
  EMPTY_MANIFEST,
  PART_BYTES,
  SPLIT_OVER,
  allLocal,
  joinParts,
  joiner,
  outsideHost,
  parseManifest,
  partPath,
  partSizes,
  partSource,
  planParts,
  rangeHeader,
  type Manifest,
  type PinnedFile,
} from './parts';

const MiB = 1024 * 1024;
const sha = (c: string): string => c.repeat(64);
const file = (bytes: number, over: Partial<PinnedFile> = {}): PinnedFile => ({
  name: 'model.onnx',
  url: 'https://example.org/repo/resolve/abc123/model.onnx',
  bytes,
  sha256: sha('a'),
  parts: partSizes(bytes).map((_, i) => sha(String(i % 10))),
  ...over,
});

describe('cutting a file into parts', () => {
  it('leaves a file of up to 24 MiB whole', () => {
    expect(partSizes(0)).toEqual([0]);
    expect(partSizes(77024)).toEqual([77024]);
    expect(partSizes(SPLIT_OVER)).toEqual([24 * MiB]);
  });

  it('cuts anything larger into 8 MiB parts, the last one what is left', () => {
    expect(partSizes(SPLIT_OVER + 1)).toEqual([8 * MiB, 8 * MiB, 8 * MiB, 1]);
    expect(partSizes(32 * MiB)).toEqual([8 * MiB, 8 * MiB, 8 * MiB, 8 * MiB]);
    const sizes = partSizes(178648008);
    expect(sizes).toHaveLength(22);
    expect(sizes.reduce((a, b) => a + b, 0)).toBe(178648008);
    expect(Math.max(...sizes)).toBe(PART_BYTES);
  });

  it('keeps every part under the 25 MiB a deployed file may have', () => {
    for (const bytes of [1, SPLIT_OVER - 1, SPLIT_OVER, SPLIT_OVER + 1, 100 * MiB + 7, 1024 * MiB]) expect(Math.max(...partSizes(bytes))).toBeLessThan(25 * MiB);
  });

  it('refuses sizes that are not whole and not negative', () => {
    expect(() => partSizes(-1)).toThrow();
    expect(() => partSizes(1.5)).toThrow();
  });

  it('plans parts with their place in the file and their hash', () => {
    const f = file(20 * MiB + 5 + SPLIT_OVER);
    const parts = planParts(f);
    expect(parts.map((p) => p.start)).toEqual([0, 8 * MiB, 16 * MiB, 24 * MiB, 32 * MiB, 40 * MiB]);
    expect(parts[5]).toEqual({ index: 5, start: 40 * MiB, bytes: 4 * MiB + 5, sha256: f.parts[5] });
    expect(rangeHeader(parts[1])).toBe(`bytes=${8 * MiB}-${16 * MiB - 1}`);
    expect(rangeHeader(parts[5])).toBe(`bytes=${40 * MiB}-${44 * MiB + 4}`);
  });

  it('refuses a pin whose part hashes do not match its size', () => {
    expect(() => planParts(file(30 * MiB, { parts: [sha('a')] }))).toThrow(/part hashes/);
  });

  it('names parts by folder, file, hash and number', () => {
    expect(partPath('smart-fill', file(1, { sha256: '4e3b78a253eb' + 'f'.repeat(52) }), 3)).toBe('smart-fill/model.onnx.4e3b78a253eb.p03');
  });
});

describe('putting parts back together', () => {
  it('joins parts in order', () => {
    expect([...joinParts([new Uint8Array([1, 2]), new Uint8Array([3]), new Uint8Array([4, 5])], 5)]).toEqual([1, 2, 3, 4, 5]);
  });

  it('refuses a total that is not the pinned size', () => {
    expect(() => joinParts([new Uint8Array(3)], 4)).toThrow(/expected 4/);
    expect(() => joinParts([new Uint8Array(3), new Uint8Array(3)], 4)).toThrow(/more than/);
    const j = joiner(2);
    j.add([9]);
    expect(() => j.done()).toThrow(/joined 1 bytes/);
  });

  it('gives back the same bytes after cutting and joining, with matching checksums', async () => {
    const whole = new Uint8Array(1000);
    for (let i = 0; i < whole.length; i++) whole[i] = (i * 31 + 7) & 255;
    const cuts = [0, 300, 301, 999, 1000];
    const pieces = cuts.slice(1).map((end, i) => whole.slice(cuts[i], end));
    const joined = joinParts(pieces, 1000);
    expect(await sha256Hex(joined)).toBe(await sha256Hex(whole));
    for (const piece of pieces) expect(await checkBytes(piece, { bytes: piece.length, sha256: await sha256Hex(piece) })).toBeNull();
  });
});

describe('checksums', () => {
  it('hashes as SHA-256', async () => {
    expect(await sha256Hex(new TextEncoder().encode('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(await sha256Hex(new Uint8Array(0))).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  });

  it('tells a wrong size from a wrong content', async () => {
    const data = new TextEncoder().encode('abc');
    const pin = { bytes: 3, sha256: 'BA7816BF8F01CFEA414140DE5DAE2223B00361A396177A9CB410FF61F20015AD' };
    expect(await checkBytes(data, pin)).toBeNull();
    expect(await checkBytes(data.subarray(0, 2), pin)).toBe('size');
    expect(await checkBytes(new TextEncoder().encode('abd'), pin)).toBe('checksum');
  });

  it('notices one flipped bit', async () => {
    const data = new Uint8Array(4096).fill(7);
    const pin = { bytes: data.length, sha256: await sha256Hex(data) };
    data[2048] ^= 1;
    expect(await checkBytes(data, pin)).toBe('checksum');
  });
});

describe('the list of files on this site', () => {
  it('reads what the build wrote', () => {
    const m = parseManifest({ v: 1, files: { [sha('a')]: ['smart-fill/lama.onnx.aaaaaaaaaaaa.p00', 'smart-fill/lama.onnx.aaaaaaaaaaaa.p01'] } });
    expect(m.files[sha('a')]).toHaveLength(2);
  });

  it('treats anything unexpected as an empty list', () => {
    for (const bad of [null, undefined, 'x', 3, [], {}, { v: 2, files: {} }, { v: 1 }, { v: 1, files: 'no' }]) expect(parseManifest(bad)).toEqual(EMPTY_MANIFEST);
  });

  it('drops entries that are not a hash with plain paths under the extras folder', () => {
    const m = parseManifest({
      v: 1,
      files: {
        short: ['a/b.p00'],
        [sha('b')]: ['../secret'],
        [sha('c')]: ['https://elsewhere.example/x.p00'],
        [sha('d')]: ['/absolute/x.p00'],
        [sha('e')]: 'a/b.p00',
        [sha('f')]: ['a/../b.p00'],
        [sha('0')]: ['ok/file.onnx.000000000000.p00'],
      },
    });
    expect(Object.keys(m.files)).toEqual([sha('0')]);
  });
});

describe('where a part comes from', () => {
  const big = file(30 * MiB);
  const small = file(5 * MiB, { sha256: sha('b') });
  const local: Manifest = { v: 1, files: { [big.sha256]: ['p/m.p00', 'p/m.p01', 'p/m.p02', 'p/m.p03'], [small.sha256]: ['p/s.p00'] } };

  it('is this site when the build put the whole file here', () => {
    expect(partSource(big, planParts(big)[2], local, '/photomix/extras/')).toEqual({ url: '/photomix/extras/p/m.p02', local: true });
    expect(allLocal([big, small], local)).toBe(true);
    expect(outsideHost([big, small], local)).toBeNull();
  });

  it('is the pinned source otherwise, asked for just that part', () => {
    expect(partSource(big, planParts(big)[3], EMPTY_MANIFEST, '/photomix/extras/')).toEqual({ url: big.url, range: `bytes=${24 * MiB}-${30 * MiB - 1}`, local: false });
    expect(allLocal([big], EMPTY_MANIFEST)).toBe(false);
    expect(outsideHost([small, big], { v: 1, files: { [small.sha256]: ['p/s.p00'] } })).toBe('example.org');
  });

  it('fetches a file that is not cut whole, without a range', () => {
    expect(partSource(small, planParts(small)[0], EMPTY_MANIFEST, '/x/')).toEqual({ url: small.url, local: false });
  });

  it('does not trust a list with the wrong number of parts', () => {
    const half: Manifest = { v: 1, files: { [big.sha256]: ['p/m.p00'] } };
    expect(partSource(big, planParts(big)[0], half, '/x/')?.local).toBe(false);
    expect(allLocal([big], half)).toBe(false);
  });

  it('has nowhere to go for a file with no source that this site lacks', () => {
    const runtimeOnly = file(1000, { url: undefined });
    expect(partSource(runtimeOnly, planParts(runtimeOnly)[0], EMPTY_MANIFEST, '/x/')).toBeNull();
    expect(outsideHost([runtimeOnly], EMPTY_MANIFEST)).toBeNull();
  });
});

describe('the pins in packs.json', () => {
  it('list a hash for every part of every file', () => {
    for (const f of allFiles()) {
      expect(f.sha256, f.name).toMatch(/^[0-9a-f]{64}$/);
      expect(f.parts, f.name).toHaveLength(partSizes(f.bytes).length);
      for (const p of f.parts) expect(p, f.name).toMatch(/^[0-9a-f]{64}$/);
      if (f.parts.length === 1) expect(f.parts[0], f.name).toBe(f.sha256);
    }
  });

  it('pin every pack to an exact revision of its source', () => {
    for (const pack of PACKS) {
      for (const f of packFiles(pack.id)) expect(f.url, f.name).toMatch(/^https:\/\/huggingface\.co\/[^/]+\/[^/]+\/resolve\/[0-9a-f]{40}\//);
      expect(pack.bytes).toBe(packFiles(pack.id).reduce((n, f) => n + f.bytes, 0));
      expect(pack.licence).toBe('Apache-2.0');
    }
  });

  it('pin the runtime to the installed package, script first, then its WebAssembly', () => {
    const pkg = JSON.parse(readFileSync(new URL('../../../../package.json', import.meta.url), 'utf8')) as { dependencies: Record<string, string> };
    expect(pkg.dependencies['onnxruntime-web']).toBe(RUNTIME.version);
    for (const v of VARIANTS) {
      const [script, wasm] = runtimeFiles(v);
      expect(script.name).toMatch(/\.mjs$/);
      expect(wasm.name).toMatch(/\.wasm$/);
      expect(RUNTIME.bytes[v]).toBe(script.bytes + wasm.bytes);
    }
  });

  it('are cut by the build script exactly as planned here', () => {
    const script = readFileSync(new URL('../../../../scripts/fetch-extras.mjs', import.meta.url), 'utf8');
    expect(script).toContain('const SPLIT_OVER = 24 * 1024 * 1024;');
    expect(script).toContain('const PART_BYTES = 8 * 1024 * 1024;');
    expect(script).toContain("`${folder}/${file.name}.${file.sha256.slice(0, 12)}.p${String(i).padStart(2, '0')}`");
  });
});
