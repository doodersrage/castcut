import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { measureReviewedSet } from '../checks/reviewed-sets';
import {
  POSE_TRUST_NOTE,
  TEST_FILM_POSE_READ_WARN_MS,
  acceptedFolderName,
  checkTrustLines,
  compareTestFilm,
  isTestFilmRunFolder,
  slowPoseReadNotes,
  testFilmRunFolderName,
  parseEbur128,
  parseSignalStats,
  testFilmAnswers,
  testFilmReportHtml,
  type TestFilmMeasures,
} from './test-film-report';

function measures(over: Partial<TestFilmMeasures> = {}): TestFilmMeasures {
  return {
    version: 1,
    pass: 'signin-off',
    measuredAt: '2026-12-10T12:00:00Z',
    seed: 'release',
    film: { seconds: 31.2, lufs: -16.1, truePeak: -1.4 },
    shots: [
      {
        shotId: 'a~1',
        render: 'clip',
        still: 'stills/a~1.png',
        face: 0.62,
        outfit: { state: 'ok' },
        place: { state: 'ok' },
        room: { state: 'ok' },
        colour: { y: 110, u: 126, v: 131 },
        clipSeconds: 5.04,
      },
      {
        shotId: 'a~2',
        render: 'still',
        still: 'stills/a~2.png',
        outfit: { state: 'miss', said: 'a red coat' },
        place: { state: 'unchecked' },
        room: { state: 'unchecked' },
      },
    ],
    ...over,
  };
}

