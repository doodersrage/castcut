import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { DEFAULT_MIN_POSE_MATCH } from '../pose/score';
import {
  NO_FINDING_BAR,
  measureReviewedSet,
  rerollRulesUnderBar,
  reviewedTakeEntry,
  type ReviewedLabels,
  type ReviewedSetMeasure,
  type ReviewedTake,
} from './reviewed-sets';

const DIR = path.join(process.cwd(), 'docs', 'consistency');
const read = <T>(name: string): T => JSON.parse(readFileSync(path.join(DIR, name), 'utf8')) as T;
const measure = (set: string): ReviewedSetMeasure =>
  measureReviewedSet(read<ReviewedTake[]>(`${set}-set.json`), read<ReviewedLabels>(`${set}-labels.json`));
const counts = (m: ReviewedSetMeasure) =>
  Object.fromEntries(m.rows.map(row => [row.rule, [row.found, row.right, row.wrong]]));

/**
 * The checks' numbers on the reviewed sets (docs/consistency-report.md). A change to a check that
 * moves them fails here until this record — and the report — say what it does now.
 */
describe('the checks on the reviewed sets (FINISHING_PLAN Phase 4)', () => {
  const v3 = measure('v3');
  const t5 = measure('t5');

  it('records each rule: found, right, wrong', () => {
    assert.deepEqual(counts(t5), {
      'pose-miss': [40, 17, 22],
      'outfit-miss': [13, 9, 4],
      'outfit-jump': [3, 0, 3],
    });
    assert.deepEqual(counts(v3), {
      // 30 at today's bar: V3 recorded a pose miss only when it was redone (D12); 11 undecided.
      'pose-miss': [30, 9, 10],
      'outfit-jump': [3, 3, 0],
    });
  });

  it('records the rejected takes no check flagged', () => {
    // T5: 27 rejected, 5 with no finding (one for the place, one place and hands, one hands, one
    // outfit at pose 0.98, one with no reason) — over the 10% bar: the place check never fired.
    // Lena's first take was never checked (it was rejected for the pose).
    assert.deepEqual([t5.rejected, t5.rejectedUnchecked, t5.rejectedNoFinding], [27, 1, 5]);
    assert.ok(t5.rejectedNoFinding / t5.rejected > NO_FINDING_BAR);
    const place = t5.misses.find(row => row.rule === 'place-miss');
    assert.deepEqual([place?.wrong, place?.missed], [2, 2]);
  });

  it('every check that rerolls is 70% precise, or is a recorded exception', () => {
    // Outfit check: 9 of 13 (69%), kept rerolling (user's choice, 2026-11-14): it flagged 12 of
    // the 13 takes rejected for the outfit, and an undressed take must never be kept as passing.
    const EXCEPTIONS: Record<string, string> = { 'outfit-miss': '9/13' };
    const under = rerollRulesUnderBar([v3, t5]);
    assert.deepEqual(
      under.filter(row => EXCEPTIONS[row.rule] !== `${row.right}/${row.decided}`),
      [],
      'a check that rerolls fell under the bar: raise it, or make it advise (RULE_ACTION)'
    );
  });

  /**
   * The pose gold set (docs/consistency/pose-set.json, scripts/pose-gold-to-set.mts): 981 one-person
   * Short stills judged by eye, scored by the pose skeleton check as it was on 2026-12-10 (main 3f3e21b0) (no
   * vision questions). MEASURE ONLY: its held-out stills were used up by the pose judge's final
   * test (2026-11-30, failed); never tune or change a pose check against this set.
   */
  it('the pose skeleton check on the pose gold set (a record, measure only)', () => {
    const pose = measure('pose');
    assert.deepEqual(counts(pose), { 'pose-miss': [17, 4, 13] });
    // Every take judged: 4 of 145 wrong stills caught, 13 of 836 right stills flagged.
    assert.equal(pose.takes, 981);
    assert.deepEqual([pose.rejected, pose.rejectedUnchecked, pose.rejectedNoFinding], [145, 0, 141]);
  });

  it('the pose set’s findings are the stills under today’s pose bar: moving the bar moves them', () => {
    const takes = read<ReviewedTake[]>('pose-set.json');
    const labels = read<ReviewedLabels>('pose-labels.json');
    const under = takes
      .filter(take => typeof take.pose === 'number' && take.pose < DEFAULT_MIN_POSE_MATCH)
      .map(take => `${take.promptId}:pose-miss`)
      .sort();
    assert.deepEqual(labels.findings.map(finding => finding.id).sort(), under);
    // A higher bar flags more of the same stills: the record above would no longer hold.
    const higher = takes.filter(take => (take.pose ?? 1) < DEFAULT_MIN_POSE_MATCH + 0.1).length;
    assert.ok(higher > under.length);
  });

  it('reads a take as its checks left it; pose misses from the score at today’s bar', () => {
    assert.deepEqual(
      reviewedTakeEntry({
        promptId: 'p',
        pose: 0.34,
        poseMiss: false,
        autoReview: { outfitMiss: ' a blazer ', placeMiss: '', gestureMiss: 'holding the cup' },
      }),
      {
        promptId: 'p',
        playChecks: { at: 0, pose: 0.34, poseMiss: true, outfitMiss: 'a blazer', gestureMiss: 'holding the cup' },
      }
    );
    assert.deepEqual(reviewedTakeEntry({ promptId: 'q', checked: false }), { promptId: 'q' });
  });
});

