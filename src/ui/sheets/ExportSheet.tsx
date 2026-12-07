import { useId, useMemo, useState } from 'react';
import { Popover } from '@base-ui/react/popover';
import { Check, ChevronDown, Code, Copy, Crop, Download, Ellipsis, Share2 } from 'lucide-react';
import { board } from '@/model/doc';
import { editFrame } from '@/actions';
import { toast } from 'sonner';
import { useDoc } from '@/store/doc';
import { useUi } from '@/store/ui';
import { docToSvg, svgDataUrl, type SvgOptions } from '@/export/svg';
import { MAX_TILES, pdfLayout, type PdfLayout, type PdfOptions, type PdfPage } from '@/export/pdf';
import { contentBBox } from '@/model/ops';
import { copyText, download, fileBase, pdfBlob, rasterBlob, shareOrDownload, svgBlob } from '@/export/files';
import { Segmented, Sheet, Slider, Tip } from '../primitives';

/** A switch row. The hint shows on hover with a mouse. */
function Toggle({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
  const row = (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} className="row-btn" style={{ paddingLeft: 4, paddingRight: 4 }} onClick={() => onChange(!checked)}>
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-medium">{label}</span>
      </span>
      <span
        aria-hidden
        style={{
          width: 46,
          height: 28,
          borderRadius: 999,
          flexShrink: 0,
          padding: 2,
          background: checked ? 'var(--accent)' : 'var(--pressed)',
          transition: 'background-color 200ms var(--ease-out)',
        }}
      >
        <span
          style={{
            display: 'block',
            width: 24,
            height: 24,
            borderRadius: 999,
            background: '#fff',
            boxShadow: '0 1px 3px rgba(0,0,0,.3)',
            transform: `translateX(${checked ? 18 : 0}px)`,
            transition: 'transform 200ms var(--ease-out)',
          }}
        />
      </span>
    </button>
  );
  return hint ? (
    <Tip label={hint} side="right">
      {row}
    </Tip>
  ) : (
    row
  );
}

/** The PDF's page as it will come out: the sheet, and the logo wherever it goes on it. */
function PagePreview({ layout, logo, box }: { layout: PdfLayout; logo: string; box: { w: number; h: number } }) {
  const id = useId();
  return (
    <svg
      data-testid="pdf-page"
      data-count={layout.at.length}
      viewBox={`0 0 ${layout.w} ${layout.h}`}
      role="img"
      aria-label="PDF page preview"
      style={{
        maxWidth: '100%',
        maxHeight: '100%',
        aspectRatio: `${layout.w} / ${layout.h}`,
        height: '100%',
        display: 'block',
        background: '#fff',
        boxShadow: '0 0 0 1px rgba(0,0,0,.18), 0 2px 8px rgba(0,0,0,.18)',
      }}
    >
      <defs>
        <image id={id} href={logo} width={box.w} height={box.h} preserveAspectRatio="none" />
      </defs>
      {layout.at.map((p, i) => (
        <use key={i} href={`#${id}`} transform={`translate(${p.x} ${p.y}) scale(${layout.k})`} />
      ))}
    </svg>
  );
}

/** A length on paper in the unit people there use: inches in the United States, centimetres elsewhere. */
function paperLength(points: number): string {
  const us = typeof navigator !== 'undefined' && /[-_]US$/i.test(navigator.language);
  const v = us ? points / 72 : (points / 72) * 2.54;
  return `${v >= 100 ? Math.round(v) : Math.round(v * 10) / 10} ${us ? 'in' : 'cm'}`;
}

