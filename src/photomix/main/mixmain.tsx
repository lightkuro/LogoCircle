import { useEffect, type ReactNode } from 'react';
import { exportImage } from './pixels/client';
import { addPhotos, boot, dismissNotice, editLayer, select } from './state/actions';
import { ensureAsset, getCanvas } from './state/assets';
import { imageFiles } from './state/importers';
import { drawThumb } from './state/render';
import { currentDoc, mix, useMix } from './state/store';
import { fillProvider } from './state/extra';
import { syncTools } from './state/tools';
import { autoProvider } from './ui/Stage';
import { ContextMenu } from '@/ui/ContextMenu';
import { Editor } from './ui/Editor';
import { Library, Start } from './ui/Home';
import { BlankSheet, ExportSheet, LogoSheet, MenuSheet, SettingsSheet } from './ui/Sheets';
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
  const anywhere = useMix((s) => s.moveAnywhere);
  if (!busy && !notice && !hint) return null;
  return (
    <div className="hint-area pmm-msg" role="status">
      {busy ? (
        <div className="hint-pill glass" data-strong key="busy">
          <span className="pmm-spin" />
          {busy.text}
          {busy.progress !== undefined && (
            <span className="pmm-progress">
              <i style={{ transform: `scaleX(${Math.max(0.03, Math.min(1, busy.progress))})` }} />
            </span>
          )}
          {busy.stop && (
            <button type="button" className="pmm-msg-action" onClick={busy.stop}>
              Stop
            </button>
          )}
        </div>
      ) : notice ? (
        <div className="hint-pill glass rise-down" data-strong key={notice.id} onClick={notice.action ? undefined : dismissNotice}>
          {notice.text}
          {notice.action && (
            <button type="button" className="pmm-msg-action" onClick={notice.action.run}>
              {notice.action.label}
            </button>
          )}
        </div>
      ) : (
        <div className="hint-pill glass rise-down" data-hint key={hint}>
          {/* A tool's name comes first, parted from its line by a tab. */}
          {hint?.includes('\t') ? (
            <>
              <b data-alone={!hint.split('\t')[1] || undefined}>{hint.split('\t')[0]}</b>
              {hint.split('\t')[1]}
            </>
          ) : (
            hint
          )}
          {anywhere && (
            <button type="button" className="pmm-msg-action" onClick={() => useMix.setState({ moveAnywhere: false })}>
              Stop
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * PhotoCircle Mix, the main version: a few photos stacked as layers, each of which can be cut
 * out, blended, given a look, cleaned up and cropped. Everything runs on this device.
 * It grew out of version B (its engine and layout) with what was liked in version A. Those two
 * are still at /photo?v=a and /photo?v=b; this version no longer shows the switch between them.
 */
export default function PhotoCircleMix(_: { switcher: ReactNode }) {
  const screen = useMix((s) => s.screen);
  const dropping = useMix((s) => s.dropping);
  useEffect(() => {
    void boot();
    // A downloaded tool chosen on an earlier visit takes its place again.
    void syncTools();
    // For the end-to-end script.
    (window as unknown as { __pcm?: unknown }).__pcm = {
      mix,
      doc: currentDoc,
      ensureAsset,
      getCanvas,
      drawThumb,
      exportImage,
      set: useMix.setState,
      select,
      editLayer,
      tools: () => ({ auto: !!autoProvider.find, fill: !!fillProvider.fill, expand: !!fillProvider.expand }),
    };
  }, []);
  useDropAndPaste();
  // What the last action came from. Things that slide in for a click or a tap appear at once for a key:
  // a key is pressed many times a minute, and its result should be there the moment it is.
  useEffect(() => {
    const root = document.documentElement;
    const keys = (e: KeyboardEvent): void => {
      if (!e.metaKey && !e.ctrlKey && !e.altKey) root.dataset.by = 'keys';
    };
    const pointer = (): void => void (root.dataset.by = 'pointer');
    window.addEventListener('keydown', keys, true);
    window.addEventListener('pointerdown', pointer, true);
    return () => {
      window.removeEventListener('keydown', keys, true);
      window.removeEventListener('pointerdown', pointer, true);
      delete root.dataset.by;
    };
  }, []);
  return (
    <div className="pmm">
      {screen === 'loading' && <div className="pm-loading">Loading PhotoCircle Mix…</div>}
      {screen === 'start' && <Start messages={<Messages />} />}
      {screen === 'library' && <Library messages={<Messages />} />}
      {screen === 'editor' && <Editor messages={(hint) => <Messages hint={hint} />} />}
      <MenuSheet />
      <SettingsSheet />
      <ExportSheet />
      <LogoSheet />
      <BlankSheet />
      <ContextMenu />
      {dropping && <div className="pmm-veil">Drop photos to add them</div>}
    </div>
  );
}
