/**
 * The server's jobs as the tray's "On the server" section shows them (App-wide item 2, PR 3):
 * state words, "started … ago", progress only when known, each clip job listed once, and a live
 * line that speaks counts only and never says "nothing" when nothing is known.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ServerJobRow } from './server-jobs-poll';
import {
  serverJobPercent,
  serverJobRowsForTray,
  serverJobStartedAgo,
  serverJobsEnded,
  serverJobsLiveLine,
  serverJobsTroubleLine,
} from './server-jobs-view';

const row = (key: string, kind: string, state: ServerJobRow['state']): ServerJobRow => ({
  key,
  kind,
  label: kind,
  state,
  progress: null,
  startedAt: null,
});

describe('a row of the server’s jobs', () => {
  it('started when: just now, minutes, hours; unknown says nothing', () => {
    const now = 10_000_000;
    assert.equal(serverJobStartedAgo(null, now), null);
    assert.equal(serverJobStartedAgo(now - 20_000, now), 'started just now');
    assert.equal(serverJobStartedAgo(now - 4 * 60_000, now), 'started 4 min ago');
    assert.equal(serverJobStartedAgo(now - 3 * 3_600_000, now), 'started 3 h ago');
    // A clock a little behind the server's: not "in the future".
    assert.equal(serverJobStartedAgo(now + 5_000, now), 'started just now');
  });

  it('a bar only for a running job whose progress is known', () => {
    assert.equal(serverJobPercent({ state: 'running', progress: 0.426 }), 43);
    assert.equal(serverJobPercent({ state: 'running', progress: null }), null);
    assert.equal(serverJobPercent({ state: 'queued', progress: 0.5 }), null);
  });
});

describe('the tray’s list', () => {
  const rows = [
    row('w', 'writer', 'running'),
    row('c1', 'clip', 'queued'),
    row('c2', 'clip', 'running'),
    row('d', 'film', 'done'),
    row('a', 'autopilot', 'waiting'),
  ];

  it('live ones only', () => {
    assert.deepEqual(
      serverJobRowsForTray(rows, { runningClipJobs: 0 }).map(r => r.key),
      ['w', 'c1', 'c2', 'a']
    );
  });

  it('a clip job the tray lists itself is left out once (running ones first), as in the count', () => {
    assert.deepEqual(
      serverJobRowsForTray(rows, { runningClipJobs: 1 }).map(r => r.key),
      ['w', 'c1', 'a']
    );
    // This page follows more clip jobs than the server lists: never more left out than it has.
    assert.deepEqual(
      serverJobRowsForTray(rows, { runningClipJobs: 5 }).map(r => r.key),
      ['w', 'a']
    );
  });
});

describe('the line read out', () => {
  it('counts only; nothing while the first answer is awaited; could not check said so', () => {
    assert.equal(serverJobsLiveLine({ state: 'unknown' }, null), '');
    assert.equal(
      serverJobsLiveLine({ state: 'unknown', failed: true }, null),
      'Could not check the server’s jobs.'
    );
    const known = { state: 'known' as const, counts: { live: 0, active: 0, waiting: 0, byKind: {} } };
    assert.equal(serverJobsLiveLine(known, []), 'Nothing running on the server.');
    assert.equal(
      serverJobsLiveLine(known, [{ state: 'running' }, { state: 'running' }, { state: 'waiting' }]),
      '3 jobs on the server: 2 running, 1 waiting for you.'
    );
  });
});

describe('what ended (the Queue page, and the panel’s one line)', () => {
  const restarted = (key: string): ServerJobRow => ({ ...row(key, 'scene-run', 'stopped'), restarted: true });
  const rows = [
    row('live', 'writer', 'running'),
    row('f', 'film', 'failed'),
    row('s', 'lines', 'stopped'),
    row('d', 'cut-render', 'done'),
    row('x', 'extend', 'cancelled'),
    restarted('r1'),
    restarted('r2'),
    restarted('r3'),
  ];

  it('a restart’s stopped jobs apart from the rest; the live ones in neither', () => {
    const ended = serverJobsEnded(rows);
    assert.deepEqual(
      ended.restarted.map(r => r.key),
      ['r1', 'r2', 'r3']
    );
    assert.deepEqual(
      ended.others.map(r => r.key),
      ['f', 's', 'd', 'x']
    );
  });

  it('the panel’s line counts what went wrong; done and cancelled aren’t trouble', () => {
    assert.equal(serverJobsTroubleLine(rows), '1 failed · 1 stopped · 3 stopped by a restart');
    assert.equal(
      serverJobsTroubleLine([row('d', 'film', 'done'), row('x', 'clip', 'cancelled'), row('l', 'writer', 'running')]),
      null
    );
  });
});
