/**
 * Cut's live audio meters: the monitor's sound (clips, lines, narration, music, ambience,
 * effects) through one Web Audio bus, a left and a right analyser on it. Loudness was only
 * checked after a render; this shows peaks and clipping while you edit.
 *
 * Safe by construction: an element is only routed through the bus once the bus is running (it is
 * resumed by the Play click), and only when the browser lets the page read it (same origin, or
 * fetched with CORS) — a cross-origin element routed through Web Audio would play silence.
 * Client only; the maths at the bottom is pure.
 */

type Bus = {
  context: AudioContext;
  input: GainNode;
  left: AnalyserNode;
  right: AnalyserNode;
};

let bus: Bus | null = null;
const tapped = new WeakSet<HTMLMediaElement>();
/** Each routed element's source node, so a raise can be put between it and the bus. */
const sources = new WeakMap<HTMLMediaElement, AudioNode>();
/** Routed elements the browser refused a source node for (owned by another, or an error). */
const refused = new WeakSet<HTMLMediaElement>();
/**
 * A sound-only line's raise (sound-line-raise.ts) on an element: its gain, and with a ceiling the
 * limiter and the gain that takes back the limiter's own make-up gain.
 */
type RaiseChain = {
  gain: GainNode;
  limiter: DynamicsCompressorNode | null;
  makeUp: GainNode | null;
  limitDbtp: number | null;
};
const chains = new WeakMap<HTMLMediaElement, RaiseChain>();
/**
 * The raise asked for on each element (gain factor and limiter ceiling), applied once routed.
 * `open` false: the element is outside its raise's window (a sound sharing its clip with a spoken
 * line, #307) — the chain stays, at unity and with the limiter out of the way, so the gain steps
 * without rebuilding nodes.
 */
type RaiseWant = { linear: number; limitDbtp: number | null; open: boolean };
const raises = new WeakMap<HTMLMediaElement, RaiseWant>();
// Played before the bus was running (the Play click resumes it a moment later): tapped then.
const waiting = new Set<HTMLMediaElement>();

function ensureBus(): Bus | null {
  if (bus) return bus;
  if (typeof window === 'undefined') return null;
  const Context =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Context) return null;
  const context = new Context();
  const input = context.createGain();
  const splitter = context.createChannelSplitter(2);
  const left = context.createAnalyser();
  const right = context.createAnalyser();
  for (const analyser of [left, right]) {
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0;
  }
  input.connect(context.destination);
  input.connect(splitter);
  splitter.connect(left, 0);
  splitter.connect(right, 1);
  bus = { context, input, left, right };
  context.addEventListener('statechange', () => {
    if (context.state !== 'running') return;
    for (const element of waiting) tapCutMeter(element);
    waiting.clear();
  });
  return bus;
}

/** Start the bus (call from a click — browsers keep audio suspended until a gesture). */
export function resumeCutMeter(): void {
  const current = ensureBus();
  if (current && current.context.state !== 'running') {
    void current.context.resume().catch(() => undefined);
  }
}

function readable(element: HTMLMediaElement): boolean {
  if (element.crossOrigin) return true;
  try {
    const src = element.currentSrc || element.src;
    return Boolean(src) && new URL(src, window.location.href).origin === window.location.origin;
  } catch {
    return false;
  }
}

/** Route an element through the meter bus (once; a no-op until the bus runs). */
export function tapCutMeter(element: HTMLMediaElement): void {
  if (tapped.has(element) || !bus) return;
  if (bus.context.state !== 'running') {
    waiting.add(element);
    return;
  }
  if (!readable(element)) return;
  try {
    const source = bus.context.createMediaElementSource(element);
    sources.set(element, source);
    tapped.add(element);
    route(element);
  } catch {
    // Already owned by another source node, or the browser refused: it keeps playing as is.
    tapped.add(element);
    refused.add(element);
  }
}

/**
 * The make-up gain a Web Audio compressor adds on its own (dB), which the monitor takes back so a
 * limited sound plays at the film's level: the spec's (1 / full-range gain)^0.6, the full-range
 * gain being the curve at 0 dBFS — with no knee, threshold + (0 − threshold) / ratio. Pure.
 */
