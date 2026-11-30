/// <reference lib="webworker" />
import { autoSubject, hasImage, load, segment, setImage, type Point } from './engine';

export type SegRequest =
  | { id: number; type: 'load' }
  | { id: number; type: 'image'; key: string; image: ImageData }
  | { id: number; type: 'segment'; key: string; points: Point[] }
  | { id: number; type: 'auto'; key: string };
export type SegReply = { id: number; ok: true; mask?: Uint8Array; w?: number; h?: number } | { id: number; ok: false; error: string };

const post = (msg: SegReply, transfer: Transferable[] = []): void => (self as unknown as DedicatedWorkerGlobalScope).postMessage(msg, transfer);

self.onmessage = async (e: MessageEvent<SegRequest>) => {
  const msg = e.data;
  try {
    if (msg.type === 'load') {
      await load();
      post({ id: msg.id, ok: true });
    } else if (msg.type === 'image') {
      setImage(msg.key, msg.image);
      post({ id: msg.id, ok: true });
    } else {
      await load();
      if (!hasImage(msg.key)) throw new Error('no-image');
      const r = msg.type === 'auto' ? await autoSubject(msg.key) : segment(msg.key, msg.points);
      post({ id: msg.id, ok: true, mask: r.mask, w: r.w, h: r.h }, [r.mask.buffer]);
    }
  } catch (err) {
    post({ id: msg.id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
