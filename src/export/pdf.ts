import { derivC, evalC, fmt, subCubic, type Chain, type Edge, type Pt, type Ring } from '@/geom';
import type { Doc } from '@/model/types';
import { board, resolveFill } from '@/model/doc';
import { guideChains } from '@/model/guides';
import { contentBBox } from '@/model/ops';
import { DEFAULT_SVG, type SvgOptions } from './svg';

/**
 * The logo as a one-page vector PDF: the same picture the SVG export gives,
 * written by hand so nothing has to be downloaded to make it. One unit of the
 * canvas is one point on the page.
 */

interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** A CSS color as fractions; null when it paints nothing. */
export function parseColor(css: string): Rgba | null {
  const s = css.trim().toLowerCase();
  if (!s || s === 'none' || s === 'transparent') return null;
  if (s[0] === '#') {
    let h = s.slice(1);
    if (h.length === 3 || h.length === 4) h = [...h].map((ch) => ch + ch).join('');
    if ((h.length === 6 || h.length === 8) && /^[0-9a-f]+$/.test(h)) {
      const n = (i: number): number => parseInt(h.slice(i, i + 2), 16) / 255;
      const a = h.length === 8 ? n(6) : 1;
      return a > 0 ? { r: n(0), g: n(2), b: n(4), a } : null;
    }
  }
  const m = /^rgba?\(([^)]+)\)$/.exec(s);
  if (m) {
    const parts = m[1]!.split(/[\s,/]+/).filter(Boolean);
    const ch = (v: string | undefined): number => {
      const x = parseFloat(v ?? '0');
      return Math.max(0, Math.min(1, v?.endsWith('%') ? x / 100 : x / 255));
    };
    const av = parts[3];
    const a = av === undefined ? 1 : Math.max(0, Math.min(1, av.endsWith('%') ? parseFloat(av) / 100 : parseFloat(av)));
    return a > 0 ? { r: ch(parts[0]), g: ch(parts[1]), b: ch(parts[2]), a } : null;
  }
  return { r: 0, g: 0, b: 0, a: 1 };
}

const joint = (a: Edge, b: Edge): Pt => {
  const p = evalC(a.c, a.t1);
  const q = evalC(b.c, b.t0);
  return { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
};

/** Path operators for one edge, the pen already at its start. Arcs become cubics, a quarter turn at most each. */
function edgeOps(e: Edge, end: Pt, d: number, out: string[]): void {
  const c = e.c;
  const pt = (p: Pt): string => `${fmt(p.x, d)} ${fmt(p.y, d)}`;
  if (c.k === 'L') return void out.push(`${pt(end)} l`);
  if (c.k === 'C') {
    const s = e.t0 === 0 && e.t1 === 1 ? c : subCubic(c, e.t0, e.t1);
    return void out.push(`${fmt(s.x1, d)} ${fmt(s.y1, d)} ${fmt(s.x2, d)} ${fmt(s.y2, d)} ${pt(end)} c`);
  }
  const sweep = e.t1 - e.t0;
  if (Math.abs(sweep) < 1e-12) return void out.push(`${pt(end)} l`);
  const n = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9));
  const step = sweep / n;
  const k = (4 / 3) * Math.tan(step / 4);
  for (let i = 0; i < n; i++) {
    const a0 = e.t0 + step * i;
    const a1 = a0 + step;
    const p0 = evalC(c, a0);
    const p3 = i === n - 1 ? end : evalC(c, a1);
    const d0 = derivC(c, a0);
    const d1 = derivC(c, a1);
    out.push(`${fmt(p0.x + k * d0.x, d)} ${fmt(p0.y + k * d0.y, d)} ${fmt(p3.x - k * d1.x, d)} ${fmt(p3.y - k * d1.y, d)} ${pt(p3)} c`);
  }
}

