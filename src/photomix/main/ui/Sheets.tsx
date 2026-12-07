/** The panels that open over the page: the menu, saving the picture, and picking a logo. */
import { goWhenSaved, logoHome, mixHome } from '@/sites';
import { Suspense, lazy, useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, Download, FileDown, FileUp, FilePlus2, ImagePlus, LayoutGrid, Settings, Shapes, Share } from 'lucide-react';
import { Segmented, Sheet, Slider, useIsPhone } from '@/ui/primitives';
import { addLogo, choosePhotos, closeProject, newBlankMix, notify, renameOpen, saveNow, showLibrary } from '../state/actions';
import { canShare, download, exportSize, renderFile, share, type Format } from '../state/exporter';
import { listLogos, type LogoChoice } from '../state/logos';
import { drawThumb } from '../state/render';
import { chooseProjectFile, saveProjectFile } from '../state/extra';
import { DESKTOP } from '../state/desktop';
import { keep, useDoc, useMix, type Method } from '../state/store';
import { autoWay, installed, syncTools } from '../state/tools';
import { ModeSwitch } from './Editor';
import { PixelField, Swatches } from './Panels';

const close = (): void => useMix.setState({ sheet: null });

interface Prefs {
  format: Format;
  scale: number;
  quality: number;
}
const PREFS = 'pcm.export';
function readPrefs(): Prefs {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS) ?? '{}') as Partial<Prefs> & { v?: number };
    // Best quality unless a lower one was chosen. The default used to be 90%, and was kept along with any
    // other choice: a 90% from then was never picked by anyone, so it counts as "not chosen".
    const chosen = typeof p.quality === 'number' && !(p.v !== 2 && p.quality === 0.9);
    return {
      format: p.format === 'png' ? 'png' : 'jpeg',
      scale: p.scale === 0.5 || p.scale === 0.25 ? p.scale : 1,
      quality: chosen ? Math.max(0.3, Math.min(1, p.quality!)) : 1,
    };
  } catch {
    return { format: 'jpeg', scale: 1, quality: 1 };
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
      localStorage.setItem(PREFS, JSON.stringify({ ...next, v: 2 }));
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
  // On Mix's own address the logos are asked for from LogoCircle's: that can fail (a browser set to keep sites apart).
  const [unreached, setUnreached] = useState(false);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    setUnreached(false);
    listLogos().then(
      (l) => alive && setLogos(l),
      () => alive && (setLogos([]), setUnreached(true)),
    );
    return () => {
      alive = false;
    };
  }, [open]);
  return (
    <Sheet open={open} onClose={close} title="Add a logo">
      {logos === null ? (
        <p className="pmm-note">Looking for your logos…</p>
      ) : unreached ? (
        <p className="pmm-note">
          The logos saved in <a href={logoHome()}>LogoCircle</a> could not be read from here. Save one there as a picture, then add it as a photo.
        </p>
      ) : logos.length === 0 ? (
        <p className="pmm-note">
          No saved logos on this device yet. Make one in <a href={logoHome()}>LogoCircle</a>, then come back.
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

/** Sizes for a mix that does not start from a photo. */
const SIZES = [
  { label: 'Square', w: 1080, h: 1080 },
  { label: 'Portrait', w: 1080, h: 1350 },
  { label: 'Story', w: 1080, h: 1920 },
  { label: 'Wide', w: 1920, h: 1080 },
  { label: 'Photo', w: 1600, h: 1200 },
];
const BLANK = 'pcm.blank';

function readSize(): { w: number; h: number } {
  try {
    const v = JSON.parse(localStorage.getItem(BLANK) ?? 'null') as { w?: unknown; h?: unknown } | null;
    if (v && typeof v.w === 'number' && typeof v.h === 'number' && v.w >= 16 && v.h >= 16) return { w: v.w, h: v.h };
  } catch {
    /* no saved size */
  }
  return { w: SIZES[0].w, h: SIZES[0].h };
}

/**
 * A new mix from nothing (a background color, or a logo): its size and what is under everything.
 * A photo needs none of this; the photo is the size.
 */
export function BlankSheet() {
  const sheet = useMix((s) => s.sheet);
  const open = sheet === 'blank' || sheet === 'blank-logo';
  const logo = sheet === 'blank-logo';
  const [size, setSize] = useState(readSize);
  const [color, setColor] = useState('#ffffff');
  // A background is the point of one start; a logo starts on nothing, to see through.
  useEffect(() => {
    if (open) setColor(logo ? '' : '#ffffff');
  }, [open, logo]);
  const start = (): void => {
    try {
      localStorage.setItem(BLANK, JSON.stringify(size));
    } catch {
      /* private mode: the size is not remembered */
    }
    void newBlankMix(size.w, size.h, color || null).then(() => logo && useMix.setState({ sheet: 'logos' }));
  };
  const box = 30;
  return (
    <Sheet open={open} onClose={close} title="New mix" narrow>
      <div className="pmm-blank">
        <span className="label">Size</span>
        <div className="pmm-sizes" role="radiogroup" aria-label="Size">
          {SIZES.map((z) => {
            const k = box / Math.max(z.w, z.h);
            const on = z.w === size.w && z.h === size.h;
            return (
              <button key={z.label} type="button" role="radio" aria-checked={on} className="pmm-size-card" onClick={() => setSize({ w: z.w, h: z.h })}>
                <span className="pmm-size-frame" aria-hidden>
                  <span className="pmm-size-shape" style={{ width: z.w * k, height: z.h * k }} />
                </span>
                <b>{z.label}</b>
                <span>
                  {z.w} × {z.h}
                </span>
              </button>
            );
          })}
        </div>
        <div className="pmm-size pmm-blank-typed">
          <PixelField label="Width" value={size.w} onSet={(w) => setSize((z) => ({ ...z, w }))} />
          <span className="bar-hint" aria-hidden>
            ×
          </span>
          <PixelField label="Height" value={size.h} onSet={(h) => setSize((z) => ({ ...z, h }))} />
          <span className="bar-hint">px</span>
        </div>
        <span className="label">Background</span>
        <Swatches value={color} label="Background" none onPick={setColor} />
        <button type="button" className="btn" data-variant="primary" data-size="lg" onClick={start}>
          {logo ? 'Choose logo' : 'Start'}
        </button>
      </div>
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
      {row(<Shapes />, 'Add a logo', () => useMix.setState({ sheet: editing ? 'logos' : 'blank-logo' }))}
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
      {/* A mix with large photos can take a few seconds to store: wait that long, no longer. */}
      {row(<ArrowLeft />, 'Back to LogoCircle', () => goWhenSaved(logoHome(), saveNow, 4000))}
      {row(<Settings />, 'Settings', () => useMix.setState({ sheet: 'settings' }))}
      <p className="pmm-menu-foot">Photos stay on this device. Mixes save {DESKTOP ? 'on this computer' : 'in this browser'} as you go.</p>
    </Sheet>
  );
}

const ExtrasList = lazy(() => import('../extras/ExtrasList'));
const GenSettings = lazy(() => import('../extras/GenSettings'));

/** Where the desktop app's installers are. */
const DESKTOP_DOWNLOADS = 'https://github.com/lightkuro/LogoCircle/releases';

/** A downloaded way to do a thing: its name, whether it is installed, and a line on what it is good at. */
interface Way {
  name: string;
  has: boolean;
  tip: string;
}

/**
 * One tool's choice of method. A downloaded way can only be picked once it is installed.
 * `best` and `ben3` are the desktop app's heavier tools; a browser is not offered them.
 */
function MethodRow({ name, label, value, tip, pack, best, ben3, onPick }: { name: string; label: string; value: Method; tip: string; pack: Way; best?: Way; ben3?: Way; onPick: (v: Method) => void }) {
  const ways: Partial<Record<Method, Way>> = { pack, best, ben3 };
  const way = (v: Exclude<Method, 'built-in'>, w: Way) => ({ value: v, label: w.name, tip: w.has ? w.tip : `${w.tip}. Not downloaded yet` });
  return (
    <div className="pmm-setting" data-wide={best ? '' : undefined}>
      <span>{name}</span>
      <Segmented<Method>
        label={label}
        value={ways[value]?.has ? value : 'built-in'}
        onChange={(v) => {
          const w = ways[v];
          if (w && !w.has) return notify(`Download ${w.name} below first.`);
          onPick(v);
        }}
        options={[{ value: 'built-in', label: 'Built-in', tip }, way('pack', pack), ...(best ? [way('best', best)] : []), ...(ben3 ? [way('ben3', ben3)] : [])]}
      />
    </div>
  );
}

/** Desktop app, Advanced: whether the downloaded tools try the graphics card. The app goes back to the processor by itself if the card fails. */
function GraphicsRow() {
  const [on, setOn] = useState(false);
  useEffect(() => {
    void import('../extras').then((x) => setOn(x.nativeGpu()));
  }, []);
  return (
    <div className="pmm-setting">
      <span>Graphics card</span>
      <Segmented
        label="Run downloaded tools on the graphics card"
        value={on ? 'on' : 'off'}
        onChange={(v) => {
          setOn(v === 'on');
          void import('../extras').then((x) => x.setNativeGpu(v === 'on'));
        }}
        options={[
          { value: 'off', label: 'Off', tip: 'Downloaded tools run on the processor' },
          { value: 'on', label: 'Try it', tip: 'Often faster. Not tested on every card; turn off if results look wrong' },
        ]}
      />
    </div>
  );
}

const megabytes = (bytes: number): string => `${Math.round(bytes / 1e6)} MB`;

type UpdateState =
  | { at: 'idle' | 'checking' }
  | { at: 'none'; current: string }
  | { at: 'found'; version: string; bytes: number; page: string | null; installer: boolean }
  | { at: 'downloading'; version: string; fraction: number }
  | { at: 'done'; text: string }
  | { at: 'failed'; text: string };

/**
 * Desktop app: Check for updates. Nothing is looked up until the button is clicked. A newer
 * version is downloaded to the Downloads folder, checked, and started the way the system allows
 * (the app says what happens next); the mix is saved first, since on Windows the app then closes.
 */
function UpdateRow() {
  const [state, setState] = useState<UpdateState>({ at: 'idle' });
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const set = (next: UpdateState): void => {
    if (alive.current) setState(next);
  };
  const fail = (e: unknown): void => set({ at: 'failed', text: e instanceof Error ? e.message : 'That did not work. Try again.' });

  const check = async (): Promise<void> => {
    set({ at: 'checking' });
    try {
      const found = await (await import('../extras')).checkUpdate();
      set(found.newer && found.latest ? { at: 'found', version: found.latest, bytes: found.bytes, page: found.page, installer: found.installer } : { at: 'none', current: found.current });
    } catch (e) {
      fail(e);
    }
  };

  const install = async (version: string): Promise<void> => {
    set({ at: 'downloading', version, fraction: 0 });
    try {
      const x = await import('../extras');
      await x.startUpdate();
      for (;;) {
        const s = await x.updateStatus();
        if (s.error) return set({ at: 'failed', text: s.error });
        if (s.ready) break;
        // Neither downloading nor ready: it was cancelled.
        if (s.downloading === undefined) return set({ at: 'idle' });
        set({ at: 'downloading', version, fraction: s.downloading });
        await new Promise((r) => setTimeout(r, 300));
      }
      await saveNow();
      set({ at: 'done', text: (await x.applyUpdate()).next });
    } catch (e) {
      fail(e);
    }
  };

  return (
    <div className="pmm-update" data-testid="update" data-at={state.at}>
      {state.at === 'none' && <p className="pmm-note">Up to date. Version {state.current} is the newest.</p>}
      {state.at === 'found' && (
        <p className="pmm-note">
          Version {state.version} is available{state.installer ? ` (${megabytes(state.bytes)})` : ''}.
        </p>
      )}
      {state.at === 'downloading' && (
        <p className="pmm-note" role="status">
          Downloading version {state.version}… {Math.round(state.fraction * 100)}%
        </p>
      )}
      {state.at === 'done' && (
        <p className="pmm-note" role="status">
          {state.text}
        </p>
      )}
      {state.at === 'failed' && (
        <p className="pmm-note" role="alert">
          {state.text}
        </p>
      )}
      <div className="pmm-update-actions">
        {state.at === 'found' && state.installer && (
          <button type="button" className="btn" data-variant="primary" onClick={() => void install(state.version)}>
            Download and install
          </button>
        )}
        {state.at === 'found' && !state.installer && state.page && (
          <a className="btn" href={state.page} target="_blank" rel="noreferrer">
            Open the release page
          </a>
        )}
        {state.at === 'downloading' && (
          <button type="button" className="btn" onClick={() => void import('../extras').then((x) => x.cancelUpdate())}>
            Cancel
          </button>
        )}
        {(state.at === 'idle' || state.at === 'checking' || state.at === 'none' || state.at === 'failed') && (
          <button type="button" className="btn" disabled={state.at === 'checking'} onClick={() => void check()}>
            {state.at === 'checking' ? 'Checking…' : 'Check for updates'}
          </button>
        )}
      </div>
    </div>
  );
}

/** Desktop app: one line on the app itself. */
function AboutDesktop() {
  const [line, setLine] = useState('');
  useEffect(() => {
    void import('../extras')
      .then((x) => x.nativeInfo())
      .then(
        (i) => setLine(`Desktop app ${i.version}. Downloaded tools run on ${i.threads} processor threads; this computer has ${i.memoryGb} GB of memory.`),
        () => setLine(''),
      );
  }, []);
  return line ? (
    <p className="pmm-note" data-testid="about-desktop">
      {line}
    </p>
  ) : null;
}

/**
 * Settings: the mode, which way each tool works where there is a choice, the better tools that
 * can be downloaded, and (in Advanced) the earlier versions kept for comparing.
 */
export function SettingsSheet() {
  const open = useMix((s) => s.sheet === 'settings');
  const adv = useMix((s) => s.advanced);
  const rows = useMix((s) => s.rows);
  const dockAlways = useMix((s) => s.dockAlways);
  const phone = useIsPhone();
  const fill = useMix((s) => s.fillMethod);
  const expand = useMix((s) => s.expandMethod);
  const [stays, setStays] = useState<boolean | null>(null);
  const [has, setHas] = useState({ 'select-subject': false, 'smart-fill': false, 'subject-fine': false, 'subject-ben3': false });
  // Shown as it works: with no way picked, the desktop app's default.
  const auto = useMix((s) => autoWay(s.autoPicked, s.autoMethod, DESKTOP, has));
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
    useMix.setState({ [field]: v, ...(field === 'autoMethod' ? { autoPicked: true } : null) } as Partial<ReturnType<typeof useMix.getState>>);
    void syncTools();
  };
  return (
    <Sheet open={open} onClose={close} title="Settings" place="top-left">
      <div className="pmm-settings">
        <span className="label">Mode</span>
        <ModeSwitch />
        <p className="pmm-note">Standard shows the essentials. Advanced adds Review first, Snap, Invert, softness, brushed-on looks, Expand, Select and project files.</p>

        <span className="label">Long rows of choices</span>
        <Segmented
          label="Long rows of choices"
          value={rows}
          onChange={(v) => {
            keep('pcm.rows', v);
            useMix.setState({ rows: v });
          }}
          options={[
            { value: 'pages', label: 'Pages', tip: 'Set at a time, same-size buttons' },
            { value: 'slide', label: 'Slide', tip: 'One long row to drag' },
          ]}
        />

        {phone && (
          <>
            <span className="label">Bar of tools</span>
            <Segmented
              label="Bar of tools"
              value={dockAlways ? 'always' : 'room'}
              onChange={(v) => {
                keep('pcm.dock', v);
                useMix.setState({ dockAlways: v === 'always' });
              }}
              options={[
                { value: 'room', label: 'Makes room', tip: 'Tool takes its place until Done' },
                { value: 'always', label: 'Always there', tip: 'Stays under tool in hand' },
              ]}
            />
          </>
        )}

        <span className="label">How tools work</span>
        <MethodRow
          name="Auto cut-out"
          label="Auto cut-out method"
          value={auto}
          tip="Knows people, pets and everyday objects"
          pack={{ name: 'Select subject', has: has['select-subject'], tip: DESKTOP ? 'Finds the subject of any photo' : 'Finds the subject of any photo. Slower' }}
          best={DESKTOP ? { name: 'Fine cut-out', has: has['subject-fine'], tip: 'Default once downloaded. Cleanest edges; needs about 7 GB of free memory' } : undefined}
          ben3={DESKTOP ? { name: 'BEN3', has: has['subject-ben3'], tip: 'Optional. Keeps thin parts like spokes and stray hair; needs about 3 GB of free memory' } : undefined}
          onPick={pick('pcm.auto', 'autoMethod')}
        />
        <MethodRow
          name="Fill"
          label="Fill method"
          value={fill}
          tip="Copies nearby texture"
          pack={{ name: 'Smart fill', has: has['smart-fill'], tip: 'Rebuilds what was behind. Slower' }}
          onPick={pick('pcm.fill', 'fillMethod')}
        />
        {adv && (
          <MethodRow
            name="Expand"
            label="Expand method"
            value={expand}
            tip="Copies nearby texture"
            pack={{ name: 'Smart fill', has: has['smart-fill'], tip: 'Draws new edges. Best for small amounts' }}
            onPick={pick('pcm.expand', 'expandMethod')}
          />
        )}
        {DESKTOP && adv && <GraphicsRow />}
        {open && (
          <Suspense fallback={<p className="pmm-note">Loading…</p>}>
            <ExtrasList />
            {DESKTOP && <GenSettings />}
          </Suspense>
        )}
        {!DESKTOP && (
          <>
            <span className="label">Desktop app</span>
            <p className="pmm-note">
              PhotoCircle Mix for Windows, macOS and Linux. The tools above run several times faster there, and it adds a finer cut-out and generative tools (make, change, fill and cut out by words)
              for computers with a graphics card.
            </p>
            <a className="btn" href={DESKTOP_DOWNLOADS} target="_blank" rel="noreferrer" data-testid="desktop-link">
              <Download aria-hidden />
              Get the desktop app
            </a>
          </>
        )}

        <span className="label">Keeping your mixes</span>
        {DESKTOP ? (
          <p className="pmm-note">Mixes are kept on this computer, in the app's own storage. Save a project file to keep a copy elsewhere.</p>
        ) : (
          <p className="pmm-note">
            Mixes are kept in this browser.{' '}
            {stays === true ? 'This browser has agreed to keep them.' : 'A browser can clear them when it runs low on space, and Safari clears sites not visited for 7 days.'} Save a project file to
            keep a mix for good.
          </p>
        )}
        {!DESKTOP && stays === false && (
          <button type="button" className="btn" onClick={() => void navigator.storage.persist().then(setStays)}>
            Ask this browser to keep them
          </button>
        )}

        {DESKTOP && (
          <>
            <span className="label">This app</span>
            <AboutDesktop />
            <UpdateRow />
          </>
        )}

        {adv && (
          <>
            <span className="label">Earlier versions</span>
            <p className="pmm-note">
              The two first builds, kept to compare: <a href={mixHome('?v=a')}>version A</a> and <a href={mixHome('?v=b')}>version B</a>. Each keeps its own mixes.
            </p>
          </>
        )}
      </div>
    </Sheet>
  );
}
