import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildReviewSet,
  labelsFromSheet,
  parseReviewLog,
  parseSheetAnswers,
  reviewCheckStates,
  reviewerAgreement,
  reviewSetFindings,
  reviewSetGaps,
  reviewSetStateCounts,
  reviewSetTake,
  seedFromGraph,
  type ReviewLogLine,
} from './review-set';
import { measureReviewedSet } from './reviewed-sets';

/** Made-up records: no real run, no Cast. */
const line = (promptId: string, extra: Partial<ReviewLogLine> = {}): ReviewLogLine => ({
  at: 1,
  sceneId: 's1',
  scene: '1A KITCHEN · Establishing',
  promptId,
  engine: 'qwen-image-2.1-turbo',
  mood: 'everyday',
  autoReview: true,
  adult: 'passed',
  playChecks: { at: 1, face: 0.8, faceMiss: false, outfitMiss: '', placeMiss: '', gestureMiss: '' },
  note: {
    outfit: {
      planned: 'Navy coveralls',
      state: 'pass',
      seen: 'navy coveralls, white sneakers',
      source: 'record-only',
    },
  },
  ...extra,
});

describe('a review set from a run’s records (#111, the harness)', () => {
  it('records every check’s state; a check that couldn’t look is its own state, never a pass', () => {
    const states = reviewCheckStates({
      autoReview: true,
      playChecks: {
        at: 1,
        unchecked: [
          { check: 'review', reason: 'busy', at: 1 },
          { check: 'room', reason: 'busy', at: 1 },
        ],
      },
      note: { face: 'could-not-check' },
    });
    assert.equal(states.face, 'could-not-check');
    assert.equal(states.room, 'could-not-check');
    // Auto-review lost whole: each check it asks couldn't look.
    assert.equal(states.place, 'could-not-check');
    assert.equal(states.gesture, 'could-not-check');
    assert.equal(states.realism, 'could-not-check');
    assert.ok(!Object.values(states).includes('pass'));
  });

  it('a pass, a miss and a check never asked read apart', () => {
    const states = reviewCheckStates({
      autoReview: false,
      playChecks: { at: 1, face: 0.31, faceMiss: true, outfitChecked: true, outfitMiss: '', roomMiss: '' },
    });
    assert.equal(states.face, 'miss');
    assert.equal(states.outfit, 'pass');
    assert.equal(states.room, 'pass');
    assert.equal(states.place, 'not-run', 'no Auto-review, no place check');
    assert.equal(states.realism, 'not-run');
    // A realism pass leaves nothing: with Auto-review on it is no-record, not a pass.
    assert.equal(reviewCheckStates({ autoReview: true, playChecks: { at: 1 } }).realism, 'no-record');
  });

  it('the outfit check that couldn’t run is could-not-check, though the take shows nothing', () => {
    const states = reviewCheckStates({
      autoReview: false,
      playChecks: { at: 1, face: 0.8 },
      note: { outfit: { planned: 'Navy coveralls', state: 'could-not-check', source: 'after-check' } },
    });
    assert.equal(states.outfit, 'could-not-check');
  });

  it('keeps the outfit description on a passing take, with engine and seed', () => {
    const take = reviewSetTake(line('p1'), 4242);
    assert.equal(take.outfitSeen, 'navy coveralls, white sneakers');
    assert.equal(take.outfitPlanned, 'Navy coveralls');
    assert.equal(take.outfitSource, 'record-only');
    assert.equal(take.engine, 'qwen-image-2.1-turbo');
    assert.equal(take.seed, 4242);
    assert.equal(take.checks.outfit, 'pass');
    assert.equal(take.sheet, true);
    assert.deepEqual(reviewSetGaps([take]), []);
  });

  it('only takes the adult check passed, and the checks looked at, go on the sheet', () => {
    assert.equal(reviewSetTake(line('w', { adult: 'withheld' })).sheet, false);
    assert.equal(reviewSetTake(line('p', { adult: 'pending' })).sheet, false);
    assert.equal(reviewSetTake(line('u', { adult: 'unchecked' })).sheet, false);
    assert.equal(reviewSetTake(line('n', { adult: 'none' })).sheet, false);
    const { playChecks: _checks, ...bare } = line('x');
    assert.equal(reviewSetTake(bare).sheet, false);
  });

  it('says what a take’s records are missing (the pilot’s gate)', () => {
    const { engine: _engine, ...noEngine } = line('a');
    const gaps = reviewSetGaps([
      reviewSetTake(noEngine, null),
      reviewSetTake(line('b', { note: { outfit: { planned: 'Navy coveralls', state: 'could-not-check', source: 'after-check' } } }), 7),
    ]);
    assert.deepEqual(gaps, ['a: no engine, seed', 'b: no outfit description']);
  });

  it('reads the log line by line: a torn line or a stranger skipped, the last line for a take wins', () => {
    const text = [
      JSON.stringify(line('p1', { at: 1, engine: 'old' })),
      '{"promptId": "torn',
      JSON.stringify({ hello: 'world' }),
      JSON.stringify(line('p2', { at: 3 })),
      JSON.stringify(line('p1', { at: 2 })),
      '',
    ].join('\n');
    const lines = parseReviewLog(text);
    assert.deepEqual(
      lines.map(entry => [entry.promptId, entry.engine]),
      [
        ['p1', 'qwen-image-2.1-turbo'],
        ['p2', 'qwen-image-2.1-turbo'],
      ]
    );
    const set = buildReviewSet(lines, id => (id === 'p1' ? 1 : null));
    assert.deepEqual(
      set.map(take => [take.promptId, take.seed]),
      [
        ['p1', 1],
        ['p2', null],
      ]
    );
    assert.deepEqual(reviewSetStateCounts(set).outfit, { pass: 2 });
  });

  it('the seed from the graph ComfyUI was sent: a sampler’s seed, or RandomNoise’s', () => {
    assert.equal(seedFromGraph({ '3': { class_type: 'KSampler', inputs: { seed: 123, steps: 8 } } }), 123);
    assert.equal(seedFromGraph({ '25': { class_type: 'RandomNoise', inputs: { noise_seed: '77' } } }), 77);
    assert.equal(seedFromGraph({ '1': { inputs: { text: 'a kitchen' } } }), null);
    assert.equal(seedFromGraph(null), null);
  });

  it('a set take is measured as reviewed-sets reads it: its misses are findings', () => {
    const take = reviewSetTake(
      line('p1', {
        playChecks: { at: 1, face: 0.8, outfitMiss: 'a red dress', roomMiss: 'another kitchen', marksMissing: 'glasses' },
      })
    );
    assert.deepEqual(
      reviewSetFindings(take).map(finding => finding.rule).sort(),
      ['marks-missing', 'outfit-miss', 'room-miss']
    );
  });
});

