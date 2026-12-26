/**
 * A server run's clip is recorded with every picture its job loaded, the still and a face picture
 * alike, when it lands (run-clip-adult-server.ts serverClipLanded).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  COMFY,
  comfyFiles,
  graphs,
  leavesBy,
  letGo,
  MODES,
  picture,
  pictureCheckAnswers,
  setUpExits,
  TAKE,
  userOf,
  view,
  type Who,
  withholdTake,
} from '../adult/copies-of-held-harness';

setUpExits();

const EVERY_WAY = 7;
type Clip = {
  file: { filename: string; subfolder: string; type: string };
  promptId: string;
  url: string;
};

/** The stand-in answers under node 9; the graph below saves there. */
async function clipMadeFrom(who: Who, images: readonly string[]): Promise<Clip> {
  const { runAsComfyOwner } = await import('../comfyui/file-owner-server');
  const { runComfyUtilityGraph } = await import('../comfyui/comfy-utility-graph-server');
  const sent = new Set(graphs.keys());
  const loaders = Object.fromEntries(
    images.map((image, at) => [
      String(at + 1),
      { class_type: 'LoadImage', inputs: { image: `${image} [output]` } },
    ])
  );
  const { result } = await runAsComfyOwner(who.userId ?? '', () =>
    runComfyUtilityGraph<{ filename: string }>({
      baseUrl: COMFY,
      label: 'a run’s clip',
      timeoutMs: 9000,
      prompt: {
        ...loaders,
        '9': {
          class_type: 'SaveImage',
          inputs: {
            filename_prefix: 'clip',
            ...Object.fromEntries(images.map((_, at) => [`image${at}`, [String(at + 1), 0]])),
          },
        },
      },
      read: entry =>
        (Object.values(entry.outputs ?? {})[0] as { images: { filename: string }[] }).images[0],
    })
  );
  const promptId = [...graphs.keys()].find(id => !sent.has(id));
  assert.ok(result && promptId, 'the job ran');
  return {
    file: { filename: result.filename, subfolder: '', type: 'output' },
    promptId,
    url: view(result.filename),
  };
}

/** As the run hands it over; its own picture check reads it clean. */
async function lands(who: Who, still: string, clip: Clip) {
  const { serverClipLanded } = await import('./run-clip-adult-server');
  const { setNudityClassifierForTests } = await import('../adult/nudity-classifier-server');
  setNudityClassifierForTests({
    scorer: async () => async () => 0.01,
    openSource: async () => ({
      kind: 'clip',
      durationSec: 1,
      samples: [{ at: 0, rgb: async () => ({ data: new Uint8Array(3), width: 1, height: 1 }) }],
    }),
  });
  const verdict = await serverClipLanded(
    who.userId,
    { still: { promptId: `job-of-${still}`, url: view(still) }, clip },
    { load: async () => new Uint8Array(comfyFiles.get(clip.file.filename)!) }
  );
  setNudityClassifierForTests(null);
  assert.equal(verdict.read?.flag, 'clean');
  await pictureCheckAnswers();
  return verdict;
}

async function made(who: Who, filename: string): Promise<string> {
  const { recordComfyFileOwner } = await import('../sqlite/comfy-file-owners');
  comfyFiles.set(filename, picture(filename));
  recordComfyFileOwner({ filename, subfolder: '', type: 'output' }, who.userId ?? '', 'output', {
    promptId: `job-of-${filename}`,
  });
  return filename;
}

/** Asked twice: the first time the page asks about a file, its check is only started. */
async function waysOf(who: Who, clip: Clip): Promise<number> {
  await leavesBy(who, clip.url);
  return (await leavesBy(who, clip.url)).length;
}

for (const mode of MODES) {
  describe(`a run’s clip and what it was made from (${mode})`, () => {
    for (const held of ['the partner’s face picture', 'the still'] as const) {
      const pictures = async (who: Who) =>
        held === 'the still'
          ? { still: TAKE, face: await made(who, 'face.png') }
          : { still: await made(who, 'still.png'), face: TAKE };

      for (const state of ['pending', 'withheld'] as const) {
        it(`${held} ${state} before the clip lands, then passed`, async () => {
          const who = userOf(mode);
          await pictureCheckAnswers();
          const { still, face } = await pictures(who);
          const clip = await clipMadeFrom(who, [still, face]);
          withholdTake(who, true, [TAKE], state);
          await lands(who, still, clip);
          assert.equal(await waysOf(who, clip), 0);
          letGo(who);
          assert.equal(await waysOf(who, clip), EVERY_WAY);
        });

        it(`${held} ${state} after the clip landed, then passed`, async () => {
          const who = userOf(mode);
          await pictureCheckAnswers();
          const { still, face } = await pictures(who);
          const clip = await clipMadeFrom(who, [still, face]);
          await lands(who, still, clip);
          assert.equal(await waysOf(who, clip), EVERY_WAY, 'before that');
          withholdTake(who, true, [TAKE], state);
          assert.equal(await waysOf(who, clip), 0);
          letGo(who);
          assert.equal(await waysOf(who, clip), EVERY_WAY);
        });
      }
    }

    it('a name used again: the new clip has its own job’s pictures only', async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      const still = await made(who, 'still.png');
      const first = await clipMadeFrom(who, [still, TAKE]);
      await lands(who, still, first);
      const next = await clipMadeFrom(who, [await made(who, 'other-still.png')]);
      // The second job's file has the first one's name.
      comfyFiles.set(first.file.filename, comfyFiles.get(next.file.filename)!);
      const again = { ...next, file: first.file, url: first.url };
      await lands(who, 'other-still.png', again);
      withholdTake(who, true, [TAKE], 'withheld');
      assert.equal(await waysOf(who, again), EVERY_WAY);
    });

    it('the job’s record can’t be read: the clip waits for its check', async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      const still = await made(who, 'still.png');
      const clip = await clipMadeFrom(who, [still, TAKE]);
      const { getStudioDb } = await import('../sqlite/studio-db');
      const { ADULT_JOB_SOURCES_KEY } = await import('../sqlite/adult-held');
      const { changes } = getStudioDb()
        .prepare('UPDATE kv SET json = ? WHERE key = ?')
        .run('not a record', `${ADULT_JOB_SOURCES_KEY}:${clip.promptId}`);
      assert.equal(changes, 1);
      const verdict = await lands(who, still, clip);
      assert.equal(verdict.state, 'pending');
      assert.match(String(verdict.reason), /record/);
      assert.equal(await waysOf(who, clip), 0);
    });
  });
}
