import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AlignCenter, AlignLeft, AlignRight, ChevronDown, Search, Upload, X } from 'lucide-react';
import { toast } from 'sonner';
import '@/styles/text.css';
import { ringsBBox, ringsToPath, type Pt, type Ring } from '@/geom';
import { getDoc, useDoc } from '@/store/doc';
import { resolveFill } from '@/model/doc';
import { ui, useUi } from '@/store/ui';
import { buildText, commitText, placeText, tidyText, viewCenter, type BuiltText, type TextInput } from '@/actions';
import { clearTextPreview, useTextPreview } from '@/canvas/textPreview';
import type { TextStyle } from '@/text/styles';
import type { Border, TextInfo } from '@/model/types';
import { LEADING } from '@/text/wrap';
import type { Block, Layout } from '@/text/layout';
import { FontSettings, rememberedStyle, rememberStyle } from './FontSettings';
import { DEFAULT_FONT, FONTS, FONT_KINDS, type FontDef, type FontKind } from '@/text/fonts';
import { addCustomFont, cssFontLoaded, cssFontReady, customFonts, cssFamily, isCustomFont, removeCustomFont, restoreCustomFonts } from '@/text/load';
import { useIsPhone, useLayoutKind } from '@/store/settings';
import { Segmented, Sheet, Slider } from '../primitives';

type View = ReturnType<typeof ui>['view'];

/** The pages of the phone panel. */
type Page = 'font' | 'size' | 'color';

/** What the previews say until a word has been typed. */
const PLACEHOLDER = 'Test';
const POPULAR = FONTS.filter((f) => f.popular);
const MORE = FONTS.filter((f) => !f.popular);

const lastFont = (): string => {
  try {
    const id = localStorage.getItem('lc.font');
    if (id && (FONTS.some((f) => f.id === id) || isCustomFont(id))) return id;
  } catch {
    /* private mode */
  }
  return DEFAULT_FONT;
};

// --- one observer for every tile: a font file is fetched when its tile comes into view ---

let observer: IntersectionObserver | null = null;
const waiting = new WeakMap<Element, () => void>();

function whenVisible(el: Element, run: () => void): () => void {
  if (typeof IntersectionObserver !== 'function') {
    run();
    return () => undefined;
  }
  observer ??= new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const cb = waiting.get(entry.target);
        waiting.delete(entry.target);
        observer!.unobserve(entry.target);
        cb?.();
      }
    },
    { rootMargin: '140px 0px' },
  );
  waiting.set(el, run);
  observer.observe(el);
  return () => {
    waiting.delete(el);
    observer?.unobserve(el);
  };
}

