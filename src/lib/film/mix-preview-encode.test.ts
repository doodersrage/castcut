/**
 * #509: Preview the mix against the film itself. The same made-up cut goes through the real
 * encode and through the mix's own scheduling (scheduleMix, on a stand-in audio context that plays
 * it into samples), and the two are compared by the numbers: each sound's level over time, by its
 * own tone. Level points, a clip sped up with its pitch kept, a reversed clip, J / L cuts.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it, mock } from 'node:test';
import type { FilmPlaylistShot } from '../media/kind';
import type { CutLevelKey } from '../video/cut-sound';
import { planMix, scheduleMix } from './mix-preview';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
if (!hasFfmpeg && process.env.CASTCUT_REQUIRE_FFMPEG === '1') {
  throw new Error('ffmpeg must be on the PATH (CASTCUT_REQUIRE_FFMPEG=1).');
}

const RATE = 48000;
const root = mkdtempSync(path.join(tmpdir(), 'castcut-mix-encode-'));
process.env.PROMPT_DATA_DIR = path.join(root, 'data');
after(() => rmSync(root, { recursive: true, force: true }));
const run = (args: string[]) =>
  execFileSync('ffmpeg', ['-hide_banner', '-v', 'error', '-y', ...args], { stdio: 'pipe' });

/** A clip with a made-up sound: `expr` is its wave over the clip's seconds `t`. */
function clip(name: string, seconds: number, expr: string): string {
  const file = path.join(root, `${name}.mp4`);
  run([
    '-f', 'lavfi', '-i', `color=c=gray:size=320x180:rate=24:duration=${seconds}`,
    '-f', 'lavfi', '-i', `aevalsrc='${expr}':s=${RATE}:d=${seconds}`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', file,
  ]);
  return file;
}

function samplesOf(file: string): Float32Array {
  const raw = execFileSync(
    'ffmpeg',
    ['-v', 'error', '-i', file, '-map', '0:a:0', '-ac', '1', '-ar', String(RATE), '-f', 'f32le', '-'],
    { maxBuffer: 1 << 28 }
  );
  return new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
}

/** How loud the tone `hz` is around `atSec` (its amplitude over 40 ms). */
function toneAt(sound: Float32Array, hz: number, atSec: number, spanSec = 0.04): number {
  const from = Math.max(0, Math.round((atSec - spanSec / 2) * RATE));
  const to = Math.min(sound.length, from + Math.round(spanSec * RATE));
  let re = 0;
  let im = 0;
  for (let i = from; i < to; i += 1) {
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i - from)) / (to - from));
    re += sound[i]! * w * Math.cos((2 * Math.PI * hz * i) / RATE);
    im += sound[i]! * w * Math.sin((2 * Math.PI * hz * i) / RATE);
  }
  return (4 * Math.hypot(re, im)) / Math.max(1, to - from);
}

// ── A stand-in audio context: what Web Audio does with the calls the mix makes ──────────────────

class Param {
  value = 1;
  private events: Array<{ kind: 'set' | 'line' | 'target' | 'curve'; at: number; to: number; tau?: number; curve?: Float32Array; dur?: number }> = [];
  setValueAtTime(to: number, at: number) {
    this.add({ kind: 'set', at, to });
  }
  linearRampToValueAtTime(to: number, at: number) {
    this.add({ kind: 'line', at, to });
  }
  setTargetAtTime(to: number, at: number, tau: number) {
    this.add({ kind: 'target', at, to, tau });
  }
  setValueCurveAtTime(curve: Float32Array, at: number, dur: number) {
    this.add({ kind: 'curve', at, to: curve[curve.length - 1]!, curve, dur });
  }
  private add(event: (typeof this.events)[number]) {
    // As a browser: nothing may be scheduled inside a value curve.
    for (const other of this.events) {
      if (other.kind === 'curve' && event.at > other.at && event.at < other.at + other.dur!) {
        throw new Error('NotSupportedError: overlaps a value curve');
      }
    }
    this.events.push(event);
    this.events.sort((a, b) => a.at - b.at);
  }
  at(t: number): number {
    let value = this.value;
    let since = 0;
    for (let i = 0; i < this.events.length; i += 1) {
      const event = this.events[i]!;
      const next = this.events[i + 1];
      if (event.at > t) {
        if (event.kind === 'line') return value + ((event.to - value) * (t - since)) / (event.at - since);
        return value;
      }
      const until = Math.min(t, next?.at ?? t);
      if (event.kind === 'target') {
        value = event.to + (value - event.to) * Math.exp(-(until - event.at) / event.tau!);
      } else if (event.kind === 'curve') {
        const x = Math.min(1, (until - event.at) / event.dur!) * (event.curve!.length - 1);
        const a = event.curve![Math.floor(x)]!;
        value = a + (event.curve![Math.ceil(x)]! - a) * (x - Math.floor(x));
      } else {
        value = event.to;
      }
      since = event.at;
    }
    return value;
  }
}

