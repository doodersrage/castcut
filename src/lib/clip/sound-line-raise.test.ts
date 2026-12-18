/**
 * A sound-only line raised to sit just under the film's spoken lines (sound-line-raise.ts): the
 * target, raise only, the cap and the limiter, the level rules before any gain, spoken clips left
 * alone; then, with ffmpeg, a film's clips read and raised as the film build does, and the same
 * raise as Cut's monitor gets it from the server (page / server parity).
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it, mock } from 'node:test';
import {
  SOUND_LINE_MAX_RAISE_DB,
  SOUND_LINE_PEAK_DBTP,
  SOUND_LINE_SPOKEN_FALLBACK_LUFS,
  SOUND_LINE_UNDER_LU,
  normalizeSoundLineRaise,
  planSoundLineRaises,
  soundLineLevelsShots,
  soundLineLinearGain,
  soundLineRaise,
  soundLineRaiseFilter,
  soundLineRaiseNote,
  soundLineRole,
  spokenReferenceLufs,
  type SoundLineReading,
} from './sound-line-raise';
import {
  cutShotRaise,
  soundLineRaisesFromAnswer,
  soundLineRaisesKey,
} from '../film/cut-sound-line-raise';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

/** A level the heard check calls a sound (sound-line.ts soundLevelSays). */
const SOUNDS = { loudDb: -18, floorDb: -58 };
const reading = (lufs: number, truePeakDbtp: number, level = SOUNDS): SoundLineReading => ({
  loudness: { lufs, truePeakDbtp },
  level,
});

describe('a sound-only clip’s raise', () => {
  it('sits SOUND_LINE_UNDER_LU under the spoken reference', () => {
    assert.equal(SOUND_LINE_UNDER_LU, 1);
    assert.deepEqual(soundLineRaise(reading(-19, -12), -13.7), {
      raised: true,
      gainDb: 4.3,
      limitDbtp: null,
      capped: false,
      targetLufs: -14.7,
    });
  });

  it('adds the true-peak limiter only when the gain takes the peaks over its ceiling', () => {
    // −5.7 + 4.3 = −1.4 dBTP, over −1.5 (the first voice's sigh s202202).
    const raise = soundLineRaise(reading(-19, -5.7), -13.7);
    assert.equal(raise.raised && raise.limitDbtp, SOUND_LINE_PEAK_DBTP);
    assert.match(soundLineRaiseFilter(raise), /^volume=4\.30dB,aresample=192000,alimiter=limit=0\.8414:/);
    // −12 + 9 = −3 dBTP: under the ceiling, gain only.
    const quiet = soundLineRaise(reading(-24, -12), -14);
    assert.equal(quiet.raised && quiet.limitDbtp, null);
    assert.equal(soundLineRaiseFilter(quiet), 'volume=9.00dB,');
  });

  it('never lowers a clip at or over its target', () => {
    assert.deepEqual(soundLineRaise(reading(-14.7, -3), -13.7), { raised: false, held: 'at-target' });
    assert.deepEqual(soundLineRaise(reading(-9.8, -1), -13.7), { raised: false, held: 'at-target' });
    assert.equal(soundLineRaiseFilter(soundLineRaise(reading(-9.8, -1), -13.7)), '');
  });

  it(`raises at most ${SOUND_LINE_MAX_RAISE_DB} dB, and says it was capped`, () => {
    // The owner's cap (2026-12-13, "1b B").
    assert.equal(SOUND_LINE_MAX_RAISE_DB, 10);
    const raise = soundLineRaise(reading(-40, -30), -13);
    assert.equal(raise.raised && raise.gainDb, SOUND_LINE_MAX_RAISE_DB);
    assert.equal(raise.raised && raise.capped, true);
  });

  it('never raises a clip the level rules call too quiet or only room tone (read before any gain)', () => {
    // Quiet enough that a raise would be wanted: the level rules decide first.
    assert.deepEqual(soundLineRaise(reading(-45, -35, { loudDb: -52, floorDb: -70 }), -14), {
      raised: false,
      held: 'too-quiet',
    });
    assert.deepEqual(soundLineRaise(reading(-36, -30, { loudDb: -36, floorDb: -40 }), -14), {
      raised: false,
      held: 'room-tone',
    });
    assert.deepEqual(
      soundLineRaise({ loudness: { lufs: -20, truePeakDbtp: -9 }, level: null }, -14),
      { raised: false, held: 'unreadable' }
    );
    // Nothing over ebur128's gate (−70 LUFS): no loudness to raise from.
    assert.deepEqual(soundLineRaise(reading(-70, -50), -14), { raised: false, held: 'unreadable' });
  });
});

