/**
 * What you decide on a clip set aside ("Use the clip anyway", "Make another") is a change to its
 * Shot, with its own time: another browser's copy from before doesn't take it back.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { SettingsCache } from '../settings/cache';
import { mergeSettingsCache } from '../storage/merge';
import {
  createScene,
  keepSceneTake,
  normalizeSavedScenes,
  sceneCutShots,
  withRejectedClipDropped,
  withRejectedClipUsed,
  withTakeClipRejected,
  type SavedScene,
} from './scenes';

const shot = createScene({
  castId: 'nora',
  name: 'Quay',
  id: 'quay',
  now: 1000,
  takes: [{ id: 't1', promptId: 't1', imageUrl: '/t1.png', clipUrl: '/c1.mp4', clipPromptId: 'c1', at: 1000 }],
});
const kept = keepSceneTake(shot, 't1', 2000, 'hand');
/** As a run leaves it: the clip off the take, the Shot's time as it was. */
const aside = withTakeClipRejected(kept, 't1', { clipUrl: '/c1.mp4', reason: 'talked' }, 2500);
const BUTTONS = {
  'Use the clip anyway': withRejectedClipUsed(aside, 't1', undefined, 3000),
  'Make another': withRejectedClipDropped(aside, 't1', 3000),
};

describe('your choice on a clip set aside', () => {
  const previous = process.env.PROMPT_DATA_DIR;
  let dir = '';
  let route: typeof import('../../app/api/storage/route');
  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'castcut-clip-choice-'));
    route = await import('../../app/api/storage/route');
  });
  after(() => {
    if (previous === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  const url = 'http://localhost/api/storage';
  const settings = (scene: SavedScene) =>
    ({ updatedAt: scene.updatedAt, shared: {}, tools: { scene: { scenes: [scene] } } }) as never as SettingsCache;
  const save = async (scene: SavedScene) => {
    const body = JSON.stringify({ namespace: 'settings-cache', data: settings(scene) });
    assert.equal((await route.POST(new Request(url, { method: 'POST', body }))).status, 200);
  };
  const onServer = async () => {
    const answer = await route.PUT(new Request(`${url}?namespace=settings-cache`, { method: 'PUT' }));
    return (await answer.json()).data as SettingsCache;
  };
  const read = (cache: SettingsCache) =>
    normalizeSavedScenes((cache.tools as never as { scene: { scenes: SavedScene[] } }).scene.scenes)[0]!;

  for (const [button, chosen] of Object.entries(BUTTONS))
    for (const [older, before] of [['set aside', aside], ['not set aside yet', kept]] as const)
      for (const order of ['saved after it', 'saved before it'])
        it(`${button}: stays, with another browser’s copy (${older}) ${order}`, async () => {
          process.env.PROMPT_DATA_DIR = mkdtempSync(join(dir, 'server-'));
          for (const scene of order === 'saved after it' ? [chosen, before] : [before, chosen])
            await save(scene);
          const server = await onServer();
          // On the server, here, and in the other browser as it opens.
          const everywhere = [server, ...[chosen, before].map(own => mergeSettingsCache(settings(own), server))];
          for (const scene of everywhere.map(read)) {
            assert.deepEqual(scene.takes, normalizeSavedScenes([chosen])[0]!.takes);
            assert.deepEqual(sceneCutShots([scene], 'nora'), sceneCutShots([chosen], 'nora'));
          }
        });

  for (const [button, press] of [
    ['Use the clip anyway', (scene: SavedScene) => withRejectedClipUsed(scene, 't1', undefined, 3000)],
    ['Make another', (scene: SavedScene) => withRejectedClipDropped(scene, 't1', 3000)],
  ] as const)
    it(`${button}: stays, the Shot last saved by a browser whose clock is ahead`, async () => {
      const ahead = { ...aside, updatedAt: 5000 };
      const chosen = press(ahead);
      for (const saves of [[chosen, ahead], [ahead, chosen]]) {
        process.env.PROMPT_DATA_DIR = mkdtempSync(join(dir, 'server-'));
        for (const scene of saves) await save(scene);
        assert.deepEqual(read(await onServer()).takes, normalizeSavedScenes([chosen])[0]!.takes);
      }
    });

  it('its time is the time of the choice; with nothing set aside the Shot is as it was', () => {
    for (const chosen of Object.values(BUTTONS)) assert.equal(chosen.updatedAt, 3000);
    assert.equal(withRejectedClipUsed(kept, 't1', undefined, 3000), kept);
    assert.equal(withRejectedClipDropped(kept, 't1', 3000), kept);
    // A run setting a clip aside is no change of yours.
    assert.equal(aside.updatedAt, 2000);
  });
});