type Out = { connect: (to: Out) => Out; to?: Out; gain?: Param };
class Source implements Out {
  to?: Out;
  buffer: AudioBuffer | null = null;
  playbackRate = { value: 1 };
  when = 0;
  offset = 0;
  duration = Infinity;
  connect(to: Out) {
    return (this.to = to);
  }
  start(when: number, offset = 0, duration = Infinity) {
    Object.assign(this, { when, offset, duration });
  }
}

/** Plays what the mix schedules into one channel of samples. */
class PlayedContext {
  sampleRate = RATE;
  currentTime = 0;
  destination: Out = { connect: to => to };
  sources: Source[] = [];
  createGain(): Out {
    const node: Out = { gain: new Param(), connect: to => (node.to = to) };
    return node;
  }
  createBufferSource() {
    const source = new Source();
    this.sources.push(source);
    return source;
  }
  createBuffer(channels: number, length: number, sampleRate: number) {
    return bufferOf(Array.from({ length: channels }, () => new Float32Array(length)), sampleRate);
  }
  play(seconds: number): Float32Array {
    const out = new Float32Array(Math.round(seconds * RATE));
    for (const source of this.sources) {
      const data = source.buffer!.getChannelData(0);
      const gains: Param[] = [];
      for (let node = source.to; node; node = node.to) if (node.gain) gains.push(node.gain);
      const rate = source.playbackRate.value;
      const count = Math.floor((source.duration * RATE) / rate);
      const first = Math.round(source.when * RATE);
      for (let i = 0; i < count && first + i < out.length; i += 1) {
        const x = source.offset * RATE + i * rate;
        if (x >= data.length) break;
        const t = (first + i) / RATE;
        out[first + i]! += data[Math.floor(x)]! * gains.reduce((gain, param) => gain * param.at(t), 1);
      }
    }
    return out;
  }
}

function bufferOf(channels: Float32Array[], sampleRate = RATE): AudioBuffer {
  return {
    sampleRate,
    numberOfChannels: channels.length,
    length: channels[0]!.length,
    duration: channels[0]!.length / sampleRate,
    getChannelData: (c: number) => channels[c]!,
  } as unknown as AudioBuffer;
}

/** The same cut, as the film and as the mix. */
async function filmAndMix(input: {
  shots: Array<Omit<FilmPlaylistShot, 'url' | 'kind' | 'title'> & { file: string; seconds: number }>;
  bed?: string;
  musicLevel?: number;
  voiceLevel?: number;
  musicKeys?: CutLevelKey[];
}): Promise<{ film: Float32Array; mix: Float32Array; totalSec: number }> {
  const { encodeFilmPlaylistServer } = await import('../video/server-encode');
  const url = (file: string, mime: string) =>
    `data:${mime};base64,${readFileSync(file).toString('base64')}`;
  const shots: FilmPlaylistShot[] = input.shots.map(({ file, seconds: _seconds, ...shot }) => ({
    ...shot,
    title: 'Shot',
    kind: 'clip',
    url: url(file, 'video/mp4'),
  }));
  const encoded = await encodeFilmPlaylistServer(shots, {
    resolution: '720p',
    crossfadeSec: 0,
    clipSound: true,
    ...(input.bed ? { audioBedUrl: url(input.bed, 'audio/wav') } : {}),
    musicLevel: input.musicLevel,
    voiceLevel: input.voiceLevel,
    // The film's closing fade isn't in the mix: off, so the whole length compares.
    sound: { musicFadeOutSec: 0, ...(input.musicKeys ? { musicKeys: input.musicKeys } : {}) },
  });
  const file = path.join(root, 'film.mp4');
  writeFileSync(file, encoded.buffer);
  const plan = planMix({
    shots,
    clipSecs: input.shots.map(shot => shot.seconds),
    crossfadeSec: 0,
    titleCard: false,
    voiced: shots.map(() => true),
    voiceLevel: input.voiceLevel,
  });
  const context = new PlayedContext();
  scheduleMix(context as unknown as BaseAudioContext, {
    startInSec: 0,
    totalSec: plan.totalSec,
    bed: input.bed ? bufferOf([samplesOf(input.bed)]) : null,
    lines: plan.lines.map(line => ({
      line,
      buffer: bufferOf([samplesOf(input.shots[line.shot]!.file)]),
    })),
    musicLevel: input.musicLevel,
    musicKeys: input.musicKeys,
  });
  return { film: samplesOf(file), mix: context.play(plan.totalSec), totalSec: plan.totalSec };
}

