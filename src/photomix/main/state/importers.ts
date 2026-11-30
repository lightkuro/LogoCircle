/** Bringing pictures in: photos from files, the clipboard or a drop, and logos from LogoCircle. */
import { workingSize, uid, type LayerSource } from '../core/model';
import { createAsset, makeCanvas } from './assets';

/** The longest side photos are worked on at. Phones get a little less, to stay within their memory. */
export function workingCap(): number {
  const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  const memory = (navigator as { deviceMemory?: number }).deviceMemory;
  return coarse || (memory !== undefined && memory <= 4) ? 2048 : 2560;
}

/** There is no limit on layers. Past this many, a device may start to feel slow, and says so once. */
export function comfortableLayers(): number {
  return typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches ? 5 : 8;
}

function isOpaque(canvas: HTMLCanvasElement): boolean {
  const small = makeCanvas(Math.min(96, canvas.width), Math.min(96, canvas.height));
  const g = small.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(canvas, 0, 0, small.width, small.height);
  const d = g.getImageData(0, 0, small.width, small.height).data;
  for (let i = 3; i < d.length; i += 4) if (d[i] < 255) return false;
  return true;
}

const cleanName = (name: string | undefined, fallback: string): string => {
  const base = (name ?? '')
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/[_-]+/g, ' ')
    .trim();
  return base ? base.slice(0, 40) : fallback;
};

/** Decode a photo (turned the right way up), shrink it to the working size and keep it. */
async function decodePhoto(file: Blob): Promise<{ image: CanvasImageSource; w: number; h: number; close: () => void }> {
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    return { image: bmp, w: bmp.width, h: bmp.height, close: () => bmp.close() };
  } catch {
    // Some browsers only open certain kinds of photo through an <img>.
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.decoding = 'async';
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('not a photo'));
        img.src = url;
      });
      return { image: img, w: img.naturalWidth, h: img.naturalHeight, close: () => undefined };
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}

export async function importPhoto(file: Blob, name?: string): Promise<LayerSource> {
  const bmp = await decodePhoto(file);
  if (!(bmp.w > 0 && bmp.h > 0)) throw new Error('not a photo');
  try {
    const size = workingSize(bmp.w, bmp.h, workingCap());
    const canvas = makeCanvas(size.w, size.h);
    const g = canvas.getContext('2d')!;
    g.imageSmoothingQuality = 'high';
    g.drawImage(bmp.image, 0, 0, size.w, size.h);
    const opaque = file.type === 'image/jpeg' || isOpaque(canvas);
    return { id: uid('l'), name: cleanName(name, 'Photo'), kind: 'photo', src: createAsset('image', canvas, opaque), w: size.w, h: size.h };
  } finally {
    bmp.close();
  }
}

export interface LogoChoice {
  id: string;
  name: string;
  /** A small SVG to show in the list. */
  thumb: string;
}

/** The logos saved in LogoCircle on this device. */
export async function listLogos(): Promise<LogoChoice[]> {
  const { listDocs } = await import('@/store/persist');
  return (await listDocs()).map((d) => ({ id: d.id, name: d.name || 'Untitled', thumb: d.thumb }));
}

const LOGO_SIDE = 1600;

/** Draw a saved logo (no paper behind it, trimmed to its artwork) into a picture for a layer. */
export async function importLogo(id: string): Promise<LayerSource> {
  const [{ loadDoc }, { docToSvg }] = await Promise.all([import('@/store/persist'), import('@/export/svg')]);
  const logo = await loadDoc(id);
  if (!logo) throw new Error('logo not found');
  const svg = docToSvg(logo, { background: false, crop: 'content', size: LOGO_SIDE });
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    img.decoding = 'async';
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('could not draw the logo'));
      img.src = url;
    });
    const k = LOGO_SIDE / Math.max(img.naturalWidth || LOGO_SIDE, img.naturalHeight || LOGO_SIDE);
    const canvas = makeCanvas((img.naturalWidth || LOGO_SIDE) * k, (img.naturalHeight || LOGO_SIDE) * k);
    canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
    return { id: uid('l'), name: cleanName(logo.name, 'Logo'), kind: 'logo', src: createAsset('image', canvas, false), w: canvas.width, h: canvas.height };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Image files among whatever was dropped, pasted or picked. */
export function imageFiles(list: FileList | DataTransferItemList | File[] | null | undefined): File[] {
  if (!list) return [];
  const out: File[] = [];
  for (const item of Array.from(list as ArrayLike<File | DataTransferItem>)) {
    const file = item instanceof File ? item : item.kind === 'file' ? item.getAsFile() : null;
    if (file && (file.type.startsWith('image/') || /\.(jpe?g|png|webp|gif|avif|heic|heif|bmp)$/i.test(file.name))) out.push(file);
  }
  return out;
}

/** An image on the system clipboard, if the browser lets us look. */
export async function clipboardImage(): Promise<Blob | null> {
  if (!navigator.clipboard?.read) return null;
  const items = await navigator.clipboard.read();
  for (const item of items) {
    const type = item.types.find((t) => t.startsWith('image/'));
    if (type) return item.getType(type);
  }
  return null;
}

/** Ask for photos with the system's picker. */
export function pickPhotos(): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.multiple = true;
    input.dataset.pcm = 'picker';
    input.style.display = 'none';
    document.body.appendChild(input);
    const done = (files: File[]): void => {
      input.remove();
      resolve(files);
    };
    input.addEventListener('change', () => done(imageFiles(input.files)));
    input.addEventListener('cancel', () => done([]));
    input.click();
  });
}
