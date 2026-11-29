import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../styles/app.css';
import { PhotoMixShell } from './shell';

// After a new deploy an open tab may ask for a chunk that no longer exists: reload once.
window.addEventListener('vite:preloadError', () => {
  if (!sessionStorage.getItem('pm.reloaded')) {
    sessionStorage.setItem('pm.reloaded', '1');
    location.reload();
  }
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <PhotoMixShell />
  </StrictMode>,
);