describe('compareTestFilm', () => {
  it('with no accepted run, every cell has nothing to compare, and it says so', () => {
    const report = compareTestFilm(measures(), null);
    assert.equal(report.looks, 0);
    assert.equal(report.acceptedAt, null);
    assert.match(report.notes[0]!, /No accepted run/);
    for (const row of report.shots)
      for (const cell of Object.values(row.cells)) assert.equal(cell.state, 'none');
    assert.equal(report.film.lufs.state, 'none');
    assert.equal(report.film.lufs.now, '-16.1');
  });

  it('the same run is the same everywhere it has values; missing values compare to nothing', () => {
    const report = compareTestFilm(measures(), measures());
    assert.equal(report.looks, 0);
    const [a, b] = report.shots;
    assert.equal(a!.cells.face.state, 'same');
    assert.equal(a!.cells.colour.state, 'same');
    assert.equal(a!.cells.clip.state, 'same');
    // A still with no face score and no clip: nothing to compare, never "same".
    assert.equal(b!.cells.face.state, 'none');
    assert.equal(b!.cells.clip.state, 'none');
    assert.equal(b!.cells.room.state, 'none');
    assert.equal(b!.cells.outfit.state, 'same');
    assert.equal(b!.acceptedStill, 'stills/a~2.png');
  });

  it('past a limit, or an answer that flipped, says look at this', () => {
    const now = measures();
    now.film = { seconds: 31.2, lufs: -14.5, truePeak: -1.2 };
    now.shots[0] = {
      ...now.shots[0]!,
      face: 0.55,
      colour: { y: 110, u: 126, v: 136 },
      clipSeconds: 5.1,
      room: { state: 'miss', said: 'a kitchen' },
    };
    now.shots[1] = { ...now.shots[1]!, outfit: { state: 'miss', said: 'other words' } };
    const report = compareTestFilm(now, measures());
    const [a, b] = report.shots;
    assert.equal(a!.cells.face.state, 'look');
    assert.equal(a!.cells.colour.state, 'look');
    assert.equal(a!.cells.room.state, 'look');
    assert.equal(a!.cells.clip.state, 'same', '0.06 s is inside the limit');
    assert.equal(b!.cells.outfit.state, 'same', 'a miss is a miss, whatever it saw');
    assert.equal(report.film.lufs.state, 'look');
    assert.equal(report.film.truePeak.state, 'same');
    assert.equal(report.looks, 4);
  });

  it('a value the accepted run had and this one lost is worth a look; one gained is not', () => {
    const lost = measures();
    lost.shots[0] = { ...lost.shots[0]!, face: undefined, room: { state: 'unchecked' } };
    lost.film = { ...lost.film, lufs: undefined };
    const report = compareTestFilm(lost, measures());
    assert.equal(report.shots[0]!.cells.face.state, 'look');
    assert.equal(report.shots[0]!.cells.room.state, 'look');
    assert.equal(report.film.lufs.state, 'look');
    // The other way: the accepted run had none, this one has one — nothing to compare.
    const gained = compareTestFilm(measures(), lost);
    assert.equal(gained.shots[0]!.cells.face.state, 'none');
    assert.equal(gained.film.lufs.state, 'none');
  });

  it('lists the measures it could not take, with the shot and for the film', () => {
    const now = measures();
    now.shots[1] = { ...now.shots[1]!, missing: ['colour: ffmpeg is not installed'] };
    now.film = { ...now.film, missing: ['loudness: no sound to measure'] };
    const report = compareTestFilm(now, null);
    assert.ok(report.notes.includes('2 measures could not be taken (listed with their shot or film).'));
    assert.deepEqual(report.shots[1]!.missing, ['colour: ffmpeg is not installed']);
    const html = testFilmReportHtml(report, '.');
    assert.match(html, /not measured: colour: ffmpeg is not installed/);
    assert.match(html, /The film: not measured: loudness: no sound to measure/);
  });

  it('a shot check the runner cut anyway past is a look and a note, even with no accepted run', () => {
    const now = measures();
    now.film = {
      ...now.film,
      cutPast: ['4B GARDEN PATH · Action — cuts to another shot at 3.0 s — re-roll or trim it'],
    };
    const report = compareTestFilm(now, null);
    assert.equal(report.looks, 1);
    assert.ok(
      report.notes.includes(
        'The runner pressed "Cut anyway" past a shot check: 4B GARDEN PATH · Action — cuts to another shot at 3.0 s — re-roll or trim it'
      )
    );
    assert.match(testFilmReportHtml(report, '.'), /<strong>1<\/strong> to look at/);
    // Old measures without the field still compare as before.
    assert.equal(compareTestFilm(measures(), null).looks, 0);
  });

  it('a pose read over 2 s is a look and a note, whatever the accepted run took (#121)', () => {
    assert.equal(TEST_FILM_POSE_READ_WARN_MS, 2000);
    const now = measures();
    now.shots[0]!.poseReadMs = 2450;
    now.shots[1]!.poseReadMs = 2000; // at the budget: fine
    const then = measures();
    then.shots[0]!.poseReadMs = 2600; // the accepted run was slow too: still a look
    const report = compareTestFilm(now, then);
    assert.equal(report.looks, 1);
    assert.ok(
      report.notes.includes(
        'a~1: the pose read took 2.5 s, over the 2.0 s per take budget (#121).'
      )
    );
    assert.equal(report.shots[0]!.poseReadMs, 2450);
    const html = testFilmReportHtml(report, '.');
    assert.match(html, /<small class="flag">pose read 2\.5 s<\/small>/);
    assert.match(html, /<small>pose read 2\.0 s<\/small>/);
    // Under the budget, or not measured: nothing to look at.
    assert.deepEqual(slowPoseReadNotes([{ shotId: 'x', poseReadMs: 900 }, { shotId: 'y' }]), []);
    assert.equal(compareTestFilm(measures(), null).looks, 0);
  });

  it('never compares the sign-in-on pass with the sign-in-off baseline', () => {
    const report = compareTestFilm(measures({ pass: 'signin-on' }), measures());
    assert.equal(report.acceptedAt, null);
    assert.match(report.notes[0]!, /not compared/);
    assert.equal(report.shots[0]!.cells.face.state, 'none');
  });

  it('notes a different seed, and shots that came or went', () => {
    const now = measures({ seed: null });
    now.shots = [now.shots[0]!, { ...now.shots[1]!, shotId: 'a~3' }];
    const report = compareTestFilm(now, measures());
    assert.deepEqual(report.notes, [
      'Seeds differ (accepted release, now unset): expect changes.',
      'a~3: not in the accepted run.',
      'a~2: in the accepted run, not in this one.',
    ]);
    assert.equal(report.shots[1]!.cells.outfit.state, 'none');
  });
});

