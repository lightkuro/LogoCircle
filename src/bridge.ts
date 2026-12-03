/**
 * The logos saved in LogoCircle, for PhotoCircle Mix.
 *
 * Mix has its own address, and a browser keeps each address's saved work to itself. So Mix
 * loads this page from LogoCircle's address in a frame nobody sees, and asks it: which logos
 * are there, and may I have this one. It answers Mix's own address and nobody else, and it can
 * only read: nothing here changes or deletes a logo.
 */
import { listDocs, loadDoc } from './store/persist';
import { originOf, siteOf } from './sites';

export type BridgeAsk = { lc: 'logos'; id: number; ask: 'list' } | { lc: 'logos'; id: number; ask: 'load'; logo: string };
export type BridgeAnswer = { lc: 'logos'; ready: true } | { lc: 'logos'; id: number; ok: boolean; answer?: unknown };

const site = siteOf(location.hostname);
/** The one address that is answered: Mix's, on this same site. Nothing at all where there is no split. */
const mix = site?.app === 'logo' && site.real ? originOf('mix', location, site.base) : null;

if (mix && window.parent !== window) {
  window.addEventListener('message', (e: MessageEvent<BridgeAsk>) => {
    const msg = e.data;
    if (e.origin !== mix || !msg || msg.lc !== 'logos' || typeof msg.id !== 'number') return;
    const reply = (answer: BridgeAnswer): void => (e.source as Window | null)?.postMessage(answer, { targetOrigin: mix });
    const work =
      msg.ask === 'list'
        ? listDocs().then((all) => all.map((d) => ({ id: d.id, name: d.name, thumb: d.thumb })))
        : msg.ask === 'load'
          ? loadDoc(String(msg.logo)).then((doc) => doc ?? null)
          : Promise.reject(new Error('unknown'));
    work.then(
      (answer) => reply({ lc: 'logos', id: msg.id, ok: true, answer }),
      () => reply({ lc: 'logos', id: msg.id, ok: false }),
    );
  });
  window.parent.postMessage({ lc: 'logos', ready: true } satisfies BridgeAnswer, mix);
}
