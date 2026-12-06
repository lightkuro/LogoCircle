/**
 * Which way each tool works. The built-in ways are always there; a downloaded tool takes over
 * once it is installed and chosen in Settings. Nothing of the downloads is loaded unless one is chosen.
 */
import { genReport, genStart } from './actions';
import { DESKTOP } from './desktop';
import { fillProvider } from './extra';
import { autoWay } from './autoWay';
import { mix, useMix, type Method } from './store';
import { autoProvider } from '../ui/Stage';

export type PackId = 'select-subject' | 'smart-fill' | 'subject-fine' | 'subject-ben3';

/** The pack behind each way to cut out. `best` and `ben3` are the desktop app's heavier tools. */
const SUBJECT: Record<Exclude<Method, 'built-in'>, 'select-subject' | 'subject-fine' | 'subject-ben3'> = { pack: 'select-subject', best: 'subject-fine', ben3: 'subject-ben3' };

export { autoWay };

let watching = false;

const showProgress =
  (text: string) =>
  (fraction: number): void => {
    if (mix().busy) useMix.setState({ busy: { text, progress: fraction } });
  };

/** Point Auto cut-out, Fill and Expand at the built-in or the downloaded tool, as chosen and as installed. */
export async function syncTools(): Promise<void> {
  const s = mix();
  // Generative fill (desktop app, turned on in the Fill or Crop panel) takes over from the other ways while it is on.
  const generative = DESKTOP && s.gen && s.genFill;
  const byWords = (expand: boolean) => async (image: ImageData, hole: Uint8Array) => {
    const gen = await genStart();
    return gen.fillByWords(image, hole, mix().genPrompt, genReport(expand ? 'Expanding…' : 'Filling…'), expand);
  };
  // In the desktop app, Auto cut-out with no way picked depends on what is downloaded, so look.
  const autoSettled = s.autoPicked || !DESKTOP;
  if (autoSettled && s.autoMethod === 'built-in' && s.fillMethod === 'built-in' && s.expandMethod === 'built-in') {
    autoProvider.find = null;
    fillProvider.fill = generative ? byWords(false) : null;
    fillProvider.expand = generative ? byWords(true) : null;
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
    const has = Object.fromEntries(Object.entries(status).map(([id, st]) => [id, !!st?.installed])) as Partial<Record<PackId, boolean>>;
    const auto = autoWay(now.autoPicked, now.autoMethod, DESKTOP, has);
    const subject = auto === 'built-in' ? null : SUBJECT[auto];
    const filler = (method: Method, text: string) =>
      method !== 'built-in' && status['smart-fill']?.installed ? (image: ImageData, hole: Uint8Array) => extras.smartFill(image, hole, showProgress(text)) : null;
    autoProvider.find = subject && status[subject]?.installed ? (image) => extras.selectSubject(image, showProgress('Finding the subject…'), subject) : null;
    fillProvider.fill = generative ? byWords(false) : filler(now.fillMethod, 'Filling…');
    fillProvider.expand = generative ? byWords(true) : filler(now.expandMethod, 'Expanding…');
  } catch {
    autoProvider.find = null;
    fillProvider.fill = generative ? byWords(false) : null;
    fillProvider.expand = generative ? byWords(true) : null;
  }
}

/** Which downloads are installed? (Loads the downloads' code: call it from Settings, not at start.) */
export async function installed(): Promise<Record<PackId, boolean>> {
  const none = { 'select-subject': false, 'smart-fill': false, 'subject-fine': false, 'subject-ben3': false };
  try {
    const status = await (await import('../extras')).packStatus();
    return { ...none, ...Object.fromEntries(Object.entries(status).map(([id, s]) => [id, !!s.installed])) };
  } catch {
    return none;
  }
}