const FontTile = memo(function FontTile({ def, word, active, onPick, onRemove }: { def: FontDef; word: string; active: boolean; onPick: (id: string) => void; onRemove?: (id: string) => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  // null = still loading, '' = could not load (falls back to the system font)
  const [family, setFamily] = useState<string | null>(() => (cssFontLoaded(def) ? cssFamily(def) : null));

  useEffect(() => {
    if (family !== null || !ref.current) return;
    let alive = true;
    const stop = whenVisible(ref.current, () => {
      cssFontReady(def).then(
        (f) => alive && setFamily(f),
        () => alive && setFamily(''),
      );
    });
    return () => {
      alive = false;
      stop();
    };
  }, [def, family]);

  return (
    <div className="tx-tile">
      <button ref={ref} type="button" className="tx-font" aria-pressed={active} aria-label={def.name} title={def.name} onClick={() => onPick(def.id)}>
        <span className="tx-font-word" data-ready={family !== null} style={{ fontFamily: family ? `'${family}', system-ui, sans-serif` : undefined }} aria-hidden>
          {word}
        </span>
        <span className="tx-font-name">{def.name}</span>
      </button>
      {family === null && <span className="tx-font-wait" aria-hidden />}
      {onRemove && (
        <button type="button" className="tx-remove" aria-label={`Remove ${def.name}`} onClick={() => onRemove(def.id)}>
          <X />
        </button>
      )}
    </div>
  );
});

/** The lines of a built word, whether it is letters or outlines: one list of rings per letter or outline. */
function builtRings(built: BuiltText): Ring[][] {
  return [...built.shapes.map((sh) => sh.rings), ...built.guides.map((g) => (g.type === 'edges' ? [g.edges] : []))];
}

/**
 * The text as it will land on the canvas, on the canvas's own background.
 * Bigger sizes show bigger. Letters stay big enough to judge the font: text
 * too long or with too many lines for the box is cut off, not shrunk.
 */
function Preview({
  value,
  fontId,
  spacing,
  size,
  color,
  paper,
  style,
  border,
  outline,
  block,
}: {
  value: string;
  fontId: string;
  spacing: number;
  size: number;
  color: string;
  paper: string | null;
  style: TextStyle;
  border?: { width: number; color: string; hollow?: boolean };
  /** Drawn as thin lines, the way outlines show on the canvas. */
  outline?: boolean;
  /** How the text is set on the canvas, at its real size. */
  block: Block;
}) {
  const [layout, setLayout] = useState<Layout | null>(null);
  const styleKey = JSON.stringify(style);
  // laid out at size 100: the width lines break at shrinks to match
  const wrap = block.wrap !== undefined ? (block.wrap * 100) / Math.max(1, size) : undefined;
  useEffect(() => {
    let alive = true;
    const t = setTimeout(() => {
      void import('@/text/layout')
        .then((m) => m.layoutText(tidyText(value) || PLACEHOLDER, fontId, 100, spacing, style, { wrap, align: block.align, leading: block.leading }))
        .then((l) => alive && setLayout(l))
        .catch(() => alive && setLayout(null));
    }, 60);
    return () => {
      alive = false;
      clearTimeout(t);
    };
    // style is compared by value
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, fontId, spacing, styleKey, wrap, block.align, block.leading]);
  const d = useMemo(() => (layout ? layout.glyphs.map((g) => ringsToPath(g.rings, 1)).join('') : ''), [layout]);
  const w = Math.max(40, layout?.width ?? 200);
  const left = layout ? layout.left - (w - layout.width) / 2 : 0;
  const asc = layout?.ascent ?? 100;
  const desc = layout?.descent ?? -25;
  const lines = layout?.lines ?? 1;
  const step = layout?.lineHeight ?? 115;
  // the border shrinks to match too, and gets room around the word
  const bw = border ? (border.width * 100) / Math.max(1, size) : 0;
  const pad = 6 + bw;
  const high = asc - desc + bw * 2 + (lines - 1) * step;
  // From half the box at the smallest size to all of it at the largest on the slider. Two lines share the box; more are cut off.
  const k = 0.5 + 0.5 * Math.max(0, Math.min(1, (size - 40) / 440));
  const fill = lines > 1 ? Math.max(k, 0.94) * (high / (asc - desc + bw * 2 + Math.min(lines - 1, 1) * step)) : k;
  return (
    <div className={`tx-preview${paper ? '' : ' tx-checker'}${lines > 2 ? ' is-tall' : ''}`} style={paper ? { background: paper } : undefined} data-paper={paper ?? 'none'} data-lines={lines}>
      <svg viewBox={`${left - pad} ${-asc - bw} ${w + pad * 2} ${high}`} style={{ height: `${Math.round(fill * 100)}%` }} aria-label="Preview">
        {outline ? (
          <path d={d} className="tx-preview-outline" />
        ) : (
          <path
            d={d}
            fill={border?.hollow ? 'none' : color}
            stroke={border ? border.color : undefined}
            strokeWidth={border ? (border.hollow ? bw : bw * 2) : undefined}
            strokeLinejoin="round"
            paintOrder={border && !border.hollow ? 'stroke' : undefined}
          />
        )}
      </svg>
    </div>
  );
}

/** How much of the bottom of the screen the on-screen keyboard is covering. */
function useKeyboardInset(active: boolean): number {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!active || !vv) return void setInset(0);
    const update = (): void => setInset(Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop)));
    update();
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    return () => {
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
    };
  }, [active]);
  return inset;
}

/**
 * Phones: a panel that takes the lower half of the screen and leaves the
 * canvas in view. Pull it up (or tap its grip) for the whole thing; pull it
 * down to put it away.
 */