function ringOps(ring: Ring, d: number, out: string[]): void {
  const n = ring.length;
  if (!n) return;
  const start = n === 1 ? evalC(ring[0]!.c, ring[0]!.t0) : joint(ring[n - 1]!, ring[0]!);
  out.push(`${fmt(start.x, d)} ${fmt(start.y, d)} m`);
  for (let i = 0; i < n; i++) edgeOps(ring[i]!, i === n - 1 ? start : joint(ring[i]!, ring[i + 1]!), d, out);
  out.push('h');
}

function chainOps(chain: Chain, d: number, out: string[]): void {
  const edges = chain.edges;
  if (!edges.length) return;
  if (chain.closed) return ringOps(edges, d, out);
  const s = evalC(edges[0]!.c, edges[0]!.t0);
  out.push(`${fmt(s.x, d)} ${fmt(s.y, d)} m`);
  for (let i = 0; i < edges.length; i++) edgeOps(edges[i]!, i === edges.length - 1 ? evalC(edges[i]!.c, edges[i]!.t1) : joint(edges[i]!, edges[i + 1]!), d, out);
}

const JOIN = { miter: 0, round: 1, bevel: 2 } as const;
const CAP = { butt: 0, round: 1, square: 2 } as const;
const rgb = (c: Rgba): string => `${fmt(c.r, 3)} ${fmt(c.g, 3)} ${fmt(c.b, 3)}`;

/** A PDF text string, as UTF-16 in hex so any name is safe. */
function pdfString(s: string): string {
  let hex = 'FEFF';
  for (let i = 0; i < s.length; i++) hex += s.charCodeAt(i).toString(16).padStart(4, '0').toUpperCase();
  return `<${hex}>`;
}