/**
 * The tone's level every 50 ms: the mix within `within` of the film's, but for `near` seconds
 * around `edges` (film seconds), where the sound changes at once.
 */
function sameLevel(
  sound: { film: Float32Array; mix: Float32Array; totalSec: number },
  hz: number,
  within: number,
  edges: number[] = [],
  near = 0.06
): { film: number[]; mix: number[] } {
  const seen = { film: [] as number[], mix: [] as number[] };
  for (let t = 0.05; t <= sound.totalSec - 0.05; t = Math.round((t + 0.05) * 1000) / 1000) {
    if (edges.some(edge => Math.abs(edge - t) < near)) continue;
    const film = toneAt(sound.film, hz, t);
    const mix = toneAt(sound.mix, hz, t);
    seen.film.push(film);
    seen.mix.push(mix);
    assert.ok(
      Math.abs(film - mix) <= within,
      `${hz} Hz at ${t} s: film ${film.toFixed(3)}, mix ${mix.toFixed(3)}`
    );
  }
  assert.ok(Math.max(...seen.film) > 0.05, `the film has the ${hz} Hz tone`);
  return seen;
}

/** A context whose clock runs on while a line's sound is made, as a real one's does. */
class RunningContext extends PlayedContext {
  createBuffer(channels: number, length: number, sampleRate: number) {
    this.currentTime += 0.5;
    return super.createBuffer(channels, length, sampleRate);
  }
}

describe('#509: the mix starts together, however long its sounds take to make', () => {
  it('slowed and reversed lines are made before the start time is read', () => {
    const context = new RunningContext();
    context.currentTime = 7;
    const second = () => bufferOf([new Float32Array(RATE)]);
    const line = (startSec: number, more: object) => ({
      line: { shot: 0, startSec, fromSec: 0, durSec: 1, sourceSec: 1, rate: 1, gain: 1, ...more },
      buffer: second(),
    });
    scheduleMix(context as unknown as BaseAudioContext, {
      startInSec: 0.1,
      totalSec: 4,
      bed: second(),
      lines: [
        line(0, { rate: 0.5, sourceSec: 0.5 }),
        line(1, { reverse: true }),
        line(2, {}),
      ],
    });
    // Two sounds made, 0.5 s each, then everything from one start 0.1 s ahead of the clock.
    assert.equal(context.currentTime, 8);
    const starts = context.sources.map(source => Math.round(source.when * 1000) / 1000);
    assert.deepEqual(starts, [8.1, 8.1, 9.1, 10.1]);
  });
});

const tone = (hz: number, level = 0.3) => `${level}*sin(2*PI*${hz}*t)`;

