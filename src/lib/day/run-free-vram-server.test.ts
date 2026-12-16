/**
 * Settings → Free VRAM after Max on server runs (settings-parity audit B9): a finished Max take or
 * clip frees ComfyUI's memory on a run as on the page (the gallery's completion hook). A run never
 * did, so VRAM stayed full between Max takes.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { freesVramAfterMax } from '../queue/free-after-max';
import { freeVramAfterMaxSteps } from './run-free-vram-server';

const COMFY = 'http://127.0.0.1:27942';

/** A run's queue and job watch with the setting `enabled`; what it freed. */
function runSteps(enabled: boolean | undefined) {
  const freed: string[] = [];
  let next = 0;
  const steps = freeVramAfterMaxSteps({
    enabled,
    comfyUrl: COMFY,
    queue: (async () => ({ ok: true, promptId: `job-${++next}` })) as never,
    free: async url => void freed.push(url),
  });
  const queue = (profile: string) =>
    steps.queue({ comfy: { queueQualityProfile: profile } } as never, 'a take') as Promise<{
      promptId: string;
    }>;
  const finished = (promptId: string, status: 'completed' | 'error' = 'completed') =>
    steps.seen({ promptId, status, comfyUrl: COMFY });
  return { freed, queue, finished };
}

describe('Free VRAM after Max on server runs (audit B9)', () => {
  it('a finished Max job frees ComfyUI on a run when the page would', async () => {
    for (const [enabled, profile] of [
      [true, 'max'],
      [true, 'final'],
      [false, 'max'],
      [undefined, 'max'],
    ] as const) {
      const run = runSteps(enabled);
      const { promptId } = await run.queue(profile);
      run.finished(promptId);
      await new Promise(resolve => setImmediate(resolve));
      // The page: its gallery completion hook's rule for the same job.
      const page = freesVramAfterMax(enabled, profile);
      assert.equal(run.freed.length === 1, page, `${String(enabled)} / ${profile}`);
      if (page) assert.deepEqual(run.freed, [COMFY], 'the run’s own ComfyUI');
    }
  });

  it('once per job, only once it finished: not while it runs, not when it failed', async () => {
    const run = runSteps(true);
    const first = await run.queue('max');
    const second = await run.queue('max');
    run.finished(second.promptId, 'error');
    run.finished(first.promptId);
    run.finished(first.promptId);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(run.freed.length, 1);
  });

  it('the server run watches its takes and clips with it', () => {
    const source = readFileSync(path.join(import.meta.dirname, 'run-service-server.ts'), 'utf8');
    const renderOnServer = source.slice(source.indexOf('async function renderOnServer('));
    assert.match(renderOnServer, /enabled: bundle\.queue\?\.shared\?\.freeVramAfterMax/);
    assert.match(renderOnServer, /freeAfterMax\.seen\(status\)/);
    assert.equal(
      renderOnServer.match(/queue: freeAfterMax\.queue,/g)?.length,
      2,
      'the take deps and the clip deps both queue through it'
    );
  });
});
