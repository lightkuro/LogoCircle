/**
 * Settings › Generative, for the desktop app: the switch that turns the generative tools on,
 * which model does quick work and which does the best work, the models to download or remove,
 * and (under Advanced) how they are run. No props; it reads and changes everything through
 * ./gen and the editor's store.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Segmented } from '@/ui/primitives';
import { keep, useMix } from '../state/store';
import { syncTools } from '../state/tools';
import { formatSize } from './ExtrasList';
import { genInstall, genOpenLog, genRemove, genSetSettings, genStatus, genTidy, type GenModel, type GenSettings as Settings, type GenStatus } from './gen';
import './extras.css';

interface Download {
  fraction: number;
  stop: AbortController;
}

/** What a restricted licence means, in the model's own terms. Shown before its download starts. */
const RESTRICTED =
  'This model is under a research licence: it may be used for research or evaluation only, not for paid or business work. It is downloaded from Hugging Face to this computer, and by downloading it you accept its licence. What you make with it is your responsibility.';

function ModelRow({
  model,
  download,
  error,
  onDownload,
  onCancel,
  onRemove,
}: {
  model: GenModel;
  download?: Download;
  error?: string;
  onDownload: () => void;
  onCancel: () => void;
  onRemove: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const percent = download ? Math.round(download.fraction * 100) : 0;
  const partly = !model.installed && !download && model.bytes > 0;
  return (
    <li className="pcx-row" data-testid={`gen-${model.id}`} data-installed={model.installed}>
      <div className="pcx-text">
        <div className="pcx-name">
          {model.name}
          {model.installed && <span className="pcx-tag">Installed</span>}
          {model.restricted && (
            <span className="pcx-tag" data-tone="warn">
              Research only
            </span>
          )}
        </div>
        <div className="pcx-gives">{model.gives}</div>
        <div className="pcx-meta">
          {model.installed ? formatSize(model.size) : `${formatSize(model.need)} to download`}
          {' · '}
          {model.by}
          {' · '}
          <a href={model.licenceUrl} target="_blank" rel="noreferrer">
            {model.licence}
          </a>
        </div>
        {partly && <div className="pcx-meta">{formatSize(model.bytes)} is here already (shared with another model, or a stopped download).</div>}
        {download && (
          <div className="pcx-progress" role="progressbar" aria-label={`Downloading ${model.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
            <i style={{ transform: `scaleX(${download.fraction})` }} />
            <span>{percent}%</span>
          </div>
        )}
        {asking && !download && !model.installed && (
          <div className="pcx-warn" role="group" aria-label={`Before downloading ${model.name}`}>
            <p>{RESTRICTED}</p>
            <label>
              <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} /> I will use it for research or evaluation only
            </label>
            <div className="pcx-warn-actions">
              <button
                type="button"
                className="btn"
                data-variant="primary"
                disabled={!agreed}
                onClick={() => {
                  setAsking(false);
                  onDownload();
                }}
              >
                Download
              </button>
              <button type="button" className="btn" onClick={() => setAsking(false)}>
                Not now
              </button>
            </div>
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
        ) : model.installed ? (
          <button type="button" className="chip" data-tone="danger" onClick={onRemove} aria-label={`Remove ${model.name}`}>
            Remove
          </button>
        ) : (
          !asking && (
            <>
              <button type="button" className="btn" data-variant="primary" onClick={() => (model.restricted ? setAsking(true) : onDownload())} aria-label={`Download ${model.name}`}>
                Download
              </button>
              {partly && (
                <button type="button" className="chip" data-tone="danger" onClick={onRemove} aria-label={`Delete what is downloaded of ${model.name}`}>
                  Delete
                </button>
              )}
            </>
          )
        )}
      </div>
    </li>
  );
}

/** A number box that saves when left, not on every key. */
function NumberBox({ label, value, min, max, step = 1, disabled, onSave }: { label: string; value: number; min: number; max: number; step?: number; disabled?: boolean; onSave: (v: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  return (
    <input
      className="pcx-input"
      type="number"
      aria-label={label}
      value={text}
      min={min}
      max={max}
      step={step}
      disabled={disabled}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => {
        const v = Math.max(min, Math.min(max, Number(text)));
        if (Number.isFinite(v) && v !== value) onSave(v);
        else setText(String(value));
      }}
    />
  );
}

/** What each way of using memory means, said under the choice. */
const MEMORY_NOTES: Record<Settings['memory'], string> = {
  fit: 'One part on the graphics card at a time; whatever does not fit waits in system memory. Works on 6 GB cards.',
  card: 'No offloading: every part stays on the graphics card. Fastest, but all of it must fit there at once.',
  'encoder-cpu': 'The text encoder runs on the processor; the rest runs on the graphics card.',
  cpu: 'No graphics card at all. Very slow.',
};

function Advanced({ status, change, refresh }: { status: GenStatus; change: (c: Partial<Settings>) => void; refresh: () => void }) {
  const s = status.settings;
  const installed = status.models.filter((m) => m.installed);
  const [extra, setExtra] = useState(s.extra);
  useEffect(() => setExtra(s.extra), [s.extra]);
  const own = (id: string, key: 'steps' | 'cfg', v: number): void => change({ perModel: { ...s.perModel, [id]: { ...s.perModel[id], [key]: v } } });
  return (
    <details className="pcx-advanced" data-testid="gen-advanced">
      <summary>Advanced</summary>
      <div className="pmm-setting">
        <span>Memory</span>
        <select className="pcx-input" data-long="" aria-label="How models use memory" value={s.memory} onChange={(e) => change({ memory: e.target.value as Settings['memory'] })}>
          <option value="fit">Fit in memory</option>
          <option value="card">All on the card</option>
          <option value="encoder-cpu">Encoder on processor</option>
          <option value="cpu">Processor only</option>
        </select>
      </div>
      <p className="pcx-note">{MEMORY_NOTES[s.memory]}</p>
      <div className="pmm-setting">
        <span>Graphics memory to use, GB (0: all that is free)</span>
        <NumberBox label="Graphics memory to use, in gigabytes" value={s.maxVram} min={0} max={256} step={0.5} onSave={(maxVram) => change({ maxVram })} />
      </div>
      <div className="pmm-setting">
        <span>Model precision</span>
        <Segmented<Settings['precision']>
          label="Model precision"
          value={s.precision}
          onChange={(precision) => change({ precision })}
          options={[
            { value: 'q4', label: '4-bit', tip: 'Smallest and fastest to load. The default' },
            { value: 'q8', label: '8-bit', tip: 'About twice the size, closer to the full model' },
            { value: 'full', label: 'Full', tip: 'The full model: 7 to 13 GB for this part alone' },
          ]}
        />
      </div>
      <div className="pmm-setting">
        <span>Text encoder precision</span>
        <Segmented<Settings['encoder']>
          label="Text encoder precision"
          value={s.encoder}
          onChange={(encoder) => change({ encoder })}
          options={[
            { value: 'q4', label: '4-bit' },
            { value: 'q8', label: '8-bit', tip: 'Reads prompts a little more exactly. About twice the size' },
          ]}
        />
      </div>
      <p className="pcx-note">A different precision is a different file: the models then show what is left to download.</p>
      <div className="pmm-setting">
        <span>Working size</span>
        <Segmented
          label="Largest side a model works at"
          value={String(s.size)}
          onChange={(v) => change({ size: Number(v) })}
          options={[
            { value: '768', label: '768', tip: 'Quicker, less memory' },
            { value: '1024', label: '1024' },
            { value: '1536', label: '1536', tip: 'Finer, slower, more memory' },
          ]}
        />
      </div>
      <div className="pmm-setting">
        <span>Processor threads (0: automatic)</span>
        <NumberBox label="Processor threads" value={s.threads} min={0} max={256} onSave={(threads) => change({ threads })} />
      </div>
      {installed.map((m) => (
        <div className="pmm-setting" key={m.id} data-testid={`gen-own-${m.id}`}>
          <span>{m.name}: steps, guidance</span>
          <span className="pcx-pair">
            <NumberBox
              label={`${m.name}: steps`}
              value={m.fixedSteps ? m.steps : (s.perModel[m.id]?.steps ?? m.steps)}
              min={1}
              max={150}
              disabled={m.fixedSteps}
              onSave={(v) => own(m.id, 'steps', v)}
            />
            <NumberBox label={`${m.name}: guidance`} value={s.perModel[m.id]?.cfg ?? m.cfg} min={0} max={20} step={0.5} onSave={(v) => own(m.id, 'cfg', v)} />
          </span>
        </div>
      ))}
      <div className="pmm-setting" data-wide="">
        <span>Extra options for the runner</span>
        <input
          className="pcx-input"
          data-long=""
          aria-label="Extra options for the runner"
          value={extra}
          spellCheck={false}
          placeholder="--flash-attn on"
          onChange={(e) => setExtra(e.target.value)}
          onBlur={() => extra !== s.extra && change({ extra })}
        />
      </div>
      <div className="pcx-warn-actions">
        <button type="button" className="btn" onClick={() => void genOpenLog()}>
          Open the last log
        </button>
        {status.spare > 0 && (
          <button type="button" className="btn" onClick={() => void genTidy().then(refresh)}>
            Delete unused files ({formatSize(status.spare)})
          </button>
        )}
        <button type="button" className="btn" onClick={() => change(status.defaults)}>
          Reset
        </button>
      </div>
    </details>
  );
}

export default function GenSettings() {
  const on = useMix((s) => s.gen);
  const quick = useMix((s) => s.genQuick);
  const best = useMix((s) => s.genBest);
  const [status, setStatus] = useState<GenStatus | null>(null);
  const [downloads, setDownloads] = useState<Record<string, Download>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const alive = useRef(true);

  const refresh = useCallback(() => {
    void genStatus().then(
      (s) => alive.current && setStatus(s),
      () => undefined,
    );
  }, []);
  useEffect(() => {
    alive.current = true;
    refresh();
    return () => {
      alive.current = false;
    };
  }, [refresh]);

  const turn = (v: 'on' | 'off'): void => {
    keep('pcm.gen', v);
    useMix.setState(v === 'on' ? { gen: true } : { gen: false, genFill: false, tool: useMix.getState().tool === 'gen' ? null : useMix.getState().tool });
    void syncTools();
  };
  const slot = (key: 'pcm.gen.quick' | 'pcm.gen.best', field: 'genQuick' | 'genBest', id: string): void => {
    keep(key, id);
    useMix.setState({ [field]: id } as Partial<ReturnType<typeof useMix.getState>>);
  };
  const change = (c: Partial<Settings>): void =>
    void genSetSettings(c).then(
      (s) => alive.current && setStatus(s),
      () => undefined,
    );
  const setError = (id: string, message?: string): void =>
    setErrors((e) => {
      const next = { ...e };
      if (message) next[id] = message;
      else delete next[id];
      return next;
    });

  const start = (model: GenModel): void => {
    const stop = new AbortController();
    setError(model.id);
    setDownloads((d) => ({ ...d, [model.id]: { fraction: 0, stop } }));
    genInstall(model.id, (fraction) => alive.current && setDownloads((d) => (d[model.id] ? { ...d, [model.id]: { fraction, stop } } : d)), stop.signal)
      .catch((e: unknown) => {
        if (alive.current && !stop.signal.aborted) setError(model.id, e instanceof Error ? e.message : 'Download failed.');
      })
      .finally(() => {
        if (!alive.current) return;
        setDownloads((d) => {
          const next = { ...d };
          delete next[model.id];
          return next;
        });
        refresh();
      });
  };

  const options = (status?.models ?? []).map((m) => ({ id: m.id, label: m.installed ? m.name : `${m.name} (not downloaded)` }));
  return (
    <section className="pcx-list" aria-label="Generative" data-testid="generative">
      <span className="label">Generative</span>
      <div className="pmm-setting">
        <span>Generative tools</span>
        <Segmented
          label="Generative tools"
          value={on ? 'on' : 'off'}
          onChange={turn}
          options={[
            { value: 'off', label: 'Off' },
            { value: 'on', label: 'On', tip: 'Adds Generate to the tools, and words to Fill, Expand and Cut out' },
          ]}
        />
      </div>
      <p className="pcx-note">
        Make a picture from words, change a layer by describing it, fill or expand with what you ask for, and cut out by naming the thing. Each needs a model from the list below (5 to 10 GB) and works
        best with a graphics card of 6 GB or more. Photos stay on this computer.
      </p>
      {on && status && !status.runner && (
        <p className="pcx-error" role="alert">
          This build of the app came without the program that runs these models.
        </p>
      )}
      {on && status && (
        <>
          <div className="pmm-setting">
            <span>Quick</span>
            <select className="pcx-input" data-long="" aria-label="Model for quick work" value={quick} onChange={(e) => slot('pcm.gen.quick', 'genQuick', e.target.value)}>
              {options.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
          <div className="pmm-setting">
            <span>High quality</span>
            <select className="pcx-input" data-long="" aria-label="Model for high quality" value={best} onChange={(e) => slot('pcm.gen.best', 'genBest', e.target.value)}>
              {options.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
          <ul className="pcx-rows">
            {status.models.map((m) => (
              <ModelRow
                key={m.id}
                model={m}
                download={downloads[m.id]}
                error={errors[m.id] ?? m.error}
                onDownload={() => start(m)}
                onCancel={() => downloads[m.id]?.stop.abort()}
                onRemove={() => {
                  setError(m.id);
                  void genRemove(m.id).then(refresh, (e: unknown) => alive.current && setError(m.id, e instanceof Error ? e.message : 'Could not remove.'));
                }}
              />
            ))}
          </ul>
          <Advanced status={status} change={change} refresh={refresh} />
        </>
      )}
    </section>
  );
}
