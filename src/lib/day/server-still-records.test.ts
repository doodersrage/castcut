/**
 * A server run's still filed in the page's Gallery records what the take's own steps record on a
 * page run (settings-parity C9): the outfit worn for Cast home's wardrobe and the pose × engine
 * takes — once, however often its patch is applied; a Cast removed since is said on the take.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyServerRunPatch,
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
    adultNow: () => undefined,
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

  for (const [now, sent, then] of [
    [undefined, 'pending', 'pending'],
    ['pending', 'pending', 'pending'],
    ['passed', 'pending', 'passed'],
    ['withheld', 'pending', 'withheld'],
    ['passed', 'withheld', 'withheld'],
  ] as const) {
    it(`applied again: sent as ${sent}, ${now ?? 'no mark'} by now, it is ${then}`, () => {
      const { io } = stand();
      let mark: string | undefined = now;
      Object.assign(io, {
        adult: (_: string, check: { state: string }) => void (mark = check.state),
        adultNow: () => (mark ? { state: mark } : undefined),
      });
      io.known.add('job-1');
      applyServerStillTake(take({ adultCheck: { state: sent } as RunPatchTake['adultCheck'] }), {}, io);
      assert.equal(mark, then);
    });
  }

  it('a patch: its takes are in the Gallery before its Scene is applied; not applied once the page is left', async () => {
    const done: string[] = [];
    const patch = { takes: [take()] };
    const io = (left: boolean) => ({
      file: async () => {
        await new Promise(resolve => setImmediate(resolve));
        done.push('takes');
      },
      page: () => void done.push('Scene'),
      stopped: () => left,
    });
    assert.deepEqual([await applyServerRunPatch(patch, io(false)), done], [true, ['takes', 'Scene']]);
    done.length = 0;
    assert.deepEqual([await applyServerRunPatch(patch, io(true)), done], [false, ['takes']]);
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