describe('#509: Preview the mix plays what the film plays', { skip: !hasFfmpeg && 'no ffmpeg' }, () => {
  it('the clips’ and the music’s level points', async () => {
    const bed = path.join(root, 'bed.wav');
    run(['-f', 'lavfi', '-i', `aevalsrc='${tone(300)}':s=${RATE}:d=8`, bed]);
    const a = clip('keys-a', 3, tone(700));
    const b = clip('keys-b', 3, tone(1100));
    // B crossfades in from A (its picture cut 2 frames inside): its points move with its sound.
    const lines = await filmAndMix({
      shots: [
        { file: a, seconds: 3, volumeKeys: [{ atSec: 1, level: 1 }, { atSec: 2, level: 0.2 }] },
        { file: b, seconds: 3, volume: 0.8, volumeKeys: [{ atSec: 0.5, level: 0.1 }, { atSec: 1.5, level: 1.5 }] },
      ],
      voiceLevel: 0.9,
    });
    sameLevel(lines, 700, 0.02);
    sameLevel(lines, 1100, 0.02);
    // The music alone (under a line the mix's ducking is only near the film's).
    const quiet = clip('keys-quiet', 3, '0');
    const music = await filmAndMix({
      shots: [{ file: quiet, seconds: 3, volume: 0 }, { file: quiet, seconds: 3, volume: 0 }],
      bed,
      musicLevel: 0.7,
      musicKeys: [{ atSec: 1, level: 0.2 }, { atSec: 3, level: 1.4 }, { atSec: 5, level: 0.1 }],
    });
    sameLevel(music, 300, 0.02);
  });

  it('a J / L cut set by hand: the sound over its neighbours', async () => {
    const a = clip('jl-a', 2, tone(700));
    const b = clip('jl-b', 5, tone(1100));
    const c = clip('jl-c', 2, tone(1700));
    // B plays 1–4 s of its file: its sound 0.5 s early under A, and 0.7 s on over C.
    const sound = await filmAndMix({
      shots: [
        { file: a, seconds: 2 },
        {
          file: b, seconds: 5, trimStartSec: 1, trimEndSec: 4, soundLeadSec: 0.5, soundTailSec: 0.7,
          volumeKeys: [{ atSec: 0.5, level: 1 }, { atSec: 1.5, level: 0.4 }],
        },
        { file: c, seconds: 2 },
      ],
    });
    sameLevel(sound, 700, 0.02, [2]);
    sameLevel(sound, 1100, 0.02, [1.5, 5.7]);
    sameLevel(sound, 1700, 0.02, [5]);
    assert.ok(toneAt(sound.mix, 1100, 1.7) > 0.25, 'heard before its picture');
    assert.ok(toneAt(sound.mix, 1100, 5.5) > 0.1, 'and after it');
  });

  it('a J cut on the first shot and an L cut on the last stay inside the film', async () => {
    const a = clip('edge-a', 3, `${tone(700)}*lt(t,1.5)+${tone(900)}*gte(t,1.5)`);
    const b = clip('edge-b', 4, tone(1100));
    const sound = await filmAndMix({
      shots: [
        { file: a, seconds: 3, trimStartSec: 1, trimEndSec: 3, soundLeadSec: 0.5 },
        { file: b, seconds: 4, trimStartSec: 0, trimEndSec: 2, soundTailSec: 1 },
      ],
    });
    // Nothing is before the film: the sound starts with it, from its early point.
    sameLevel(sound, 700, 0.02, [1]);
    sameLevel(sound, 900, 0.02, [1, 2, 2.5]);
    sameLevel(sound, 1100, 0.02, [2]);
    assert.ok(Math.abs(sound.film.length / RATE - sound.totalSec) < 0.05, 'no longer than the film');
  });

  it('a reversed clip plays backwards', async () => {
    // 700 Hz growing louder, then 1700 Hz: backwards, 1700 Hz first, then 700 Hz dying away.
    const b = clip('rev-b', 4, `(0.05+0.12*t)*sin(2*PI*700*t)*lt(t,2)+${tone(1700)}*gte(t,2)`);
    const sound = await filmAndMix({
      shots: [{ file: b, seconds: 4, trimStartSec: 0.5, trimEndSec: 3, reverse: true }],
    });
    sameLevel(sound, 700, 0.02, [1]);
    sameLevel(sound, 1700, 0.02, [1]);
    assert.ok(toneAt(sound.mix, 1700, 0.5) > 0.25 && toneAt(sound.mix, 700, 0.5) < 0.02);
  });

  for (const speed of [2, 0.5, 1.5, 0.75, 3, 0.25]) {
    it(`a clip at ${speed}×: in time, its pitch kept`, async () => {
      // 440 Hz swelling, then 1200 Hz.
      const seconds = speed > 1 ? 6 : 2;
      const half = seconds / 2;
      const b = clip(
        `speed-${speed}`, seconds,
        `(0.05+${(0.25 / half).toFixed(4)}*t)*sin(2*PI*440*t)*lt(t,${half})+${tone(1200)}*gte(t,${half})`
      );
      const sound = await filmAndMix({ shots: [{ file: b, seconds, speed }] });
      assert.ok(Math.abs(sound.film.length / RATE - seconds / speed) < 0.06);
      // A slowed clip's change is spread as much longer as it is slower.
      const near = 0.06 * Math.max(1, 1 / speed);
      // The film's own stretch drops its last few hundredths (0.07 s at 0.25×).
      const edges = [half / speed, seconds / speed];
      sameLevel(sound, 440, 0.03, edges, near);
      sameLevel(sound, 1200, 0.03, edges, near);
      // Not an octave (or anything else) off: nothing where the bare playback rate would put it.
      const at = half / speed / 2;
      assert.ok(toneAt(sound.mix, 440 * speed, at) < 0.03 && toneAt(sound.film, 440 * speed, at) < 0.03);
    });
  }
});
