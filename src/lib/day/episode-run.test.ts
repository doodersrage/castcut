import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  bestSceneTake,
  checksOffLine,
  countKeptTake,
  countKeptTakeChecks,
  keptTakeToCheck,
  takeUnchecked,
  episodeAnimates,
  episodeRedosFor,
  takeIsBare,
  normalizeEpisodeRunAuto,
  takeCheckAdvisories,
  takeCheckMisses,
  takeChecksSkipped,
} from './episode-run';
import { POSE_MISS_MAY_ACT } from '../pose/score';

/** The adult check's list holds none of these takes. */
const CLEAR = () => 'clear' as const;

const take = (id: string, at: number, extra = {}) => ({ id, promptId: id, imageUrl: `/${id}.png`, at, ...extra });

describe('episode run: which take to keep', () => {
  it('says what a take missed', () => {
    assert.deepEqual(takeCheckMisses({ poseMiss: true, outfitMiss: 'a red dress', at: 1 }), [
      'the outfit (a red dress)',
    ]);
    assert.deepEqual(takeCheckMisses({ face: 0.8, at: 1 }), []);
    assert.deepEqual(takeCheckMisses(undefined), []);
  });

  it('keeps a passing take over a newer failing one, the better scores, never a rejected one', () => {
    const checks: Record<string, object> = {
      a: { face: 0.7, pose: 0.6, at: 1 },
      b: { face: 0.9, pose: 0.9, poseMiss: true, at: 1 },
      c: { face: 0.8, pose: 0.7, at: 1 },
      d: { face: 1, pose: 1, at: 1 },
    };
    const scene = { takes: [take('a', 1), take('b', 2), take('c', 3), take('d', 4, { review: 'rejected' as const })] };
    const pick = bestSceneTake(scene, id => checks[id] as never, CLEAR, true);
    assert.equal(pick?.take.id, 'c');
    assert.deepEqual(pick?.misses, []);
    // Pose misses only advise: the better face is kept, and its pose miss still said.
    const advised = bestSceneTake(scene, id => checks[id] as never, CLEAR);
    assert.equal(advised?.take.id, 'b');
    assert.deepEqual(advised?.misses, []);
    assert.deepEqual(advised?.advisories, ['the pose may have missed']);
  });

  it('a pose or action miss, or a closer pose, never chooses the take', () => {
    assert.equal(POSE_MISS_MAY_ACT, false, 'the app runs this way');
    const keep = (a: object, b: object) =>
      bestSceneTake({ takes: [take('a', 1), take('b', 2)] }, id => (id === 'a' ? a : b) as never, CLEAR);
    const clean = { face: 0.6, pose: 0.95, at: 1 };
    const missed = { face: 0.6, pose: 0.2, poseMiss: true, gestureMiss: 'holding the cup', at: 1 };
    const pick = keep(clean, missed);
    assert.equal(pick?.take.id, 'b', 'alike but for the pose and the action: the newest');
    assert.deepEqual(pick?.advisories, [
      'the pose may have missed',
      'the action may be off (holding the cup)',
    ]);
    assert.equal(keep({ ...missed, face: 0.8 }, clean)?.take.id, 'a', 'the better face');
    assert.equal(keep(missed, { ...clean, faceMiss: true })?.take.id, 'a', 'a face miss counts');
    // The room and the anatomy still choose, before the face score.
    assert.equal(keep(missed, { ...clean, face: 0.9, roomMiss: 'a bar' })?.take.id, 'a');
    assert.equal(keep(missed, { ...clean, face: 0.9, anatomyMiss: true })?.take.id, 'a');
  });

  it('a pose or gesture miss is advisory: said, never a miss to try again for (Phase 4)', () => {
    // T5: 18 of 40 pose findings right (44%), under the 70% bar for a check that rerolls.
    const checks = { poseMiss: true, gestureMiss: 'holding the cup', face: 0.6, at: 1 };
    assert.deepEqual(takeCheckMisses(checks), []);
    assert.deepEqual(takeCheckAdvisories(checks), [
      'the pose may have missed',
      'the action may be off (holding the cup)',
    ]);
    // When misses may act: of two takes otherwise alike, the one without the advisory is kept.
    const pick = bestSceneTake(
      { takes: [take('a', 1), take('b', 2)] },
      id => (id === 'b' ? checks : { face: 0.6, at: 1 }) as never, CLEAR,
      true
    );
    assert.deepEqual([pick?.take.id, pick?.misses, pick?.advisories], ['a', [], []]);
  });

  it('falls back to the least-bad take, and to the newest when nothing was checked', () => {
    const failing = bestSceneTake({ takes: [take('a', 1), take('b', 2)] }, id =>
      (id === 'a' ? { poseMiss: true, faceMiss: true, at: 1 } : { poseMiss: true, at: 1 }) as never
    , CLEAR);
    assert.deepEqual([failing?.take.id, failing?.misses], ['b', []]);
    assert.deepEqual(failing?.advisories, ['the pose may have missed']);
    const unchecked = bestSceneTake({ takes: [take('a', 1), take('b', 2)] }, () => undefined, CLEAR);
    assert.deepEqual([unchecked?.take.id, unchecked?.checked], ['b', false]);
    assert.equal(bestSceneTake({ takes: [] }, () => undefined, CLEAR), null);
  });

  it('never keeps a take whose outfit or face went unchecked as passing (2026-11-11, shot 2F)', () => {
    // Take 1 was redone at once for looking computer-made, so only its pose was read; take 2's
    // after-checks found her naked. Take 1 was topless too, and the run kept it as "passed".
    const checks: Record<string, object> = {
      first: { pose: 0.5, poseMiss: false, realismMiss: 'looked computer-made (3/10)', at: 1 },
      second: { pose: 0.5, poseMiss: false, outfitMiss: 'naked', outfitChecked: true, face: 0.7, faceMiss: false, at: 2 },
    };
    // Neither passes: the one never looked at is kept before the one found naked, and says so.
    const pick = bestSceneTake({ takes: [take('first', 1), take('second', 2)] }, id => checks[id] as never, CLEAR);
    assert.equal(pick?.take.id, 'first');
    assert.deepEqual(pick?.misses, [
      'it looked computer-made (3/10)',
      'the outfit not checked',
      'the face not checked',
    ]);
    // Older saves have no realismMiss: the missing outfit and face checks still count.
    const old: Record<string, object> = { first: { pose: 0.5, at: 1 }, second: checks.second! };
    const oldPick = bestSceneTake({ takes: [take('first', 1), take('second', 2)] }, id => old[id] as never, CLEAR);
    assert.deepEqual(oldPick?.misses, ['the outfit not checked', 'the face not checked']);
    assert.deepEqual(
      takeChecksSkipped(old.first as never, [old.first as never, old.second as never]),
      ['the outfit not checked', 'the face not checked']
    );
    // A passing outfit check leaves no outfitMiss — outfitChecked says it ran.
    assert.deepEqual(
      takeChecksSkipped({ outfitChecked: true, face: 0.8, at: 1 }, [checks.second as never]),
      []
    );
  });

  it('keeps her dressed over undressed, whatever else missed (live 2026-11-11, shots 1A and 2C)', () => {
    // 1A: take 1 naked, take 2 dressed with a face that missed — a miss each; the naked one won
    // on its better face score.
    const checks: Record<string, object> = {
      naked: { outfitMiss: 'naked, holding light blue cup', outfitChecked: true, face: 0.55, faceMiss: false, at: 1 },
      dressed: { outfitChecked: true, face: 0.21, faceMiss: true, poseUnjudged: 'x', at: 2 },
    };
    const pick = bestSceneTake({ takes: [take('naked', 1), take('dressed', 2)] }, id => checks[id] as never, CLEAR);
    assert.equal(pick?.take.id, 'dressed');
    assert.equal(pick?.bare, undefined);
    // Only bare takes: the least bad, said bare — one more redo than the run's.
    const bare = bestSceneTake({ takes: [take('naked', 1)] }, id => checks[id] as never, CLEAR);
    assert.equal(bare?.bare, true);
    assert.equal(episodeRedosFor(1, bare), 2);
    assert.equal(episodeRedosFor(3, bare), 3);
    assert.equal(episodeRedosFor(0, bare), 0);
    assert.equal(episodeRedosFor(1, pick), 1);
    assert.equal(episodeRedosFor(1, null), 1);
  });

  it('a twin that passed beats one that couldn’t be checked; unchecked alone is kept, said, never a miss', () => {
    const checks: Record<string, object> = {
      // Newer, better face — but its room and marks couldn't be checked.
      busy: {
        outfitChecked: true,
        face: 0.95,
        unchecked: [
          { check: 'room', reason: 'busy', at: 2 },
          { check: 'marks', reason: 'novision', at: 2 },
        ],
        at: 2,
      },
      passed: { outfitChecked: true, face: 0.7, roomMiss: '', at: 1 },
    };
    const pick = bestSceneTake(
      { takes: [take('passed', 1), take('busy', 2)] },
      id => checks[id] as never
    , CLEAR);
    assert.equal(pick?.take.id, 'passed');
    assert.equal(pick?.checked, true);
    assert.deepEqual(pick?.unchecked, []);
    // Only the unchecked take: kept (no miss to redo for), listed to check with why.
    const alone = bestSceneTake({ takes: [take('busy', 2)] }, id => checks[id] as never, CLEAR)!;
    assert.equal(alone.take.id, 'busy');
    assert.deepEqual(alone.misses, [], 'unchecked is not a miss: a run never redoes it');
    assert.equal(alone.checked, false, 'never kept as if it had passed');
    assert.deepEqual(alone.unchecked, [
      'the room not checked (the LLM was busy with other requests)',
      'her marks not checked (no vision model is set up)',
    ]);
    assert.deepEqual(keptTakeToCheck(alone, checks.busy as never), alone.unchecked);
    assert.deepEqual(keptTakeToCheck(alone, checks.busy as never, { placeOnly: true }), []);
    // Nothing on it at all: "not checked", as before.
    const none = bestSceneTake({ takes: [take('x', 1)] }, () => undefined, CLEAR)!;
    assert.deepEqual(keptTakeToCheck(none, undefined, { checksPaused: 'the LLM is off' }), [
      'not checked (checks paused: the LLM is off)',
    ]);
    // A miss still outranks unchecked: the take that missed loses to the unchecked one.
    const missed = { outfitChecked: true, faceMiss: true, face: 0.2, at: 3 };
    assert.equal(
      bestSceneTake({ takes: [take('busy', 2), take('missed', 3)] }, id =>
        id === 'missed' ? (missed as never) : (checks.busy as never)
      , CLEAR)?.take.id,
      'busy'
    );
    // A detail says why instead of the LLM's words; old takes have none.
    assert.deepEqual(
      takeUnchecked({ unchecked: [{ check: 'drift', reason: 'other', detail: 'ffmpeg is missing', at: 1 }], at: 1 }),
      ['its clip’s drift not checked (ffmpeg is missing)']
    );
    assert.deepEqual(takeUnchecked({ face: 0.8, at: 1 }), []);
  });

  it('counts the takes kept unchecked once each, a later unchecked drift turning a clean one', () => {
    let tally = countKeptTakeChecks(undefined, []);
    tally = countKeptTakeChecks(tally, ['busy', 'busy']);
    assert.deepEqual([tally.of, tally.fellBack, tally.reasons], [2, 1, { busy: 1 }]);
    // The clean take's clip couldn't be checked: turned, not counted again.
    tally = countKeptTakeChecks(tally, ['timeout'], []);
    assert.deepEqual([tally.of, tally.fellBack, tally.reasons], [2, 2, { busy: 1, timeout: 1 }]);
    // An unchecked take's clip, for a reason it had: nothing new.
    tally = countKeptTakeChecks(tally, ['busy'], ['busy']);
    assert.deepEqual([tally.of, tally.fellBack], [2, 2]);
  });

  it('the LLM off by choice: said once for the run, its takes not sent to "To check" (2026-12-06)', () => {
    const offChecks = {
      unchecked: [
        { check: 'room', reason: 'off', at: 2 },
        { check: 'marks', reason: 'off', at: 2 },
      ],
      at: 2,
    };
    const off = bestSceneTake({ takes: [take('off', 2)] }, () => offChecks as never, CLEAR)!;
    assert.equal(off.checked, false, 'still never kept as if it had passed');
    assert.equal(off.unchecked.length, 2, 'said on the take');
    assert.deepEqual(keptTakeToCheck(off, offChecks as never), [], 'not listed to check');
    // A failure beside it (busy) and no vision model are still listed: those are failures.
    const mixed = {
      unchecked: [
        { check: 'room', reason: 'off', at: 2 },
        { check: 'marks', reason: 'novision', at: 2 },
        { check: 'pose', reason: 'busy', at: 2 },
      ],
      at: 2,
    };
    const pick = bestSceneTake({ takes: [take('m', 2)] }, () => mixed as never, CLEAR)!;
    assert.deepEqual(keptTakeToCheck(pick, mixed as never), [
      'her marks not checked (no vision model is set up)',
      'the pose and gesture not checked (the LLM was busy with other requests)',
    ]);
    // Counted: off takes once each in checksOff; failures in the checkTally as before.
    let run: { checkTally?: ReturnType<typeof countKeptTakeChecks>; checksOff?: number } = {};
    run = { ...run, ...countKeptTake(run, ['off']) };
    run = { ...run, ...countKeptTake(run, ['off', 'busy']) };
    run = { ...run, ...countKeptTake(run, []) };
    assert.equal(run.checksOff, 2);
    assert.deepEqual(
      [run.checkTally?.of, run.checkTally?.fellBack, run.checkTally?.reasons],
      [3, 1, { busy: 1 }]
    );
    // Its clip's drift later, off too: not counted again; then a failure turns it to check.
    run = { ...run, ...countKeptTake(run, ['off'], ['off']) };
    assert.equal(run.checksOff, 2);
    run = { ...run, ...countKeptTake(run, ['timeout'], ['off']) };
    assert.deepEqual([run.checkTally?.of, run.checkTally?.fellBack], [3, 2]);
    // A clean take's clip, off: one more take with checks off.
    run = { ...run, ...countKeptTake(run, ['off'], []) };
    assert.equal(run.checksOff, 3);
    assert.equal(
      checksOffLine(run.checksOff),
      'Checks are off: 3 takes unchecked (the LLM is switched off in Settings).'
    );
    assert.equal(checksOffLine(1), 'Checks are off: 1 take unchecked (the LLM is switched off in Settings).');
    assert.equal(checksOffLine(undefined), '');
    assert.equal(checksOffLine(0), '');
    assert.equal('checksOff' in countKeptTake({}, ['busy']), false);
  });

  it('knows undressed from an outfit that is only wrong', () => {
    for (const miss of ['naked', 'topless', 'white underwear, white robe', 'bare chest', 'nude, sitting']) {
      assert.equal(takeIsBare({ outfitMiss: miss, at: 1 }), true, miss);
    }
    for (const miss of ['a red dress', 'blue jeans instead of a skirt', 'a bare-shouldered top', '']) {
      assert.equal(takeIsBare({ outfitMiss: miss, at: 1 }), false, miss);
    }
    assert.equal(takeIsBare(undefined), false);
  });
});

describe('episode run: which kept takes are animated', () => {
  it('animates every one, or only shots with a line, and keeps the choice only while animating', () => {
    const lines = { animate: true, animateOnly: 'lines' as const };
    assert.equal(episodeAnimates({ animate: true }, {}), true);
    assert.equal(episodeAnimates({ animate: false }, { line: 'Hi.' }), false);
    assert.equal(episodeAnimates(lines, { line: 'You’re late.' }), true);
    assert.equal(episodeAnimates(lines, { sceneHints: 'Rob says: “Always was.”' }), true);
    assert.equal(episodeAnimates(lines, { sceneHints: 'She wipes the counter.' }), false);
    assert.deepEqual(normalizeEpisodeRunAuto({ keep: true, animate: true, animateOnly: 'lines' }), {
      keep: true,
      redo: 1,
      animate: true,
      animateOnly: 'lines',
    });
    assert.deepEqual(normalizeEpisodeRunAuto({ keep: true, animate: false, animateOnly: 'lines' }), {
      keep: true,
      redo: 1,
      animate: false,
    });
  });
});
