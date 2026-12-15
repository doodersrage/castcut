/**
 * A sound-only line sharing its clip with a spoken line (issue #307): "Mmm... — Yes." The sound
 * part is found by time (sharedSoundWindow: exactly two stretches of speech, the line then its
 * reply), raised by the same rule as a sound-only clip — only its own stretch and a little either
 * side, never over its own line (#328) — and the spoken part and the room tone around the sound
 * are left sample for sample as recorded; a clip that can't be split is left unraised and said. Synthetic audio
 * throughout; the ffmpeg part reads and raises a made-up clip as the film build does.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it, mock } from 'node:test';
import {
  SHARED_SOUND_EDGE_SEC,
  SHARED_SOUND_UNDER_DB,
  SHARED_SPOKEN_MIN_SEC_PER_WORD,
  SOUND_LINE_UNDER_LU,
  normalizeSoundLineRaise,
  planSoundLineRaises,
  sharedSoundSide,
  sharedSoundSplit,
  sharedSoundWindow,
  soundLineRaiseFilter,
  soundLineRaiseNote,
  soundLineRaiseOpenAt,
  soundLineRole,
  type SoundLineRaise,
  type SoundLineReading,
} from './sound-line-raise';
import { cutShotRaise, soundLineRaisesKey, soundLineShotCount } from '../film/cut-sound-line-raise';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const RATE = 16000;
/** Mono samples: tones at `amp` over the given spans (seconds), over a quiet room. */
function clip(seconds: number, spans: Array<[number, number, number]>): Float32Array {
  const out = new Float32Array(Math.round(seconds * RATE));
  let seed = 7;
  for (let i = 0; i < out.length; i += 1) {
    const t = i / RATE;
    seed = (seed * 16807) % 2147483647;
    let value = 0.0004 * (seed / 2147483647 - 0.5);
    for (const [from, to, amp] of spans) {
      if (t >= from && t < to) value += amp * Math.sin(2 * Math.PI * 220 * t);
    }
    out[i] = value;
  }
  return out;
}

describe('which part of a line and its reply is the sound', () => {
  it('first or last, only for exactly a line and a reply with one of them only a sound', () => {
    assert.equal(sharedSoundSide('Mmm... — Yes, fine.'), 'first');
    assert.equal(sharedSoundSide('I knew it. — Haaah...'), 'last');
    assert.equal(sharedSoundSide('*sighs* — You came.'), 'first');
    // Both sounds: a sound-only clip as a whole; both spoken: a spoken clip.
    assert.equal(sharedSoundSide('Mmm... — Haaah...'), null);
    assert.equal(sharedSoundSide('Hello. — Hi.'), null);
    // Not a line and a reply (an em dash inside a line too): not guessed.
    assert.equal(sharedSoundSide('Mmm...'), null);
    assert.equal(sharedSoundSide('Wait — what? — Mmm...'), null);
    assert.equal(soundLineRole({ kind: 'clip', spoken: 'Mmm... — Yes.' }), 'shared');
    assert.equal(soundLineRole({ kind: 'clip', spoken: 'Mmm... — Haaah...' }), 'sound');
    assert.equal(soundLineRole({ kind: 'still', spoken: 'Mmm... — Yes.' }), null);
  });

  it('the monitor asks for a cut whose only sound-only line shares a clip', () => {
    const shots = [{ url: '/a.mp4', kind: 'clip', spoken: 'Mmm... — Yes.' }];
    assert.notEqual(soundLineRaisesKey(shots), '');
    assert.equal(soundLineShotCount(shots), 1);
  });
});