describe('a film’s raises', () => {
  const shots = [
    { kind: 'clip', spoken: 'I didn’t think you’d come.' },
    { kind: 'clip', spoken: 'Haaah...' },
    { kind: 'clip', spoken: 'You came anyway.' },
    { kind: 'clip', spoken: 'Mmm...' },
    { kind: 'clip', spoken: 'Mmm... — Yes, fine.' },
    { kind: 'still', spoken: 'Haaah...' },
    { kind: 'clip' },
  ];

  it('reads each shot’s part: a sound-only clip, a spoken one, a sound sharing its clip with a spoken line, or none', () => {
    assert.deepEqual(shots.map(soundLineRole), [
      'spoken',
      'sound',
      'spoken',
      'sound',
      'shared',
      null,
      null,
    ]);
  });

  it('takes the middle of the spoken clips as the reference, or −14 with none read', () => {
    assert.equal(spokenReferenceLufs([{ lufs: -13.7, truePeakDbtp: 0 }, null]), -13.7);
    assert.equal(
      spokenReferenceLufs([
        { lufs: -13.1, truePeakDbtp: 0 },
        { lufs: -14.1, truePeakDbtp: 0 },
        { lufs: -20, truePeakDbtp: 0 },
        { lufs: -13.7, truePeakDbtp: 0 },
      ]),
      -13.9
    );
    assert.equal(
      spokenReferenceLufs([null, { lufs: -70, truePeakDbtp: -60 }]),
      SOUND_LINE_SPOKEN_FALLBACK_LUFS
    );
  });

  it('raises only the sound-only clips, leaves spoken clips alone, and counts what it did', () => {
    const plan = planSoundLineRaises(shots, [
      reading(-13.2, 2.9),
      reading(-19, -5.7),
      reading(-14.2, -0.3),
      reading(-26, -20, { loudDb: -50, floorDb: -70 }),
      // The shared clip: read, but its sound couldn't be split.
      { ...reading(-16, -4), shared: null },
      null,
      null,
    ]);
    for (const i of [0, 2, 5, 6]) assert.equal(plan.raises[i], null, `shot ${i}`);
    // The shared clip couldn't be split: not raised, and said.
    assert.deepEqual(plan.raises[4], { raised: false, held: 'unsplit' });
    // Reference: the middle of −13.2, −14.2 and −16 → −14.2; target −15.2.
    assert.deepEqual(plan.raises[1], {
      raised: true,
      gainDb: 3.8,
      limitDbtp: null,
      capped: false,
      targetLufs: -15.2,
    });
    assert.deepEqual(plan.raises[3], { raised: false, held: 'too-quiet' });
    assert.equal(plan.counts.raised, 1);
    assert.equal(plan.counts.held['too-quiet'], 1);
    assert.equal(plan.counts.held.unsplit, 1);
    assert.equal(
      soundLineRaiseNote(plan.counts),
      'raised 1 sound-only line to sit just under the spoken lines (−14.2 LUFS); 2 not raised: 1 too quiet, 1 shares its clip with a spoken line and couldn’t be told apart from it'
    );
  });

  it('says the cap, the limiter and a missing reference', () => {
    const plan = planSoundLineRaises(
      [
        { kind: 'clip', spoken: 'Haaah...' },
        { kind: 'clip', spoken: 'Mmm...' },
      ],
      [reading(-40, -30), reading(-20, -4)]
    );
    assert.equal(
      soundLineRaiseNote(plan.counts),
      'raised 2 sound-only lines to sit just under the spoken lines (−14.0 LUFS, no spoken clip to read): 1 limited, 1 at the +10 dB cap'
    );
  });

  it('says nothing, and asks nothing of the server, for a film with no sound-only line', () => {
    const plan = planSoundLineRaises([{ kind: 'clip', spoken: 'Hello.' }], [reading(-14, -1)]);
    assert.equal(soundLineRaiseNote(plan.counts), null);
    assert.equal(soundLineRaisesKey([{ url: '/a.mp4', kind: 'clip', spoken: 'Hello.' }]), '');
    assert.notEqual(soundLineRaisesKey([{ url: '/a.mp4', kind: 'clip', spoken: 'Mmm...' }]), '');
  });

  it('reads the monitor’s shots and the server’s answer defensively', () => {
    assert.equal(soundLineLevelsShots('no'), null);
    assert.equal(soundLineLevelsShots([]), null);
    assert.deepEqual(
      soundLineLevelsShots([{ url: ' /a.mp4 ', kind: 'clip', spoken: 'Mmm...' }, 7]),
      [
        { url: '/a.mp4', kind: 'clip', spoken: 'Mmm...' },
        { url: '', kind: 'still' },
      ]
    );
    assert.equal(normalizeSoundLineRaise({ raised: true, gainDb: 99 }), null);
    assert.equal(normalizeSoundLineRaise({ raised: false, held: 'too-quiet' }), null);
    // Only a raise that says it is one: a held answer carrying a gain stays unraised.
    assert.equal(
      normalizeSoundLineRaise({ raised: false, held: 'too-quiet', gainDb: 3, limitDbtp: null }),
      null
    );
    assert.equal(normalizeSoundLineRaise({ raised: 'yes', gainDb: 3, limitDbtp: null }), null);
    assert.deepEqual(soundLineRaisesFromAnswer({ raises: 'x' }, 2), [null, null]);
    assert.equal(soundLineLinearGain(null), 1);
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

describe('a film’s clips read and raised with ffmpeg', { skip: !hasFfmpeg && 'no ffmpeg' }, () => {
  const root = mkdtempSync(path.join(tmpdir(), 'castcut-sound-line-raise-'));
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
  const hiss = (amp: number) => `${amp}*(random(0)-0.5)`;
  // A voice-like tone over a quiet room, from `from` to `to` seconds.
  const tone = (amp: number, from: number, to: number) =>
    `${amp}*sin(2*PI*220*t)*between(t,${from},${to})+${hiss(0.0005)}`;
  const files = {
    spokenA: make('spoken-a.wav', tone(0.32, 0.3, 3.7)),
    spokenB: make('spoken-b.wav', tone(0.28, 0.3, 3.7)),
    sound: make('sound.wav', tone(0.1, 1, 2.2)),
    silent: make('silent.wav', hiss(0.0004)),
    room: make('room.wav', hiss(0.08)),
  };
  const shots = [
    { kind: 'clip', spoken: 'I didn’t think you’d come.' },
    { kind: 'clip', spoken: 'Haaah...' },
    { kind: 'clip', spoken: 'You came anyway.' },
    { kind: 'clip', spoken: 'Mmm...' },
    { kind: 'clip', spoken: 'Ahh...' },
  ];
  const byIndex = [files.spokenA, files.sound, files.spokenB, files.silent, files.room];
  const lufsOf = (file: string, filter = 'anull') => {
    const run = spawnSync(
      'ffmpeg',
      ['-hide_banner', '-nostats', '-i', file, '-af', `${filter},ebur128`, '-f', 'null', '-'],
      { encoding: 'utf8' }
    );
    const summary = run.stderr.slice(run.stderr.lastIndexOf('Summary:'));
    return Number(summary.match(/I:\s*(-?[\d.]+)\s*LUFS/)?.[1]);
  };

  it('a clip that is refused (held for the adult check, gone) gets no raise and is left out of the reference', async () => {
    const { planFilmSoundLineRaises } = await import('./sound-line-raise-server');
    // The quieter spoken clip and a second sound are refused: as fetchedShotFiles throws for a
    // held clip (shot-fetch.ts), or a file that can't be had.
    const refusedAt = new Set([2, 3]);
    const plan = await planFilmSoundLineRaises({
      ffmpeg: 'ffmpeg',
      shots: [...shots.slice(0, 3), { kind: 'clip', spoken: 'Haaah...' }],
      fileOf: async index => {
        if (refusedAt.has(index)) throw new Error('This clip is held for the adult check.');
        return byIndex[index] ?? null;
      },
    });
    assert.deepEqual(plan.raises[3], { raised: false, held: 'unreadable' });
    assert.equal(plan.counts.held.unreadable, 1);
    // The reference is the one spoken clip that was read, not the refused one.
    assert.ok(Math.abs(plan.counts.referenceLufs - lufsOf(files.spokenA)) < 0.15);
    const raise = plan.raises[1];
    assert.ok(raise?.raised);
    assert.ok(Math.abs(raise.targetLufs - (lufsOf(files.spokenA) - SOUND_LINE_UNDER_LU)) < 0.15);
  });

  it('raises the sound to about its target under the spoken median, holds silence and room tone, leaves spoken clips alone, and the monitor plays the same gain', async () => {
    const { planFilmSoundLineRaises } = await import('./sound-line-raise-server');
    const plan = await planFilmSoundLineRaises({
      ffmpeg: 'ffmpeg',
      shots,
      fileOf: async index => byIndex[index] ?? null,
    });
    const reference = (lufsOf(files.spokenA) + lufsOf(files.spokenB)) / 2;
    const raise = plan.raises[1];
    assert.ok(raise?.raised, `the sound is raised (${JSON.stringify(raise)})`);
    assert.ok(Math.abs(raise.targetLufs - (reference - SOUND_LINE_UNDER_LU)) < 0.15);
    // Raised as the film build raises it (its own sound, the raise first): at its target.
    const raisedLufs = lufsOf(
      files.sound,
      `aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,${soundLineRaiseFilter(raise)}anull`
    );
    assert.ok(
      Math.abs(raisedLufs - raise.targetLufs) <= 0.5,
      `raised to ${raisedLufs} LUFS, target ${raise.targetLufs}`
    );
    assert.ok(raisedLufs < reference, 'still under the spoken lines');
    assert.deepEqual(plan.raises[3], { raised: false, held: 'too-quiet' });
    assert.deepEqual(plan.raises[4], { raised: false, held: 'room-tone' });
    assert.equal(plan.raises[0], null);
    assert.equal(plan.raises[2], null);

    // The film's graph: the raise on the sound-only clip's own sound, none on a spoken one, and
    // Even out the voices after it (on the mixed lines).
    const { buildFilterComplex } = await import('../video/server-encode');
    const graph = buildFilterComplex({
      shotCount: 3,
      kinds: ['clip', 'clip', 'clip'],
      holdSecs: [4, 4, 4],
      width: 1280,
      height: 720,
      crossfadeSec: 0,
      hasAudioBed: false,
      speech: [true, true, true],
      soundLineRaises: plan.raises.slice(0, 3),
      sound: { evenVoices: true },
    });
    const chainOf = (i: number) =>
      graph.filter.match(new RegExp(`\\[${i}:a\\][^;]*\\[s${i}\\]`))?.[0] ?? '';
    const gain = `volume=${raise.gainDb.toFixed(2)}dB,`;
    assert.ok(chainOf(1).includes(`asetpts=PTS-STARTPTS,${gain}`), chainOf(1));
    assert.doesNotMatch(chainOf(0), /dB,/);
    assert.doesNotMatch(chainOf(2), /dB,/);
    assert.ok(graph.filter.indexOf('acompressor') > graph.filter.indexOf(gain));

    // Page / server parity: the route answers with this plan as JSON; the monitor reads it and
    // plays the gain the film build's filter applies, with the same limiter.
    const answer = JSON.parse(JSON.stringify({ ok: true, raises: plan.raises })) as unknown;
    const monitor = soundLineRaisesFromAnswer(answer, shots.length).map(raise => cutShotRaise(raise));
    plan.raises.forEach((planned, i) => {
      const filmDb = Number(soundLineRaiseFilter(planned).match(/^volume=(-?[\d.]+)dB/)?.[1] ?? 0);
      assert.ok(Math.abs(monitor[i]!.linear - 10 ** (filmDb / 20)) < 1e-9, `shot ${i} gain`);
      assert.equal(monitor[i]!.limitDbtp, planned?.raised ? planned.limitDbtp : null);
    });
  });
});
