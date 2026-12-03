/** The two panels that open over the editor: saving the picture, and picking a logo. */
import { logoHome } from '@/sites';
import { useEffect, useRef, useState } from 'react';
import { Download, Share } from 'lucide-react';
import { Segmented, Sheet, Slider } from '@/ui/primitives';
import { addLogo, notify } from '../state/actions';
import { canShare, download, exportSize, renderFile, share, type Format } from '../state/exporter';
import { listLogos, type LogoChoice } from '../state/importers';
import { drawThumb } from '../state/render';
import { useDoc, useMix } from '../state/store';

const close = (): void => useMix.setState({ sheet: null });

interface Prefs {
  format: Format;
  scale: number;
  quality: number;
}
const PREFS = 'pmb.export';
function readPrefs(): Prefs {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS) ?? '{}') as Partial<Prefs>;
    return {
      format: p.format === 'png' ? 'png' : 'jpeg',
      scale: p.scale === 0.5 || p.scale === 0.25 ? p.scale : 1,
      quality: typeof p.quality === 'number' ? Math.max(0.3, Math.min(1, p.quality)) : 0.9,
    };
  } catch {
    return { format: 'jpeg', scale: 1, quality: 0.9 };
  }
}

export function ExportSheet() {
  const open = useMix((s) => s.sheet === 'export');
  const tick = useMix((s) => s.tick);
  const doc = useDoc();
  const [prefs, setPrefs] = useState<Prefs>(readPrefs);
  const [working, setWorking] = useState<number | null>(null);
  // A picture that is made and waiting for one more tap to share (see below).
  const [ready, setReady] = useState<File | null>(null);
  const preview = useRef<HTMLCanvasElement>(null);
  const change = (p: Partial<Prefs>): void => {
    const next = { ...prefs, ...p };
    setPrefs(next);
    try {
      localStorage.setItem(PREFS, JSON.stringify(next));
    } catch {
      /* private mode */
    }
  };
  useEffect(() => setReady(null), [open, doc, prefs]);
  useEffect(() => {
    if (!open || !doc) return;
    // After the sheet has been laid out.
    const id = requestAnimationFrame(() => {
      const c = preview.current;
      if (!c) return;
      const { canvas } = drawThumb(doc, 520);
      c.width = canvas.width;
      c.height = canvas.height;
      const g = c.getContext('2d')!;
      if (prefs.format === 'jpeg') {
        g.fillStyle = '#fff';
        g.fillRect(0, 0, c.width, c.height);
      }
      g.drawImage(canvas, 0, 0);
    });
    return () => cancelAnimationFrame(id);
  }, [open, doc, prefs.format, tick]);
  if (!doc) return null;
  const size = exportSize(doc, prefs.scale);
  const run = async (how: 'save' | 'share'): Promise<void> => {
    if (working !== null) return;
    setWorking(0);
    try {
      const file = await renderFile(doc, prefs, setWorking);
      if (how === 'share') {
        try {
          if (await share(file)) close();
        } catch {
          // Some phones only open the share sheet straight from a tap, and making the picture took too long.
          setReady(file);
        }
      } else {
        download(file);
        close();
        notify('Saved to your downloads.');
      }
    } catch {
      notify('Could not make the picture. Try a smaller size.');
    } finally {
      setWorking(null);
    }
  };
  return (
    <Sheet open={open} onClose={() => working === null && close()} title="Save picture" narrow>
      <div className="pmb-sheet">
        <canvas ref={preview} className="pmb-export-preview" />
        <div className="pmb-export-size" data-testid="export-size">
          {size.w} × {size.h} pixels
        </div>
        <span className="label">Type</span>
        <Segmented
          label="File type"
          value={prefs.format}
          onChange={(format) => change({ format })}
          options={[
            { value: 'jpeg', label: 'JPG', tip: 'Small file. See-through parts turn white' },
            { value: 'png', label: 'PNG', tip: 'Keeps see-through parts. Bigger file' },
          ]}
        />
        <span className="label">Size</span>
        <Segmented
          label="Size"
          value={String(prefs.scale)}
          onChange={(v) => change({ scale: Number(v) })}
          options={[
            { value: '1', label: 'Full' },
            { value: '0.5', label: 'Half' },
            { value: '0.25', label: 'Quarter' },
          ]}
        />
        {prefs.format === 'jpeg' && (
          <>
            <span className="label">Quality</span>
            <Slider label="Quality" value={Math.round(prefs.quality * 100)} min={30} max={100} format={(v) => `${v}%`} onChange={(v) => change({ quality: v / 100 })} />
          </>
        )}
        <div className="pmb-actions">
          {canShare() && (
            <button
              type="button"
              className="btn"
              data-size="lg"
              disabled={working !== null}
              onClick={() => {
                if (!ready) return void run('share');
                void share(ready).then(
                  (done) => done && close(),
                  () => notify('Sharing did not work. Save it instead.'),
                );
                setReady(null);
              }}
            >
              <Share aria-hidden />
              {ready ? 'Ready. Tap to share' : 'Share'}
            </button>
          )}
          <button type="button" className="btn" data-variant="primary" data-size="lg" disabled={working !== null} onClick={() => void run('save')}>
            <Download aria-hidden />
            {working === null ? 'Save' : `Saving… ${Math.round(working * 100)}%`}
          </button>
        </div>
      </div>
    </Sheet>
  );
}

export function LogoSheet() {
  const open = useMix((s) => s.sheet === 'logos');
  const [logos, setLogos] = useState<LogoChoice[] | null>(null);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    listLogos().then(
      (l) => alive && setLogos(l),
      () => alive && setLogos([]),
    );
    return () => {
      alive = false;
    };
  }, [open]);
  return (
    <Sheet open={open} onClose={close} title="Add a logo">
      {logos === null ? (
        <p className="pmb-note">Looking for your logos…</p>
      ) : logos.length === 0 ? (
        <p className="pmb-note">
          No saved logos on this device yet. Make one in <a href={logoHome()}>LogoCircle</a>, then come back.
        </p>
      ) : (
        <div className="pmb-logos">
          {logos.map((l) => (
            <button key={l.id} type="button" className="pmb-logo" onClick={() => void addLogo(l.id)}>
              <img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(l.thumb)}`} alt="" draggable={false} />
              <span>{l.name}</span>
            </button>
          ))}
        </div>
      )}
    </Sheet>
  );
}