describe('where a shared clip’s sound is', () => {
  const FIRST = 'Mmm... — Yes, I did.';
  const LAST = 'Yes, I did. — Haaah...';

  const near = (value: number | null | undefined, want: number) =>
    typeof value === 'number' && Math.abs(value - want) < 0.05;

  it('is the sound’s own stretch and a little either side, between exactly two stretches of speech (#328)', () => {
    assert.equal(SHARED_SOUND_EDGE_SEC, 0.15);
    // A quiet sigh 0.4–1.4 s, the reply 2.2–3.7 s: 0.25–1.55 s, not the room tone from the
    // file's start to the middle of the pause (1.8 s).
    const firstClip = clip(4, [
      [0.4, 1.4, 0.05],
      [2.2, 3.7, 0.6],
    ]);
    const first = sharedSoundWindow(firstClip, RATE, FIRST);
    assert.ok(near(first?.startSec, 0.25) && near(first?.endSec, 1.55), JSON.stringify(first));
    // The spoken part, read for the sound's ceiling: the reply and the same edge.
    const split = sharedSoundSplit(firstClip, RATE, FIRST);
    assert.ok(near(split?.spoken.startSec, 2.05) && near(split?.spoken.endSec, 3.85));
    // The line 0.3–1.8 s, then the sigh 2.6–3.6 s: 2.45–3.75 s, not to the file's end.
    const last = sharedSoundWindow(
      clip(4.5, [
        [0.3, 1.8, 0.6],
        [2.6, 3.6, 0.05],
      ]),
      RATE,
      LAST
    );
    assert.ok(near(last?.startSec, 2.45) && near(last?.endSec, 3.75), JSON.stringify(last));
    // Never before the file's start nor past its end.
    const edges = sharedSoundWindow(
      clip(3, [
        [0.3, 1.5, 0.6],
        [2.2, 3, 0.05],
      ]),
      RATE,
      LAST
    );
    assert.ok(edges && edges.endSec !== null && edges.endSec <= 3, JSON.stringify(edges));
    const start = sharedSoundWindow(
      clip(4, [
        [0.05, 1, 0.05],
        [2, 3.6, 0.6],
      ]),
      RATE,
      FIRST
    );
    assert.equal(start?.startSec, 0);
  });

  it('is not guessed when the line and reply run together, or there are more stretches', () => {
    // Straight into each other (0.2 s apart): one stretch.
    const together = clip(4, [
      [0.4, 1.4, 0.05],
      [1.6, 3.4, 0.6],
    ]);
    assert.equal(sharedSoundWindow(together, RATE, FIRST), null);
    // A pause inside the reply: three stretches.
    const three = clip(5, [
      [0.4, 1.2, 0.05],
      [2.0, 2.8, 0.6],
      [3.6, 4.6, 0.6],
    ]);
    assert.equal(sharedSoundWindow(three, RATE, FIRST), null);
    // Silence: none. Not a line and a reply with one sound: never split.
    assert.equal(sharedSoundWindow(clip(3, []), RATE, LAST), null);
    assert.equal(
      sharedSoundWindow(
        clip(4, [
          [0.4, 1.4, 0.05],
          [2.2, 3.7, 0.6],
        ]),
        RATE,
        'Hello. — Hi.'
      ),
      null
    );
  });

  it('is not guessed when the two stretches don’t fit the text: a soft sound lost and the line split by a pause', () => {
    // The hum is under the burst gate (40 dB under the speech); the reply has a 0.6 s pause
    // inside it. Two stretches, both speech, as loud as each other: not the sound.
    const lost = clip(4, [
      [0.2, 0.8, 0.006],
      [1.0, 1.9, 0.6],
      [2.5, 3.7, 0.6],
    ]);
    assert.equal(sharedSoundWindow(lost, RATE, FIRST), null);
    // The same with the reply's first half softer (4 dB): the second half alone is too short for
    // its words (11 words want 1.65 s; it has 0.6 s).
    const softer = clip(4, [
      [0.2, 0.8, 0.006],
      [1.0, 2.3, 0.38],
      [2.9, 3.5, 0.6],
    ]);
    assert.ok(SHARED_SOUND_UNDER_DB <= 4);
    assert.equal(
      sharedSoundWindow(softer, RATE, 'Mmm... — Yes, I did, and I would do it all again tomorrow.'),
      null
    );
    // A sound as loud as the reply: not split either (fails closed).
    assert.equal(
      sharedSoundWindow(
        clip(4, [
          [0.4, 1.4, 0.6],
          [2.2, 3.7, 0.6],
        ]),
        RATE,
        FIRST
      ),
      null
    );
    assert.equal(SHARED_SPOKEN_MIN_SEC_PER_WORD, 0.15);
  });
});