describe('ffmpeg output', () => {
  it('reads signalstats (the last frame) and ebur128’s summary', () => {
    const stats = [
      '[Parsed_metadata_1 @ 0x1] lavfi.signalstats.YAVG=80',
      '[Parsed_metadata_1 @ 0x1] lavfi.signalstats.YAVG=81',
      '[Parsed_metadata_1 @ 0x1] lavfi.signalstats.UAVG=90',
      '[Parsed_metadata_1 @ 0x1] lavfi.signalstats.VAVG=240.5',
    ].join('\n');
    assert.deepEqual(parseSignalStats(stats), { y: 81, u: 90, v: 240.5 });
    assert.equal(parseSignalStats('no stats'), undefined);
    const ebur = [
      '[Parsed_ebur128_0 @ 0x1] t: 0.1 M: -120.7 S:-120.7 I: -70.0 LUFS',
      '[Parsed_ebur128_0 @ 0x1] Summary:',
      '',
      '  Integrated loudness:',
      '    I:         -21.8 LUFS',
      '    Threshold: -31.8 LUFS',
      '',
      '  True peak:',
      '    Peak:      -18.1 dBFS',
    ].join('\n');
    assert.deepEqual(parseEbur128(ebur), { lufs: -21.8, truePeak: -18.1 });
    assert.deepEqual(parseEbur128('Summary:\n    I:         -inf LUFS\n'), {});
    assert.deepEqual(parseEbur128('nothing'), {});
  });
});

describe('testFilmAnswers', () => {
  it('reads Auto-review: a miss, a pass, never checked', () => {
    assert.deepEqual(
      testFilmAnswers({ face: 0.7, outfitMiss: 'jeans', placeMiss: '', roomMiss: 'a kitchen' }),
      {
        face: 0.7,
        outfit: { state: 'miss', said: 'jeans' },
        place: { state: 'ok' },
        room: { state: 'miss', said: 'a kitchen' },
      }
    );
    assert.deepEqual(testFilmAnswers({ outfitChecked: true }), {
      outfit: { state: 'ok' },
      place: { state: 'unchecked' },
      room: { state: 'unchecked' },
    });
    assert.deepEqual(testFilmAnswers(undefined), {
      outfit: { state: 'unchecked' },
      place: { state: 'unchecked' },
      room: { state: 'unchecked' },
    });
  });

  it('an empty outfitMiss without outfitChecked is not a pass (an unchecked take reads the same)', () => {
    assert.deepEqual(testFilmAnswers({ outfitMiss: '' }).outfit, { state: 'unchecked' });
  });
});

describe('testFilmReportHtml', () => {
  it('shows each still beside the accepted one, the three states, and escapes what it shows', () => {
    const now = measures();
    now.shots[1] = { ...now.shots[1]!, outfit: { state: 'miss', said: '<b>coat</b>' } };
    const html = testFilmReportHtml(compareTestFilm(now, measures()), '../accepted-signin-off');
    assert.match(html, /<img src="stills\/a~1.png"/);
    assert.match(html, /<img src="..\/accepted-signin-off\/stills\/a~1.png"/);
    assert.match(html, /nothing to compare/);
    assert.match(html, /never blocks a release/);
    assert.ok(!html.includes('<b>coat</b>'));
    const kept = measures();
    kept.shots[0] = { ...kept.shots[0]!, flagged: 'not checked' };
    assert.match(
      testFilmReportHtml(compareTestFilm(kept, null), '.'),
      /kept by the runner, flagged: not checked/
    );
    assert.match(html, /&lt;b&gt;coat&lt;\/b&gt;/);
  });
});

