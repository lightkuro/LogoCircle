import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/app.css';
import { App } from './App';
import { useDoc } from './store/doc';
import { useUi } from './store/ui';
import { docToSvg } from './export/svg';
import { contentBBox } from './model/ops';
import { leaveIfMisplaced, onMixSite } from './sites';
import { CrashGuard } from './ui/CrashGuard';
import { BLANK_FLAG, reloadWith } from './ui/crashFlags';
import { reloadOnStaleChunk } from './ui/staleChunk';
import { settleAfterKeyboard } from './ui/keyboardSettle';
import { keepMenusOnScreen } from './ui/onScreen';

// Reached at an address that is not LogoCircle's own: go there instead of starting up here.
const leaving = leaveIfMisplaced('logo');

// Offline use. Never on PhotoCircle Mix's address: there the root is Mix's page, and this would answer it with LogoCircle.
if (!leaving && !onMixSite() && import.meta.env.PROD && 'serviceWorker' in navigator) {
  void import('virtual:pwa-register').then(({ registerSW }) => registerSW({ immediate: true }));
}

reloadOnStaleChunk('lc.reloaded');
settleAfterKeyboard();
keepMenusOnScreen();

// A small handle for end-to-end tests and for poking at a document from the console.
(window as unknown as { __lc: unknown }).__lc = {
  doc: () => useDoc.getState().doc,
  ui: () => useUi.getState(),
  commit: (doc: Parameters<ReturnType<typeof useDoc.getState>['commit']>[0]) => useDoc.getState().commit(doc),
  svg: (options?: Parameters<typeof docToSvg>[1]) => docToSvg(useDoc.getState().doc, options),
  box: () => contentBBox(useDoc.getState().doc),
};

if (!leaving)
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <CrashGuard app="LogoCircle" saved="Your logos are still saved on this device." fresh={{ label: 'Open a blank logo', run: () => reloadWith(BLANK_FLAG) }}>
        <App />
      </CrashGuard>
    </StrictMode>,
  );
