/** The panels that open over the page: the menu, saving the picture, and picking a logo. */
import { Suspense, lazy, useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, Download, FileDown, FileUp, FilePlus2, ImagePlus, LayoutGrid, Settings, Shapes, Share } from 'lucide-react';
import { Segmented, Sheet, Slider, useIsPhone } from '@/ui/primitives';
import { addLogo, choosePhotos, closeProject, notify, renameOpen, saveNow, showLibrary } from '../state/actions';
import { canShare, download, exportSize, renderFile, share, type Format } from '../state/exporter';
import { listLogos, type LogoChoice } from '../state/importers';
import { drawThumb } from '../state/render';
import { chooseProjectFile, saveProjectFile } from '../state/extra';
import { keep, useDoc, useMix } from '../state/store';
import { installed, syncTools } from '../state/tools';
import { ModeSwitch } from './Editor';

const close = (): void => useMix.setState({ sheet: null });

interface Prefs {
  format: Format;
  scale: number;
  quality: number;
}
const PREFS = 'pcm.export';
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
      <div className="pmm-sheet">
        <canvas ref={preview} className="pmm-export-preview" />
        <div className="pmm-export-size" data-testid="export-size">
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
        <div className="pmm-actions">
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
        <p className="pmm-note">Looking for your logos…</p>
      ) : logos.length === 0 ? (
        <p className="pmm-note">
          No saved logos on this device yet. Make one in <a href="/">LogoCircle</a>, then come back.
        </p>
      ) : (
        <div className="pmm-logos">
          {logos.map((l) => (
            <button key={l.id} type="button" className="pmm-logo" onClick={() => void addLogo(l.id)}>
              <img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(l.thumb)}`} alt="" draggable={false} />
              <span>{l.name}</span>
            </button>
          ))}
        </div>
      )}
    </Sheet>
  );
}

/** The PhotoCircle Mix menu. LogoCircle is one deliberate row away, never a stray click. */
export function MenuSheet() {
  const open = useMix((s) => s.sheet === 'menu');
  const name = useMix((s) => s.hist?.present.name ?? null);
  const editing = useMix((s) => s.screen === 'editor');
  const has = useMix((s) => (s.hist?.present.layers.length ?? 0) > 0);
  const adv = useMix((s) => s.advanced);
  const phone = useIsPhone();
  const row = (icon: ReactNode, label: string, onClick: () => void): ReactNode => (
    <button type="button" className="row-btn" onClick={onClick}>
      {icon}
      <span className="min-w-0">{label}</span>
    </button>
  );
  return (
    <Sheet open={open} onClose={close} title="PhotoCircle Mix" place="top-left" narrow drop=".pmm-top > .bar" note="Experimental">
      {editing && name !== null && (
        <input
          className="field mb-3"
          value={name}
          aria-label="Name of this mix"
          placeholder="Name this mix"
          spellCheck={false}
          enterKeyHint="done"
          onChange={(e) => renameOpen(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        />
      )}
      {phone && (
        <div className="pb-3">
          <ModeSwitch />
        </div>
      )}
      {row(<FilePlus2 />, 'New mix', () => {
        close();
        void closeProject();
      })}
      {row(<LayoutGrid />, 'My mixes', () => void showLibrary())}
      {row(<ImagePlus />, 'Add photos', () => {
        close();
        void choosePhotos();
      })}
      {row(<Shapes />, 'Add a logo', () => useMix.setState({ sheet: 'logos' }))}
      {editing && has && row(<Share />, 'Save picture', () => useMix.setState({ sheet: 'export' }))}
      {adv &&
        editing &&
        has &&
        row(<FileDown />, 'Save project file', () => {
          close();
          void saveProjectFile();
        })}
      {adv &&
        row(<FileUp />, 'Open project file', () => {
          close();
          chooseProjectFile();
        })}
      {row(<Settings />, 'Settings', () => useMix.setState({ sheet: 'settings' }))}
      {row(<ArrowLeft />, 'Back to LogoCircle', () => void saveNow().finally(() => location.assign('/')))}
      <p className="pmm-menu-foot">Photos stay on this device. Mixes save in this browser as you go.</p>
    </Sheet>
  );
}

const ExtrasList = lazy(() => import('../extras/ExtrasList'));

type Method = 'built-in' | 'pack';

/** One tool's choice of method. The downloaded way can only be picked once it is installed. */
function MethodRow({
  name,
  label,
  value,
  pack,
  packName,
  has,
  tips,
  onPick,
}: {
  name: string;
  label: string;
  value: Method;
  pack: string;
  packName: string;
  has: boolean;
  tips: [string, string];
  onPick: (v: Method) => void;
}) {
  return (
    <div className="pmm-setting">
      <span>{name}</span>
      <Segmented
        label={label}
        value={value === 'pack' && has ? 'pack' : 'built-in'}
        onChange={(v) => {
          if (v === 'pack' && !has) return notify(`Download ${packName} below first.`);
          onPick(v);
        }}
        options={[
          { value: 'built-in', label: 'Built-in', tip: tips[0] },
          { value: 'pack', label: pack, tip: has ? tips[1] : `${tips[1]}. Not downloaded yet` },
        ]}
      />
    </div>
  );
}

/**
 * Settings: the mode, which way each tool works where there is a choice, the better tools that
 * can be downloaded, and (in Advanced) the earlier versions kept for comparing.
 */
export function SettingsSheet() {
  const open = useMix((s) => s.sheet === 'settings');
  const adv = useMix((s) => s.advanced);
  const auto = useMix((s) => s.autoMethod);
  const fill = useMix((s) => s.fillMethod);
  const expand = useMix((s) => s.expandMethod);
  const [stays, setStays] = useState<boolean | null>(null);
  const [has, setHas] = useState({ 'select-subject': false, 'smart-fill': false });
  useEffect(() => {
    if (!open) return;
    void navigator.storage?.persisted?.().then(setStays, () => setStays(null));
    let alive = true;
    let stop = (): void => undefined;
    const refresh = (): void => void installed().then((h) => alive && setHas(h));
    refresh();
    void import('../extras').then((x) => {
      if (alive) stop = x.onPacksChanged(refresh);
    });
    return () => {
      alive = false;
      stop();
    };
  }, [open]);
  const pick = (key: 'pcm.auto' | 'pcm.fill' | 'pcm.expand', field: 'autoMethod' | 'fillMethod' | 'expandMethod') => (v: Method) => {
    keep(key, v);
    useMix.setState({ [field]: v } as Partial<ReturnType<typeof useMix.getState>>);
    void syncTools();
  };
  return (
    <Sheet open={open} onClose={close} title="Settings" place="top-left">
      <div className="pmm-settings">
        <span className="label">Mode</span>
        <ModeSwitch />
        <p className="pmm-note">Standard shows the essentials. Advanced adds Review first, Snap, Invert, softness, brushed-on looks, Expand, Select and project files.</p>

        <span className="label">How tools work</span>
        <MethodRow
          name="Auto cut-out"
          label="Auto cut-out method"
          value={auto}
          pack="Select subject"
          packName="Select subject"
          has={has['select-subject']}
          tips={['Knows people, pets and everyday objects', 'Finds the subject of any photo. Slower']}
          onPick={pick('pcm.auto', 'autoMethod')}
        />
        <MethodRow
          name="Fill"
          label="Fill method"
          value={fill}
          pack="Smart fill"
          packName="Smart fill"
          has={has['smart-fill']}
          tips={['Copies nearby texture', 'Rebuilds what was behind. Slower']}
          onPick={pick('pcm.fill', 'fillMethod')}
        />
        {adv && (
          <MethodRow
            name="Expand"
            label="Expand method"
            value={expand}
            pack="Smart fill"
            packName="Smart fill"
            has={has['smart-fill']}
            tips={['Copies nearby texture', 'Draws new edges. Best for small amounts']}
            onPick={pick('pcm.expand', 'expandMethod')}
          />
        )}
        {open && (
          <Suspense fallback={<p className="pmm-note">Loading…</p>}>
            <ExtrasList />
          </Suspense>
        )}

        <span className="label">Keeping your mixes</span>
        <p className="pmm-note">
          Mixes are kept in this browser.{' '}
          {stays === true ? 'This browser has agreed to keep them.' : 'A browser can clear them when it runs low on space, and Safari clears sites not visited for 7 days.'} Save a project file to keep
          a mix for good.
        </p>
        {stays === false && (
          <button type="button" className="btn" onClick={() => void navigator.storage.persist().then(setStays)}>
            Ask this browser to keep them
          </button>
        )}

        {adv && (
          <>
            <span className="label">Earlier versions</span>
            <p className="pmm-note">
              The two first builds, kept to compare: <a href="/photo?v=a">version A</a> and <a href="/photo?v=b">version B</a>. Each keeps its own mixes.
            </p>
          </>
        )}
      </div>
    </Sheet>
  );
}