function HalfPanel({
  side = false,
  open,
  title,
  onClose,
  expanded,
  onExpanded,
  tall = false,
  top,
  children,
  bodyRef,
}: {
  /** A phone on its side: a full-height panel down the left edge, nothing to pull. */
  side?: boolean;
  open: boolean;
  title: string;
  /** Why it closes: Esc, or a tap elsewhere or a swipe down. */
  onClose: (why: 'escape' | 'away') => void;
  expanded: boolean;
  onExpanded: (v: boolean) => void;
  /** A page with more on it: the panel stands a little higher. */
  tall?: boolean;
  top: ReactNode;
  children: ReactNode;
  bodyRef: React.RefObject<HTMLDivElement | null>;
}) {
  const [mounted, setMounted] = useState(open);
  const [shown, setShown] = useState(false);
  const [pull, setPull] = useState<number | null>(null); // height in px while a finger is dragging the grip
  const panel = useRef<HTMLDivElement>(null);
  const drag = useRef<{ y: number; h: number; moved: boolean } | null>(null);
  const keyboard = useKeyboardInset(mounted);

  useEffect(() => {
    if (open) {
      setMounted(true);
      const id = requestAnimationFrame(() => requestAnimationFrame(() => setShown(true)));
      return () => cancelAnimationFrame(id);
    }
    setShown(false);
    const t = setTimeout(() => setMounted(false), 320);
    return () => clearTimeout(t);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose('escape');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!mounted) return null;
  const end = (e: React.PointerEvent): void => {
    const d = drag.current;
    drag.current = null;
    setPull(null);
    if (!d) return;
    const dy = e.clientY - d.y;
    if (!d.moved)
      onExpanded(!expanded); // a tap on the grip
    else if (dy < -36) onExpanded(true);
    else if (dy > 36) expanded ? onExpanded(false) : onClose('away');
  };
  return (
    <>
      <div className="txp-away" data-shown={shown || undefined} onPointerDown={() => onClose('away')} />
      <div
        ref={panel}
        className={side ? 'txp txp-side' : 'txp'}
        role="dialog"
        aria-label={title}
        data-shown={shown || undefined}
        data-expanded={expanded || undefined}
        data-tall={tall || undefined}
        data-pulling={pull !== null || undefined}
        style={
          side
            ? keyboard
              ? { bottom: keyboard + 8 }
              : undefined
            : { bottom: keyboard, ...(pull !== null ? { height: pull } : null), ...(keyboard ? { maxHeight: `calc(100dvh - ${keyboard}px - 8px)` } : null) }
        }
      >
        <div
          hidden={side}
          className="txp-handle"
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current = { y: e.clientY, h: panel.current?.offsetHeight ?? 0, moved: false };
          }}
          onPointerMove={(e) => {
            const d = drag.current;
            if (!d) return;
            const dy = e.clientY - d.y;
            if (Math.abs(dy) > 6) d.moved = true;
            if (d.moved) setPull(Math.max(120, Math.min(window.innerHeight * 0.94, d.h - dy)));
          }}
          onPointerUp={end}
          onPointerCancel={() => {
            drag.current = null;
            setPull(null);
          }}
        >
          <button type="button" className="txp-grip" aria-label={expanded ? 'Make the panel smaller' : 'Make the panel bigger'} aria-expanded={expanded} />
        </div>
        <div className="txp-top">{top}</div>
        <div className="txp-body" ref={bodyRef}>
          {children}
        </div>
      </div>
    </>
  );
}