export function ExportSheet() {
  const open = useUi((s) => s.sheet === 'export');
  const mode = useUi((s) => s.mode);
  const doc = useDoc((s) => s.doc);
  const frame = board(doc);
  const [background, setBackground] = useState(false);
  const [guides, setGuides] = useState(false);
  const [content, setContent] = useState(false);
  const [size, setSize] = useState<'512' | '1024' | '2048' | '4096'>('1024');
  const [format, setFormat] = useState<'png' | 'jpeg' | 'webp'>('png');
  const [copied, setCopied] = useState(false);
  // The choices of PNG and of PDF stay folded until theirs is tapped, so they are not taken for each other's or for SVG's.
  const [more, setMore] = useState<'image' | 'pdf' | null>(null);
  const image = more === 'image';
  const [page, setPage] = useState<PdfPage>('logo');
  // Scale is kept apart for each kind of page: on the logo's own page it is times its size, on paper a share of what fits.
  const [scale, setScale] = useState(100);
  const [fit, setFit] = useState(100);
  const [tile, setTile] = useState(false);
  const [across, setAcross] = useState(3);
  const [down, setDown] = useState(3);
  const opts: Partial<SvgOptions> = useMemo(() => ({ background, guides, crop: content ? 'content' : 'artboard' }), [background, guides, content]);
  const preview = useMemo(() => (open ? svgDataUrl(docToSvg(doc, opts)) : ''), [open, doc, opts]);
  const empty = doc.shapes.length === 0 && !(guides && doc.guides.length);
  const pdf: PdfOptions = { page, scale: (page === 'logo' ? scale : fit) / 100, tile, across, down };
  // What gets exported, as the PDF sees it: the frame, or the artwork with a little room.
  const area = useMemo(() => {
    const b = content ? contentBBox(doc) : null;
    if (!b || b.w <= 0 || b.h <= 0) return { w: frame.w, h: frame.h };
    const pad = Math.max(b.w, b.h) * 0.04;
    return { w: b.w + pad * 2, h: b.h + pad * 2 };
  }, [content, doc, frame.w, frame.h]);
  const sheet = pdfLayout(area, pdf);
  const each = paperLength(area.w * sheet.k);
  const pdfNote =
    page === 'logo'
      ? `${tile ? `${sheet.at.length} logos · page` : 'Page'} ${paperLength(sheet.w).replace(/ \w+$/, '')} × ${paperLength(sheet.h)}`
      : tile
        ? `${sheet.at.length} logos, each ${each} wide`
        : `Logo ${each} wide`;
  const savePdf = async (share: boolean): Promise<void> => {
    try {
      const blob = pdfBlob(doc, opts, pdf);
      if (share) await shareOrDownload(blob, `${base}.pdf`);
      else download(blob, `${base}.pdf`);
    } catch {
      toast.error("Couldn't create PDF.");
    }
  };
  const base = fileBase(doc);
  const canShare = typeof navigator !== 'undefined' && 'share' in navigator;
  const imageName = format === 'png' ? 'PNG' : format === 'jpeg' ? 'JPG' : 'WebP';

  const savePng = async (share: boolean): Promise<void> => {
    try {
      const type = `image/${format}`;
      const blob = await rasterBlob(doc, opts, Number(size), type);
      const name = `${base}.${format === 'jpeg' ? 'jpg' : format}`;
      if (share) await shareOrDownload(blob, name);
      else download(blob, name);
    } catch {
      toast.error("Couldn't create image.");
    }
  };

  return (
    <Sheet open={open} onClose={() => useUi.setState({ sheet: null })} title="Export" place="top-right">
      <div
        className="swatch-clear flex items-center justify-center overflow-hidden rounded-2xl"
        // With the PDF choices open the preview is the page they change: it stays in view while the panel scrolls down to them.
        style={{
          aspectRatio: '16 / 10',
          boxShadow: 'inset 0 0 0 1px var(--border), 0 0 0 6px var(--surface)',
          ...(more === 'pdf' && !empty ? { padding: 8, position: 'sticky', top: 0, zIndex: 1 } : null),
        }}
      >
        {empty ? (
          <span className="rounded-lg bg-surface px-3 py-1.5 text-[13px] text-muted">Nothing colored yet</span>
        ) : (
          preview &&
          (more === 'pdf' ? <PagePreview layout={sheet} logo={preview} box={area} /> : <img src={preview} alt="Logo preview" style={{ maxWidth: '100%', maxHeight: '100%', display: 'block' }} />)
        )}
      </div>

      <div className="mt-2">
        <Toggle label="Background" hint="Off: transparent background" checked={background} onChange={setBackground} />
        <Toggle label="Construction lines" hint="Show construction outlines" checked={guides} onChange={setGuides} />
        {mode === 'advanced' && <Toggle label="Crop to artwork" hint="Trim empty space around logo" checked={content} onChange={setContent} />}
        <Tip label="Move or resize what gets exported" side="right">
          <button type="button" className="row-btn" style={{ paddingLeft: 4, paddingRight: 4 }} onClick={() => editFrame(true)}>
            <span className="min-w-0 flex-1 text-[15px] font-medium">Frame size</span>
            <span className="text-[13px] text-muted" style={{ fontVariantNumeric: 'tabular-nums' }}>
              {Math.round(frame.w)} by {Math.round(frame.h)}
            </span>
            <Crop />
          </button>
        </Tip>
      </div>

      <div className="mt-3 grid gap-2">
        <div className="flex items-center gap-2">
          <button type="button" className="btn min-w-0 flex-1" data-variant="primary" data-size="lg" disabled={empty} onClick={() => download(svgBlob(doc, opts), `${base}.svg`)}>
            <Download />
            Download SVG
          </button>
          <Popover.Root>
            <Popover.Trigger className="btn" data-size="lg" aria-label="More SVG options" disabled={empty} style={{ flexShrink: 0, paddingLeft: 14, paddingRight: 14 }}>
              {copied ? <Check /> : <Ellipsis />}
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Positioner side="bottom" align="end" sideOffset={8} collisionPadding={8} style={{ zIndex: 60 }}>
                <Popover.Popup className="pop bar-menu" style={{ width: 220 }}>
                  <Popover.Close
                    className="menu-item"
                    onClick={async () => {
                      const ok = await copyText(docToSvg(doc, opts));
                      if (ok) {
                        setCopied(true);
                        setTimeout(() => setCopied(false), 1600);
                        toast('SVG code copied');
                      } else toast.error('Browser blocked copying.');
                    }}
                  >
                    <Copy />
                    Copy SVG code
                  </Popover.Close>
                  {mode === 'advanced' && (
                    <Popover.Close className="menu-item" onClick={() => useUi.setState({ sheet: 'code' })}>
                      <Code />
                      View SVG code
                    </Popover.Close>
                  )}
                </Popover.Popup>
              </Popover.Positioner>
            </Popover.Portal>
          </Popover.Root>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" className="btn min-w-0 flex-1" data-size="lg" disabled={empty} aria-expanded={image} aria-controls="export-image" onClick={() => setMore(image ? null : 'image')}>
            PNG
            <ChevronDown aria-hidden style={{ transform: image ? 'rotate(180deg)' : undefined, transition: 'transform 200ms var(--ease-out)' }} />
          </button>
          <button
            type="button"
            className="btn min-w-0 flex-1"
            data-size="lg"
            disabled={empty}
            aria-expanded={more === 'pdf'}
            aria-controls="export-pdf"
            onClick={() => setMore(more === 'pdf' ? null : 'pdf')}
          >
            PDF
            <ChevronDown aria-hidden style={{ transform: more === 'pdf' ? 'rotate(180deg)' : undefined, transition: 'transform 200ms var(--ease-out)' }} />
          </button>
        </div>
        {more === 'pdf' && !empty && (
          <div id="export-pdf" role="group" aria-label="PDF options" className="grid gap-2 rounded-2xl p-2" style={{ boxShadow: 'inset 0 0 0 1px var(--border)' }}>
            <div className="flex items-center gap-2">
              <span className="pl-1 text-[13px] text-muted">Page</span>
              <span className="min-w-0 flex-1" />
              <Segmented
                label="Page size"
                value={page}
                onChange={setPage}
                options={[
                  { value: 'logo', label: 'Logo size' },
                  { value: 'a4', label: 'A4' },
                  { value: 'letter', label: 'Letter' },
                ]}
              />
            </div>
            <div className="flex items-center gap-2">
              <span className="pl-1 text-[13px] text-muted">Logo</span>
              <span className="min-w-0 flex-1" />
              <Segmented
                label="One logo or many"
                value={tile ? 'tile' : 'one'}
                onChange={(v) => setTile(v === 'tile')}
                options={[
                  { value: 'one', label: 'Scale' },
                  { value: 'tile', label: 'Tile' },
                ]}
              />
            </div>
            {/* One logo: how big. Many: how many across, and on the logo's own page how many down (paper takes as many rows as fit). */}
            {!tile || page === 'logo' ? (
              <div className="flex items-center gap-2">
                <span className="pl-1 text-[13px] text-muted" style={{ minWidth: 48 }}>
                  Scale
                </span>
                {page === 'logo' ? (
                  <Slider label="PDF scale" value={scale} min={10} max={400} step={5} format={(v) => `${v}%`} onChange={setScale} />
                ) : (
                  <Slider label="PDF scale" value={fit} min={10} max={100} step={5} format={(v) => `${v}%`} onChange={setFit} />
                )}
              </div>
            ) : null}
            {tile && (
              <div className="flex items-center gap-2">
                <span className="pl-1 text-[13px] text-muted" style={{ minWidth: 48 }}>
                  Across
                </span>
                <Slider label="Logos across" value={across} min={1} max={MAX_TILES} onChange={setAcross} />
              </div>
            )}
            {tile && page === 'logo' && (
              <div className="flex items-center gap-2">
                <span className="pl-1 text-[13px] text-muted" style={{ minWidth: 48 }}>
                  Down
                </span>
                <Slider label="Logos down" value={down} min={1} max={MAX_TILES} onChange={setDown} />
              </div>
            )}
            <span data-testid="pdf-note" className="pl-1 text-[13px] text-muted" style={{ fontVariantNumeric: 'tabular-nums' }}>
              {pdfNote}
            </span>
            <div className="flex gap-2">
              <button type="button" className="btn min-w-0 flex-1" data-size="lg" onClick={() => void savePdf(false)}>
                <Download />
                Download PDF
              </button>
              {canShare && (
                <button type="button" className="btn min-w-0 flex-1" data-size="lg" onClick={() => void savePdf(true)}>
                  <Share2 />
                  Share
                </button>
              )}
            </div>
          </div>
        )}
        {image && !empty && (
          <div id="export-image" role="group" aria-label="Image options" className="grid gap-2 rounded-2xl p-2" style={{ boxShadow: 'inset 0 0 0 1px var(--border)' }}>
            <div className="flex items-center gap-2">
              <span className="pl-1 text-[13px] text-muted">Size</span>
              <span className="min-w-0 flex-1" />
              <Segmented
                label="Image size"
                value={size}
                onChange={setSize}
                options={[
                  { value: '512', label: '512' },
                  { value: '1024', label: '1024' },
                  { value: '2048', label: '2048' },
                  ...(mode === 'advanced' ? [{ value: '4096' as const, label: '4096' }] : []),
                ]}
              />
            </div>
            {mode === 'advanced' && (
              <div className="flex items-center gap-2">
                <span className="pl-1 text-[13px] text-muted">Format</span>
                <span className="min-w-0 flex-1" />
                <Segmented
                  label="Image format"
                  value={format}
                  onChange={setFormat}
                  options={[
                    { value: 'png', label: 'PNG' },
                    { value: 'jpeg', label: 'JPG' },
                    { value: 'webp', label: 'WebP' },
                  ]}
                />
              </div>
            )}
            <div className="flex gap-2">
              <button type="button" className="btn min-w-0 flex-1" data-size="lg" onClick={() => void savePng(false)}>
                <Download />
                Download {imageName}
              </button>
              {canShare && (
                <button type="button" className="btn min-w-0 flex-1" data-size="lg" onClick={() => void savePng(true)}>
                  <Share2 />
                  Share
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </Sheet>
  );
}
