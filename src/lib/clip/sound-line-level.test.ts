/**
 * A sound-only line heard by its level, then by Whisper (owner 2026-12-12, "B"). Levels are the
 * measured ones from 74 real clips (clip numbers, dBFS): a clip's second-loudest 50 ms window and
 * its floor (the 10th-percentile window), mono 16 kHz.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it, mock } from 'node:test';
import { animateKeptWithChecks, clipHearingVerdict, type AnimateKeptSteps } from '../day/animate-kept';
import {
  hearSoundLine,
  SOUND_LINE_MIN_DB,
  SOUND_LINE_OVER_FLOOR_DB,
  SOUND_LINE_ROOM_TONE_MAX_DB,
  soundLevel,
  soundLevelSays,
  type SoundLevel,
} from './sound-line';

// hear-server.ts and extend-server.ts are marked server-only, which throws outside a server bundle.
mock.module('server-only', { defaultExport: {}, namedExports: {} });

const at = (loudDb: number, floorDb: number): SoundLevel => ({ loudDb, floorDb });

// Sound confirmed by ear (13154: scene background; 13146: breath).
const CONFIRMED_SOUND: Record<string, SoundLevel> = {
  '13213': at(-27.9, -63.5),
  '13205': at(-28.7, -58.6),
  '14928': at(-29.6, -61.6),
  '12821': at(-30.7, -54.7),
  '13286': at(-32.3, -54.1),
  '14932': at(-32.9, -60.2),
  '13154': at(-34.1, -48.7),
  '13146': at(-34.2, -66.6),
};
const DIGITAL_SILENCE: Record<string, SoundLevel> = {
  '15122': at(-91.5, -96.1),
  '14855': at(-91.7, -98.4),
};
// Loud enough for the line, but only steady room tone: under 8 dB over their floor.
const ROOM_TONE: Record<string, SoundLevel> = {
  '13201': at(-37.9, -41.8),
  '13265': at(-38.1, -43.4),
  '13139': at(-38.5, -46.2),
  '14638': at(-39.5, -43.5),
};
// Loud and even (owner 2026-12-12, "A"): over −30 the floor guard doesn't apply.
const LOUD_EVEN: Record<string, SoundLevel> = {
  '07730': at(-10.6, -16.6),
};
// Under the line: room tone or quieter.
const UNDER_THE_LINE: Record<string, SoundLevel> = {
  '12888': at(-44.8, -47.6),
  '13149': at(-44.9, -78.7),
  '13161': at(-56.0, -61.1),
};

/** Mono 16 kHz samples whose 50 ms windows have these levels (a square wave each). */
function clipOf(windowsDb: number[], rate = 16000): Int16Array {
  const size = rate * 0.05;
  const samples = new Int16Array(windowsDb.length * size);
  windowsDb.forEach((db, w) => {
    const amp = Math.round(32768 * 10 ** (db / 20));
    for (let i = 0; i < size; i += 1) samples[w * size + i] = i % 2 ? amp : -amp;
  });
  return samples;
}

const never = async (): Promise<{ heard: string }> => {
  throw new Error('Whisper must not be asked');
};
const whisper = (heard: string) => async () => ({ heard });

describe('a sound-only line’s level (owner 2026-12-12)', () => {
  it('reads the second-loudest 50 ms window and the 10th-percentile floor', () => {
    // 103 windows (5.15 s): the room at −60, one click at −10, a breath at −34 for two windows.
    const windows = Array.from({ length: 103 }, () => -60);
    windows[10] = -10;
    windows[50] = -34;
    windows[51] = -34;
    const level = soundLevel(clipOf(windows), 16000)!;
    assert.ok(Math.abs(level.loudDb - -34) < 0.1, `loud ${level.loudDb}`);
    assert.ok(Math.abs(level.floorDb - -60) < 0.1, `floor ${level.floorDb}`);
    // One click alone is not 100 ms of sound.
    const click = Array.from({ length: 103 }, () => -60);
    click[10] = -10;
    assert.ok(Math.abs(soundLevel(clipOf(click), 16000)!.loudDb - -60) < 0.1);
    // Digital silence: the bottom of the scale, not a number Whisper's babble could beat.
    assert.equal(soundLevel(new Int16Array(16000), 16000)!.loudDb, -120);
  });

  it('can’t read under two windows: null, never a level', () => {
    assert.equal(soundLevel(new Int16Array(0), 16000), null);
    assert.equal(soundLevel(new Int16Array(1000), 16000), null);
  });

  it('the line: −40 dB, and 10 dB over the floor under −30 dB', () => {
    assert.equal(SOUND_LINE_MIN_DB, -40);
    assert.equal(SOUND_LINE_OVER_FLOOR_DB, 10);
    assert.equal(SOUND_LINE_ROOM_TONE_MAX_DB, -30);
  });

  it('a loud, even background (07730: music-like bed, −10.6, 6.0 dB over its floor) is sound', () => {
    assert.equal(soundLevelSays(LOUD_EVEN['07730']!), 'sound');
    // The guard still holds just under −30.
    assert.equal(soundLevelSays(at(-30.1, -36.1)), 'room-tone');
    assert.equal(soundLevelSays(at(-30, -36)), 'sound');
  });

  it('every clip confirmed by ear to have its sound has it', () => {
    for (const [clip, level] of Object.entries(CONFIRMED_SOUND)) {
      assert.equal(soundLevelSays(level), 'sound', clip);
    }
  });

  it('digital silence and clips under the line are too quiet', () => {
    for (const [clip, level] of Object.entries({ ...DIGITAL_SILENCE, ...UNDER_THE_LINE })) {
      assert.equal(soundLevelSays(level), 'too-quiet', clip);
    }
  });

  it('steady room tone, loud enough, is only room tone', () => {
    for (const [clip, level] of Object.entries(ROOM_TONE)) {
      assert.equal(soundLevelSays(level), 'room-tone', clip);
    }
  });
});

