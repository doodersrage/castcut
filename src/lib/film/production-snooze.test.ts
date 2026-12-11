import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { nextProductionActions, type ProductionAction } from './production-next';
import { clearSnoozes, snoozeAction, SNOOZE_MS, withoutSnoozed } from './production-snooze';

const action = (id: string, title: string): ProductionAction => ({
  id,
  kind: 'retry-jobs',
  title,
  detail: '',
  href: '/queue',
  cta: 'Open',
});

describe('putting a next action off ("Later")', () => {
  it('hides it for a day, for this Cast only', () => {
    const jobs = action('jobs', '3 jobs failed');
    const snoozes = snoozeAction({}, 'nora', jobs, 1000);
    assert.deepEqual(withoutSnoozed([jobs], snoozes, 'nora', 2000), { shown: [], snoozed: 1 });
    assert.equal(withoutSnoozed([jobs], snoozes, 'ava', 2000).shown.length, 1);
    assert.equal(withoutSnoozed([jobs], snoozes, 'nora', 1000 + SNOOZE_MS + 1).shown.length, 1);
  });

  it('comes back when it changes', () => {
    const snoozes = snoozeAction({}, 'nora', action('jobs', '3 jobs failed'), 1000);
    assert.equal(withoutSnoozed([action('jobs', '4 jobs failed')], snoozes, 'nora', 2000).snoozed, 0);
  });

  it('drops expired snoozes and lifts a Cast’s on request', () => {
    let snoozes = snoozeAction({}, 'nora', action('a', 'A'), 0);
    snoozes = snoozeAction(snoozes, 'ava', action('b', 'B'), SNOOZE_MS + 5);
    assert.deepEqual(Object.keys(snoozes), ['ava|b|B']);
    snoozes = snoozeAction(snoozes, 'nora', action('c', 'C'), SNOOZE_MS + 6);
    assert.deepEqual(Object.keys(clearSnoozes(snoozes, 'nora')), ['ava|b|B']);
  });

  it('puts off a running clip job and a review note the same way, until their counts change (Film item 2)', () => {
    const overviewOf = (jobs: number, notes: number) =>
      nextProductionActions(
        {
          castId: 'nora',
          scenes: { total: 0, planned: 0, rendering: 0, toReview: 0, kept: 0, keptLooksWrong: 0, inCut: 0, items: [] },
          script: { scripts: 0, scenes: 0, planned: 0, shots: 0, made: 0, kept: 0, openFindings: 0, uncovered: [] },
          jobs: { waiting: 0, running: 0, failed: 0, lost: 0, problems: [] },
          continuity: { open: 0, accepted: 0, sceneIds: [] },
          cut: { versions: 0, films: 0 },
        },
        { hasReference: true },
        null,
        {
          clipJobs: Array.from({ length: jobs }, (_, i) => ({ label: `Clip ${i}`, progress: 'Rendering' })),
          reviewNotes: Array.from({ length: notes }, (_, i) => ({ name: 'Sam', text: `Note ${i}` })),
        }
      );
    const before = overviewOf(2, 1);
    let snoozes = {};
    for (const entry of before) snoozes = snoozeAction(snoozes, 'nora', entry, 1000);
    assert.deepEqual(withoutSnoozed(before, snoozes, 'nora', 2000), { shown: [], snoozed: 2 });
    // A third clip job and a second note are new things: both come back.
    const after = overviewOf(3, 2);
    assert.deepEqual(
      withoutSnoozed(after, snoozes, 'nora', 2000).shown.map(entry => entry.kind),
      ['clip-running', 'review-notes']
    );
  });
});
