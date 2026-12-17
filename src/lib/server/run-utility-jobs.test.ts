/**
 * A run's cut-from-the-wide jobs, named to the Queue page's Interrupt question while the run waits
 * on them (run-utility-jobs.ts): forgotten when the work ends, a stop (a throw) included.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runUtilityJob, withNamedRunJobs } from './run-utility-jobs';

describe('withNamedRunJobs', () => {
  const job = { next: 'pauses' as const, label: 'Shot · Window' };

  it('names each queued job while the work runs, and forgets it when it lands', async () => {
    let during: unknown = null;
    const result = await withNamedRunJobs(job, async onQueued => {
      onQueued('p-crop');
      during = runUtilityJob('p-crop');
      return 'cut';
    });
    assert.equal(result, 'cut');
    assert.deepEqual(during, job);
    assert.equal(runUtilityJob('p-crop'), null);
  });

  it('a stopped cut (queued, then a throw): its jobs are forgotten and the error goes on', async () => {
    const stopped = new Error('scene-master-detail was stopped in ComfyUI.');
    await assert.rejects(
      withNamedRunJobs(job, async onQueued => {
        onQueued('p-crop');
        onQueued('p-detail');
        throw stopped;
      }),
      stopped
    );
    assert.equal(runUtilityJob('p-crop'), null);
    assert.equal(runUtilityJob('p-detail'), null);
  });
});
