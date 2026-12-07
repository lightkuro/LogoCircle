import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../styles/app.css';
import { PhotoMixShell } from './shell';
import { leaveIfMisplaced, onMixSite } from '../sites';
import { CrashGuard } from '../ui/CrashGuard';
import { FRESH_FLAG, reloadWith } from '../ui/crashFlags';
import { reloadOnStaleChunk } from '../ui/staleChunk';
import { settleAfterKeyboard } from '../ui/keyboardSettle';
import { keepMenusOnScreen } from '../ui/onScreen';

// Reached at an address that is not Mix's own (LogoCircle's /photo, or another name for the site): go there.
const leaving = leaveIfMisplaced('mix');

if (onMixSite()) {
  // Mix's own address has nothing of LogoCircle's: not its offline worker (which would answer "/" with
  // LogoCircle), nor its home-screen name.
  void navigator.serviceWorker?.getRegistrations().then((all) => all.forEach((r) => void r.unregister()));
  document.querySelector('link[rel="manifest"]')?.remove();
}

reloadOnStaleChunk('pm.reloaded');
settleAfterKeyboard();
keepMenusOnScreen();

if (!leaving)
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <CrashGuard
        app="PhotoCircle Mix"
        saved={`Your mixes are still saved ${location.protocol === 'app:' ? 'on this computer' : 'in this browser'}.`}
        fresh={{ label: 'Go to the start screen', run: () => reloadWith(FRESH_FLAG) }}
      >
        <PhotoMixShell />
      </CrashGuard>
    </StrictMode>,
  );
