import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it, mock } from 'node:test';
import type { RunBundle } from './run-bundle';
import { createScene, type SceneToolCache } from './scenes';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-read-wait-'));
process.env.PROMPT_DATA_DIR = scratch;
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

class ReadStoppedError extends Error {}
/** What the read does with the run's own word on whether it was stopped. */
let read: (input: { runStopped?: () => boolean }) => Promise<{ url: string }>;
mock.module('@/lib/film/narration-server', {
  namedExports: { ReadStoppedError, renderNarration: (input: never) => read(input) },
});
mock.module('@/lib/cast/voice-input-access-server', {
  namedExports: { voiceInputReadableNow: async () => true },
});
let came: unknown;
mock.module('@/hooks/day-planner/day-animate-run', {
  namedExports: {
    runDayAnimate: async ({
      steps,
    }: {
      steps: { readLine: (input: object) => Promise<unknown>; sendComfyUi: unknown };
    }) => {
      came = await steps.readLine({ castId: 'juno', line: 'You came back.', speaker: 'woman' });
      return { promptId: 'clip-job', endPoseNote: '' };
    },
  },
});

describe('a server run’s read of a line in the kept voice', () => {
  const run = async (stop: () => string | null) => {
    came = undefined;
    const { runServerAnimate } = await import('./run-animate-server');
    const scene = {
      ...createScene({
        castId: 'juno',
        name: 'Path',
        id: 's1',
        slot: { id: 'evening', label: 'Evening', location: 'garden path' },
        now: 10,
      }),
      takes: [{ id: 't', promptId: 't', imageUrl: '/view?filename=t.png', at: 20 }],
      keptTakeId: 't',
    };
    return runServerAnimate(
      {
        castId: 'juno',
        cast: [{ id: 'juno', name: 'Juno', voice: { sample: 'made-up.wav' } }],
        queue: { shared: { model: 'turbo' } },
      } as unknown as RunBundle,
      { sceneTool: { scenes: [scene] } as SceneToolCache, patches: [] },
      's1',
      {
        comfyUrl: 'http://127.0.0.1:9',
        inventory: null,
        catalog: [],
        fetchImpl: () => Promise.reject(new Error('offline')),
        shouldStop: stop,
      } as never,
      () => undefined
    );
  };

  it('asks the run whether it was stopped; once it was, no clip is queued', async () => {
    let stopped: string | null = null;
    read = async ({ runStopped }) => {
      assert.equal(runStopped?.(), false);
      stopped = 'Paused.';
      assert.equal(runStopped?.(), true);
      throw new ReadStoppedError('The run was stopped.');
    };
    const result = await run(() => stopped);
    assert.equal(result.promptId, undefined);
    assert.equal(result.error, 'The run was stopped.');
  });

  it('a full card: the clip goes ahead and says that', async () => {
    read = async () => {
      throw new Error("The voice engine couldn't read that line: CUDA out of memory.");
    };
    const result = await run(() => null);
    assert.equal(result.promptId, 'clip-job');
    assert.deepEqual(came, { notRead: 'the graphics card was full' });
  });
});
