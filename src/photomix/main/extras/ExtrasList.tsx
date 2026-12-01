/**
 * The list of optional tools for a Settings sheet: what each gives, its size and licence,
 * Download with progress and Cancel, Remove once installed, and the space used.
 * No props; it reads and changes everything through ./index.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { DESKTOP, PACKS, RUNTIME, downloadPlan, installPack, onPacksChanged, packStatus, removePack, spaceUsed, type DownloadPlan, type Pack, type PackState, type SpaceUsed } from './index';
import './extras.css';

/** Sizes as file managers show them: decimal megabytes. */
export function formatSize(bytes: number): string {
  if (bytes < 1e6) return `${Math.max(1, Math.round(bytes / 1e3))} kB`;
  if (bytes < 1e9) return `${Math.round(bytes / 1e6)} MB`;
  return `${(bytes / 1e9).toFixed(1)} GB`;
}

interface Download {
  fraction: number;
  stop: AbortController;
}

function Row({
  pack,
  state,
  plan,
  download,
  error,
  onDownload,
  onCancel,
  onRemove,
}: {
  pack: Pack;
  state?: PackState;
  plan?: DownloadPlan;
  download?: Download;
  error?: string;
  onDownload: () => void;
  onCancel: () => void;
  onRemove: () => void;
}) {
  const installed = state?.installed ?? false;
  const stoppedAt = !installed && !download && state && state.bytes > 0 ? state.bytes : 0;
  const percent = download ? Math.round(download.fraction * 100) : 0;
  return (
    <li className="pcx-row" data-testid={`extra-${pack.id}`} data-installed={installed}>
      <div className="pcx-text">
        <div className="pcx-name">
          {pack.name}
          {installed && <span className="pcx-tag">Installed</span>}
        </div>
        <div className="pcx-gives">{pack.gives}</div>
        <div className="pcx-meta">
          {formatSize(pack.bytes)}
          {!installed && plan && plan.runtime > 0 && ` + ${formatSize(plan.runtime)} runtime, once`}
          {' · '}
          <a href={pack.link} target="_blank" rel="noreferrer" title={pack.from}>
            {pack.licence}
          </a>
        </div>
        {pack.memoryGb && <div className="pcx-meta">Needs about {pack.memoryGb} GB of free memory while it runs.</div>}
        {!installed && plan?.outside && <div className="pcx-meta">{DESKTOP ? `Downloads from ${plan.outside}.` : `Downloads from ${plan.outside}, not from this site.`}</div>}
        {!installed && plan && !plan.available && <div className="pcx-meta">Not available right now.</div>}
        {stoppedAt > 0 && <div className="pcx-meta">Stopped at {formatSize(stoppedAt)}. Download carries on from there.</div>}
        {download && (
          <div className="pcx-progress" role="progressbar" aria-label={`Downloading ${pack.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
            <i style={{ transform: `scaleX(${download.fraction})` }} />
            <span>{percent}%</span>
          </div>
        )}
        {error && (
          <div className="pcx-error" role="alert">
            {error}
          </div>
        )}
      </div>
      <div className="pcx-actions">
        {download ? (
          <button type="button" className="btn" onClick={onCancel}>
            Cancel
          </button>
        ) : installed ? (
          <button type="button" className="chip" data-tone="danger" onClick={onRemove} aria-label={`Remove ${pack.name}`}>
            Remove
          </button>
        ) : (
          <>
            <button type="button" className="btn" data-variant="primary" disabled={plan ? !plan.available : false} onClick={onDownload} aria-label={`Download ${pack.name}`}>
              Download
            </button>
            {stoppedAt > 0 && (
              <button type="button" className="chip" data-tone="danger" onClick={onRemove} aria-label={`Delete the stopped download of ${pack.name}`}>
                Delete
              </button>
            )}
          </>
        )}
      </div>
    </li>
  );
}

export default function ExtrasList() {
  const [status, setStatus] = useState<Record<string, PackState>>({});
  const [plans, setPlans] = useState<Record<string, DownloadPlan>>({});
  const [space, setSpace] = useState<SpaceUsed | null>(null);
  const [downloads, setDownloads] = useState<Record<string, Download>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const alive = useRef(true);

  const refresh = useCallback(async () => {
    const [nextStatus, nextSpace, ...nextPlans] = await Promise.all([packStatus(), spaceUsed(), ...PACKS.map((p) => downloadPlan(p.id).catch(() => null))]);
    if (!alive.current) return;
    setStatus(nextStatus);
    setSpace(nextSpace);
    setPlans(Object.fromEntries(PACKS.flatMap((p, i) => (nextPlans[i] ? [[p.id, nextPlans[i]]] : []))));
  }, []);

  useEffect(() => {
    alive.current = true;
    void refresh();
    const off = onPacksChanged(() => void refresh());
    return () => {
      alive.current = false;
      off();
    };
  }, [refresh]);

  const setError = (id: string, message?: string): void =>
    setErrors((e) => {
      const next = { ...e };
      if (message) next[id] = message;
      else delete next[id];
      return next;
    });

  const start = (pack: Pack): void => {
    const stop = new AbortController();
    setError(pack.id);
    setDownloads((d) => ({ ...d, [pack.id]: { fraction: 0, stop } }));
    installPack(pack.id, (fraction) => alive.current && setDownloads((d) => (d[pack.id] ? { ...d, [pack.id]: { fraction, stop } } : d)), stop.signal)
      .catch((e: unknown) => {
        // Cancel is not an error to report.
        if (alive.current && !stop.signal.aborted) setError(pack.id, e instanceof Error ? e.message : 'Download failed.');
      })
      .finally(() => {
        if (!alive.current) return;
        setDownloads((d) => {
          const next = { ...d };
          delete next[pack.id];
          return next;
        });
        void refresh();
      });
  };

  const remove = (pack: Pack): void => {
    setError(pack.id);
    removePack(pack.id).catch((e: unknown) => alive.current && setError(pack.id, e instanceof Error ? e.message : 'Could not remove.'));
  };

  const noWebGpu = Object.values(plans).some((p) => !p.webgpu);
  return (
    <section className="pcx-list" aria-label="Extra tools">
      <span className="label">Extra tools</span>
      <p className="pcx-note">Optional downloads, kept {DESKTOP ? 'on this computer' : 'in this browser'}. Photos stay on this device.</p>
      <ul className="pcx-rows">
        {PACKS.map((pack) => (
          <Row
            key={pack.id}
            pack={pack}
            state={status[pack.id]}
            plan={plans[pack.id]}
            download={downloads[pack.id]}
            error={errors[pack.id]}
            onDownload={() => start(pack)}
            onCancel={() => downloads[pack.id]?.stop.abort()}
            onRemove={() => remove(pack)}
          />
        ))}
      </ul>
      <p className="pcx-note" data-testid="extras-space" aria-live="polite">
        Space used: {space && space.total > 0 ? formatSize(space.total) : 'none'}
        {space && space.runtime > 0 && ` (${formatSize(space.runtime)} of it the shared runtime, ${RUNTIME.name} ${RUNTIME.version})`}.
        {space && space.total > 0 && !space.persistent && ' The browser may delete downloads when storage runs low.'}
      </p>
      {noWebGpu && <p className="pcx-note">No WebGPU in this browser: the tools work, but slowly.</p>}
    </section>
  );
}
