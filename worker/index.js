// In front of the static site: sends each name the site answers to on to the right address, and
// serves PhotoCircle Mix at the root of its own. Everything else is the files in ./dist as they are.
// It runs only for "/" and "/photo" (see run_worker_first in wrangler.jsonc); every other file is
// served without it.
import { redirectFor, siteOf } from '../src/sites.ts';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const to = redirectFor(url);
    // Temporary redirects while the split is new: a browser does not hold on to them.
    if (to) return Response.redirect(to, 302);
    // Mix's own address: its page is the root.
    if (siteOf(url.hostname)?.app === 'mix' && url.pathname === '/') return env.ASSETS.fetch(new Request(new URL(`/photo${url.search}`, url), request));
    return env.ASSETS.fetch(request);
  },
};
