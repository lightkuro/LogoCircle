/**
 * Which way each tool works. The built-in ways are always there; a downloaded tool takes over
 * once it is installed and chosen in Settings. Nothing of the downloads is loaded unless one is chosen.
 */
import { fillProvider } from './extra';
import { mix, useMix } from './store';
import { autoProvider } from '../ui/Stage';

export type PackId = 'select-subject' | 'smart-fill';

let watching = false;

const showProgress =
  (text: string) =>
  (fraction: number): void => {
    if (mix().busy) useMix.setState({ busy: { text, progress: fraction } });
  };

/** Point Auto cut-out, Fill and Expand at the built-in or the downloaded tool, as chosen and as installed. */
export async function syncTools(): Promise<void> {
  const s = mix();
  if (s.autoMethod !== 'pack' && s.fillMethod !== 'pack' && s.expandMethod !== 'pack') {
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
    const subject = now.autoMethod === 'pack' && status['select-subject']?.installed;
    const filler = status['smart-fill']?.installed;
    autoProvider.find = subject ? (image) => extras.selectSubject(image, showProgress('Finding the subject…')) : null;
    fillProvider.fill = filler && now.fillMethod === 'pack' ? (image, hole) => extras.smartFill(image, hole, showProgress('Filling…')) : null;
    fillProvider.expand = filler && now.expandMethod === 'pack' ? (image, hole) => extras.smartFill(image, hole, showProgress('Expanding…')) : null;
  } catch {
    autoProvider.find = null;
    fillProvider.fill = null;
    fillProvider.expand = null;
  }
}

/** Is this download installed? (Loads the downloads' code: call it from Settings, not at start.) */
export async function installed(): Promise<Record<PackId, boolean>> {
  try {
    const status = await (await import('../extras')).packStatus();
    return { 'select-subject': !!status['select-subject']?.installed, 'smart-fill': !!status['smart-fill']?.installed };
  } catch {
    return { 'select-subject': false, 'smart-fill': false };
  }
}
