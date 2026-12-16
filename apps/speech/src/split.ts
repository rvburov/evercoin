// Длинная запись — частями: память моделей растет с длиной куска (минута
// целиком — 1,7 ГБ, полминуты — 0,9 ГБ). Режем в самом тихом месте, между
// словами.
import { RATE } from "./audio.js";

const MAX_PART = 28 * RATE;
// Паузу ищем в последней трети части
const FROM_PART = 18 * RATE;
const WINDOW = RATE / 5;
const STEP = RATE / 50;

export function splitSamples(samples: Float32Array): Float32Array[] {
  const parts: Float32Array[] = [];
  let start = 0;
  while (samples.length - start > MAX_PART) {
    const cut = quietest(samples, start + FROM_PART, start + MAX_PART);
    parts.push(samples.subarray(start, cut));
    start = cut;
  }
  parts.push(samples.subarray(start));
  return parts;
}

// Середина окна в 0,2 с с наименьшей громкостью
function quietest(samples: Float32Array, from: number, to: number): number {
  let best = to;
  let least = Infinity;
  for (let at = from; at + WINDOW <= to; at += STEP) {
    let energy = 0;
    for (let i = at; i < at + WINDOW; i++) energy += samples[i]! * samples[i]!;
    if (energy < least) {
      least = energy;
      best = at + WINDOW / 2;
    }
  }
  return best;
}
