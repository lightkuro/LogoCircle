import { describe, expect, it } from 'vitest';
import { originOf, redirectFor, siteOf } from './sites';

const url = (s: string): URL => new URL(s);

describe('which app an address is', () => {
  it('knows the two real addresses and the other names for them', () => {
    expect(siteOf('logo.kurolight.dev')).toEqual({ app: 'logo', base: 'kurolight.dev', real: true });
    expect(siteOf('mix.kurolight.dev')).toEqual({ app: 'mix', base: 'kurolight.dev', real: true });
    expect(siteOf('logocircle.kurolight.dev')).toEqual({ app: 'logo', base: 'kurolight.dev', real: false });
    for (const name of ['photo', 'photos', 'photocircle']) expect(siteOf(`${name}.kurolight.dev`)).toEqual({ app: 'mix', base: 'kurolight.dev', real: false });
    expect(siteOf('MIX.kurolight.dev')?.app).toBe('mix');
  });

  it('leaves every other address alone', () => {
    // A preview address begins with the Worker's name, the desktop app's with "mix": neither is the split site.
    for (const host of ['localhost', '127.0.0.1', 'mix', 'logocircle.someone.workers.dev', 'photo.example.com', 'kurolight.dev', 'www.kurolight.dev', 'photo.localhost'])
      expect(siteOf(host)).toBeNull();
    expect(siteOf('photo.kuro.localhost')?.app).toBe('mix');
  });
});

describe('where a request is sent', () => {
  it('serves each app at the root of its own address', () => {
    expect(redirectFor(url('https://logo.kurolight.dev/'))).toBeNull();
    expect(redirectFor(url('https://mix.kurolight.dev/'))).toBeNull();
    expect(redirectFor(url('https://mix.kurolight.dev/?v=a'))).toBeNull();
    expect(redirectFor(url('https://logo.kurolight.dev/privacy'))).toBeNull();
    expect(redirectFor(url('https://mix.kurolight.dev/assets/x.js'))).toBeNull();
  });

  it('sends the old place of Mix, and every other name, on', () => {
    expect(redirectFor(url('https://logo.kurolight.dev/photo'))).toBe('https://mix.kurolight.dev/');
    expect(redirectFor(url('https://logo.kurolight.dev/photo?v=b'))).toBe('https://mix.kurolight.dev/?v=b');
    expect(redirectFor(url('https://mix.kurolight.dev/photo/'))).toBe('https://mix.kurolight.dev/');
    expect(redirectFor(url('https://photo.kurolight.dev/'))).toBe('https://mix.kurolight.dev/');
    expect(redirectFor(url('https://photo.kurolight.dev/assets/x.js?y=1'))).toBe('https://mix.kurolight.dev/assets/x.js?y=1');
    expect(redirectFor(url('https://photos.kurolight.dev/?v=a'))).toBe('https://mix.kurolight.dev/?v=a');
    expect(redirectFor(url('https://photocircle.kurolight.dev/photo'))).toBe('https://mix.kurolight.dev/');
    expect(redirectFor(url('https://logocircle.kurolight.dev/privacy?x=1'))).toBe('https://logo.kurolight.dev/privacy?x=1');
  });

  it('does nothing where there is no split, and keeps a test port', () => {
    expect(redirectFor(url('http://localhost:4173/photo'))).toBeNull();
    expect(redirectFor(url('https://logocircle.someone.workers.dev/photo'))).toBeNull();
    expect(redirectFor(url('http://logo.kuro.localhost:8797/photo'))).toBe('http://mix.kuro.localhost:8797/');
    expect(originOf('logo', url('http://mix.kuro.localhost:8797/'), 'kuro.localhost')).toBe('http://logo.kuro.localhost:8797');
  });
});
