import { useEffect, type ReactNode } from 'react';
import { exportImage } from './pixels/client';
import { addPhotos, boot, dismissNotice } from './state/actions';
import { ensureAsset, getCanvas } from './state/assets';
import { imageFiles } from './state/importers';
import { drawThumb } from './state/render';
import { currentDoc, mix, useMix } from './state/store';
import { Editor } from './ui/Editor';
import { Home } from './ui/Home';
import './styles.css';

/** Photos dropped anywhere on the page, or pasted, come in as layers (or start a project). */
function useDropAndPaste(): void {
  useEffect(() => {
    const hasFiles = (e: DragEvent): boolean => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files');
    let depth = 0;
    const enter = (e: DragEvent): void => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth++;
      useMix.setState({ dropping: true });
    };
    const over = (e: DragEvent): void => {
      if (hasFiles(e)) e.preventDefault();
    };
    const leave = (e: DragEvent): void => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) useMix.setState({ dropping: false });
    };
    const drop = (e: DragEvent): void => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      useMix.setState({ dropping: false });
      void addPhotos(imageFiles(e.dataTransfer?.files));
    };
    const paste = (e: ClipboardEvent): void => {
      if ((e.target as HTMLElement | null)?.closest?.('input, textarea, [contenteditable="true"]')) return;
      const files = imageFiles(e.clipboardData?.files).concat(e.clipboardData?.files.length ? [] : imageFiles(e.clipboardData?.items));
      if (files.length === 0) return;
      e.preventDefault();
      void addPhotos(files);
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    window.addEventListener('paste', paste);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
      window.removeEventListener('paste', paste);
    };
  }, []);
}

/** The line under the top bar: what is going on, or what just happened. */
function Messages({ hint }: { hint?: string | null }) {
  const busy = useMix((s) => s.busy);
  const notice = useMix((s) => s.notice);
  if (!busy && !notice && !hint) return null;
  return (
    <div className="hint-area pmb-msg" role="status">
      {busy ? (
        <div className="hint-pill glass" data-strong key="busy">
          <span className="pmb-spin" />
          {busy.text}
          {busy.progress !== undefined && (
            <span className="pmb-progress">
              <i style={{ transform: `scaleX(${Math.max(0.03, Math.min(1, busy.progress))})` }} />
            </span>
          )}
        </div>
      ) : notice ? (
        <div className="hint-pill glass rise-down" data-strong key={notice.id} onClick={notice.action ? undefined : dismissNotice}>
          {notice.text}
          {notice.action && (
            <button type="button" className="pmb-msg-action" onClick={notice.action.run}>
              {notice.action.label}
            </button>
          )}
        </div>
      ) : (
        <div className="hint-pill glass rise-down" data-hint key={hint}>
          {hint}
        </div>
      )}
    </div>
  );
}

/**
 * Photo Mix, version B: a few photos stacked as layers, each of which can be cut out,
 * blended, given a look, cleaned up and cropped. Everything runs on this device.
 */
export default function PhotoMixB({ switcher }: { switcher: ReactNode }) {
  const screen = useMix((s) => s.screen);
  const dropping = useMix((s) => s.dropping);
  useEffect(() => {
    void boot();
    // For the end-to-end script.
    (window as unknown as { __pmb?: unknown }).__pmb = { mix, doc: currentDoc, ensureAsset, getCanvas, drawThumb, exportImage };
  }, []);
  useDropAndPaste();
  return (
    <div className="pmb">
      {screen === 'loading' && <div className="pm-loading">Loading Photo Mix…</div>}
      {screen === 'home' && <Home switcher={switcher} messages={<Messages />} />}
      {screen === 'editor' && <Editor switcher={switcher} messages={(hint) => <Messages hint={hint} />} />}
      {dropping && <div className="pmb-veil">Drop photos to add them</div>}
    </div>
  );
}
