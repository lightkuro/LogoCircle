/**
 * Test-only entry for e2e/photomix-extras.mjs. No page loads this file and the site's build
 * leaves it out: the test builds it on its own into dist/extras-harness/ and imports it on
 * /photo. It hands the test the module's interface, shows the list the way a Settings sheet
 * would, and runs the editor's built-in tools for comparison.
 */
import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import ExtrasList from './ExtrasList';
import * as api from './index';
import { inpaintRegion } from '../core/inpaint';

export { api };
export const lastRun = api.lastRun;

/** The editor's own Fill (PatchMatch, no model), run here on the page, to compare with Smart fill. */
export function builtInFill(image: ImageData, hole: Uint8Array): { data: ImageData; x: number; y: number } | null {
  const r = inpaintRegion(image.data, image.width, image.height, hole);
  return r ? { data: new ImageData(new Uint8ClampedArray(r.data), r.w, r.h), x: r.x, y: r.y } : null;
}

/** The editor's own Cut out (MagicTouch) for one tap, 0 to 1 across the photo, to compare with Select subject. */
export async function builtInCutOut(image: ImageData, x: number, y: number): Promise<{ mask: Uint8Array; w: number; h: number }> {
  const engine = await import('../ai/engine');
  await engine.load();
  engine.setImage('pcx-harness', image);
  return engine.segment('pcx-harness', [{ x, y }]);
}

let root: Root | null = null;

/** Show the list in a panel over the page. */
export function mount(): HTMLElement {
  let host = document.getElementById('pcx-harness');
  if (!host) {
    host = document.createElement('div');
    host.id = 'pcx-harness';
    host.style.cssText = 'position:fixed;inset:0;z-index:9999;display:grid;place-items:start center;padding:24px 12px;background:var(--bg);overflow:auto';
    const panel = document.createElement('div');
    panel.style.cssText = 'width:min(460px,100%);padding:18px;border-radius:20px;background:var(--surface-solid);box-shadow:var(--shadow-pop)';
    host.append(panel);
    document.body.append(host);
    root = createRoot(panel);
    root.render(createElement(ExtrasList));
  }
  return host;
}

export function unmount(): void {
  root?.unmount();
  root = null;
  document.getElementById('pcx-harness')?.remove();
}
