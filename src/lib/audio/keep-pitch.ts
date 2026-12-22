/**
 * A sound played faster or slower with its pitch kept, as the film's `atempo` plays it — for
 * Preview the mix (film/mix-preview.ts), which has no ffmpeg: a browser's own playback rate moves
 * the pitch with the speed (#509). The same method as atempo (WSOLA): windows of about 1/24 s, half
 * overlapped, each taken from where it best continues the one before, so the wave stays unbroken.
 * Same length, pitch and level over time as atempo's; not the same samples. Pure.
 */

/** The tempo steps for a speed: each within 0.5–2, as the film's atempo chain runs them. */
export function tempoSteps(speed: number): number[] {
  const steps: number[] = [];
  let left = speed;
  while (left < 0.5) {
    steps.push(0.5);
    left /= 0.5;
  }
  while (left > 2) {
    steps.push(2);
    left /= 2;
  }
  steps.push(Number(left.toFixed(4)));
  return steps.filter(step => step !== 1);
}

/** Each channel at `speed` (2 = twice as fast, half as long), its pitch kept. */
export function keepPitch(
  channels: readonly Float32Array[],
  sampleRate: number,
  speed: number
): Float32Array[] {
  return tempoSteps(speed).reduce<Float32Array[]>(
    (sound, tempo) => stretch(sound, sampleRate, tempo),
    [...channels]
  );
}

/** Samples skipped in the first, rough search for where a window continues the last one. */
const COARSE = 4;

function stretch(channels: Float32Array[], sampleRate: number, tempo: number): Float32Array[] {
  const length = channels[0]?.length ?? 0;
  const outLength = Math.round(length / tempo);
  if (!length || !outLength) return channels.map(() => new Float32Array(0));
  // atempo's window: the power of two at or above 1/24 s.
  const size = 2 ** Math.ceil(Math.log2(sampleRate / 24));
  const hop = size / 2;
  const window = Float32Array.from(
    { length: size },
    (_, i) => 0.5 * (1 - Math.cos((2 * Math.PI * i) / size))
  );
  // One wave for the search, so every channel moves together.
  const mono = new Float32Array(length);
  for (const channel of channels) for (let i = 0; i < length; i += 1) mono[i]! += channel[i]!;
  const rough = new Float32Array(Math.ceil(length / COARSE));
  for (let i = 0; i < length; i += 1) rough[Math.floor(i / COARSE)]! += mono[i]!;

  const out = channels.map(() => new Float32Array(outLength));
  // Windows centred on 0, hop, 2 × hop… of the output; `from` is where each starts in the file.
  let from = -hop;
  for (let k = 0; k * hop < outLength + hop; k += 1) {
    const at = k * hop - hop;
    if (k > 0) {
      const planned = Math.round(k * hop * tempo) - hop;
      const next = from + hop;
      // The last windows stay inside the file, so the sound is whole to its end.
      const latest = length - Math.min(size, outLength - at);
      const near =
        COARSE *
        bestMatch(
          rough,
          Math.round(next / COARSE),
          Math.round(planned / COARSE),
          hop / COARSE,
          hop / COARSE,
          Math.floor(latest / COARSE)
        );
      from = bestMatch(mono, next, near, COARSE, hop, latest);
    }
    channels.forEach((channel, c) => {
      const target = out[c]!;
      for (let i = Math.max(0, -at, -from); i < size; i += 1) {
        if (at + i >= outLength || from + i >= length) break;
        target[at + i]! += channel[from + i]! * window[i]!;
      }
    });
  }
  return out;
}

/** The start within `reach` of `planned` (none past `latest`) whose next `span` samples are most like those at `like`. */
function bestMatch(
  wave: Float32Array,
  like: number,
  planned: number,
  reach: number,
  span: number,
  latest: number
): number {
  let best = Math.min(planned, latest);
  let bestScore = -Infinity;
  for (let start = planned - reach; start <= Math.min(planned + reach, latest); start += 1) {
    let dot = 0;
    let energy = 0;
    const first = Math.max(0, -like, -start);
    const last = Math.min(span, wave.length - like, wave.length - start);
    for (let i = first; i < last; i += 1) {
      const value = wave[start + i]!;
      dot += value * wave[like + i]!;
      energy += value * value;
    }
    // Nearest to the plan when it makes no difference (silence).
    const score = (energy > 0 ? dot / Math.sqrt(energy) : 0) - Math.abs(start - planned) * 1e-9;
    if (score > bestScore) {
      bestScore = score;
      best = start;
    }
  }
  return best;
}
