/**
 * Which way each tool works. The built-in ways are always there; a downloaded tool takes over
 * once it is installed and chosen in Settings. Nothing of the downloads is loaded unless one is chosen.
 */
import { fillProvider } from './extra';
import { mix, useMix, type Method } from './store';
import { autoProvider } from '../ui/Stage';

export type PackId = 'select-subject' | 'smart-fill' | 'subject-fine';

/** The pack behind each way to cut out. `best` is the desktop app's heavier tool. */
const SUBJECT: Record<Exclude<Method, 'built-in'>, 'select-subject' | 'subject-fine'> = { pack: 'select-subject', best: 'subject-fine' };

let watching = false;

const showProgress =
  (text: string) =>
  (fraction: number): void => {
    if (mix().busy) useMix.setState({ busy: { text, progress: fraction } });
  };

/** Point Auto cut-out, Fill and Expand at the built-in or the downloaded tool, as chosen and as installed. */
export async function syncTools(): Promise<void> {
  const s = mix();
  if (s.autoMethod === 'built-in' && s.fillMethod === 'built-in' && s.expandMethod === 'built-in') {
    autoProvider.find = null;
    fillProvider.fill = null;
    fillProvider.expand = null;
    return;
  }
  try {
    const extras = await import('../extras');
    if (!watching) {
      watching = true;
      extras.onPacksChanged(() => void syncTools());
    }
    const status = await extras.packStatus();
    const now = mix();
    const subject = now.autoMethod === 'built-in' ? null : SUBJECT[now.autoMethod];
    const filler = (method: Method, text: string) =>
      method !== 'built-in' && status['smart-fill']?.installed ? (image: ImageData, hole: Uint8Array) => extras.smartFill(image, hole, showProgress(text)) : null;
    autoProvider.find = subject && status[subject]?.installed ? (image) => extras.selectSubject(image, showProgress('Finding the subject…'), subject) : null;
    fillProvider.fill = filler(now.fillMethod, 'Filling…');
    fillProvider.expand = filler(now.expandMethod, 'Expanding…');
  } catch {
    autoProvider.find = null;
    fillProvider.fill = null;
    fillProvider.expand = null;
  }
}

/** Which downloads are installed? (Loads the downloads' code: call it from Settings, not at start.) */
export async function installed(): Promise<Record<PackId, boolean>> {
  const none = { 'select-subject': false, 'smart-fill': false, 'subject-fine': false };
  try {
    const status = await (await import('../extras')).packStatus();
    return { ...none, ...Object.fromEntries(Object.entries(status).map(([id, s]) => [id, !!s.installed])) };
  } catch {
    return none;
  }
}
