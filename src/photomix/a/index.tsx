import { logoHome } from '@/sites';
import { useEffect, useState, type ReactNode } from 'react';
import { Toaster } from 'sonner';
import { ImagePlus, LayoutGrid } from 'lucide-react';
import { useIsDark } from '@/store/settings';
import { useIsPhone } from '@/ui/primitives';
import { LogoMark } from '@/ui/icons';
import { Stage } from './Stage';
import { BottomBar, LayerColumn, TopBar, deleteLayer } from './Chrome';
import { ExportSheet, LogosSheet, MenuSheet, MixesSheet } from './Sheets';
import { listMixes, loadCurrent, startAutosave, type MixMeta, loadProject, switchTo } from './persist';
import { addPhotos } from './ops';
import { pickPhotos } from './files';
import { cancel, mix, open, redo, undo, useMix } from './store';
import { maskOf } from './bitmaps';
import { renderPicture } from './render';
import { loadSegmenter } from './segment';
import './style.css';

// A small handle for end-to-end tests and the console.
(window as unknown as { __pma: unknown }).__pma = {
  state: () => useMix.getState(),
  mask: (id: string) => maskOf(id),
  smartReady: () => loadSegmenter().then(() => true),
  pixel: (x: number, y: number) => [...renderPicture(useMix.getState().project!, 1).getContext('2d')!.getImageData(x, y, 1, 1).data],
};

/** Photo Mix, version A: cut out, combine and touch up photos, like Photoshop Mix did. */
export default function PhotoMixA({ switcher }: { switcher: ReactNode }) {
  const [loaded, setLoaded] = useState(false);
  const has = useMix((s) => !!s.project?.layers.length);
  const dark = useIsDark();
  const phone = useIsPhone();

  useEffect(() => {
    let stop = (): void => {};
    void loadCurrent()
      .catch(() => undefined)
      .then((p) => {
        open(p ?? null);
        setLoaded(true);
        stop = startAutosave();
      });
    return () => stop();
  }, []);

  // photos dropped or pasted anywhere
  useEffect(() => {
    const files = (list?: FileList | null): File[] => [...(list ?? [])].filter((f) => f.type.startsWith('image/'));
    const onPaste = (e: ClipboardEvent): void => {
      if (e.target instanceof HTMLInputElement) return;
      const f = files(e.clipboardData?.files);
      if (f.length) {
        e.preventDefault();
        void addPhotos(f);
      }
    };
    const onOver = (e: DragEvent): void => {
      if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
    };
    const onDrop = (e: DragEvent): void => {
      const f = files(e.dataTransfer?.files);
      if (!f.length) return;
      e.preventDefault();
      void addPhotos(f);
    };
    window.addEventListener('paste', onPaste);
    window.addEventListener('dragover', onOver);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('paste', onPaste);
      window.removeEventListener('dragover', onOver);
      window.removeEventListener('drop', onDrop);
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const t = e.target as HTMLElement;
      if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t.isContentEditable) return;
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key.toLowerCase();
      if (mod && k === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if (mod && k === 'y') {
        e.preventDefault();
        redo();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && mix().tool === 'move' && mix().selected) {
        e.preventDefault();
        deleteLayer(mix().selected!);
      } else if (e.key === 'Escape') {
        if (mix().tool === 'crop') useMix.setState({ tool: 'move', crop: null });
        else cancel();
      } else if (e.key === '[' || e.key === ']') {
        useMix.setState({ brush: Math.max(4, Math.min(120, Math.round(mix().brush * (e.key === ']' ? 1.2 : 1 / 1.2)))) });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="pma" data-phone={phone || undefined}>
      {loaded && has && <Stage />}
      {loaded && !has && <Empty />}
      <TopBar switcher={switcher} />
      {has && <LayerColumn />}
      {has && <BottomBar />}
      <Busy />
      <MenuSheet />
      <MixesSheet />
      <LogosSheet />
      <ExportSheet />
      <Toaster theme={dark ? 'dark' : 'light'} position="top-center" offset={72} mobileOffset={72} toastOptions={{ style: { borderRadius: 14 } }} />
    </div>
  );
}

function Busy() {
  const busy = useMix((s) => s.busy);
  if (!busy) return null;
  return (
    <div className="pma-busy glass" role="status" aria-live="polite">
      <span className="pma-spinner" aria-hidden />
      <span>{busy.label}…</span>
      {busy.progress !== undefined && (
        <span className="pma-progress" aria-label={`${Math.round(busy.progress * 100)}%`}>
          <span style={{ transform: `scaleX(${busy.progress})` }} />
        </span>
      )}
    </div>
  );
}

function Empty() {
  const [mixes, setMixes] = useState<MixMeta[]>([]);
  useEffect(() => {
    void listMixes().then(setMixes);
  }, []);
  return (
    <div className="pma-empty">
      <div className="pma-empty-card">
        <div className="pma-empty-art" aria-hidden>
          <span />
          <span />
          <span />
        </div>
        <h1>Photo Mix</h1>
        <p>Cut people and things out of photos, put them together, give them a look, and remove what you don&rsquo;t want. Your photos stay on this device.</p>
        <div className="pma-empty-actions">
          <button type="button" className="btn" data-variant="primary" data-size="lg" onClick={pickPhotos}>
            <ImagePlus /> Add photos
          </button>
          <button type="button" className="btn" data-size="lg" onClick={() => useMix.setState({ sheet: 'logos' })}>
            <LogoMark /> Add a logo
          </button>
        </div>
        <p className="pma-empty-note">Or drop or paste photos anywhere.</p>
        {mixes.length > 0 && (
          <div className="pma-recent">
            <div className="pma-recent-head">
              <span className="pma-label">Recent</span>
              <button type="button" className="chip" onClick={() => useMix.setState({ sheet: 'mixes' })}>
                <LayoutGrid /> All
              </button>
            </div>
            <div className="pma-recent-list scroll-x">
              {mixes.slice(0, 8).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className="pma-recent-item"
                  onClick={async () => {
                    const p = await loadProject(m.id);
                    if (p) await switchTo(p);
                  }}
                >
                  {m.thumb && <img src={m.thumb} alt="" draggable={false} />}
                  <span>{m.name || 'Untitled mix'}</span>
                </button>
              ))}
            </div>
          </div>
        )}
        <a className="pma-back" href={logoHome()}>
          Back to LogoCircle
        </a>
      </div>
    </div>
  );
}
