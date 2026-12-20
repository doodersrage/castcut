/**
 * The test film's report (App-wide item 5, docs/releasing.md): one pass's measures beside the
 * accepted run's, a row per shot. It is a report for the owner to read, never a pass or a fail:
 * each cell says one of three things — the same as accepted (within its limit), look at this
 * (past its limit, or an answer that changed), or nothing to compare (no accepted run yet, or no
 * value on one side). Nothing here stops a release.
 */
import type { ContinuityRule } from '../checks/findings';
import type { ReviewedSetMeasure } from '../checks/reviewed-sets';
import type { TestFilmPass, TestFilmRender } from './test-film';
import { localDateStamp } from '../app/local-date';

/** A check's answer on a still: passed, missed (with what it saw), or never looked at. */
export type TestFilmAnswer =
  { state: 'ok' } | { state: 'miss'; said: string } | { state: 'unchecked' };

/** The mean colour of a picture, 8-bit Y′CbCr (ffmpeg signalstats YAVG / UAVG / VAVG). */
export type TestFilmColour = { y: number; u: number; v: number };

export type TestFilmShotMeasures = {
  shotId: string;
  render: TestFilmRender;
  /** The still, copied into the run folder (a path relative to it). */
  still?: string;
  /** Auto-review's face score against the plate (0–1). */
  face?: number;
  outfit: TestFilmAnswer;
  /** Auto-review's place check (placeMiss): where they are, against the planned place. */
  place: TestFilmAnswer;
  /** The same-room check (roomMiss): the room of the scene's reference, or not. */
  room: TestFilmAnswer;
  colour?: TestFilmColour;
  /** The clip's length (seconds), when the shot has one. */
  clipSeconds?: number;
  /**
   * How long the app took to read the body pose on the still (POST /api/pose-detect, DWPose on
   * the CPU in the Castcut node pack), in milliseconds. Over TEST_FILM_POSE_READ_WARN_MS is a look.
   */
  poseReadMs?: number;
  /**
   * The stills' run flagged its take (why); the test film kept it anyway so the shot has a clip.
   * Shown as "kept by the runner, flagged", never as a pass.
   */
  flagged?: string;
  /** Measures that could not be taken, and why (no Gallery entry, a download, ffmpeg…). */
  missing?: string[];
};

export type TestFilmFilmMeasures = {
  seconds?: number;
  /** Integrated loudness (LUFS) and true peak (dBTP), ffmpeg ebur128. */
  lufs?: number;
  truePeak?: number;
  /** Measures that could not be taken, and why. */
  missing?: string[];
  /**
   * Shot checks Cut listed that the runner pressed "Cut anyway" past (one line each): the film
   * was cut so it could be measured, and each one is a look in the report, never a silent pass.
   */
  cutPast?: string[];
};

export type TestFilmMeasures = {
  version: 1;
  pass: TestFilmPass;
  measuredAt: string;
  seed: string | null;
  film: TestFilmFilmMeasures;
  shots: TestFilmShotMeasures[];
};

/**
 * How far a number may move before the report says "look at this". A first guess: the report
 * (report-app-5) says the first two real runs set them, from their run-to-run noise.
 */
export const TEST_FILM_LIMITS = {
  face: 0.05,
  /** Each of Y, U and V, out of 255. */
  colour: 4,
  clipSeconds: 0.25,
  filmSeconds: 0.5,
  lufs: 1,
  truePeak: 1,
} as const;

export type TestFilmLimits = { [K in keyof typeof TEST_FILM_LIMITS]: number };

/**
 * The pose read's budget per take (#121, pose plan phase 6: DWPose on the CPU, under 2 s a take).
 * Not against the accepted run: any read over it is a look, whatever the accepted run took.
 */
export const TEST_FILM_POSE_READ_WARN_MS = 2000;

/** A line for each shot whose pose read took longer than the budget. */
export function slowPoseReadNotes(
  shots: ReadonlyArray<Pick<TestFilmShotMeasures, 'shotId' | 'poseReadMs'>>,
  warnMs: number = TEST_FILM_POSE_READ_WARN_MS
): string[] {
  return shots
    .filter(shot => typeof shot.poseReadMs === 'number' && shot.poseReadMs > warnMs)
    .map(
      shot =>
        `${shot.shotId}: the pose read took ${(shot.poseReadMs! / 1000).toFixed(1)} s, over the ${(warnMs / 1000).toFixed(1)} s per take budget (#121).`
    );
}

export type TestFilmCellState = 'same' | 'look' | 'none';