const SOUNDS = { loudDb: -18, floorDb: -58 };
const reading = (lufs: number, truePeakDbtp: number): SoundLineReading => ({
  loudness: { lufs, truePeakDbtp },
  level: SOUNDS,
});
const spokenPart = (lufs: number) => ({ spoken: { lufs, truePeakDbtp: -3 } });

describe('a shared clip’s raise', () => {
  const shots = [
    { kind: 'clip', spoken: 'You came.' },
    { kind: 'clip', spoken: 'Mmm... — Yes, I did.' },
    { kind: 'clip', spoken: 'I knew it. — Haaah...' },
    { kind: 'clip', spoken: 'Mmm... — Fine.' },
  ];

  it('raises only the sound part by the sound-only rule, with its window; the whole clip is still a spoken reference', () => {
    const plan = planSoundLineRaises(shots, [
      reading(-14, -2),
      // Whole clip −15 (a reference); its sound part −24.
      {
        ...reading(-15, -2),
        shared: {
          window: { startSec: 0, endSec: 1.8 },
          ...reading(-24, -14),
          ...spokenPart(-14),
        },
      },
      // A sound part the level rules call too quiet: held, as a sound-only clip would be.
      {
        ...reading(-13, -1),
        shared: {
          window: { startSec: 2.1, endSec: null },
          loudness: { lufs: -50, truePeakDbtp: -40 },
          level: { loudDb: -52, floorDb: -70 },
          ...spokenPart(-12),
        },
      },
      // Couldn't be split.
      { ...reading(-14, -2), shared: null },
    ]);
    // Its samples couldn't be read (no `shared`): unreadable, not "couldn't be told apart".
    const unread = planSoundLineRaises([shots[1]!], [reading(-15, -2)]);
    assert.deepEqual(unread.raises[0], { raised: false, held: 'unreadable' });
    assert.equal(unread.counts.held.unsplit, 0);
    // Reference: the middle of −14, −15, −13 and −14 → −14; target −15.
    assert.equal(plan.counts.referenceLufs, -14);
    assert.deepEqual(plan.raises[1], {
      raised: true,
      gainDb: 9,
      limitDbtp: null,
      capped: false,
      targetLufs: -14 - SOUND_LINE_UNDER_LU,
      window: { startSec: 0, endSec: 1.8 },
    });
    assert.deepEqual(plan.raises[2], { raised: false, held: 'too-quiet' });
    assert.deepEqual(plan.raises[3], { raised: false, held: 'unsplit' });
    assert.equal(plan.raises[0], null);
    assert.equal(
      soundLineRaiseNote(plan.counts),
      'raised 1 sound-only line to sit just under the spoken lines (−14.0 LUFS); 2 not raised: 1 too quiet, 1 shares its clip with a spoken line and couldn’t be told apart from it'
    );
  });

  it('never takes the sound over its own line: the lower of the film’s target and its spoken part’s (#328)', () => {
    // The listening check's loud film: spoken lines at −10.2, the shared clip's reply at −14.6,
    // its sigh at −17.8. The film's target alone (−11.2) put the sigh 1.9 LU over the reply.
    const loud = [
      { kind: 'clip', spoken: 'You lied to me.' },
      { kind: 'clip', spoken: 'Haaah... — You always say that.' },
      { kind: 'clip', spoken: 'You lied to me.' },
    ];
    const sharedPart = (sound: number, spoken: number | null): SoundLineReading => ({
      ...reading(-14, -2),
      shared: {
        window: { startSec: 0.8, endSec: 1.75 },
        ...reading(sound, -22),
        spoken: spoken === null ? null : { lufs: spoken, truePeakDbtp: -3 },
      },
    });
    const plan = planSoundLineRaises(loud, [
      reading(-10.1, -0.1),
      sharedPart(-17.8, -14.6),
      reading(-10.3, -0.5),
    ]);
    assert.equal(plan.counts.referenceLufs, -10.3);
    const raise = plan.raises[1];
    assert.ok(raise?.raised);
    assert.equal(raise.targetLufs, -15.6);
    assert.ok(raise.targetLufs <= -15.6);
    assert.equal(raise.gainDb, 2.2);
    // A quieter film: the film's target is the lower, and stays.
    const quiet = planSoundLineRaises(loud, [
      reading(-20, -8),
      sharedPart(-30, -14.6),
      reading(-20, -8),
    ]);
    assert.ok(quiet.raises[1]?.raised && quiet.raises[1].targetLufs === -21);
    // Already as loud as its own line less 1 LU: left as it is.
    const level = planSoundLineRaises(loud, [
      reading(-10, -1),
      sharedPart(-15.5, -14.6),
      reading(-10, -1),
    ]);
    assert.deepEqual(level.raises[1], { raised: false, held: 'at-target' });
    // Its spoken part unread: not raised (no ceiling to keep it under).
    const unread = planSoundLineRaises(loud, [
      reading(-10, -1),
      sharedPart(-17.8, null),
      reading(-10, -1),
    ]);
    assert.deepEqual(unread.raises[1], { raised: false, held: 'unreadable' });
  });

  it('a windowed raise gains only inside its window, in the film and in the monitor', () => {
    const raise: SoundLineRaise = {
      raised: true,
      gainDb: 6,
      limitDbtp: -1.5,
      capped: false,
      targetLufs: -15,
      window: { startSec: 0.5, endSec: 1.8 },
    };
    // The chain's t = 0 is the trimmed start (0.3 s into the file).
    const filter = soundLineRaiseFilter(raise, 0.3, 'sl4');
    assert.match(filter, /^asplit=2\[sl4k\]\[sl4r\];/);
    assert.ok(filter.includes(`[sl4k]volume=0:enable='between(t,0.2,1.5)'[sl4k2]`), filter);
    assert.ok(
      filter.includes(
        `[sl4r]volume=0:enable='not(between(t,0.2,1.5))',volume=6.00dB,aresample=192000,alimiter=`
      ),
      filter
    );
    assert.ok(filter.endsWith('amix=inputs=2:normalize=0:duration=first,'));
    assert.match(
      soundLineRaiseFilter({ ...raise, window: { startSec: 2, endSec: null } }),
      /enable='gte\(t,2\)'/
    );
    // No window: the whole clip, as before.
    assert.equal(
      soundLineRaiseFilter({ ...raise, limitDbtp: null, window: undefined }),
      'volume=6.00dB,'
    );
    assert.equal(soundLineRaiseOpenAt(raise, 0.4), false);
    assert.equal(soundLineRaiseOpenAt(raise, 1), true);
    assert.equal(soundLineRaiseOpenAt(raise, 2), false);
    assert.deepEqual(cutShotRaise(raise, 2.5), {
      linear: 10 ** (6 / 20),
      limitDbtp: -1.5,
      open: false,
    });
    assert.equal(cutShotRaise(raise, 1).open, true);
  });

  it('the monitor reads a window from the server, and drops a raise whose window is broken', () => {
    const answer = {
      raised: true,
      gainDb: 4,
      limitDbtp: null,
      capped: false,
      targetLufs: -15,
      window: { startSec: 0, endSec: 1.8 },
    };
    assert.deepEqual(normalizeSoundLineRaise(answer)?.raised && normalizeSoundLineRaise(answer), {
      ...answer,
    });
    assert.deepEqual(
      normalizeSoundLineRaise({ ...answer, window: { startSec: 2, endSec: null } })?.raised &&
        normalizeSoundLineRaise({ ...answer, window: { startSec: 2, endSec: null } }),
      { ...answer, window: { startSec: 2, endSec: null } }
    );
    // A broken window would raise the whole clip, the spoken part with it: no raise.
    assert.equal(normalizeSoundLineRaise({ ...answer, window: { startSec: 2, endSec: 1 } }), null);
    assert.equal(normalizeSoundLineRaise({ ...answer, window: 'all' }), null);
    assert.equal(normalizeSoundLineRaise({ ...answer, window: null }), null);
  });
});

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