/** Serialize the document to a PDF file. Takes the same options as the SVG export. */
export function docToPdf(doc: Doc, options: Partial<SvgOptions> = {}): Uint8Array {
  const o = { ...DEFAULT_SVG, ...options };
  let box = board(doc);
  if (o.crop === 'content') {
    const b = contentBBox(doc);
    if (b && b.w > 0 && b.h > 0) {
      const pad = Math.max(b.w, b.h) * 0.04;
      box = { x: b.x - pad, y: b.y - pad, w: b.w + pad * 2, h: b.h + pad * 2 };
    }
  }
  const d = o.digits;

  // Shared see-through settings (/G…) and groups drawn as one see-through piece (/X…).
  const states: string[] = [];
  const stateOf = (fill: number, stroke: number): string => {
    const body = `<< /Type /ExtGState /ca ${fmt(fill, 3)} /CA ${fmt(stroke, 3)} >>`;
    let i = states.indexOf(body);
    if (i < 0) i = states.push(body) - 1;
    return `/G${i} gs`;
  };
  const forms: string[] = [];

  const page: string[] = [];
  // Canvas coordinates run down the page; PDF's run up.
  page.push(`1 0 0 -1 ${fmt(-box.x, d)} ${fmt(box.y + box.h, d)} cm`);
  if (o.background && doc.paper) {
    const c = parseColor(doc.paper);
    if (c) {
      page.push('q');
      if (c.a < 1) page.push(stateOf(c.a, c.a));
      page.push(`${rgb(c)} rg`, `${fmt(box.x, d)} ${fmt(box.y, d)} ${fmt(box.w, d)} ${fmt(box.h, d)} re`, 'f', 'Q');
    }
  }
  for (const s of doc.shapes) {
    if (s.hidden || s.rings.length === 0) continue;
    const fill = parseColor(resolveFill(doc, s.fill));
    const stroke = s.stroke && s.stroke.width > 0 ? parseColor(resolveFill(doc, s.stroke.color)) : null;
    if (!fill && !stroke) continue;
    const path: string[] = [];
    for (const ring of s.rings) ringOps(ring, d, path);
    const opacity = s.opacity !== undefined && s.opacity < 1 ? Math.max(0, s.opacity) : 1;
    // Fill and border fade as one piece, as in the SVG: they are drawn into a group first.
    const grouped = opacity < 1 && !!fill && !!stroke;
    const k = grouped ? 1 : opacity;
    const out: string[] = ['q'];
    const fa = fill ? fill.a * k : 1;
    const sa = stroke ? stroke.a * k : 1;
    if (fa < 1 || sa < 1) out.push(stateOf(fa, sa));
    if (fill) out.push(`${rgb(fill)} rg`);
    if (stroke && s.stroke) {
      out.push(`${rgb(stroke)} RG`, `${fmt(s.stroke.width, d)} w`, `${JOIN[s.stroke.join ?? 'round']} j`, `${CAP[s.stroke.cap ?? 'round']} J`);
      // SVG cuts a sharp corner off sooner than PDF does by default
      if (s.stroke.join === 'miter') out.push('4 M');
    }
    if (fill && stroke) {
      // A border outside the shape is painted first, so the fill covers its inner half.
      if (s.stroke?.outside) out.push(...path, 'S', ...path, 'f');
      else out.push(...path, 'B');
    } else out.push(...path, fill ? 'f' : 'S');
    out.push('Q');
    if (grouped) {
      const i = forms.push(out.join('\n')) - 1;
      page.push('q', stateOf(opacity, opacity), `/X${i} Do`, 'Q');
    } else page.push(...out);
  }
  if (o.guides) {
    const path: string[] = [];
    for (const g of doc.guides) {
      if (g.hidden || (g.type === 'line' && g.cut)) continue;
      for (const chain of guideChains(g)) chainOps(chain, d, path);
      path.push('S');
    }
    if (path.length) {
      const c = parseColor(o.guideColor ?? '#8a8f98') ?? { r: 0.54, g: 0.56, b: 0.6, a: 1 };
      page.push('q', `${rgb(c)} RG`, `${fmt(Math.max(box.w, box.h) / 700, 2)} w`, '1 j', '1 J', ...path, 'Q');
    }
  }

  // Objects: 1 catalog, 2 pages, 3 page, 4 its drawing, 5 info, then the see-through settings and groups.
  const W = fmt(box.w, 2);
  const H = fmt(box.h, 2);
  const stateAt = (i: number): number => 6 + i;
  const formAt = (i: number): number => 6 + states.length + i;
  const gsDict = states.length ? `/ExtGState << ${states.map((_, i) => `/G${i} ${stateAt(i)} 0 R`).join(' ')} >>` : '';
  const resources = [gsDict, forms.length ? `/XObject << ${forms.map((_, i) => `/X${i} ${formAt(i)} 0 R`).join(' ')} >>` : ''].filter(Boolean).join(' ');
  const stream = (dict: string, body: string): string => `<< ${dict}/Length ${body.length} >>\nstream\n${body}\nendstream`;
  const content = page.join('\n');
  const objects: string[] = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << ${resources} >> /Contents 4 0 R >>`,
    stream('', content),
    `<< /Title ${pdfString(doc.name)} /Creator ${pdfString('LogoCircle')} >>`,
    ...states,
    // a group is drawn after the flip, so its box is the frame in canvas units
    ...forms.map((body) =>
      stream(
        `/Type /XObject /Subtype /Form /BBox [${fmt(box.x, d)} ${fmt(box.y, d)} ${fmt(box.x + box.w, d)} ${fmt(box.y + box.h, d)}] /Group << /S /Transparency >> /Resources << ${gsDict} >> `,
        body,
      ),
    ),
  ];

  let file = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(file.length);
    file += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = file.length;
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const at of offsets) file += `${String(at).padStart(10, '0')} 00000 n \n`;
  file += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xref}\n%%EOF\n`;

  // Every character is one byte (the only non-ASCII ones are the marker after the header).
  const bytes = new Uint8Array(file.length);
  for (let i = 0; i < file.length; i++) bytes[i] = file.charCodeAt(i) & 0xff;
  return bytes;
}
