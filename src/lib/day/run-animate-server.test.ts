import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, mock } from 'node:test';
import type { RunBundle } from './run-bundle';
import type { RunTakeState, ServerTakeDeps } from './run-take-server';
import { createScene, type SavedScene, type SceneToolCache } from './scenes';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
// Nothing is written, but any kept copy would go to a scratch folder, never a real data folder.
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-animate-'));
process.env.PROMPT_DATA_DIR = scratch;

const NO_STILL = 'Its kept take has no still to animate.';

const shot = (overrides: Partial<SavedScene> = {}): SavedScene => ({
  ...createScene({
    castId: 'juno',
    name: '4B GARDEN PATH',
    id: 'scene-4b',
    slot: { id: 'evening', label: 'Evening', location: 'garden path' },
    now: 10,
  }),
  takes: [{ id: 'p-4b', promptId: 'p-4b', imageUrl: '/view?filename=p-4b.png', at: 20 }],
  keptTakeId: 'p-4b',
  ...overrides,
});

const animate = async (scene: SavedScene) => {
  const state: RunTakeState = {
    sceneTool: { scenes: [scene] } as SceneToolCache,
    patches: [],
  };
  // Nothing past the still is reached for real: ComfyUI answers nothing.
  const deps = {
    comfyUrl: 'http://127.0.0.1:9',
    inventory: null,
    catalog: [],
    fetchImpl: () => Promise.reject(new Error('offline')),
  } as unknown as ServerTakeDeps;
  const bundle = {
    castId: 'juno',
    cast: [],
    queue: { shared: { model: 'turbo' } },
  } as unknown as RunBundle;
  const { runServerAnimate } = await import('./run-animate-server');
  const result = await runServerAnimate(bundle, state, scene.id, deps, () => undefined);
  return { result, state };
};

describe('server animate: the kept take it starts from', () => {
  it('starts from the kept take', async () => {
    const { result, state } = await animate(shot());
    assert.notEqual(result.error, NO_STILL);
    assert.equal(state.patches[0]?.stills?.[0]?.status, 'completed');
  });

  // Test film run 1 (2026-12-11): 4B's kept take was also listed as rendering (a save from the
  // page's older copy), so the Shot opened with its take "running" and the clip never queued.
  it('starts from the kept take when a stale save still lists it as rendering', async () => {
    const { result, state } = await animate(shot({ renderingTakeIds: ['p-4b'] }));
    assert.notEqual(result.error, NO_STILL);
    const [still] = state.patches[0]?.stills ?? [];
    assert.equal(still?.promptId, 'p-4b');
    assert.equal(still?.status, 'completed');
    assert.equal(still?.imageUrl, '/view?filename=p-4b.png');
  });
});
