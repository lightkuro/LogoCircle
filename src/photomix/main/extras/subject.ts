/**
 * Select subject, the parts without a model in them: what goes into the model and what is
 * made of its answer.
 *
 * Both models look at a 1024 × 1024 picture and answer with one number per pixel. IS-Net's is
 * near 1 on the main subject and near 0 elsewhere; it is already fine-grained (hair, spokes),
 * so it is kept as it is: stretched over the photo, with only the faint haze cut away.
 * BiRefNet (the desktop app's fine cut-out) answers before the squashing step, so its numbers
 * are squashed to 0–1 here; its edges are cleaner, so less is cut away. BEN3 (the desktop app's
 * other heavy tool) takes the same input as BiRefNet and answers 0–1 already: the best of the
 * three masks it makes, squashed, chosen inside the model file.
 */
import { channelOf, resizePlane } from './resample';

/** Side of the square the model looks at. */
export const SUBJECT_SIZE = 1024;

export type SubjectModel = 'isnet' | 'birefnet' | 'ben3';

/** What BiRefNet and BEN3 were trained to expect of each colour: (value / 255 − mean) / spread. */
const MEAN = [0.485, 0.456, 0.406];
const SPREAD = [0.229, 0.224, 0.225];

/**
 * The photo as the model wants it: stretched to 1024 × 1024, red, green and blue planes.
 * IS-Net takes each value / 255 − 0.5; BiRefNet and BEN3 take it centred and scaled per colour.
 */
export function subjectInput(rgba: Uint8ClampedArray | Uint8Array, w: number, h: number, model: SubjectModel = 'isnet'): Float32Array {
  const n = SUBJECT_SIZE * SUBJECT_SIZE;
  const out = new Float32Array(n * 3);
  for (let c = 0; c < 3; c++) {
    const plane = resizePlane(channelOf(rgba, w, 0, 0, w, h, c), w, h, SUBJECT_SIZE, SUBJECT_SIZE);
    if (model !== 'isnet') for (let i = 0; i < n; i++) out[c * n + i] = (plane[i] / 255 - MEAN[c]) / SPREAD[c];
    else for (let i = 0; i < n; i++) out[c * n + i] = plane[i] / 255 - 0.5;
  }
  return out;
}

/** BiRefNet's raw answer squashed to 0–1. Null when nothing in it reaches half: no subject. */
export function squashAnswer(raw: Float32Array): Float32Array | null {
  const out = new Float32Array(raw.length);
  let max = 0;
  for (let i = 0; i < raw.length; i++) {
    const v = 1 / (1 + Math.exp(-raw[i]));
    out[i] = v;
    if (v > max) max = v;
  }
  return max > 0.5 ? out : null;
}

/** An answer that is 0–1 already, as it is. Null when nothing in it reaches half: no subject. */
export function sureAnswer(prob: Float32Array): Float32Array | null {
  for (let i = 0; i < prob.length; i++) if (prob[i] > 0.5) return prob;
  return null;
}

/** Stretch the model's answer over its own range, as its authors do. Null when it found nothing to speak of. */
export function normaliseAnswer(prob: Float32Array): Float32Array | null {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < prob.length; i++) {
    const v = prob[i];
    if (v < min) min = v;
    if (v > max) max = v;
  }
  // A flat or very faint answer means no subject; stretching it would turn noise into a mask.
  if (!(max > 0.5) || max - min < 1e-3) return null;
  const out = new Float32Array(prob.length);
  const k = 1 / (max - min);
  for (let i = 0; i < prob.length; i++) out[i] = (prob[i] - min) * k;
  return out;
}

/** Below this the answer is haze around the subject and counts as background. */
const FLOOR = 0.2;
/** From here up the answer counts as fully subject. Thin things (a wheel rim, a strap) often answer no higher. */
const CEIL = 0.6;

/** BiRefNet's and BEN3's answers are clean cut-outs already: only their faintest and nearly-solid ends are tidied. */
const FINE_FLOOR = 0.06;
const FINE_CEIL = 0.94;

/** The answer (0 to 1) as a mask value (0 to 255): nothing below the floor, solid from the ceiling up, smooth between. */
export function tone(v: number, floor = FLOOR, ceil = CEIL): number {
  const t = (v - floor) / (ceil - floor);
  if (t <= 0) return 0;
  if (t >= 1) return 255;
  return Math.round(t * t * (3 - 2 * t) * 255);
}

/**
 * Drop loose specks: every joined-up patch of the mask whose weight (the sum of its values)
 * is under `minShare` of the heaviest patch's. Soft pixels count as part of the patch they
 * touch, so thin, faint parts of the subject stay.
 */
export function dropSpecks(mask: Uint8Array, w: number, h: number, minShare = 0.02): void {
  const label = new Int32Array(w * h);
  const weights: number[] = [0];
  const stack: number[] = [];
  for (let start = 0; start < mask.length; start++) {
    if (mask[start] === 0 || label[start]) continue;
    const id = weights.length;
    let weight = 0;
    stack.push(start);
    label[start] = id;
    while (stack.length) {
      const i = stack.pop() as number;
      weight += mask[i];
      const x = i % w;
      if (x > 0 && mask[i - 1] && !label[i - 1]) ((label[i - 1] = id), stack.push(i - 1));
      if (x < w - 1 && mask[i + 1] && !label[i + 1]) ((label[i + 1] = id), stack.push(i + 1));
      if (i >= w && mask[i - w] && !label[i - w]) ((label[i - w] = id), stack.push(i - w));
      if (i < mask.length - w && mask[i + w] && !label[i + w]) ((label[i + w] = id), stack.push(i + w));
    }
    weights.push(weight);
  }
  let heaviest = 0;
  for (const wt of weights) if (wt > heaviest) heaviest = wt;
  if (heaviest === 0) return;
  for (let i = 0; i < mask.length; i++) if (label[i] && weights[label[i]] < heaviest * minShare) mask[i] = 0;
}

/**
 * The model's 1024 × 1024 answer as a mask of the photo: one byte per pixel, 255 on the
 * subject, soft along its edge and on fine detail. Transparent pixels are never subject, and
 * loose specks are dropped. Null when there is no clear subject.
 */
export function subjectMask(prob: Float32Array, rgba: Uint8ClampedArray | Uint8Array, w: number, h: number, model: SubjectModel = 'isnet'): Uint8Array | null {
  const fine = model !== 'isnet';
  const norm = model === 'birefnet' ? squashAnswer(prob) : model === 'ben3' ? sureAnswer(prob) : normaliseAnswer(prob);
  if (!norm) return null;
  const conf = resizePlane(norm, SUBJECT_SIZE, SUBJECT_SIZE, w, h);
  const mask = new Uint8Array(w * h);
  let any = false;
  for (let i = 0; i < mask.length; i++) {
    let v = fine ? tone(conf[i], FINE_FLOOR, FINE_CEIL) : tone(conf[i]);
    const a = rgba[i * 4 + 3];
    if (a < 255) v = Math.round((v * a) / 255);
    mask[i] = v;
    if (v >= 128) any = true;
  }
  if (!any) return null;
  dropSpecks(mask, w, h);
  return mask;
}