export function compressorMakeUpDb(thresholdDb: number, ratio: number): number {
  const fullRangeDb = thresholdDb * (1 - 1 / ratio);
  return -0.6 * fullRangeDb;
}

/** The monitor's limiter: a hard knee at the ceiling, fast, as the film's alimiter. */
export const CUT_LIMITER = { knee: 0, ratio: 20, attack: 0.001, release: 0.06 } as const;

/**
 * Connect a routed element to the bus: straight, or through its raise (a gain; with a ceiling, a
 * limiter and the gain that cancels its make-up). Never throws: a node the browser refuses
 * leaves it as it was.
 */
function route(element: HTMLMediaElement): void {
  const source = sources.get(element);
  if (!bus || !source) return;
  const want = raises.get(element);
  const chain = chains.get(element);
  const raising = Boolean(want && want.linear !== 1);
  const limitDbtp = raising ? want!.limitDbtp : null;
  try {
    if (chain && raising && chain.limitDbtp === limitDbtp) {
      setChain(chain, want!);
      return;
    }
    source.disconnect();
    chain?.gain.disconnect();
    chain?.limiter?.disconnect();
    chain?.makeUp?.disconnect();
    chains.delete(element);
    if (!raising) {
      source.connect(bus.input);
      return;
    }
    const gain = bus.context.createGain();
    let limiter: DynamicsCompressorNode | null = null;
    let makeUp: GainNode | null = null;
    if (limitDbtp !== null) {
      limiter = bus.context.createDynamicsCompressor();
      limiter.threshold.value = limitDbtp;
      limiter.knee.value = CUT_LIMITER.knee;
      limiter.ratio.value = CUT_LIMITER.ratio;
      limiter.attack.value = CUT_LIMITER.attack;
      limiter.release.value = CUT_LIMITER.release;
      makeUp = bus.context.createGain();
    }
    const next = { gain, limiter, makeUp, limitDbtp };
    setChain(next, want!);
    source.connect(gain);
    if (limiter && makeUp) {
      gain.connect(limiter);
      limiter.connect(makeUp);
      makeUp.connect(bus.input);
    } else {
      gain.connect(bus.input);
    }
    chains.set(element, next);
  } catch {
    // Left as the browser has it: the element plays at its own level.
  }
}

/**
 * A chain's values: the gain and the limiter at the raise inside its window; outside it (`open`
 * false) unity gain and the limiter's threshold at 0 dBFS, where it neither limits a decoded
 * sound nor adds make-up gain (compressorMakeUpDb(0, …) is 0) — the spoken part plays as recorded.
 */
function setChain(chain: RaiseChain, want: RaiseWant): void {
  chain.gain.gain.value = want.open ? want.linear : 1;
  if (chain.limiter && chain.makeUp && chain.limitDbtp !== null) {
    const threshold = want.open ? chain.limitDbtp : 0;
    chain.limiter.threshold.value = threshold;
    chain.makeUp.gain.value = 10 ** (-compressorMakeUpDb(threshold, CUT_LIMITER.ratio) / 20);
  }
}

/** Why a raise isn't playing on an element (the monitor says so). */
export type CutRaiseBlocked = 'no-web-audio' | 'other-origin' | 'refused' | 'not-started';

/** What a raise on an element came to: playing, nothing to raise, or why it can't. */
export type CutRaiseState = 'raised' | 'none' | CutRaiseBlocked;

function webAudioAvailable(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  );
}

/**
 * A sound-only line's raise on an element (sound-line-raise.ts soundLineLinearGain, and the
 * limiter's ceiling): the monitor plays it as the film will. Only an element routed through the
 * bus can be raised over its own level (an element's volume stops at 1); one that can't be (no
 * Web Audio, another origin, the bus not started yet) plays as it is — never an error — and the
 * answer says why, for the monitor's note.
 */
