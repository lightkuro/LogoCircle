/**
 * LogoCircle and PhotoCircle Mix live at two addresses of one site: logo.<base> and mix.<base>.
 * A browser keeps each address's saved work apart, so each app has exactly one real address;
 * the other names that reach the site are sent on to it.
 *
 * This file is used by the pages and by the Worker in front of them (worker/index.js), so it
 * touches nothing that only a browser has until one of the page helpers is called.
 *
 * Anywhere else (a preview address, localhost, the desktop app) there is no split: both apps
 * are served from the one address, Mix at /photo, as before.
 */
export type App = 'logo' | 'mix';

/** The first part of each app's address, the real one first, then the other names for it. */
const NAMES: Record<App, string[]> = { logo: ['logo', 'logocircle'], mix: ['mix', 'photo', 'photos', 'photocircle'] };

/** The sites the split applies to. `*.localhost` is for tests: logo.kuro.localhost and mix.kuro.localhost. */
const isBase = (base: string): boolean => base === 'kurolight.dev' || (base.endsWith('.localhost') && base !== '.localhost');

export interface Site {
  app: App;
  /** What follows the first part of the address: kurolight.dev. */
  base: string;
  /** False for a name that only leads to the real address. */
  real: boolean;
}

/** Which app an address belongs to, or null where there is no split. */
export function siteOf(hostname: string): Site | null {
  const dot = hostname.indexOf('.');
  if (dot < 1) return null;
  const name = hostname.slice(0, dot).toLowerCase();
  const base = hostname.slice(dot + 1).toLowerCase();
  if (!isBase(base)) return null;
  for (const app of ['logo', 'mix'] as const) {
    const at = NAMES[app].indexOf(name);
    if (at >= 0) return { app, base, real: at === 0 };
  }
  return null;
}

/** An app's real address, with the scheme and port of the address it is being worked out from (a port only in tests). */
export function originOf(app: App, from: { protocol: string; port: string }, base: string): string {
  return `${from.protocol}//${NAMES[app][0]}.${base}${from.port ? `:${from.port}` : ''}`;
}

const isMixPage = (pathname: string): boolean => pathname === '/photo' || pathname === '/photo/';

/**
 * Where a request for `url` should be sent instead, or null to serve it as asked. Mix's page is
 * the root of its own address; on LogoCircle's it is not there at all.
 */
export function redirectFor(url: { hostname: string; protocol: string; port: string; pathname: string; search: string }): string | null {
  const site = siteOf(url.hostname);
  if (!site) return null;
  const mix = originOf('mix', url, site.base);
  if (isMixPage(url.pathname)) return `${mix}/${url.search}`;
  if (!site.real) return `${originOf(site.app, url, site.base)}${url.pathname}${url.search}`;
  return null;
}

// --- For the pages -------------------------------------------------------------------------------

const here = (): Site | null => (typeof location === 'undefined' ? null : siteOf(location.hostname));

/** True when this page is on Mix's own address, where LogoCircle's saved logos are not in reach directly. */
export const onMixSite = (): boolean => here()?.app === 'mix';

/** LogoCircle's address from here. */
export function logoHome(): string {
  const site = here();
  return site ? `${originOf('logo', location, site.base)}/` : '/';
}

/** PhotoCircle Mix's address from here. `search` is a query to carry, such as `?v=a`. */
export function mixHome(search = ''): string {
  const site = here();
  return site ? `${originOf('mix', location, site.base)}/${search}` : `/photo${search}`;
}

/**
 * Go to the other app, once `save` has stored what is on screen, or after `wait` ms if it has not
 * finished by then. Going must never depend on the save: storage that does not answer (it happens,
 * on phones above all, to a page that was put aside and brought back) left the menu's button doing
 * nothing at all. Each app also saves by itself when its page is left.
 */
export function goWhenSaved(to: string, save: () => Promise<unknown>, wait = 1500): void {
  let gone = false;
  const go = (): void => {
    if (gone) return;
    gone = true;
    location.assign(to);
  };
  setTimeout(go, wait);
  try {
    void save().then(go, go);
  } catch {
    go();
  }
}

/**
 * Called first thing by each app's page. If the page has been reached at an address that is not
 * the app's own (the Worker normally sees to that, but a page can also arrive from a cache or a
 * fallback), go to the right one and say so, so the page does not start up for nothing.
 */
export function leaveIfMisplaced(app: App): boolean {
  const site = here();
  if (!site) return false;
  const to = site.app !== app ? (app === 'mix' ? mixHome(location.search) : mixHome()) : redirectFor(location);
  if (!to || to === location.href) return false;
  location.replace(to);
  return true;
}