/** Review sets with every check's state (#111): made-up takes, no real run. */
describe('a review set with check states (#111)', () => {
  const take = (promptId: string, extra: Partial<ReviewedTake> = {}): ReviewedTake => ({
    promptId,
    checked: true,
    face: 0.8,
    faceMiss: false,
    autoReview: { outfitMiss: '', placeMiss: '' },
    checks: { face: 'pass', outfit: 'pass', place: 'pass' },
    ...extra,
  });

  it('a rejected take no check flagged, where a check could not look, is not a findless reject', () => {
    const measured = measureReviewedSet(
      [
        take('looked'),
        take('could-not', { checks: { face: 'pass', outfit: 'pass', place: 'could-not-check' } }),
      ],
      { findings: [], looksWrong: ['looked', 'could-not'] }
    );
    assert.equal(measured.rejected, 2);
    assert.equal(measured.rejectedNoFinding, 1, 'only the take every check looked at');
    assert.equal(measured.rejectedCouldNotCheck, 1);
  });

  it('the other checks’ misses count as findings: room, marks, realism, anatomy', () => {
    const measured = measureReviewedSet(
      [
        take('room', { misses: { roomMiss: 'another kitchen' } }),
        take('marks', { misses: { marksMissing: 'round glasses' } }),
        take('realism', { misses: { realismMiss: '3/10' } }),
        take('anatomy', { misses: { anatomyMiss: true } }),
      ],
      { findings: [], looksWrong: ['room', 'marks', 'realism', 'anatomy'] }
    );
    assert.deepEqual(
      measured.rows.map(row => row.rule).sort(),
      ['anatomy-miss', 'marks-missing', 'realism-miss', 'room-miss']
    );
    assert.equal(measured.rejectedNoFinding, 0);
  });

  it('colour rejects the outfit check missed are counted (a colour check only past 10% of 10 or more)', () => {
    const measured = measureReviewedSet(
      [take('caught', { autoReview: { outfitMiss: 'a white boiler suit' } }), take('missed')],
      { findings: [], looksWrong: ['caught', 'missed'], wrongBecause: { caught: ['colour'], missed: ['colour', 'hands'] } }
    );
    assert.deepEqual(measured.colour, { rejected: 2, missedByOutfit: 1 });
    const outfit = measured.misses.find(row => row.rule === 'outfit-miss');
    assert.deepEqual([outfit?.wrong, outfit?.missed], [2, 1]);
  });

  it('T5, V3 and the pose set have no check states: their numbers stand', () => {
    for (const name of ['t5', 'v3', 'pose']) {
      assert.equal(measure(name).rejectedCouldNotCheck, 0, name);
    }
  });
});