describe('the run folders', () => {
  it('have their own prefix, and the accepted ones sit beside them', () => {
    const name = testFilmRunFolderName(new Date('2026-12-10T21:00:00Z'), 'signin-on');
    assert.equal(name, 'testfilm-2026-12-10-signin-on');
    assert.ok(isTestFilmRunFolder(name));
    assert.ok(isTestFilmRunFolder('testfilm-2026-12-10-signin-off-2'));
    assert.ok(!isTestFilmRunFolder('scene-real'));
    assert.ok(!isTestFilmRunFolder('testfilm-accepted-signin-on'));
    assert.ok(!isTestFilmRunFolder('testfilm-2026-12-10-signin-maybe'));
    assert.equal(acceptedFolderName('signin-off'), 'testfilm-accepted-signin-off');
  });
});

describe('how far to trust each check (App-wide 5, PR 4)', () => {
  const row = (rule: string, right: number, wrong: number) =>
    ({ rule, found: right + wrong, right, wrong, precision: null }) as never;
  const set = (name: string, rows: unknown[], extra: Record<string, unknown> = {}) =>
    ({
      name,
      measure: { rows, takes: 0, misses: [], rejected: 0, rejectedUnchecked: 0, rejectedNoFinding: 0 },
      ...extra,
    }) as never;

  it('says "not measured yet" with no reviewed set, and each set that decided any on its own', () => {
    const none = checkTrustLines([]);
    assert.deepEqual(
      none.map(entry => entry.line),
      ['not measured yet', 'not measured yet', 'not measured yet', 'not measured yet', 'not measured yet']
    );
    const lines = checkTrustLines(
      [set('a', [row('outfit-miss', 9, 4)]), set('b', [row('outfit-miss', 1, 1), row('face-miss', 0, 0)])],
      { pose: 'advice only' }
    );
    assert.equal(
      lines.find(entry => entry.check === 'outfit')?.line,
      '9 of 13 flags right on a (flags right only); 1 of 2 flags right on b (flags right only)'
    );
    assert.equal(lines.find(entry => entry.check === 'face')?.line, 'not measured yet');
    assert.equal(lines.find(entry => entry.check === 'pose')?.line, 'not measured yet — advice only');
  });

  it('a set that could not be read is said, never "not measured yet"', () => {
    const lines = checkTrustLines([], {}, ['pose']);
    for (const entry of lines) assert.equal(entry.line, 'could not read set pose');
  });

  it('on the pose set (every take judged): flags right, wrong takes caught, right takes flagged', () => {
    const DIR = join(import.meta.dirname, '..', '..', '..', 'docs', 'consistency');
    const read = <T,>(name: string): T => JSON.parse(readFileSync(join(DIR, name), 'utf8')) as T;
    const sets = [
      {
        name: 'pose',
        everyTakeJudged: true,
        measure: measureReviewedSet(read('pose-set.json'), read('pose-labels.json')),
      },
    ];
    const pose = checkTrustLines(sets, { pose: POSE_TRUST_NOTE }).find(entry => entry.check === 'pose');
    assert.match(
      pose?.line ?? '',
      /^4 of 17 flags right, 4 of 145 wrong takes caught, 13 of 836 right takes flagged, on pose — the pose skeleton check as of 2026-12-10 \(main 3f3e21b0\)/
    );
    assert.match(pose?.line ?? '', /17 of 61 flags right, 17 of 84 wrong stills caught, 44 of 293 right stills flagged/);
    const html = testFilmReportHtml(compareTestFilm(measures(), null), '.', [pose!]);
    assert.match(html, /How far to trust each check/);
  });
});
