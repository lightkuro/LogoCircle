// In front of the static site: sends each name the site answers to on to the right address, and
// serves PhotoCircle Mix at the root of its own. Everything else is the files in ./dist as they are.
// It runs for "/" and "/photo" (see run_worker_first in wrangler.jsonc) and for anything that is
// not a file of the site; every file that is there is served without it.
import { redirectFor, siteOf } from '../src/sites.ts';

/** A request for a page (someone following a link or typing an address), not for a file a page uses. */
function wantsPage(request, pathname) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return false;
  const mode = request.headers.get('Sec-Fetch-Mode');
  if (mode) return mode === 'navigate';
  // No hint from the browser: go by the address. A file has an ending, or is one of a release's files.
  return !pathname.startsWith('/assets/') && !/\.[a-z0-9]+$/i.test(pathname) && (request.headers.get('Accept') ?? '').includes('text/html');
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const to = redirectFor(url);
    // Temporary redirects while the split is new: a browser does not hold on to them.
    if (to) return Response.redirect(to, 302);
    // Mix's own address: its page is the root.
    if (siteOf(url.hostname)?.app === 'mix' && url.pathname === '/') return env.ASSETS.fetch(new Request(new URL(`/photo${url.search}`, url), request));
    const found = await env.ASSETS.fetch(request);
    if (found.status !== 404) return found;
    // Not a file of the site. An address with no page leads to the app at this address.
    if (wantsPage(request, url.pathname)) return Response.redirect(new URL('/', url).href, 302);
    // A file a page asked for, most often a script or stylesheet of a release that has since been
    // replaced. Say that it is gone, and that this answer is not to be kept: answered with the
    // page instead, a browser took the page for the script, kept it for a year, and showed nothing.
    return new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
  },
};
