/** The first screen, with nothing open, and the list of projects ("My mixes"). */
import { useEffect, useState, type ReactNode } from 'react';
import { Popover } from '@base-ui/react/popover';
import { ChevronLeft, Ellipsis, FolderOpen, ImagePlus, LayoutGrid, PaintBucket, Pencil, Shapes, Trash2 } from 'lucide-react';
import { Tip, useIsTouch } from '@/ui/primitives';
import { choosePhotos, closeProject, leaveLibrary, openProject, removeProject, renameListed, showLibrary } from '../state/actions';
import type { ProjectMeta } from '../state/storage';
import { useMix } from '../state/store';
import { TopLeft } from './Editor';
import { openMenu } from './menus';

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
  return url ? <img className="pmm-card-thumb" src={url} alt="" draggable={false} /> : <div className="pmm-card-thumb" />;
}

/** Open a mix from the list. The one already open is simply gone back to. */
function open(id: string): void {
  if (useMix.getState().hist?.present.id === id) leaveLibrary();
  else void openProject(id);
}

function Card({ p }: { p: ProjectMeta }) {
  const current = useMix((s) => s.hist?.present.id === p.id);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(p.name);
  const done = (): void => {
    setRenaming(false);
    if (name.trim() && name !== p.name) void renameListed(p.id, name);
    else setName(p.name);
  };
  return (
    <div
      className="pmm-card"
      data-project={p.id}
      data-current={current || undefined}
      onContextMenu={(e) => {
        e.preventDefault();
        openMenu(e.clientX, e.clientY, [
          { label: current ? 'Back to this mix' : 'Open', icon: FolderOpen, onSelect: () => open(p.id) },
          { label: 'Rename', icon: Pencil, onSelect: () => setRenaming(true) },
          { label: 'Delete', icon: Trash2, danger: true, divide: true, onSelect: () => removeProject(p.id) },
        ]);
      }}
    >
      <button type="button" className="pmm-card-open" onClick={() => open(p.id)} aria-label={`Open ${p.name}`}>
        <Thumb blob={p.thumb} />
        {!renaming && (
          <div className="pmm-card-text">
            <div className="pmm-card-name">{p.name}</div>
            <div className="pmm-card-meta">{current ? 'Open now' : ago(p.updatedAt)}</div>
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
          <Popover.Trigger className="ib pmm-card-more" aria-label={`More for ${p.name}`}>
            <Ellipsis />
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Positioner side="top" align="end" sideOffset={6} collisionPadding={8} style={{ zIndex: 30 }}>
              <Popover.Popup className="pop pmm-menu">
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

/** The first screen: nothing open yet. */
export function Start({ messages }: { messages: ReactNode }) {
  const projects = useMix((s) => s.projects);
  const touch = useIsTouch();
  return (
    <>
      <div className="pmm-start">
        <div className="pmm-start-card">
          <div className="pmm-start-art" aria-hidden>
            <span />
            <span />
            <span />
          </div>
          <div className="flex items-center gap-3">
            <h1>PhotoCircle Mix</h1>
            <span className="pmm-tag">Experimental</span>
          </div>
          <p>Cut people and things out of photos, put them together, give them a look, and remove what you don&rsquo;t want. Your photos stay on this device.</p>
          <div className="pmm-start-actions">
            <button type="button" className="btn" data-variant="primary" data-size="lg" onClick={() => void choosePhotos()}>
              <ImagePlus aria-hidden />
              Add photos
            </button>
            <button type="button" className="btn" data-size="lg" onClick={() => useMix.setState({ sheet: 'blank-logo' })}>
              <Shapes aria-hidden />
              Add a logo
            </button>
            <button type="button" className="btn" data-size="lg" onClick={() => useMix.setState({ sheet: 'blank' })}>
              <PaintBucket aria-hidden />
              Background color
            </button>
          </div>
          {!touch && <p className="pmm-start-note">Or drop or paste photos anywhere.</p>}
          {projects.length > 0 && (
            <div className="pmm-recent">
              <div className="pmm-recent-head">
                <span className="label">Recent</span>
                <Tip label="All your mixes" side="top">
                  <button type="button" className="chip" onClick={() => void showLibrary()}>
                    <LayoutGrid aria-hidden />
                    My mixes
                  </button>
                </Tip>
              </div>
              <div className="pmm-recent-list scroll-x">
                {projects.slice(0, 8).map((p) => (
                  <button key={p.id} type="button" className="pmm-recent-item" data-project={p.id} onClick={() => void openProject(p.id)}>
                    <Thumb blob={p.thumb} />
                    <span>{p.name}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
      <div className="chrome-top pmm-top">
        <TopLeft />
      </div>
      {messages}
    </>
  );
}

/** My mixes. Back goes to the mix that was open, or to the first screen. */
export function Library({ messages }: { messages: ReactNode }) {
  const projects = useMix((s) => s.projects);
  const openName = useMix((s) => s.hist?.present.name ?? null);
  return (
    <>
      <div className="pmm-home">
        <div className="pmm-home-inner">
          <h1>My mixes</h1>
          <p className="pmm-sub">Saved in this browser as you work. Your photos stay on this device.</p>
          <div className="pmm-grid">
            {/* The same choices as the first screen: a photo, a logo or a background color. */}
            <button type="button" className="pmm-new" onClick={() => void closeProject()}>
              <ImagePlus aria-hidden />
              <b>New mix</b>
              <span>From a photo, a logo or a color</span>
            </button>
            {projects.map((p) => (
              <Card key={p.id} p={p} />
            ))}
          </div>
        </div>
      </div>
      <div className="chrome-top pmm-top">
        <div className="glass bar">
          <Tip label={openName ? `Back to “${openName}”` : 'Back'} side="bottom">
            <button type="button" className="pmm-home-link" aria-label="Back" onClick={leaveLibrary}>
              <ChevronLeft aria-hidden />
              Back
            </button>
          </Tip>
        </div>
      </div>
      {messages}
    </>
  );
}