export type TestFilmCell = { state: TestFilmCellState; now: string; accepted: string };

export const TEST_FILM_SHOT_COLUMNS = [
  'face',
  'outfit',
  'place',
  'room',
  'colour',
  'clip',
] as const;
export type TestFilmShotColumn = (typeof TEST_FILM_SHOT_COLUMNS)[number];

export type TestFilmShotRow = {
  shotId: string;
  render: TestFilmRender;
  still?: string;
  acceptedStill?: string;
  /** Its take was flagged by the run and kept by the runner (why). */
  flagged?: string;
  missing?: string[];
  /** This run's pose read on the still (ms); not compared with the accepted run. */
  poseReadMs?: number;
  cells: Record<TestFilmShotColumn, TestFilmCell>;
};

export type TestFilmComparison = {
  pass: TestFilmPass;
  measuredAt: string;
  acceptedAt: string | null;
  /** Lines worth saying above the table: a different pass, a different seed, a shot gone. */
  notes: string[];
  film: Record<'seconds' | 'lufs' | 'truePeak', TestFilmCell>;
  filmMissing?: string[];
  shots: TestFilmShotRow[];
  /** How many cells say "look at this". */
  looks: number;
};

const NONE = '—';

function numberCell(
  now: number | undefined,
  accepted: number | undefined,
  limit: number,
  digits: number,
  hasBaseline: boolean
): TestFilmCell {
  const show = (value: number | undefined) =>
    typeof value === 'number' && Number.isFinite(value) ? value.toFixed(digits) : NONE;
  const cell = { now: show(now), accepted: show(accepted) };
  return { state: compared(hasBaseline, cell, () => Math.abs(now! - accepted!) > limit), ...cell };
}

/**
 * The state of a cell: nothing to compare with no accepted run, or no value on either side; a
 * value the accepted run had and this one lost is worth a look; else past the limit or not.
 */
function compared(
  hasBaseline: boolean,
  cell: { now: string; accepted: string },
  differs: () => boolean
): TestFilmCellState {
  if (!hasBaseline || cell.accepted === NONE) return 'none';
  if (cell.now === NONE) return 'look';
  return differs() ? 'look' : 'same';
}

function answerText(answer: TestFilmAnswer | undefined): string {
  if (!answer || answer.state === 'unchecked') return NONE;
  return answer.state === 'ok' ? 'ok' : `miss: ${answer.said}`;
}

/** An answer: the same state is the same (a miss saying other words is still a miss). */
function answerCell(
  now: TestFilmAnswer | undefined,
  accepted: TestFilmAnswer | undefined,
  hasBaseline: boolean
): TestFilmCell {
  const cell = { now: answerText(now), accepted: answerText(accepted) };
  return { state: compared(hasBaseline, cell, () => now!.state !== accepted!.state), ...cell };
}

function colourText(colour: TestFilmColour | undefined): string {
  return colour ? `${colour.y.toFixed(0)}/${colour.u.toFixed(0)}/${colour.v.toFixed(0)}` : NONE;
}

function colourCell(
  now: TestFilmColour | undefined,
  accepted: TestFilmColour | undefined,
  limit: number,
  hasBaseline: boolean
): TestFilmCell {
  const cell = { now: colourText(now), accepted: colourText(accepted) };
  const moved = () =>
    (['y', 'u', 'v'] as const).some(key => Math.abs(now![key] - accepted![key]) > limit);
  return { state: compared(hasBaseline, cell, moved), ...cell };
}

