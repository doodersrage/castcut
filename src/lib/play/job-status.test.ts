/**
 * GET /api/jobs's answer counted for the jobs chip and tray (App-wide item 2, PR 2).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { countJobSummaries } from './job-status';

const job = (kind: string, state: string) => ({
  key: `${kind}-${state}`,
  kind,
  state,
  progress: null,
  startedAt: 1,
  label: 'x',
});

describe('the server’s jobs, counted', () => {
  it('live ones only: queued and running are going, waiting needs a person', () => {
    const body = {
      jobs: [
        job('writer', 'running'),
        job('cut-render', 'queued'),
        job('autopilot', 'waiting'),
        job('clip', 'running'),
        job('clip', 'done'),
        job('film', 'failed'),
        job('lines', 'stopped'),
        job('extend', 'cancelled'),
      ],
    };
    assert.deepEqual(countJobSummaries(body), {
      live: 4,
      active: 3,
      waiting: 1,
      byKind: { writer: 1, 'cut-render': 1, autopilot: 1, clip: 1 },
    });
  });

  it('nothing going: zeros (known), not unknown', () => {
    assert.deepEqual(countJobSummaries({ jobs: [] }), { live: 0, active: 0, waiting: 0, byKind: {} });
  });

  it('an answer that isn’t one: null; a kind or state it doesn’t know is left out', () => {
    assert.equal(countJobSummaries(null), null);
    assert.equal(countJobSummaries({ error: 'Sign in required.' }), null);
    assert.equal(countJobSummaries({ jobs: 'x' }), null);
    assert.deepEqual(
      countJobSummaries({ jobs: [job('toString', 'running'), job('writer', 'exploding'), null] }),
      { live: 0, active: 0, waiting: 0, byKind: {} }
    );
  });
});
