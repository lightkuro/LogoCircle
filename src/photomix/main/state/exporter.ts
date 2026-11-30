/** Saving the finished picture as a file, or handing it to the phone's share sheet. */
import { outputSize } from '../core/compose';
import type { Doc } from '../core/model';
import { exportImage } from '../pixels/client';

export type Format = 'png' | 'jpeg';

export interface ExportChoice {
  format: Format;
  /** 1 is every pixel there is; less makes a smaller file. */
  scale: number;
  /** 0 to 1, for JPG. */
  quality: number;
}

export const exportSize = (doc: Doc, scale: number): { w: number; h: number } => outputSize(doc, scale);

const safeName = (name: string): string => name.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'photo-mix';

export async function renderFile(doc: Doc, choice: ExportChoice, progress?: (p: number) => void): Promise<File> {
  const { blob } = await exportImage(doc, choice.scale, choice.format, choice.quality, progress);
  const ext = choice.format === 'jpeg' ? 'jpg' : 'png';
  return new File([blob], `${safeName(doc.name)}.${ext}`, { type: blob.type || (choice.format === 'jpeg' ? 'image/jpeg' : 'image/png') });
}

export function download(file: File): void {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/** Whether this device has a share sheet that takes pictures. */
export function canShare(): boolean {
  try {
    return typeof navigator.canShare === 'function' && navigator.canShare({ files: [new File([new Uint8Array(1)], 'x.png', { type: 'image/png' })] });
  } catch {
    return false;
  }
}

/** True if shared; false if the person closed the share sheet. */
export async function share(file: File): Promise<boolean> {
  try {
    await navigator.share({ files: [file], title: file.name });
    return true;
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') return false;
    throw e;
  }
}