describe('a sound-only line heard: level, then Whisper (owner 2026-12-12)', () => {
  it('1. words or babble on a loud clip fail: loudness can’t tell babble from a sigh', async () => {
    for (const heard of ['Vosio-Listic. Hmm.', 'Thank you.', 'Okay.']) {
      const hearing = await hearSoundLine({
        line: '*sighs*',
        level: CONFIRMED_SOUND['13213']!,
        transcribe: whisper(heard),
      });
      assert.deepEqual(hearing, { heard, wrong: true, level: CONFIRMED_SOUND['13213'] }, heard);
    }
  });

  it('2. below the line: not said, Whisper not asked', async () => {
    for (const level of Object.values({ ...DIGITAL_SILENCE, ...UNDER_THE_LINE })) {
      assert.deepEqual(await hearSoundLine({ line: 'Haaah...', level, transcribe: never }), {
        notSaid: 'too-quiet',
        level,
      });
    }
  });

  it('3. only steady room tone (loud enough, under floor + 10): not said', async () => {
    for (const level of Object.values(ROOM_TONE)) {
      assert.deepEqual(await hearSoundLine({ line: '(sighs)', level, transcribe: never }), {
        notSaid: 'room-tone',
        level,
      });
    }
  });

  it('4. sound there and no words: pass, as does the line’s own sound', async () => {
    const level = CONFIRMED_SOUND['13146']!;
    for (const heard of ['', '[BLANK_AUDIO]', ' (silence) ', 'Haaa.']) {
      assert.deepEqual(
        await hearSoundLine({ line: '*sighs*', level, transcribe: whisper(heard) }),
        { heard, wrong: false, level },
        JSON.stringify(heard)
      );
    }
    // Another sound than the line's is still wrong, as #284 hears it.
    const laugh = await hearSoundLine({ line: 'Mmm...', level, transcribe: whisper('Haha!') });
    assert.equal('wrong' in laugh && laugh.wrong, true);
  });

  it('a loud, even background with no words: pass (the check can’t confirm the sound)', async () => {
    const level = LOUD_EVEN['07730']!;
    for (const heard of ['', '[BLANK_AUDIO]']) {
      assert.deepEqual(
        await hearSoundLine({ line: '*sighs*', level, transcribe: whisper(heard) }),
        { heard, wrong: false, level }
      );
    }
    // Words over it still fail.
    const words = await hearSoundLine({ line: '*sighs*', level, transcribe: whisper('Thank you.') });
    assert.equal('wrong' in words && words.wrong, true);
  });

  it('5. its sound unreadable: couldn’t be heard, never a pass, Whisper not asked', async () => {
    assert.deepEqual(await hearSoundLine({ line: '*sighs*', level: null, transcribe: never }), {
      unheard: 'its sound couldn’t be read',
    });
    assert.deepEqual(
      await hearSoundLine({
        line: '*sighs*',
        level: null,
        unreadable: 'ffmpeg isn’t available on this server',
        transcribe: never,
      }),
      { unheard: 'ffmpeg isn’t available on this server' }
    );
    // Loud enough, but Whisper couldn't run: unheard too.
    const level = CONFIRMED_SOUND['13205']!;
    assert.deepEqual(
      await hearSoundLine({
        line: '*sighs*',
        level,
        transcribe: async () => ({ unheard: 'Whisper gave nothing usable back' }),
      }),
      { unheard: 'Whisper gave nothing usable back', level }
    );
  });
});