describe('a shared clip read and raised with ffmpeg', { skip: !hasFfmpeg && 'no ffmpeg' }, () => {
  const root = mkdtempSync(path.join(tmpdir(), 'castcut-sound-line-shared-'));
  after(() => rmSync(root, { recursive: true, force: true }));
  const make = (name: string, expr: string) => {
    const file = path.join(root, name);
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      `aevalsrc=exprs='${expr}':s=32000:d=4`,
      '-ac',
      '2',
      file,
    ]);
    return file;
  };
  const room = '0.0005*(random(0)-0.5)';
  const tone = (amp: number, hz: number, from: number, to: number) =>
    `${amp}*sin(2*PI*${hz}*t)*between(t,${from},${to})`;
  const files = {
    spoken: make('spoken.wav', `${tone(0.95, 220, 0.3, 3.7)}+${room}`),
    // A quiet sigh, then a hot reply (peaks over the limiter's ceiling: left alone all the same).
    shared: make('shared.wav', `${tone(0.3, 180, 0.4, 1.4)}+${tone(0.95, 220, 2.2, 3.7)}+${room}`),
    runTogether: make(
      'run-together.wav',
      `${tone(0.05, 180, 0.4, 1.4)}+${tone(0.5, 220, 1.6, 3.7)}+${room}`
    ),
  };
  const stereo = 'aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo';
  /** The clip's sound through a chain as the film build runs it, as 32-bit float. */
  const render = (file: string, chain: string) => {
    const out = path.join(root, `out-${Math.random().toString(36).slice(2)}.wav`);
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-y',
      '-i',
      file,
      '-filter_complex',
      `[0:a]${stereo},atrim=0.2:4,asetpts=PTS-STARTPTS,${chain}anull[o]`,
      '-map',
      '[o]',
      '-c:a',
      'pcm_f32le',
      out,
    ]);
    return out;
  };
  const measure = (file: string, from: number, to: number) => {
    const run = spawnSync(
      'ffmpeg',
      [
        '-hide_banner',
        '-nostats',
        '-i',
        file,
        '-af',
        `atrim=${from}:${to},ebur128=peak=true`,
        '-f',
        'null',
        '-',
      ],
      { encoding: 'utf8' }
    );
    const summary = run.stderr.slice(run.stderr.lastIndexOf('Summary:'));
    return {
      lufs: Number(summary.match(/I:\s*(-?[\d.]+)\s*LUFS/)?.[1]),
      peak: Number(summary.match(/Peak:\s*(-?[\d.]+)\s*dBFS/)?.[1]),
    };
  };
  const pcm = (file: string) => {
    const bytes = readFileSync(file);
    // The data chunk of a float WAV (after its "data" tag and size).
    const at = bytes.indexOf('data') + 8;
    return new Float32Array(bytes.buffer.slice(bytes.byteOffset + at, bytes.byteOffset + bytes.length));
  };

  it('raises the sigh to its target, leaves the reply sample for sample, and holds a clip that runs together', async t => {
    const { planFilmSoundLineRaises } = await import('./sound-line-raise-server');
    const shots = [
      { kind: 'clip', spoken: 'You came.' },
      { kind: 'clip', spoken: 'Haaah... — Yes, I did.' },
      { kind: 'clip', spoken: 'Haaah... — Yes, I did.' },
    ];
    const byIndex = [files.spoken, files.shared, files.runTogether];
    const plan = await planFilmSoundLineRaises({
      ffmpeg: 'ffmpeg',
      shots,
      fileOf: async index => byIndex[index] ?? null,
    });
    assert.deepEqual(plan.raises[2], { raised: false, held: 'unsplit' });
    const raise = plan.raises[1];
    assert.ok(raise?.raised && raise.window && !raise.capped, `windowed raise (${JSON.stringify(raise)})`);
    // The sigh 0.4–1.4 s and 0.15 s either side; the pause's middle is at 1.8 s.
    assert.ok(Math.abs(raise.window.startSec - 0.25) < 0.05, JSON.stringify(raise.window));
    assert.ok(Math.abs((raise.window.endSec ?? 0) - 1.55) < 0.05, JSON.stringify(raise.window));

    const before = render(files.shared, '');
    const raised = render(files.shared, soundLineRaiseFilter(raise, 0.2, 'sl1'));
    // In the rendered (trimmed) sound the window is 0.2 s earlier.
    const open = raise.window.startSec - 0.2;
    const cut = (raise.window.endSec ?? 0) - 0.2;
    const sigh = { before: measure(before, open, cut), after: measure(raised, open, cut) };
    const reply = { before: measure(before, cut, 3.8), after: measure(raised, cut, 3.8) };
    t.diagnostic(
      `reference ${plan.counts.referenceLufs} LUFS, target ${raise.targetLufs}; gain ${raise.gainDb} dB; ` +
        `sigh ${sigh.before.lufs} → ${sigh.after.lufs} LUFS; reply ${reply.before.lufs} → ${reply.after.lufs} LUFS ` +
        `(peak ${reply.before.peak} → ${reply.after.peak} dBFS)`
    );
    assert.ok(
      Math.abs(sigh.after.lufs - raise.targetLufs) <= 0.5,
      `sigh raised to ${sigh.after.lufs}, target ${raise.targetLufs}`
    );
    assert.equal(reply.after.lufs, reply.before.lufs);
    assert.equal(reply.after.peak, reply.before.peak);
    // Sample for sample from 0.1 s after the window — the room tone in the pause, then the reply;
    // the gain steps on a frame edge just after the window's end — to the end (the limiter's
    // lookahead never moves the reply), and before the window opens: the room tone around the
    // sigh is never raised (#328).
    const a = pcm(before);
    const b = pcm(raised);
    assert.equal(a.length, b.length);
    const worstOver = (from: number, to: number) => {
      let worst = 0;
      for (let i = from; i < to; i += 1) worst = Math.max(worst, Math.abs(a[i]! - b[i]!));
      return worst;
    };
    const pauseFrom = Math.ceil((cut + 0.1) * 48000) * 2;
    assert.equal(worstOver(pauseFrom, a.length), 0, 'the room tone in the pause and the reply moved');
    assert.equal(worstOver(0, Math.floor(open * 48000) * 2), 0, 'the room tone before the sigh moved');
    // The room tone between the window and the pause's middle (the old window's end, 1.8 s):
    // still as recorded.
    const pauseRoom = { before: measure(before, cut + 0.1, 1.6), after: measure(raised, cut + 0.1, 1.6) };
    assert.equal(pauseRoom.after.peak, pauseRoom.before.peak);

    // The film's graph puts the same split on that clip's own sound, from its trimmed start.
    const { buildFilterComplex } = await import('../video/server-encode');
    const graph = buildFilterComplex({
      shotCount: 3,
      kinds: ['clip', 'clip', 'clip'],
      holdSecs: [3, 3, 3],
      width: 1280,
      height: 720,
      crossfadeSec: 0,
      hasAudioBed: false,
      speech: [true, true, true],
      trimStarts: [0, 0.2, 0],
      soundLineRaises: plan.raises,
    });
    assert.ok(
      graph.filter.includes(`asetpts=PTS-STARTPTS,${soundLineRaiseFilter(raise, 0.2, 'sl1')}`),
      graph.filter
    );
    assert.doesNotMatch(graph.filter, /\[sl[02]k\]/);
  });
});
