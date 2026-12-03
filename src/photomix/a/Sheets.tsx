import { logoHome } from '@/sites';
import { useEffect, useState } from 'react';
import { ArrowLeft, Download, FilePlus2, ImagePlus, LayoutGrid, Share, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Segmented, Sheet, useIsTouch } from '@/ui/primitives';
import { LogoMark } from '@/ui/icons';
import { listDocs, type DocMeta } from '@/store/persist';
import { svgDataUrl } from '@/export/svg';
import { addLogo, download, exportPicture, share } from './ops';
import { deleteMix, listMixes, loadProject, saveNow, switchTo, type MixMeta } from './persist';
import { mix, replace, useMix } from './store';
import { pickPhotos } from './files';

const close = (): void => useMix.setState({ sheet: null });

const when = (t: number): string => {
  const d = new Date(t);
  const today = new Date();
  return d.toDateString() === today.toDateString() ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : d.toLocaleDateString([], { month: 'short', day: 'numeric' });
};

export function MenuSheet() {
  const open = useMix((s) => s.sheet === 'menu');
  const name = useMix((s) => s.project?.name ?? '');
  const has = useMix((s) => !!s.project?.layers.length);
  const row = (icon: React.ReactNode, label: string, onClick: () => void) => (
    <button type="button" className="row-btn" onClick={onClick}>
      {icon}
      <span className="min-w-0">{label}</span>
    </button>
  );
  return (
    <Sheet open={open} onClose={close} title="Photo Mix" place="top-left" narrow drop=".pma-top > .bar" note="Experimental">
      {has && (
        <input
          className="field mb-3"
          value={name}
          aria-label="Name of this mix"
          placeholder="Name this mix"
          spellCheck={false}
          enterKeyHint="done"
          onChange={(e) => {
            const p = mix().project;
            if (p) replace({ ...p, name: e.target.value, updatedAt: Date.now() });
          }}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        />
      )}
      {row(<FilePlus2 />, 'New mix', () => {
        close();
        void switchTo(null);
      })}
      {row(<LayoutGrid />, 'My mixes', () => useMix.setState({ sheet: 'mixes' }))}
      {row(<ImagePlus />, 'Add photos', () => {
        close();
        pickPhotos();
      })}
      {row(<LogoMark />, 'Add a logo', () => useMix.setState({ sheet: 'logos' }))}
      {has && row(<Share />, 'Export', () => useMix.setState({ sheet: 'export' }))}
      {row(<ArrowLeft />, 'Back to LogoCircle', () => void saveNow().finally(() => location.assign(logoHome())))}
      <p className="pma-foot">Photos stay on this device. Mixes save in this browser as you go.</p>
    </Sheet>
  );
}

export function MixesSheet() {
  const open = useMix((s) => s.sheet === 'mixes');
  const current = useMix((s) => s.project?.id);
  const [list, setList] = useState<MixMeta[] | null>(null);
  const refresh = (): void => void listMixes().then(setList);
  useEffect(() => {
    if (open) void saveNow().then(refresh);
  }, [open]);
  return (
    <Sheet open={open} onClose={close} title="My mixes" wide>
      {list && !list.length && <p className="pma-empty-note">Nothing yet. Add a photo to start a mix.</p>}
      <div className="pma-grid">
        {list?.map((m) => (
          <div key={m.id} className="pma-card" data-current={m.id === current || undefined}>
            <button
              type="button"
              className="pma-card-open"
              onClick={async () => {
                close();
                if (m.id === current) return;
                const p = await loadProject(m.id);
                if (p) await switchTo(p);
                else toast('That mix could not be opened');
              }}
            >
              <span className="pma-card-thumb">{m.thumb && <img src={m.thumb} alt="" draggable={false} />}</span>
              <span className="pma-card-name">{m.name || 'Untitled mix'}</span>
              <span className="pma-card-sub">{when(m.updatedAt)}</span>
            </button>
            <button
              type="button"
              className="ib pma-card-del"
              aria-label={`Delete ${m.name}`}
              onClick={async () => {
                if (m.id === current) await switchTo(null);
                await deleteMix(m.id);
                refresh();
                toast(`Deleted “${m.name || 'Untitled mix'}”`);
              }}
            >
              <Trash2 />
            </button>
          </div>
        ))}
      </div>
    </Sheet>
  );
}

export function LogosSheet() {
  const open = useMix((s) => s.sheet === 'logos');
  const [list, setList] = useState<DocMeta[] | null>(null);
  useEffect(() => {
    if (open) void listDocs().then(setList);
  }, [open]);
  return (
    <Sheet open={open} onClose={close} title="Add a logo" wide>
      {list && !list.length && (
        <p className="pma-empty-note">
          No logos yet. Make one in <a href={logoHome()}>LogoCircle</a>, then come back.
        </p>
      )}
      <div className="pma-grid">
        {list?.map((m) => (
          <div key={m.id} className="pma-card">
            <button
              type="button"
              className="pma-card-open"
              onClick={() => {
                close();
                void addLogo(m.id).catch(() => toast('That logo could not be added'));
              }}
            >
              <span className="pma-card-thumb" data-logo>
                {m.thumb && <img src={svgDataUrl(m.thumb)} alt="" draggable={false} />}
              </span>
              <span className="pma-card-name">{m.name || 'Untitled logo'}</span>
            </button>
          </div>
        ))}
      </div>
    </Sheet>
  );
}

export function ExportSheet() {
  const open = useMix((s) => s.sheet === 'export');
  const p = useMix((s) => s.project);
  const touch = useIsTouch();
  const [format, setFormat] = useState<'png' | 'jpeg'>('jpeg');
  const [size, setSize] = useState<'full' | 'half'>('full');
  const [working, setWorking] = useState(false);
  const scale = size === 'full' ? 1 : 0.5;
  const go = async (how: 'download' | 'share'): Promise<void> => {
    setWorking(true);
    try {
      const { blob, name } = await exportPicture(format, scale);
      if (how === 'share' && (await share(blob, name))) return;
      download(blob, name);
    } catch {
      toast('Export did not work');
    } finally {
      setWorking(false);
    }
  };
  return (
    <Sheet open={open} onClose={close} title="Export" narrow>
      <div className="pma-export">
        <div className="pma-export-row">
          <span className="pma-label">Format</span>
          <Segmented
            label="Format"
            value={format}
            onChange={setFormat}
            options={[
              { value: 'jpeg', label: 'JPG', tip: 'Small file, for photos' },
              { value: 'png', label: 'PNG', tip: 'Keeps see-through parts' },
            ]}
          />
        </div>
        <div className="pma-export-row">
          <span className="pma-label">Size</span>
          <Segmented
            label="Size"
            value={size}
            onChange={setSize}
            options={[
              { value: 'full', label: p ? `${p.width} × ${p.height}` : 'Full' },
              { value: 'half', label: p ? `${Math.round(p.width / 2)} × ${Math.round(p.height / 2)}` : 'Half' },
            ]}
          />
        </div>
        {format === 'jpeg' && <p className="pma-hint">See-through parts turn white in a JPG.</p>}
        <div className="pma-export-actions">
          {touch && (
            <button type="button" className="btn" data-size="lg" disabled={working} onClick={() => void go('share')}>
              <Share /> Share
            </button>
          )}
          <button type="button" className="btn" data-variant="primary" data-size="lg" disabled={working} onClick={() => void go('download')}>
            <Download /> {working ? 'Saving…' : 'Download'}
          </button>
        </div>
      </div>
    </Sheet>
  );
}