describe('the single clip and the Make it 30 s part hear a sound line alike', () => {
  it('hearClip’s answer: not heard, not said, wrong, right — with the level, never stored', async () => {
    const { soundLineClipHearing } = await import('./hear-server');
    assert.deepEqual(soundLineClipHearing({ unheard: 'its sound couldn’t be read' }), {
      heard: false,
      wrong: false,
      why: 'its sound couldn’t be read',
    });
    assert.deepEqual(soundLineClipHearing({ notSaid: 'room-tone', level: ROOM_TONE['13201']! }), {
      heard: true,
      wrong: true,
      transcript: '',
      notSaid: 'only room tone',
      soundLevel: 'sound −37.9 dB, 3.9 dB over its floor',
    });
    // The Play page's clip check reads it as nothing said.
    const { clipSpeechMiss } = await import('./speech-check');
    assert.equal(
      clipSpeechMiss(
        soundLineClipHearing({ notSaid: 'too-quiet', level: DIGITAL_SILENCE['15122']! })
      ),
      'may not say its line'
    );
    assert.deepEqual(
      soundLineClipHearing({ heard: '', wrong: false, level: CONFIRMED_SOUND['13146']! }),
      { heard: true, wrong: false, transcript: '', soundLevel: 'sound −34.2 dB, 32.4 dB over its floor' }
    );
  });

  it('a part: its sound unreadable is unheard (never Whisper’s pass), quiet is wrong, sound with no words right', async () => {
    const { partHeardWrong } = await import('./extend-server');
    const part = (level: SoundLevel | null, heard: string | null, line = '*sighs*') =>
      partHeardWrong(
        'ffmpeg',
        'x',
        '/f.mp4',
        line,
        undefined,
        heard === null ? never : whisper(heard),
        async () => level
      );
    assert.deepEqual(await part(null, null), { wrong: false, unheard: 'its sound couldn’t be read' });
    assert.deepEqual(await part(DIGITAL_SILENCE['15122']!, null), { wrong: true });
    assert.deepEqual(await part(ROOM_TONE['13201']!, null), { wrong: true });
    assert.deepEqual(await part(CONFIRMED_SOUND['13146']!, ''), { wrong: false });
    assert.deepEqual(await part(CONFIRMED_SOUND['13213']!, 'Vosio-Listic. Hmm.'), { wrong: true });
    // A spoken line is heard by its words as before: no level read.
    assert.deepEqual(
      await partHeardWrong('ffmpeg', 'x', '/f.mp4', 'Hello there.', undefined, whisper('Hello there.'), async () => {
        throw new Error('no level for a spoken line');
      }),
      { wrong: false }
    );
  });

  it('the same verdict on both paths for every case', async () => {
    const { partHeardWrong } = await import('./extend-server');
    const { soundLineClipHearing } = await import('./hear-server');
    const cases: Array<[SoundLevel | null, string]> = [
      [null, ''],
      [DIGITAL_SILENCE['14855']!, ''],
      [ROOM_TONE['14638']!, ''],
      [CONFIRMED_SOUND['12821']!, ''],
      [CONFIRMED_SOUND['12821']!, 'Thank you for watching.'],
    ];
    for (const [level, heard] of cases) {
      const clip = clipHearingVerdict(
        soundLineClipHearing(
          await hearSoundLine({ line: 'Mmm...', level, transcribe: whisper(heard) })
        )
      );
      const part = await partHeardWrong('ffmpeg', 'x', '/f.mp4', 'Mmm...', undefined, whisper(heard), async () => level);
      assert.equal(Boolean(clip?.unheard), Boolean(part.unheard), JSON.stringify([level, heard]));
      assert.equal(clip?.wrong, part.wrong, JSON.stringify([level, heard]));
    }
  });
});

