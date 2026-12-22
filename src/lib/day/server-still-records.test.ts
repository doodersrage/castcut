/**
 * A server run's still filed in the page's Gallery records what the take's own steps record on a
 * page run (settings-parity C9): the outfit worn for Cast home's wardrobe and the pose × engine
 * takes — once, however often its patch is applied; a Cast removed since is said on the take.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyServerStillTake,
  outfitNotRecordedNote,
  type ServerStillGalleryIo,
} from './run-patches-client';
import type { RunPatchTake } from './run-loop-server';

const take = (over: Partial<RunPatchTake> = {}): RunPatchTake => ({
  promptId: 'job-1',
  sceneId: 's1',
  status: 'completed',
  comfyUrl: 'http://127.0.0.1:8188',
  prompt: 'a still',
  outfitWorn: {
    castId: 'cast-a',
    castName: 'Mara',
    outfit: { customGarmentDescription: 'a green linen dress' },
    label: 'Green linen dress',
    promptId: 'job-1',
  },
  poseQueued: [
    { takeId: 'job-1', poseKey: 'lean_wall:1', model: 'qwen-image-edit-2511', surface: 'day' },
  ],
  ...over,
});

function stand(castThere = true) {
  const done = {
    outfits: [] as Array<{ castId: string; input: unknown }>,
    poses: [] as unknown[],
    toasts: [] as string[],
    registered: [] as Array<Record<string, unknown>>,
  };
  const io: ServerStillGalleryIo = {
    known: new Set(),
    register: job => void done.registered.push(job),
    update: () => undefined,
    record: () => undefined,
    poll: () => undefined,
    adult: () => undefined,
    recordOutfit: (castId, input) => {
      if (!castThere) return false;
      done.outfits.push({ castId, input });
      return true;
    },
    notePose: input => void done.poses.push(input),
    toast: text => void done.toasts.push(text),
  };
  return { io, done };
}

describe('a server run’s still records what the page’s take records (settings-parity C9)', () => {
  it('(ii) applied twice, recorded once: the outfit worn and the pose take', () => {
    const { io, done } = stand();
    applyServerStillTake(take(), { characterId: 'cast-a' }, io);
    applyServerStillTake(take(), { characterId: 'cast-a' }, io);
    assert.equal(done.registered.length, 1);
    assert.deepEqual(done.outfits, [
      {
        castId: 'cast-a',
        input: {
          outfit: { customGarmentDescription: 'a green linen dress' },
          label: 'Green linen dress',
          promptId: 'job-1',
        },
      },
    ]);
    assert.equal(done.poses.length, 1);
  });

  it('a take with nothing to record records nothing (an older server, or a nude still)', () => {
    const { io, done } = stand();
    applyServerStillTake(take({ outfitWorn: undefined, poseQueued: undefined }), {}, io);
    assert.deepEqual([done.outfits, done.poses, done.toasts], [[], [], []]);
  });

  it('the Cast removed since: not recorded, said on the take and as a toast', () => {
    const { io, done } = stand(false);
    applyServerStillTake(take({ queueNotes: ['A note the queue had.'] }), {}, io);
    const note = 'Mara’s outfit from this run wasn’t recorded: the Cast was removed.';
    assert.equal(outfitNotRecordedNote('Mara'), note);
    assert.deepEqual(done.toasts, [note]);
    assert.deepEqual(done.registered[0]?.queueNotes, ['A note the queue had.', note]);
    // The pose take is still noted (it isn't the Cast's).
    assert.equal(done.poses.length, 1);
  });
});
