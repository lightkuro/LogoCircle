// The parts of updates.js that need no app: which release counts, and which file is this system's.
//   node --test test/updates.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { installerSuffix, newer, pickRelease } from '../src/updates.js';

const asset = (name, extra = {}) => ({ name, size: 10, browser_download_url: `https://github.com/lightkuro/LogoCircle/releases/download/x/${name}`, ...extra });
const release = (tag, extra = {}) => ({
  tag_name: tag,
  draft: false,
  prerelease: false,
  html_url: `https://example.test/${tag}`,
  assets: [asset(`PhotoCircle-Mix-${tag}-win-x64.exe`), asset(`PhotoCircle-Mix-${tag}-linux-amd64.deb`)],
  ...extra,
});

test('compares versions by number, not by text', () => {
  assert.equal(newer('0.10.0', '0.9.9'), true);
  assert.equal(newer('1.0.0', '0.99.99'), true);
  assert.equal(newer('0.1.0', '0.1.0'), false);
  assert.equal(newer('0.1.0', '0.1.1'), false);
});

test('knows each system’s installer', () => {
  assert.equal(installerSuffix('win32', 'x64', false), '-win-x64.exe');
  assert.equal(installerSuffix('win32', 'arm64', false), '-win-x64.exe');
  assert.equal(installerSuffix('darwin', 'arm64', false), '-mac-arm64.dmg');
  assert.equal(installerSuffix('darwin', 'x64', false), '-mac-x64.dmg');
  assert.equal(installerSuffix('linux', 'x64', true), '-linux-x86_64.AppImage');
  assert.equal(installerSuffix('linux', 'x64', false), '-linux-amd64.deb');
});

test('picks the newest published desktop release, whatever the order', () => {
  const list = [release('desktop-v0.2.0'), release('desktop-v0.10.0'), release('desktop-v0.3.0')];
  assert.equal(pickRelease(list, '-win-x64.exe').version, '0.10.0');
});

test('ignores drafts, pre-releases and releases of anything else', () => {
  const list = [release('desktop-v9.0.0', { draft: true }), release('desktop-v8.0.0', { prerelease: true }), release('v7.0.0'), release('desktop-v6.0.0-beta'), release('desktop-v0.2.0')];
  assert.equal(pickRelease(list, '-win-x64.exe').version, '0.2.0');
  assert.equal(pickRelease([release('v1.0.0')], '-win-x64.exe'), null);
  assert.equal(pickRelease({ message: 'rate limited' }, '-win-x64.exe'), null);
});

test('reads the installer’s size and SHA-256, and says when this system has none', () => {
  const sha = 'a'.repeat(64);
  const list = [release('desktop-v0.2.0', { assets: [asset('PhotoCircle-Mix-0.2.0-win-x64.exe', { size: 123, digest: `sha256:${sha}` })] })];
  assert.deepEqual(pickRelease(list, '-win-x64.exe').asset, {
    name: 'PhotoCircle-Mix-0.2.0-win-x64.exe',
    bytes: 123,
    url: 'https://github.com/lightkuro/LogoCircle/releases/download/x/PhotoCircle-Mix-0.2.0-win-x64.exe',
    sha256: sha,
  });
  assert.equal(pickRelease(list, '-mac-arm64.dmg').asset, null);
});

test('never takes a folder from an installer’s name', () => {
  const list = [release('desktop-v0.2.0', { assets: [asset('../../evil-win-x64.exe')] })];
  assert.equal(pickRelease(list, '-win-x64.exe').asset.name, 'evil-win-x64.exe');
});