/** This pass against the accepted run of the same pass (null: none accepted yet). */
export function compareTestFilm(
  now: TestFilmMeasures,
  accepted: TestFilmMeasures | null,
  limits: TestFilmLimits = TEST_FILM_LIMITS
): TestFilmComparison {
  const notes: string[] = [];
  let base = accepted;
  if (!base) notes.push('No accepted run for this pass yet: nothing to compare against.');
  else if (base.pass !== now.pass) {
    notes.push(`The accepted run is the ${base.pass} pass, this is ${now.pass}: not compared.`);
    base = null;
  } else if (base.seed !== now.seed) {
    notes.push(
      `Seeds differ (accepted ${base.seed ?? 'unset'}, now ${now.seed ?? 'unset'}): expect changes.`
    );
  }
  const has = Boolean(base);
  const acceptedShots = new Map((base?.shots ?? []).map(shot => [shot.shotId, shot]));
  const shots: TestFilmShotRow[] = now.shots.map(shot => {
    const then = acceptedShots.get(shot.shotId);
    const hasShot = has && Boolean(then);
    if (has && !then) notes.push(`${shot.shotId}: not in the accepted run.`);
    return {
      shotId: shot.shotId,
      render: shot.render,
      ...(shot.still ? { still: shot.still } : {}),
      ...(then?.still ? { acceptedStill: then.still } : {}),
      ...(shot.flagged ? { flagged: shot.flagged } : {}),
      ...(shot.missing?.length ? { missing: shot.missing } : {}),
      ...(typeof shot.poseReadMs === 'number' ? { poseReadMs: shot.poseReadMs } : {}),
      cells: {
        face: numberCell(shot.face, then?.face, limits.face, 3, hasShot),
        outfit: answerCell(shot.outfit, then?.outfit, hasShot),
        place: answerCell(shot.place, then?.place, hasShot),
        room: answerCell(shot.room, then?.room, hasShot),
        colour: colourCell(shot.colour, then?.colour, limits.colour, hasShot),
        clip: numberCell(shot.clipSeconds, then?.clipSeconds, limits.clipSeconds, 2, hasShot),
      },
    };
  });
  for (const shot of base?.shots ?? []) {
    if (!now.shots.some(entry => entry.shotId === shot.shotId)) {
      notes.push(`${shot.shotId}: in the accepted run, not in this one.`);
    }
  }
  const gaps =
    now.shots.reduce((sum, shot) => sum + (shot.missing?.length ?? 0), 0) +
    (now.film.missing?.length ?? 0);
  if (gaps) notes.push(`${gaps} measures could not be taken (listed with their shot or film).`);
  const cutPast = now.film.cutPast ?? [];
  for (const line of cutPast)
    notes.push(`The runner pressed "Cut anyway" past a shot check: ${line}`);
  const slowPoseReads = slowPoseReadNotes(now.shots);
  notes.push(...slowPoseReads);
  const film = {
    seconds: numberCell(now.film.seconds, base?.film.seconds, limits.filmSeconds, 2, has),
    lufs: numberCell(now.film.lufs, base?.film.lufs, limits.lufs, 1, has),
    truePeak: numberCell(now.film.truePeak, base?.film.truePeak, limits.truePeak, 1, has),
  };
  const looks =
    cutPast.length +
    slowPoseReads.length +
    Object.values(film).filter(cell => cell.state === 'look').length +
    shots.reduce(
      (sum, row) => sum + Object.values(row.cells).filter(cell => cell.state === 'look').length,
      0
    );
  return {
    pass: now.pass,
    measuredAt: now.measuredAt,
    acceptedAt: base?.measuredAt ?? null,
    notes,
    film,
    ...(now.film.missing?.length ? { filmMissing: now.film.missing } : {}),
    shots,
    looks,
  };
}

/** ffmpeg signalstats' YAVG / UAVG / VAVG (the last frame's: a still has one). */
export function parseSignalStats(output: string): TestFilmColour | undefined {
  const pick = (key: string) => {
    const all = [...output.matchAll(new RegExp(`lavfi\\.signalstats\\.${key}=([0-9.]+)`, 'g'))];
    const last = all.at(-1)?.[1];
    return last === undefined ? undefined : Number(last);
  };
  const y = pick('YAVG');
  const u = pick('UAVG');
  const v = pick('VAVG');
  return y === undefined || u === undefined || v === undefined ? undefined : { y, u, v };
}

/** ffmpeg ebur128's summary: integrated loudness and true peak (absent: no sound to measure). */
export function parseEbur128(output: string): { lufs?: number; truePeak?: number } {
  const summary = output.slice(output.lastIndexOf('Summary:'));
  if (!summary.startsWith('Summary:')) return {};
  const lufs = summary.match(/I:\s+(-?[0-9.]+|-inf)\s+LUFS/)?.[1];
  const peak = summary.match(/True peak:\s+Peak:\s+(-?[0-9.]+|-inf)\s+dBFS/)?.[1];
  const num = (value: string | undefined) =>
    value === undefined || value === '-inf' ? undefined : Number(value);
  return {
    ...(num(lufs) !== undefined ? { lufs: num(lufs) } : {}),
    ...(num(peak) !== undefined ? { truePeak: num(peak) } : {}),
  };
}

