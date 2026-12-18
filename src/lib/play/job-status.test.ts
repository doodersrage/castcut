/**
 * GET /api/jobs's answer counted for the jobs chip and tray (App-wide item 2, PR 2).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { countJobSummaries, listJobSummaries } from './job-status';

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

describe('the server’s jobs, listed for the tray and the Queue page', () => {
  it('the fixed fields only: never a word of anything else the answer might carry', () => {
    const MARK = 'JOBSBARMARKER';
    const rows = listJobSummaries({
      jobs: [
        {
          key: 'k1',
          kind: 'writer',
          state: 'running',
          progress: 0.25,
          startedAt: 5,
          label: 'Writing the episode',
          user: 'second',
          prompt: `${MARK} prompt`,
          script: `${MARK} script`,
          file: `/data/${MARK}.mp4`,
          error: `${MARK} at /home/x`,
        },
        { key: 'k2', kind: 'scene-run', state: 'stopped', progress: null, startedAt: null, label: 'Scene run', reason: 'restarted' },
      ],
    });
    assert.deepEqual(rows, [
      {
        key: 'k1',
        kind: 'writer',
        label: 'Writing the episode',
        state: 'running',
        progress: 0.25,
        startedAt: 5,
        user: 'second',
      },
      {
        key: 'k2',
        kind: 'scene-run',
        label: 'Scene run',
        state: 'stopped',
        progress: null,
        startedAt: null,
        restarted: true,
      },
    ]);
    assert.ok(!JSON.stringify(rows).includes(MARK));
  });

  it('a progress outside 0–1 is unknown; a missing label is the kind’s fixed one', () => {
    const [row] = listJobSummaries({
      jobs: [{ key: 'k', kind: 'film', state: 'running', progress: 7, startedAt: 'soon', label: '' }],
    })!;
    assert.equal(row?.progress, null);
    assert.equal(row?.startedAt, null);
    assert.equal(row?.label, 'Film encode');
  });

  it('an answer that isn’t one: null; rows of a kind, state or key it doesn’t know are left out', () => {
    assert.equal(listJobSummaries(null), null);
    assert.equal(listJobSummaries({ jobs: {} }), null);
    assert.deepEqual(
      listJobSummaries({
        jobs: [
          { key: 'a', kind: 'toString', state: 'running' },
          { key: 'b', kind: 'writer', state: 'exploding' },
          { kind: 'writer', state: 'running' },
          null,
        ],
      }),
      []
    );
  });
});
