/**
 * LogoCircle's saved logos, from wherever Mix is running. On the one-address site (and in the
 * desktop app) they are in this page's own storage. On Mix's own address they belong to
 * LogoCircle's address, and are asked for through a frame nobody sees (src/bridge.ts).
 */
import type { BridgeAnswer, BridgeAsk } from '@/bridge';
import type { Doc as LogoDoc } from '@/model/types';
import { logoHome, onMixSite } from '@/sites';

export interface LogoChoice {
  id: string;
  name: string;
  /** SVG markup of a small preview. */
  thumb: string;
}

/** How long LogoCircle's address gets to answer before the logos count as out of reach. */
const WAIT_MS = 8000;

let frame: Promise<Window> | null = null;
let seq = 0;
const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

function open(): Promise<Window> {
  if (frame) return frame;
  const home = new URL(logoHome());
  frame = new Promise<Window>((resolve, reject) => {
    const el = document.createElement('iframe');
    el.hidden = true;
    el.title = 'LogoCircle';
    el.setAttribute('aria-hidden', 'true');
    const timer = setTimeout(() => reject(new Error('LogoCircle did not answer')), WAIT_MS);
    window.addEventListener('message', (e: MessageEvent<BridgeAnswer>) => {
      const msg = e.data;
      if (e.origin !== home.origin || !msg || msg.lc !== 'logos') return;
      if ('ready' in msg) {
        clearTimeout(timer);
        return resolve(el.contentWindow!);
      }
      const w = waiting.get(msg.id);
      if (!w) return;
      waiting.delete(msg.id);
      if (msg.ok) w.resolve(msg.answer);
      else w.reject(new Error('LogoCircle could not read that'));
    });
    el.src = new URL('/bridge', home).href;
    document.body.appendChild(el);
  });
  // A failed try is not kept: the next one starts again.
  frame.catch(() => (frame = null));
  return frame;
}

async function ask<T>(msg: { ask: 'list' } | { ask: 'load'; logo: string }): Promise<T> {
  const win = await open();
  const id = ++seq;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      waiting.delete(id);
      reject(new Error('LogoCircle did not answer'));
    }, WAIT_MS);
    waiting.set(id, {
      resolve: (v) => (clearTimeout(timer), resolve(v as T)),
      reject: (e) => (clearTimeout(timer), reject(e)),
    });
    win.postMessage({ lc: 'logos', id, ...msg } as BridgeAsk, new URL(logoHome()).origin);
  });
}

/** The logos saved in LogoCircle on this device. Rejects when they are out of reach (Mix's own address, and LogoCircle's did not answer). */
export async function listLogos(): Promise<LogoChoice[]> {
  if (onMixSite()) return (await ask<LogoChoice[]>({ ask: 'list' })).map((d) => ({ id: d.id, name: d.name || 'Untitled', thumb: d.thumb }));
  const { listDocs } = await import('@/store/persist');
  return (await listDocs()).map((d) => ({ id: d.id, name: d.name || 'Untitled', thumb: d.thumb }));
}

/** One saved logo, whole. */
export async function loadLogo(id: string): Promise<LogoDoc | undefined> {
  if (onMixSite()) return (await ask<LogoDoc | null>({ ask: 'load', logo: id })) ?? undefined;
  const { loadDoc } = await import('@/store/persist');
  return loadDoc(id);
}