/** A Gallery entry's Auto-review answers, as the report shows them. */
export function testFilmAnswers(checks: Record<string, unknown> | undefined): {
  face?: number;
  outfit: TestFilmAnswer;
  place: TestFilmAnswer;
  room: TestFilmAnswer;
} {
  const said = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
  const outfitMiss = said(checks?.outfitMiss);
  // A place or room check that passed is stored as an empty verdict (the key, no words).
  const verdict = (key: 'placeMiss' | 'roomMiss'): TestFilmAnswer => {
    const miss = said(checks?.[key]);
    if (miss) return { state: 'miss', said: miss };
    return checks && key in checks ? { state: 'ok' } : { state: 'unchecked' };
  };
  return {
    ...(typeof checks?.face === 'number' ? { face: checks.face } : {}),
    // The outfit passed only when it was looked at: an absent or empty outfitMiss is also what a
    // take never checked has (2026-11-11: an unchecked take was kept over its checked twin).
    outfit: outfitMiss
      ? { state: 'miss', said: outfitMiss }
      : checks?.outfitChecked === true
        ? { state: 'ok' }
        : { state: 'unchecked' },
    place: verdict('placeMiss'),
    room: verdict('roomMiss'),
  };
}

function escape(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

const STATE_LABEL: Record<TestFilmCellState, string> = {
  same: 'same',
  look: 'look at this',
  none: 'nothing to compare',
};

function cellHtml(cell: TestFilmCell): string {
  return `<td class="${cell.state}" title="${STATE_LABEL[cell.state]}">${escape(cell.now)}<br><small>was ${escape(cell.accepted)}</small><br><em>${STATE_LABEL[cell.state]}</em></td>`;
}

/**
 * The report as a page: the film's numbers, then a row per shot with this run's still beside the
 * accepted one's. `acceptedPrefix`: the accepted run folder, relative to this report's folder.
 */
/**
 * A reviewed set as the report reads it (docs/consistency, measured by measureReviewedSet).
 * `everyTakeJudged`: its labels judge every take right or wrong (the pose set), so its misses
 * caught and right takes flagged can be said too; otherwise only its flags right.
 */
export type TrustSet = { name: string; measure: ReviewedSetMeasure; everyTakeJudged?: boolean };

/** The checks the report shows, and the rule each one's flags are measured as. */
export const TRUST_CHECKS: ReadonlyArray<{ check: string; rule: ContinuityRule }> = [
  { check: 'face', rule: 'face-miss' },
  { check: 'outfit', rule: 'outfit-miss' },
  { check: 'place', rule: 'place-miss' },
  { check: 'room', rule: 'room-miss' },
  // Not a column: the pose check runs on every take, and is advice only.
  { check: 'pose', rule: 'pose-miss' },
];

/**
 * How far to trust each check (App-wide item 5, PR 4), set by set (the sets measured the check at
 * different times, so they aren't summed): its flags right of those decided; on a set that judges
 * every take, also the wrong takes it caught and the right takes it flagged. "not measured yet"
 * when no set decided any; a set that couldn't be read is said, never read as "not measured".
 * From measureReviewedSet, as the reviewed-sets test reads them; `notes` adds a check's caveat.
 */
export function checkTrustLines(
  sets: readonly TrustSet[],
  notes: Partial<Record<string, string>> = {},
  unreadable: readonly string[] = []
): Array<{ check: string; line: string }> {
  return TRUST_CHECKS.map(({ check, rule }) => {
    const parts: string[] = [];
    for (const set of sets) {
      const row = set.measure.rows.find(entry => entry.rule === rule);
      if (!row || row.right + row.wrong === 0) continue;
      const flags = `${row.right} of ${row.right + row.wrong} flags right`;
      const { takes, rejected } = set.measure;
      parts.push(
        set.everyTakeJudged
          ? `${flags}, ${row.right} of ${rejected} wrong takes caught, ${row.wrong} of ${takes - rejected} right takes flagged, on ${set.name}`
          : `${flags} on ${set.name} (flags right only)`
      );
    }
    for (const name of unreadable) parts.push(`could not read set ${name}`);
    const note = notes[check] ? ` — ${notes[check]}` : '';
    return { check, line: `${parts.length ? parts.join('; ') : 'not measured yet'}${note}` };
  });
}

/**
 * The pose set's caveat, said with its numbers: a dated record of the skeleton check, and the
 * whole check's held-out result (2026-11-30, castcut-pose-gold2/final-report.txt) that made the
 * pose check advice only.
 */
export const POSE_TRUST_NOTE =
  'the pose skeleton check as of 2026-12-10 (main 3f3e21b0), without its vision questions, on the pose gold set (measure only). The whole check with its questions, on 377 held-out stills on 2026-11-30: 17 of 61 flags right, 17 of 84 wrong stills caught, 44 of 293 right stills flagged. Advice only.';

export function testFilmReportHtml(
  comparison: TestFilmComparison,
  acceptedPrefix: string,
  trust: ReadonlyArray<{ check: string; line: string }> = []
): string {
  const head = TEST_FILM_SHOT_COLUMNS.map(column => `<th>${column}</th>`).join('');
  const rows = comparison.shots
    .map(row => {
      const img = (src: string | undefined) =>
        src ? `<img src="${escape(src)}" alt="" loading="lazy">` : '<span>—</span>';
      const accepted = row.acceptedStill ? `${acceptedPrefix}/${row.acceptedStill}` : undefined;
      const flagged = row.flagged
        ? `<br><small class="flag">kept by the runner, flagged: ${escape(row.flagged)}</small>`
        : '';
      const missing = (row.missing ?? [])
        .map(line => `<br><small class="flag">not measured: ${escape(line)}</small>`)
        .join('');
      const poseRead =
        typeof row.poseReadMs === 'number'
          ? `<br><small${row.poseReadMs > TEST_FILM_POSE_READ_WARN_MS ? ' class="flag"' : ''}>pose read ${(row.poseReadMs / 1000).toFixed(1)} s</small>`
          : '';
      return `<tr><th>${escape(row.shotId)}<br><small>${row.render}</small>${poseRead}${flagged}${missing}</th><td class="pics">${img(row.still)}${img(accepted)}</td>${TEST_FILM_SHOT_COLUMNS.map(column => cellHtml(row.cells[column])).join('')}</tr>`;
    })
    .join('\n');
  const film = (['seconds', 'lufs', 'truePeak'] as const)
    .map(key => `<tr><th>${key}</th>${cellHtml(comparison.film[key])}</tr>`)
    .join('');
  const notes = [
    ...comparison.notes,
    ...(comparison.filmMissing ?? []).map(line => `The film: not measured: ${line}`),
  ]
    .map(note => `<li>${escape(note)}</li>`)
    .join('');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Test film · ${comparison.pass}</title>
<style>
body{font:14px system-ui,sans-serif;margin:16px;background:#fff;color:#111}
table{border-collapse:collapse;margin:12px 0}th,td{border:1px solid #ccc;padding:4px 6px;vertical-align:top;text-align:left}
td.same{background:#eef7ee}td.look{background:#fde8c8}td.none{background:#f2f2f2;color:#555}
td.pics img{width:160px;margin-right:4px}small.flag{color:#a14b00}small{color:#555}em{font-size:12px}
@media (prefers-color-scheme:dark){body{background:#111;color:#eee}td.same{background:#1d331d}td.look{background:#4a3410}td.none{background:#222;color:#aaa}small{color:#aaa}th,td{border-color:#444}}
</style></head><body>
<h1>Test film · ${comparison.pass}</h1>
<p>Measured ${escape(comparison.measuredAt)} · accepted run ${escape(comparison.acceptedAt ?? 'none yet')} · <strong>${comparison.looks}</strong> to look at. A report, not a pass or fail: it never blocks a release.</p>
${notes ? `<ul>${notes}</ul>` : ''}
${
  trust.length
    ? `<h2>How far to trust each check</h2><p>From the reviewed sets in docs/consistency, labelled by eye.</p><ul>${trust
        .map(entry => `<li><strong>${escape(entry.check)}</strong>: ${escape(entry.line)}</li>`)
        .join('')}</ul>`
    : ''
}
<h2>The film</h2><table>${film}</table>
<h2>Shots</h2><p>Each still: this run, then the accepted run.</p>
<table><tr><th>shot</th><th>stills</th>${head}</tr>
${rows}
</table></body></html>
`;
}

/**
 * The test film's own output prefix: every pass writes to a folder named
 * testfilm-<YYYY-MM-DD>-<pass> (its SCENE_OUT), and the accepted runs sit beside them as
 * testfilm-accepted-<pass>, so test film output never mixes with other real-render runs.
 */
export function testFilmRunFolderName(date: Date, pass: TestFilmPass): string {
  return `testfilm-${localDateStamp(date)}-${pass}`;
}

/** A pass's run folder name (a suffix after the pass is allowed: a second run that day). */
export function isTestFilmRunFolder(name: string): boolean {
  return /^testfilm-\d{4}-\d{2}-\d{2}-signin-(?:on|off)(?:-[a-z0-9-]+)?$/.test(name);
}

export function acceptedFolderName(pass: TestFilmPass): string {
  return `testfilm-accepted-${pass}`;
}