describe('the sheet’s answers (#111)', () => {
  const done = JSON.stringify({
    set: 'r111-pilot',
    reviewer: 'agent',
    takes: {
      p1: { verdict: 'reject', reasons: ['colour', 'hands', 'nonsense'], findings: { 'p1:outfit-miss': 'right', 'p1:bogus': 'right' } },
      p2: { verdict: 'good', reasons: ['pose'] },
      p3: { verdict: 'maybe' },
    },
  });

  it('reads a Done line: unknown reasons and verdicts dropped, a good take keeps no reasons', () => {
    const answers = parseSheetAnswers(done)!;
    assert.equal(answers.reviewer, 'agent');
    assert.deepEqual(Object.keys(answers.takes), ['p1', 'p2']);
    assert.deepEqual(answers.takes.p1!.reasons, ['colour', 'hands']);
    assert.equal(answers.takes.p2!.reasons, undefined);
    assert.equal(parseSheetAnswers('not json'), null);
  });

  it('as labels: findings right or wrong, rejects and why; colour misses counted against the outfit check', () => {
    const answers = parseSheetAnswers(done)!;
    const labels = labelsFromSheet(answers, new Map([['p1:outfit-miss', 'outfit-miss' as const]]));
    assert.deepEqual(labels.findings, [{ id: 'p1:outfit-miss', rule: 'outfit-miss', label: 'confirmed' }]);
    assert.deepEqual(labels.looksWrong, ['p1']);
    assert.deepEqual(labels.approved, ['p2']);
    assert.deepEqual(labels.wrongBecause, { p1: ['colour', 'hands'] });
    const set = [
      reviewSetTake(line('p1', { playChecks: { at: 1, outfitMiss: 'a red dress' } })),
      reviewSetTake(line('p2')),
    ];
    const measured = measureReviewedSet(set, labels);
    assert.deepEqual(measured.colour, { rejected: 1, missedByOutfit: 0 });
    // Colour is part of the outfit check's question: a colour reject it flagged is not missed.
    assert.equal(measured.misses.find(row => row.rule === 'outfit-miss')?.missed, 0);
  });

  it('agreement: Cohen’s kappa on Good/Reject, and how often both reviewers’ reasons overlap', () => {
    const a = { takes: { p1: { verdict: 'reject' as const, reasons: ['pose' as const] }, p2: { verdict: 'good' as const }, p3: { verdict: 'good' as const }, p4: { verdict: 'reject' as const, reasons: ['place' as const] } } };
    const b = { takes: { p1: { verdict: 'reject' as const, reasons: ['pose' as const, 'hands' as const] }, p2: { verdict: 'good' as const }, p3: { verdict: 'reject' as const, reasons: ['body' as const] }, p4: { verdict: 'reject' as const, reasons: ['outfit' as const] } } };
    const result = reviewerAgreement(a, b);
    assert.equal(result.both, 4);
    assert.equal(result.agree, 3);
    // observed 0.75, expected 0.5·0.75 + 0.5·0.25 = 0.5 → kappa 0.5
    assert.equal(result.kappa, 0.5);
    assert.deepEqual([result.bothRejected, result.reasonsOverlap], [2, 1]);
    assert.equal(reviewerAgreement({ takes: {} }, b).kappa, null);
  });
});
