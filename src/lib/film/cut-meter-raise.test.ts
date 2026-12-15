/**
 * Cut's monitor raise (cut-meter.ts setCutElementRaise): an element plays through the meter bus
 * straight at gain 1 (no nodes of its own); a raise is one gain node; a raise with a ceiling adds
 * a limiter and the gain that cancels the limiter's own make-up; changing one for the other swaps
 * the chain, and back to 1 goes straight again. A stand-in AudioContext records the nodes.
 */
import assert from 'node:assert/strict';
import { before, beforeEach, describe, it } from 'node:test';

type FakeNode = {
  kind: string;
  out: FakeNode[];
  connect: (node: FakeNode) => FakeNode;
  disconnect: () => void;
  gain?: { value: number };
  threshold?: { value: number };
  knee?: { value: number };
  ratio?: { value: number };
  attack?: { value: number };
  release?: { value: number };
};
const made: FakeNode[] = [];
const node = (kind: string, extra: Partial<FakeNode> = {}): FakeNode => {
  const n: FakeNode = {
    kind,
    out: [],
    connect(to) {
      n.out.push(to);
      return to;
    },
    disconnect() {
      n.out = [];
    },
    ...extra,
  };
  made.push(n);
  return n;
};
class FakeContext {
  state = 'running';
  destination = node('destination');
  createGain = () => node('gain', { gain: { value: 1 } });
  createDynamicsCompressor = () =>
    node('compressor', {
      threshold: { value: -24 },
      knee: { value: 30 },
      ratio: { value: 12 },
      attack: { value: 0.003 },
      release: { value: 0.25 },
    });
  createChannelSplitter = () => node('splitter');
  createAnalyser = () => node('analyser');
  createMediaElementSource = () => node('source');
  resume = async () => undefined;
  addEventListener = () => undefined;
}

let meter: typeof import('./cut-meter');
before(async () => {
  (globalThis as unknown as { window: unknown }).window = {
    AudioContext: FakeContext,
    location: { href: 'http://app/cut', origin: 'http://app' },
  };
  meter = await import('./cut-meter');
  meter.resumeCutMeter();
});

const element = (src = 'http://app/clip.mp4', crossOrigin: string | null = 'anonymous') =>
  ({ crossOrigin, currentSrc: src, src: '' }) as unknown as HTMLMediaElement;
const count = (kind: string) => made.filter(n => n.kind === kind).length;
const sourceOf = () => made.filter(n => n.kind === 'source').at(-1)!;
/** The kinds of node the element's sound passes through, up to the bus's input gain. */
const path = (from: FakeNode): string[] => {
  const kinds: string[] = [];
  let at: FakeNode | undefined = from.out[0];
  while (at && kinds.length < 6) {
    kinds.push(at.kind);
    // The bus's input gain is the one that goes to the speakers.
    at = at.out.some(n => n.kind === 'destination') ? undefined : at.out[0];
  }
  return kinds;
};

describe('the monitor’s raise on an element', () => {
  let el: HTMLMediaElement;
  let baseline: { gain: number; compressor: number };
  beforeEach(() => {
    el = element();
    meter.tapCutMeter(el);
    baseline = { gain: count('gain'), compressor: count('compressor') };
  });

  it('at gain 1: no nodes of its own, straight to the bus', () => {
    assert.equal(meter.setCutElementRaise(el, 1, null), 'none');
    assert.equal(count('gain'), baseline.gain);
    assert.equal(count('compressor'), baseline.compressor);
    assert.deepEqual(path(sourceOf()), ['gain'], 'the bus input only');
  });

  it('a raise with no ceiling is one gain, no limiter', () => {
    assert.equal(meter.setCutElementRaise(el, 2, null), 'raised');
    assert.equal(count('gain'), baseline.gain + 1);
    assert.equal(count('compressor'), baseline.compressor);
    assert.deepEqual(path(sourceOf()), ['gain', 'gain']);
    // The same raise again builds nothing.
    meter.setCutElementRaise(el, 2, null);
    assert.equal(count('gain'), baseline.gain + 1);
  });

  it('a ceiling adds the limiter and cancels its make-up gain; the chain swaps both ways', () => {
    const source = sourceOf();
    meter.setCutElementRaise(el, 2, null);
    assert.equal(meter.setCutElementRaise(el, 3, -1.5), 'raised');
    assert.equal(count('compressor'), baseline.compressor + 1);
    assert.deepEqual(path(source), ['gain', 'compressor', 'gain', 'gain']);
    const raise = source.out[0]!;
    const limiter = raise.out[0]!;
    const makeUp = limiter.out[0]!;
    assert.equal(raise.gain!.value, 3);
    assert.equal(limiter.threshold!.value, -1.5);
    assert.equal(limiter.knee!.value, 0);
    assert.equal(limiter.ratio!.value, 20);
    // −1.5 dB at 20:1 with no knee: the compressor adds 0.6 × 1.425 = 0.855 dB; taken back.
    assert.ok(Math.abs(meter.compressorMakeUpDb(-1.5, 20) - 0.855) < 1e-9);
    assert.ok(Math.abs(20 * Math.log10(makeUp.gain!.value) + 0.855) < 1e-9);
    // Same ceiling, another gain: the chain stays, its gain moves.
    meter.setCutElementRaise(el, 4, -1.5);
    assert.equal(count('compressor'), baseline.compressor + 1);
    assert.equal(source.out[0]!.gain!.value, 4);
    // No ceiling again: the limiter goes.
    meter.setCutElementRaise(el, 2, null);
    assert.deepEqual(path(source), ['gain', 'gain']);
    // Back to 1: straight to the bus.
    assert.equal(meter.setCutElementRaise(el, 1, null), 'none');
    assert.deepEqual(path(source), ['gain']);
  });

  it('outside a shared clip’s window (#307): the chain stays, at unity with the limiter out of the way', () => {
    const source = sourceOf();
    assert.equal(meter.setCutElementRaise(el, 3, -1.5, true), 'raised');
    const raise = source.out[0]!;
    const limiter = raise.out[0]!;
    const makeUp = limiter.out[0]!;
    const built = { gain: count('gain'), compressor: count('compressor') };
    // The spoken part: unity, the threshold at 0 dBFS, no make-up — nothing rebuilt.
    assert.equal(meter.setCutElementRaise(el, 3, -1.5, false), 'raised');
    assert.deepEqual({ gain: count('gain'), compressor: count('compressor') }, built);
    assert.deepEqual(path(source), ['gain', 'compressor', 'gain', 'gain']);
    assert.equal(raise.gain!.value, 1);
    assert.equal(limiter.threshold!.value, 0);
    assert.equal(makeUp.gain!.value, 1);
    // Back into the window: the raise again.
    meter.setCutElementRaise(el, 3, -1.5, true);
    assert.equal(raise.gain!.value, 3);
    assert.equal(limiter.threshold!.value, -1.5);
    assert.ok(Math.abs(20 * Math.log10(makeUp.gain!.value) + 0.855) < 1e-9);
    assert.deepEqual({ gain: count('gain'), compressor: count('compressor') }, built);
  });

  it('an element from another address can’t be raised, and says why', () => {
    const other = element('http://elsewhere/clip.mp4', null);
    meter.tapCutMeter(other);
    assert.equal(meter.setCutElementRaise(other, 2, null), 'other-origin');
    assert.match(
      meter.cutRaiseMissNote(2, 'other-origin') ?? '',
      /^2 sound-only lines play at their recorded level here \(couldn’t be raised\)/
    );
    assert.equal(meter.cutRaiseMissNote(0, 'server'), null);
  });
});
