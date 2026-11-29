/// <reference lib="webworker" />
import { inpaint } from './inpaint';

export interface FillRequest {
  id: number;
  rgba: Uint8ClampedArray;
  w: number;
  h: number;
  hole: Uint8Array;
}

self.onmessage = (e: MessageEvent<FillRequest>) => {
  const { id, rgba, w, h, hole } = e.data;
  try {
    const out = inpaint(rgba, w, h, hole, { seed: 7 });
    (self as unknown as DedicatedWorkerGlobalScope).postMessage({ id, rgba: out }, [out.buffer]);
  } catch (err) {
    (self as unknown as DedicatedWorkerGlobalScope).postMessage({ id, error: String(err) });
  }
};
