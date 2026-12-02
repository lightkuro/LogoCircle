/**
 * Generate: make a picture from words, or change the picked layer by words. Shown in the
 * desktop app when generative tools are on (Settings › Generative). The words for filling,
 * expanding and cutting out live in those tools' own panels; `GenWords` and `GenQuality` are
 * the pieces they share with this one.
 */
import { useState } from 'react';
import { Check, Sparkles } from 'lucide-react';
import { Segmented } from '@/ui/primitives';
import { genEditLayer, genNewPicture, setTool } from '../state/actions';
import type { Layer } from '../core/model';
import { keep, useMix } from '../state/store';

/** Quick or High quality: which of the two models chosen in Settings a job uses. */
export function GenQuality() {
  const quality = useMix((s) => s.genQuality);
  return (
    <Segmented
      label="Quick or high quality"
      value={quality}
      onChange={(v) => {
        keep('pcm.gen.quality', v);
        useMix.setState({ genQuality: v });
      }}
      options={[
        { value: 'quick', label: 'Quick', tip: 'The model chosen for quick work in Settings' },
        { value: 'best', label: 'High quality', tip: 'The model chosen for the best result in Settings. Slower' },
      ]}
    />
  );
}

/** The box the words go in. Enter runs; Shift+Enter starts a new line. */
export function GenWords({ value, onChange, placeholder, label, onEnter }: { value: string; onChange: (v: string) => void; placeholder: string; label: string; onEnter?: () => void }) {
  return (
    <textarea
      className="field pmm-words pmm-gen-words"
      rows={1}
      value={value}
      aria-label={label}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => {
        // Letters typed here are words, not tool shortcuts.
        e.stopPropagation();
        if (e.key === 'Enter' && !e.shiftKey && onEnter) {
          e.preventDefault();
          onEnter();
        }
      }}
    />
  );
}

const SHAPES = { square: 1, wide: 3 / 2, tall: 2 / 3 } as const;

export function GenPanel({ layer }: { layer: Layer | null }) {
  const busy = useMix((s) => !!s.busy);
  const canEdit = !!layer && layer.kind === 'photo';
  const [mode, setMode] = useState<'new' | 'edit'>('new');
  const [shape, setShape] = useState<keyof typeof SHAPES>('square');
  const [words, setWords] = useState('');
  const editing = mode === 'edit' && canEdit;
  const go = (): void => {
    const text = words.trim();
    if (!text || busy) return;
    if (editing && layer) void genEditLayer(layer.id, text);
    else void genNewPicture(text, SHAPES[shape]);
  };
  return (
    <div className="pmm-panel glass rise" data-testid="gen-panel">
      <div className="pmm-row">
        <GenWords value={words} onChange={setWords} onEnter={go} label="What to make" placeholder={editing ? 'How should this layer change? "Make it snow"' : 'Describe the picture to make'} />
      </div>
      <div className="pmm-chips">
        <Segmented
          label="Make a new picture or change this layer"
          value={editing ? 'edit' : 'new'}
          onChange={(v) => setMode(v)}
          options={[
            { value: 'new', label: 'New picture', tip: 'Adds it as a layer' },
            { value: 'edit', label: 'Change layer', tip: canEdit ? 'Redraws the picked photo as you describe' : 'Pick a photo layer first' },
          ]}
        />
        {!editing && (
          <Segmented
            label="Shape of the new picture"
            value={shape}
            onChange={setShape}
            options={[
              { value: 'square', label: 'Square' },
              { value: 'wide', label: 'Wide' },
              { value: 'tall', label: 'Tall' },
            ]}
          />
        )}
        <GenQuality />
        <button type="button" className="chip" data-active="true" disabled={!words.trim() || busy} onClick={go}>
          <Sparkles aria-hidden />
          Generate
        </button>
        <span className="pmm-spacer" />
        <button type="button" className="chip" data-active="true" onClick={() => setTool(null)}>
          <Check aria-hidden />
          Done
        </button>
      </div>
    </div>
  );
}
