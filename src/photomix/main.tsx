import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../styles/app.css';
import { PhotoMixShell } from './shell';
import { leaveIfMisplaced, onMixSite } from '../sites';

// Reached at an address that is not Mix's own (LogoCircle's /photo, or another name for the site): go there.
const leaving = leaveIfMisplaced('mix');

if (onMixSite()) {
  // Mix's own address has nothing of LogoCircle's: not its offline worker (which would answer "/" with
  // LogoCircle), nor its home-screen name.
  void navigator.serviceWorker?.getRegistrations().then((all) => all.forEach((r) => void r.unregister()));
  document.querySelector('link[rel="manifest"]')?.remove();
}

// After a new deploy an open tab may ask for a chunk that no longer exists: reload once.
window.addEventListener('vite:preloadError', () => {
  if (!sessionStorage.getItem('pm.reloaded')) {
    sessionStorage.setItem('pm.reloaded', '1');
    location.reload();
  }
});

if (!leaving)
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <PhotoMixShell />
    </StrictMode>,
  );