export function TextSheet() {
  const open = useUi((s) => s.sheet === 'text');
  const target = useUi((s) => s.textTarget);
  const ink = useUi((s) => s.ink);
  const palette = useDoc((s) => s.doc.palette);
  const existing = useDoc((s) => (target ? s.doc.groups[target]?.text : undefined));
  const paper = useDoc((s) => s.doc.paper);

  const [value, setValue] = useState('');
  const [fontId, setFontId] = useState(lastFont);
  const [size, setSize] = useState(220);
  const [spacing, setSpacing] = useState(0);
  const [fill, setFill] = useState<number | string>(0);
  // a border around the letters: 0 wide is none
  const [border, setBorder] = useState<Border>({ width: 0, fill: 1 });
  // Outline: the letters come in as outlines to color in, cut or thicken
  const [outline, setOutline] = useState(false);
  // weight, italic and OpenType features of the chosen font
  const [style, setStyleState] = useState<TextStyle>({});
  // long lines break at the canvas's width; a new text is also kept small enough to fit the canvas
  const [wrap, setWrap] = useState(true);
  const [fit, setFit] = useState(true);
  const [align, setAlign] = useState<NonNullable<TextInfo['align']>>('center');
  const [leading, setLeading] = useState(LEADING);
  // how the text last came out: its size once fitted, how many lines, and the width it wraps at
  const [came, setCame] = useState<{ size: number; lines: number; wrap?: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [mine, setMine] = useState<FontDef[]>(customFonts);
  const [more, setMore] = useState(false);
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<FontKind | 'all'>('all');
  const input = useRef<HTMLTextAreaElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const phone = useIsPhone();
  // Phones get the compact panel: along the bottom when upright, down the left side when turned.
  const layout = useLayoutKind();
  const upright = layout === 'phone' || layout === 'side';
  const [expanded, setExpanded] = useState(false);
  const [page, setPage] = useState<Page>('font');
  const body = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const font = existing?.fontId ?? fontId;
    setValue(existing?.value ?? '');
    setFontId(font);
    setSize(existing?.size ?? 220);
    setSpacing(existing?.spacing ?? 0);
    // The color the letters have now: a word recolored on the canvas opens in that color, not the one it was typed in.
    const letters = target ? getDoc().shapes.filter((sh) => sh.group === target) : [];
    const worn = letters.length && letters.every((sh) => sh.fill !== null && sh.fill === letters[0]!.fill) ? letters[0]!.fill : null;
    setFill(worn ?? existing?.fill ?? (typeof ink === 'number' && ink < palette.length ? ink : 0));
    setWrap(existing ? existing.wrap !== undefined : true);
    setFit(!existing);
    setAlign(existing ? (existing.align ?? 'left') : 'center');
    setLeading(existing?.leading ?? LEADING);
    setCame(null);
    setBorder(existing?.border ?? { width: 0, fill: palette.length > 1 ? 1 : '#ffffff' });
    setOutline(false);
    setStyleState(existing ? { weight: existing.weight, italic: existing.italic, features: existing.features ?? [] } : rememberedStyle(font));
    clearTextPreview();
    latest.current = null;
    setQuery('');
    setKind('all');
    setExpanded(false);
    setPage('font');
    // A font from the long list stays in sight when the sheet reopens.
    setMore(MORE.some((f) => f.id === font));
    setMine(customFonts());
    void restoreCustomFonts().then(setMine);
    // On a phone the keyboard would cover the panel: it waits for a tap on the field.
    if (phone) return;
    const t = setTimeout(() => input.current?.focus(), 120);
    return () => clearTimeout(t);
    // Only when the sheet opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, target]);

  const goTo = (p: Page): void => {
    setPage(p);
    body.current?.scrollTo({ top: 0 });
  };

  const pick = (id: string): void => {
    setFontId(id);
    setStyleState(rememberedStyle(id));
    try {
      localStorage.setItem('lc.font', id);
    } catch {
      /* private mode: the choice lasts for this visit */
    }
  };

  const setStyle = (next: TextStyle): void => {
    setStyleState(next);
    rememberStyle(fontId, next);
  };

  const close = (): void => useUi.setState({ sheet: null, textTarget: null });
  // Nothing typed? Then it says "Test": a word to place now and change later.
  const text = tidyText(value) || PLACEHOLDER;
  const safeFill = typeof fill === 'number' && fill >= palette.length ? 0 : fill;
  const borderFill = typeof border.fill === 'number' && border.fill >= palette.length ? 0 : border.fill;
  const params: TextInput = {
    value: text,
    fontId,
    size,
    spacing,
    fill: safeFill,
    weight: style.weight,
    italic: style.italic,
    features: style.features,
    border: border.width > 0 && !outline ? { ...border, fill: borderFill } : undefined,
    ...(outline ? { outline: true } : null),
    wrap,
    align,
    leading,
    ...(fit && !existing ? { fit: true } : null),
  };
  const inputKey = JSON.stringify([params, target]);
  // A new text made to fit shows the size it came out at, which may be smaller than the one asked for.
  const fitting = fit && !existing;
  const shownSize = fitting && came ? Math.min(size, came.size) : size;

  // The word is drawn on the canvas as it is typed, and lands when the panel closes.
  const live = true;
  const latest = useRef<{ key: string; built: BuiltText } | null>(null);
  // Where a new word lands, fixed when the panel opens, so moving the canvas aside does not move it.
  const anchor = useRef<Pt | undefined>(undefined);
  // The view before the canvas slid aside to keep the word clear of the panel.
  const savedView = useRef<View | null>(null);
  const restoreView = (): void => {
    if (savedView.current) useUi.setState({ view: savedView.current });
    savedView.current = null;
  };
  /**
   * Slide the canvas just enough that the word is not under the panel: beside
   * a panel down the left, above one along the bottom (phones).
   */
  const reveal = (built: BuiltText | null | undefined): void => {
    const el = document.querySelector('.dialog[data-place="left"], .txp');
    const panel = el?.getBoundingClientRect();
    const stage = document.querySelector('.stage-svg')?.getBoundingClientRect();
    if (!built || !el || !panel || !stage) return;
    const base = savedView.current ?? ui().view;
    let lo = Infinity;
    let hi = -Infinity;
    let top = Infinity;
    let bottom = -Infinity;
    for (const rings of builtRings(built)) {
      const b = ringsBBox(rings);
      lo = Math.min(lo, b.x);
      hi = Math.max(hi, b.x + b.w);
      top = Math.min(top, b.y);
      bottom = Math.max(bottom, b.y + b.h);
    }
    if (!Number.isFinite(lo)) return;
    if (el.classList.contains('txp') && !el.classList.contains('txp-side')) {
      // along the bottom: the word goes in the room between the top bar and the panel
      const bars = [...document.querySelectorAll('.chrome-top > *, .hint-area > *')].map((x) => x.getBoundingClientRect().bottom);
      const from = Math.max(stage.top, ...bars) + 12 - stage.top;
      const to = panel.top - stage.top - 12;
      const t = top * base.k + base.y;
      const b = bottom * base.k + base.y;
      if (t >= from && b <= to) return restoreView();
      const room = to - from;
      const dy = b - t <= room ? from + (room - (b - t)) / 2 - t : from - t;
      savedView.current ??= ui().view;
      useUi.setState({ view: { ...base, y: base.y + dy } });
      return;
    }
    const l = lo * base.k + base.x;
    const r = hi * base.k + base.x;
    const free = panel.right - stage.left + 24;
    const room = stage.width - 24 - free;
    if (l >= free) return restoreView();
    // centred in the room beside the panel when it fits, else starting at its edge
    const dx = r - l <= room ? free + (room - (r - l)) / 2 - l : free - l;
    savedView.current ??= ui().view;
    useUi.setState({ view: { ...base, x: base.x + dx } });
  };
  useEffect(() => {
    if (!open || !live) return;
    anchor.current = viewCenter();
    // Dragging the panel wider (or taller), or a keyboard coming up, can cover the word: slide again.
    let ro: ResizeObserver | null = null;
    const again = (): void => reveal(latest.current?.built);
    const id = requestAnimationFrame(() => {
      const el = document.querySelector('.dialog[data-place="left"], .txp');
      if (!el || typeof ResizeObserver !== 'function') return;
      ro = new ResizeObserver(again);
      ro.observe(el);
    });
    // once the panel has slid in
    const settled = setTimeout(again, 380);
    window.visualViewport?.addEventListener('resize', again);
    return () => {
      cancelAnimationFrame(id);
      clearTimeout(settled);
      window.visualViewport?.removeEventListener('resize', again);
      ro?.disconnect();
      // the canvas slides back when the panel goes
      restoreView();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, live]);
  useEffect(() => {
    if (!open || !live) return;
    let alive = true;
    const key = inputKey;
    const t = setTimeout(() => {
      buildText(params, target, anchor.current).then(
        (built) => {
          // a newer change has started since: this one is out of date
          if (!alive) return;
          latest.current = built ? { key, built } : null;
          setCame(built ? { size: built.size, lines: built.lines, wrap: built.group.text?.wrap } : null);
          useTextPreview.setState(
            built
              ? {
                  d: builtRings(built)
                    .map((rings) => ringsToPath(rings))
                    .join(''),
                  fill: built.shapes[0]?.fill ?? null,
                  stroke: built.shapes[0]?.stroke ?? null,
                  outline: built.guides.length > 0,
                  hide: built.replaces,
                }
              : { d: null, stroke: null, outline: false, hide: null },
          );
          reveal(built);
        },
        () => undefined,
      );
    }, 30);
    return () => {
      alive = false;
      clearTimeout(t);
    };
    // the input is compared by value, through its key
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, live, inputKey]);

  /** Is the word being retyped exactly as it was? Then closing changes nothing. */
  const unchanged = (): boolean => {
    if (!existing) return false;
    const same = (a?: string[], b?: string[]): boolean => [...(a ?? [])].sort().join() === [...(b ?? [])].sort().join();
    return (
      !outline &&
      existing.value === text &&
      (existing.wrap !== undefined) === wrap &&
      (existing.align ?? 'left') === align &&
      Math.abs((existing.leading ?? LEADING) - leading) < 1e-6 &&
      existing.fontId === fontId &&
      existing.size === size &&
      existing.spacing === spacing &&
      existing.fill === safeFill &&
      JSON.stringify(existing.border ?? null) === JSON.stringify(params.border ?? null) &&
      existing.weight === style.weight &&
      !!existing.italic === !!style.italic &&
      same(existing.features, style.features)
    );
  };

  /** Desktop: put the word on the canvas. The panel goes at once; the preview stays until the word lands. */
  const land = async (): Promise<void> => {
    const key = inputKey;
    const ready = latest.current?.key === key ? latest.current.built : null;
    latest.current = null;
    close();
    try {
      if (unchanged()) return;
      const built = ready ?? (await buildText(params, target, anchor.current));
      if (built) placeText(built);
    } catch {
      toast.error("Font didn't load. Check connection and try again.");
    } finally {
      clearTextPreview();
    }
  };

  /** X or Esc: nothing changes. Anything else that closes the panel puts the word down. */
  const finish = (reason?: string): void => {
    if (!live) return close();
    if (reason === 'close-press' || reason === 'escape-key') {
      latest.current = null;
      clearTextPreview();
      return close();
    }
    void land();
  };

  const submit = async (): Promise<void> => {
    if (live) return land();
    if (busy) return;
    setBusy(true);
    try {
      const ok = await commitText(params, target);
      if (ok) close();
    } catch {
      toast.error("Font didn't load. Check connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  const upload = async (f: File | undefined): Promise<void> => {
    if (!f) return;
    try {
      const def = await addCustomFont(f);
      setMine(customFonts());
      pick(def.id);
    } catch {
      toast.error("Can't read that font. Use TTF, OTF or WOFF.");
    }
  };

  const remove = (id: string): void => {
    removeCustomFont(id);
    setMine(customFonts());
    if (fontId === id) pick(DEFAULT_FONT);
  };

  // The tiles show the word being typed, so fonts are compared on the real thing.
  const word = useMemo(() => {
    const t = tidyText(value).replace(/\s+/g, ' ');
    return t ? [...t].slice(0, 12).join('') : PLACEHOLDER;
  }, [value]);

  const q = query.trim().toLowerCase();
  const results = useMemo(() => {
    // Searching looks through everything; browsing shows what is not already above.
    const pool = q ? [...mine, ...FONTS] : MORE;
    return pool.filter((f) => (kind === 'all' || f.kind === kind) && (!q || f.name.toLowerCase().includes(q)));
  }, [q, kind, mine]);

  const title = existing ? 'Edit text' : 'Add text';
  const add = (
    <button
      type="button"
      className="btn"
      data-variant="primary"
      data-size={upright ? undefined : 'lg'}
      style={upright ? { height: 46, flexShrink: 0 } : { width: '100%' }}
      disabled={busy}
      onClick={() => void submit()}
    >
      {existing ? 'Update' : upright ? 'Add' : 'Add to canvas'}
    </button>
  );
  // The field grows with the lines typed, up to three; after that it scrolls.
  const rows = Math.max(1, Math.min(3, value.split('\n').length));
  const field = (
    <textarea
      ref={input}
      className="field tx-field"
      placeholder={PLACEHOLDER}
      value={value}
      rows={rows}
      maxLength={400}
      enterKeyHint={phone ? 'enter' : 'done'}
      autoCapitalize="none"
      autoCorrect="off"
      spellCheck={false}
      aria-label="Text"
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        // Enter adds the text; with Shift (or on a phone's keyboard) it starts a new line.
        if (e.key !== 'Enter' || e.shiftKey || phone || e.nativeEvent.isComposing) return;
        e.preventDefault();
        void submit();
      }}
    />
  );

  const preview = (
    <Preview
      value={value}
      fontId={fontId}
      spacing={spacing}
      size={shownSize}
      color={resolveFill({ palette }, safeFill)}
      paper={paper}
      style={style}
      border={params.border ? { width: params.border.width, color: resolveFill({ palette }, params.border.fill), hollow: params.border.hollow } : undefined}
      outline={outline}
      block={{ wrap: came?.wrap, align, leading }}
    />
  );

  const ownFont = (
    <span className="tx-own">
      <FontSettings fontId={fontId} style={style} onChange={setStyle} />
      <button type="button" className="tx-pill" onClick={() => file.current?.click()}>
        <Upload />
        Your font
      </button>
    </span>
  );
  const fonts = (
    <>
      {!upright && (
        <div className="tx-row" style={{ marginTop: 4 }}>
          <span className="label">Font</span>
          {ownFont}
        </div>
      )}
      <input
        ref={file}
        type="file"
        accept=".ttf,.otf,.woff,font/ttf,font/otf,font/woff"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          void upload(f);
        }}
      />

      <div className="tx-grid" role="group" aria-label="Fonts">
        {mine.map((f) => (
          <FontTile key={f.id} def={f} word={word} active={fontId === f.id} onPick={pick} onRemove={remove} />
        ))}
        {POPULAR.map((f) => (
          <FontTile key={f.id} def={f} word={word} active={fontId === f.id} onPick={pick} />
        ))}
      </div>

      <button type="button" className="tx-more" aria-expanded={more} onClick={() => setMore((m) => !m)}>
        <span>More fonts</span>
        <ChevronDown />
      </button>

      {more && (
        <>
          <div className="tx-search">
            <Search />
            <input
              className="field"
              type="search"
              placeholder={`Search all ${FONTS.length + mine.length} fonts`}
              value={query}
              aria-label="Search fonts"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="search"
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
            />
          </div>
          <div className="tx-kinds" role="group" aria-label="Kind of font">
            <button type="button" className="tx-pill" aria-pressed={kind === 'all'} onClick={() => setKind('all')}>
              All
            </button>
            {FONT_KINDS.map((k) => (
              <button key={k.kind} type="button" className="tx-pill" aria-pressed={kind === k.kind} onClick={() => setKind(k.kind)}>
                {k.label}
              </button>
            ))}
          </div>
          {results.length ? (
            <div className="tx-grid" role="group" aria-label="More fonts">
              {results.map((f) => (
                <FontTile key={f.id} def={f} word={word} active={fontId === f.id} onPick={pick} />
              ))}
            </div>
          ) : (
            <p className="tx-empty">No font by that name. Add one with Your font.</p>
          )}
        </>
      )}
      {upright && <div className="tx-row">{ownFont}</div>}
    </>
  );

  const sizeSlider = (
    <Slider
      label="Size"
      min={40}
      max={480}
      step={2}
      typeMax={1200}
      value={shownSize}
      onChange={(v) => {
        // asking for bigger than fits the canvas: it stops fitting
        if (fitting && came && came.size < size && v > came.size) setFit(false);
        setSize(v);
      }}
      format={(v) => String(Math.round(v))}
    />
  );
  const spacingSlider = <Slider label="Letter spacing" min={-8} max={40} typeMax={200} value={Math.round(spacing * 100)} onChange={(v) => setSpacing(v / 100)} format={(v) => String(Math.round(v))} />;
  const many = (came?.lines ?? 1) > 1;
  const ALIGN: { value: NonNullable<TextInfo['align']>; name: string; icon: ReactNode }[] = [
    { value: 'left', name: 'Left', icon: <AlignLeft /> },
    { value: 'center', name: 'Center', icon: <AlignCenter /> },
    { value: 'right', name: 'Right', icon: <AlignRight /> },
  ];
  // How lines are made and lined up. Lining up and line spacing only matter with more than one line.
  const lineControls = (
    <>
      <div className="tx-lines" role="group" aria-label="Lines">
        {!existing && (
          <button type="button" className="tx-pill" aria-pressed={fit} title="No bigger than fits the canvas" onClick={() => setFit(!fit)}>
            Fit canvas
          </button>
        )}
        <button type="button" className="tx-pill" aria-pressed={wrap} title="Long lines break at the canvas's width" onClick={() => setWrap(!wrap)}>
          Wrap
        </button>
        {many && (
          <span className="tx-align" role="group" aria-label="Line up">
            {ALIGN.map((a) => (
              <button key={a.value} type="button" className="tx-pill" aria-pressed={align === a.value} aria-label={a.name} title={a.name} onClick={() => setAlign(a.value)}>
                {a.icon}
              </button>
            ))}
          </span>
        )}
      </div>
      {many && (
        <div className="txp-slider">
          <span>Lines</span>
          <Slider label="Line spacing" min={70} max={200} typeMax={400} value={Math.round(leading * 100)} onChange={(v) => setLeading(v / 100)} format={(v) => String(Math.round(v))} />
        </div>
      )}
    </>
  );
  const sliders = upright ? (
    // Phones: one line each, so they fit in the half-height panel.
    <div className="txp-sliders">
      <div className="txp-slider">
        <span>Size</span>
        {sizeSlider}
      </div>
      <div className="txp-slider">
        <span>Spacing</span>
        {spacingSlider}
      </div>
      {lineControls}
    </div>
  ) : (
    <div>
      <div className="label">Size</div>
      {sizeSlider}
      <div className="label">Letter spacing</div>
      {spacingSlider}
    </div>
  );

  const colors = (
    <div className="tx-colors" role="group" aria-label="Color">
      {palette.map((c, i) => (
        <button
          key={i}
          type="button"
          className="tx-color"
          aria-pressed={!outline && safeFill === i}
          aria-label={`Color ${i + 1}`}
          onClick={() => {
            setFill(i);
            setOutline(false);
          }}
        >
          <span className="tx-color-dot" style={{ background: c }} />
          <span aria-hidden>{i + 1}</span>
        </button>
      ))}
      <button type="button" className="tx-color" aria-pressed={outline} aria-label="Outline" title="Outlines to color in, cut or thicken" onClick={() => setOutline(true)}>
        <span className="tx-color-dot is-outline" />
        <span aria-hidden>Outline</span>
      </button>
    </div>
  );

  // A border: how wide (none at 0), its color (the colors, or white or black), and hollow letters.
  const BORDER_EXTRA: { fill: string; name: string }[] = [
    { fill: '#ffffff', name: 'White' },
    { fill: '#000000', name: 'Black' },
  ];
  const borderControls = outline ? (
    <p className="tx-note">The letters come in as outlines. Color them in, cut them, or make them thicker.</p>
  ) : (
    <div className="tx-border" role="group" aria-label="Border">
      <div className="txp-slider">
        <span>Border</span>
        <Slider label="Border" min={0} max={40} typeMax={200} value={border.width} onChange={(v) => setBorder({ ...border, width: v })} format={(v) => (v === 0 ? 'None' : String(Math.round(v)))} />
      </div>
      {border.width > 0 && (
        <div className="tx-border-row">
          <div className="tx-colors" role="group" aria-label="Border color">
            {palette.map((c, i) => (
              <button key={i} type="button" className="tx-color" aria-pressed={borderFill === i} aria-label={`Border color ${i + 1}`} onClick={() => setBorder({ ...border, fill: i })}>
                <span className="tx-color-dot" style={{ background: c }} />
                <span aria-hidden>{i + 1}</span>
              </button>
            ))}
            {BORDER_EXTRA.map((x) => (
              <button
                key={x.fill}
                type="button"
                className="tx-color"
                aria-pressed={borderFill === x.fill}
                aria-label={`Border ${x.name.toLowerCase()}`}
                onClick={() => setBorder({ ...border, fill: x.fill })}
              >
                <span className="tx-color-dot" style={{ background: x.fill }} />
                <span aria-hidden>{x.name[0]}</span>
              </button>
            ))}
          </div>
          <button type="button" className="tx-pill" aria-pressed={!!border.hollow} onClick={() => setBorder({ ...border, hollow: !border.hollow })}>
            Hollow
          </button>
        </div>
      )}
    </div>
  );

  if (upright) {
    return (
      <HalfPanel
        side={layout === 'side'}
        open={open}
        title={title}
        onClose={(why) => finish(why === 'escape' ? 'escape-key' : 'outside-press')}
        expanded={expanded}
        onExpanded={setExpanded}
        tall={page === 'size'}
        bodyRef={body}
        top={
          <>
            {preview}
            <div className="txp-entry">
              {field}
              {add}
            </div>
            <div className="txp-tabs">
              <Segmented<Page>
                label="Text settings"
                value={page}
                onChange={goTo}
                options={[
                  { value: 'font', label: 'Font' },
                  { value: 'color', label: 'Color' },
                  { value: 'size', label: 'Size' },
                ]}
              />
              <button type="button" className="ib" aria-label="Close" onClick={() => finish('close-press')}>
                <X />
              </button>
            </div>
          </>
        }
      >
        {page === 'font' ? (
          fonts
        ) : page === 'size' ? (
          sliders
        ) : (
          <>
            {colors}
            {borderControls}
          </>
        )}
      </HalfPanel>
    );
  }

  // Desktop: the word shows on the canvas, so the panel is the field, the fonts (which scroll),
  // and size, spacing and color, always in view at the bottom.
  return (
    <Sheet open={open} onClose={finish} title={title} place="left" name="text">
      <div className="tx-desk">
        <div className="tx-desk-field">
          {preview}
          {field}
        </div>
        <div className="tx-desk-fonts" ref={body}>
          {fonts}
        </div>
        <div className="tx-desk-controls">
          <div className="txp-sliders">
            <div className="txp-slider">
              <span>Size</span>
              {sizeSlider}
            </div>
            <div className="txp-slider">
              <span>Spacing</span>
              {spacingSlider}
            </div>
            {lineControls}
          </div>
          {colors}
          {borderControls}
          {add}
        </div>
      </div>
    </Sheet>
  );
}