export function setCutElementRaise(
  element: HTMLMediaElement,
  linear: number,
  limitDbtp: number | null,
  open = true
): CutRaiseState {
  const value = Number.isFinite(linear) && linear > 0 ? linear : 1;
  const before = raises.get(element);
  const changed =
    !before || before.linear !== value || before.limitDbtp !== limitDbtp || before.open !== open;
  if (changed && (before || value !== 1)) {
    raises.set(element, { linear: value, limitDbtp, open });
    route(element);
  }
  if (value === 1) return 'none';
  if (chains.has(element)) return 'raised';
  if (!webAudioAvailable()) return 'no-web-audio';
  if (refused.has(element)) return 'refused';
  if (bus && bus.context.state === 'running' && !readable(element)) return 'other-origin';
  return 'not-started';
}

/** The monitor's note for clips that play at their own level, and why; null when none. */
export function cutRaiseMissNote(
  count: number,
  reason: CutRaiseBlocked | 'server' | 'no-ffmpeg'
): string | null {
  if (count <= 0) return null;
  const why: Record<CutRaiseBlocked | 'server' | 'no-ffmpeg', string> = {
    'no-web-audio': 'this browser has no Web Audio',
    'other-origin': 'their clips come from another address',
    refused: 'the browser wouldn’t route their sound',
    'not-started': 'the sound didn’t start (press Play again)',
    server: 'the server couldn’t work out their level',
    'no-ffmpeg': 'the server has no ffmpeg to measure them',
  };
  return `${count} sound-only line${count === 1 ? '' : 's'} play${count === 1 ? 's' : ''} at ${count === 1 ? 'its' : 'their'} recorded level here (couldn’t be raised): ${why[reason]}`;
}

/** Play an element through the meters (what the monitor's `.play()` calls go through). */
export function playMetered(element: HTMLMediaElement): Promise<void> {
  tapCutMeter(element);
  return element.play();
}

export type CutMeterReading = {
  /** Peak level per channel, dBFS (−Infinity for silence). */
  peakDb: [number, number];
  /** RMS level per channel, dBFS. */
  rmsDb: [number, number];
};

const buffers = new WeakMap<AnalyserNode, Float32Array<ArrayBuffer>>();

function samplesOf(analyser: AnalyserNode): Float32Array<ArrayBuffer> {
  let buffer = buffers.get(analyser);
  if (!buffer || buffer.length !== analyser.fftSize) {
    buffer = new Float32Array(analyser.fftSize);
    buffers.set(analyser, buffer);
  }
  analyser.getFloatTimeDomainData(buffer);
  return buffer;
}

/** The levels right now, or null while the bus isn't running. */
export function readCutMeter(): CutMeterReading | null {
  if (!bus || bus.context.state !== 'running') return null;
  const l = levelsOf(samplesOf(bus.left));
  const r = levelsOf(samplesOf(bus.right));
  return { peakDb: [l.peakDb, r.peakDb], rmsDb: [l.rmsDb, r.rmsDb] };
}

/** Peak and RMS of a block of samples (−1…1), in dBFS. Pure. */
export function levelsOf(samples: ArrayLike<number>): { peakDb: number; rmsDb: number } {
  let peak = 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const value = Math.abs(samples[i]!);
    if (value > peak) peak = value;
    sum += value * value;
  }
  const rms = samples.length ? Math.sqrt(sum / samples.length) : 0;
  const db = (value: number) => (value > 0 ? 20 * Math.log10(value) : -Infinity);
  return { peakDb: db(peak), rmsDb: db(rms) };
}

/** The meter's floor: anything quieter reads as empty. */
export const METER_FLOOR_DB = -60;

/** How full a meter bar is for a level, 0–1 (linear in dB from the floor to 0 dBFS). Pure. */
export function meterFraction(db: number): number {
  if (!Number.isFinite(db) || db <= METER_FLOOR_DB) return 0;
  return Math.min(1, (db - METER_FLOOR_DB) / -METER_FLOOR_DB);
}

/** A peak at or above this is shown as clipping (true peaks run over sample peaks). */
export const METER_CLIP_DB = -0.5;
