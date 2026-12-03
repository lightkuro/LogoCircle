/** The list of projects ("My mixes"), and the way to start one. */
import { logoHome } from '@/sites';
import { useEffect, useState, type ReactNode } from 'react';
import { Popover } from '@base-ui/react/popover';
import { ChevronLeft, Ellipsis, ImagePlus, Pencil, Trash2 } from 'lucide-react';
import { LogoMark } from '@/ui/icons';
import { useIsTouch } from '@/ui/primitives';
import { choosePhotos, openProject, removeProject, renameListed } from '../state/actions';
import type { ProjectMeta } from '../state/storage';
import { useMix } from '../state/store';

function ago(t: number): string {
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 90) return 'Just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 86400 * 7) return `${Math.round(s / 86400)} d ago`;
  return new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

function Thumb({ blob }: { blob: Blob | null }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!blob) return setUrl(null);
    const u = URL.createObjectURL(blob);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [blob]);
  return url ? <img className="pmb-card-thumb" src={url} alt="" draggable={false} /> : <div className="pmb-card-thumb" />;
}

function Card({ p }: { p: ProjectMeta }) {
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(p.name);
  const done = (): void => {
    setRenaming(false);
    if (name.trim() && name !== p.name) void renameListed(p.id, name);
    else setName(p.name);
  };
  return (
    <div className="pmb-card" data-project={p.id}>
      <button type="button" className="pmb-card-open" onClick={() => void openProject(p.id)} aria-label={`Open ${p.name}`}>
        <Thumb blob={p.thumb} />
        {!renaming && (
          <div className="pmb-card-text">
            <div className="pmb-card-name">{p.name}</div>
            <div className="pmb-card-meta">{ago(p.updatedAt)}</div>
          </div>
        )}
      </button>
      {renaming && (
        <input
          className="field"
          autoFocus
          value={name}
          aria-label="Name"
          onChange={(e) => setName(e.target.value)}
          onBlur={done}
          onFocus={(e) => e.target.select()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
            if (e.key === 'Escape') {
              setName(p.name);
              setRenaming(false);
            }
          }}
        />
      )}
      {!renaming && (
        <Popover.Root>
          <Popover.Trigger className="ib pmb-card-more" aria-label={`More for ${p.name}`}>
            <Ellipsis />
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Positioner side="top" align="end" sideOffset={6} collisionPadding={8} style={{ zIndex: 30 }}>
              <Popover.Popup className="pop pmb-menu">
                <Popover.Close className="menu-item" onClick={() => setRenaming(true)}>
                  <Pencil />
                  Rename
                </Popover.Close>
                <Popover.Close className="menu-item" data-tone="danger" onClick={() => removeProject(p.id)}>
                  <Trash2 />
                  Delete
                </Popover.Close>
              </Popover.Popup>
            </Popover.Positioner>
          </Popover.Portal>
        </Popover.Root>
      )}
    </div>
  );
}

export function Home({ switcher, messages }: { switcher: ReactNode; messages: ReactNode }) {
  const projects = useMix((s) => s.projects);
  const touch = useIsTouch();
  return (
    <>
      <div className="pmb-home">
        <div className="pmb-home-inner">
          <div className="flex items-center gap-3">
            <h1>Photo Mix</h1>
            <span className="pmb-tag">Experimental</span>
          </div>
          <p className="pmb-sub">Cut things out, stack photos, change the look, brush away what you don’t want.</p>
          <div className="pmb-grid">
            <button type="button" className="pmb-new" onClick={() => void choosePhotos()}>
              <ImagePlus aria-hidden />
              <b>New mix</b>
              <span>{touch ? 'Choose a photo to start' : 'Choose a photo, or drop or paste one'}</span>
            </button>
            {projects.map((p) => (
              <Card key={p.id} p={p} />
            ))}
          </div>
          <p className="pmb-foot">Your photos stay on this device. Mixes are saved in this browser as you work.</p>
        </div>
      </div>
      <div className="chrome-top pmb-top">
        <div className="glass bar">
          <a className="pmb-home-link" href={logoHome()} aria-label="Back to LogoCircle">
            <ChevronLeft aria-hidden />
            <LogoMark className="pmb-mark" aria-hidden />
            LogoCircle
          </a>
        </div>
        <div className="glass bar">
          <div className="pmb-switch-slot">{switcher}</div>
        </div>
      </div>
      {messages}
    </>
  );
}