describe('a sound line that couldn’t be heard is listed to check, redone at most once', () => {
  it('kept, flagged "not heard — why", animated once (no redo for it), the level said', async () => {
    const calls: string[] = [];
    const logs: string[] = [];
    const steps: AnimateKeptSteps = {
      animateOnce: async () => {
        calls.push('animate');
        return true;
      },
      kept: () => ({ clipUrl: '/clip.mp4', clipPromptId: 'clip-1' }),
      hear: async () =>
        clipHearingVerdict({ heard: false, wrong: false, why: 'its sound couldn’t be read' }),
      drift: async () => ({ drifted: false, reasons: [] }),
      recordChecks: () => undefined,
      log: (event, detail) => void logs.push(`${event}: ${detail}`),
    };
    const out = await animateKeptWithChecks({ name: 'Porch', line: '*sighs*', steps });
    assert.ok(calls.length <= 2, 'redone at most once');
    assert.equal(calls.length, 1);
    assert.equal(out.event, 'flagged');
    assert.equal(out.flag, 'not heard — its sound couldn’t be read');
    assert.equal(logs.filter(entry => entry.startsWith('redo')).length, 0);
  });

  it('not said: the run log gives the measured level', async () => {
    const logs: string[] = [];
    const hearings = [
      clipHearingVerdict({
        heard: true,
        wrong: true,
        transcript: '',
        notSaid: 'too quiet',
        soundLevel: 'sound −91.5 dB, 4.6 dB over its floor',
      }),
      clipHearingVerdict({
        heard: true,
        wrong: false,
        transcript: '',
        soundLevel: 'sound −34.2 dB, 32.4 dB over its floor',
      }),
    ];
    const steps: AnimateKeptSteps = {
      animateOnce: async () => true,
      kept: () => ({ clipUrl: '/clip.mp4', clipPromptId: 'clip-1' }),
      hear: async () => hearings.shift() ?? null,
      drift: async () => ({ drifted: false, reasons: [] }),
      recordChecks: () => undefined,
      log: (event, detail) => void logs.push(`${event}: ${detail}`),
    };
    const out = await animateKeptWithChecks({ name: 'Porch', line: '*sighs*', steps });
    assert.deepEqual(logs, [
      'redo: Porch: its clip said “(nothing)” (too quiet: sound −91.5 dB, 4.6 dB over its floor) — animated again',
    ]);
    assert.deepEqual(out, {
      ok: true,
      event: 'animated',
      detail: 'Porch: animated (sound −34.2 dB, 32.4 dB over its floor)',
    });
  });
});

describe('a sound line still not said after its redos says why on its flag', () => {
  for (const [notSaid, level] of [
    ['too-quiet', DIGITAL_SILENCE['15122']!],
    ['room-tone', ROOM_TONE['13201']!],
  ] as const) {
    it(`${notSaid}: "not said — …", not "its clip says “”"`, async () => {
      const { soundLineClipHearing } = await import('./hear-server');
      const { soundNotSaidText } = await import('./sound-line');
      const calls: string[] = [];
      const steps: AnimateKeptSteps = {
        animateOnce: async () => {
          calls.push('animate');
          return true;
        },
        kept: () => ({ clipUrl: '/clip.mp4', clipPromptId: 'clip-1' }),
        hear: async () => clipHearingVerdict(soundLineClipHearing({ notSaid, level })),
        drift: async () => ({ drifted: false, reasons: [] }),
        recordChecks: () => undefined,
        log: () => undefined,
      };
      const out = await animateKeptWithChecks({ name: 'Porch', line: '*sighs*', steps });
      assert.equal(calls.length, 3, 'made again twice, as a wrong line');
      assert.equal(out.event, 'flagged');
      assert.equal(out.flag, `not said — ${soundNotSaidText(notSaid)}`);
      assert.match(out.detail, /doesn’t say its line \((too quiet|only room tone): sound −/);
    });
  }
});

let hasFfmpeg = true;
try {
  execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
} catch {
  hasFfmpeg = false;
}

describe('a real clip with no sound track', () => {
  it(
    'fileSoundLevel reads nothing, hearSoundLine says unheard, the run redoes it 0 times',
    { skip: !hasFfmpeg && 'no ffmpeg' },
    async () => {
      const { fileSoundLevel, soundLineClipHearing } = await import('./hear-server');
      const dir = mkdtempSync(path.join(tmpdir(), 'castcut-sound-line-'));
      try {
        const file = path.join(dir, 'no-sound.mp4');
        execFileSync(
          'ffmpeg',
          ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=16x16:d=0.5:r=8', '-an', '-pix_fmt', 'yuv420p', file],
          { stdio: 'ignore' }
        );
        const level = await fileSoundLevel('ffmpeg', file);
        assert.equal(level, null);
        const hearing = await hearSoundLine({ line: '*sighs*', level, transcribe: never });
        assert.deepEqual(hearing, { unheard: 'its sound couldn’t be read' });
        const calls: string[] = [];
        const logs: string[] = [];
        const steps: AnimateKeptSteps = {
          animateOnce: async () => {
            calls.push('animate');
            return true;
          },
          kept: () => ({ clipUrl: '/clip.mp4', clipPromptId: 'clip-1' }),
          hear: async () =>
            clipHearingVerdict(
              soundLineClipHearing(
                await hearSoundLine({
                  line: '*sighs*',
                  level: await fileSoundLevel('ffmpeg', file),
                  transcribe: never,
                })
              )
            ),
          drift: async () => ({ drifted: false, reasons: [] }),
          recordChecks: () => undefined,
          log: (event, detail) => void logs.push(`${event}: ${detail}`),
        };
        const out = await animateKeptWithChecks({ name: 'Porch', line: '*sighs*', steps });
        assert.equal(calls.length, 1, '0 redos');
        assert.equal(logs.filter(entry => entry.startsWith('redo')).length, 0);
        assert.equal(out.flag, 'not heard — its sound couldn’t be read');
        assert.equal(out.event, 'flagged');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  );
});
