/**
 * The picture check's route on a take's files: which content hash it answers. The hash stands for
 * the take's first file, so it is given only when that file itself was read from ComfyUI. Bytes the
 * page sends (`image`) are answered with their own.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { afterEach, before, describe, it } from 'node:test';
import {
  MODES,
  TAKE,
  addSecond,
  comfyFiles,
  failsOnce,
  keepSmall,
  picture,
  setUpExits,
  userOf,
  view,
  type Who,
} from './copies-of-held-harness';

setUpExits();

let classifier: typeof import('./nudity-classifier-server');
before(async () => {
  classifier = await import('./nudity-classifier-server');
});
afterEach(() => {
  classifier.setNudityClassifierForTests(null);
  failsOnce.clear();
});

const SECOND = 'a-take-2.png';
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** The route's answer; `score`: how the check reads every picture it is given. */
async function asked(who: Who, body: unknown, score = 0.99) {
  classifier.setNudityClassifierForTests({ scorer: async () => async () => score });
  const { POST } = await import('../../app/api/adult-classify/route');
  const answer = await POST(
    new Request('http://castcut.test/api/adult-classify', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(who.cookie ? { cookie: who.cookie } : {}) },
      body: JSON.stringify(body),
    })
  );
  const { flag, sha256, off } = (await answer.json()) as Record<string, unknown>;
  assert.equal(off, undefined, 'the check is on');
  return { status: answer.status, flag, sha256 };
}

for (const mode of MODES) {
  describe(`the content hash of a take's first file (${mode})`, () => {
    it('a ComfyUI file read from ComfyUI: its own, flagged or clean', async () => {
      const who = userOf(mode);
      addSecond(who, SECOND);
      const own = sha(comfyFiles.get(TAKE)!);
      const urls = [view(TAKE), view(SECOND)];
      assert.deepEqual(await asked(who, { urls }), { status: 200, flag: 'adult', sha256: own });
      assert.deepEqual(await asked(who, { urls }, 0.01), { status: 200, flag: 'clean', sha256: own });
    });

    it('the first file isn’t there: none', async () => {
      const who = userOf(mode);
      addSecond(who, SECOND);
      failsOnce.add(TAKE);
      assert.deepEqual(await asked(who, { urls: [view(TAKE), view(SECOND)] }), {
        status: 200,
        flag: 'adult',
        sha256: undefined,
      });
      assert.equal(failsOnce.size, 0, 'the first file was asked for');
    });

    it('the first address is no picture of the app: none, not the next one’s', async () => {
      const who = userOf(mode);
      assert.deepEqual(await asked(who, { urls: ['https://engine.example/a.png', view(TAKE)] }), {
        status: 200,
        flag: 'adult',
        sha256: undefined,
      });
    });

    it('a kept copy of a Gallery entry: read, and none', async () => {
      const who = userOf(mode);
      await keepSmall(who, TAKE, 0);
      const copy = '/api/gallery/media/the-take';
      const none = { status: 200, flag: 'adult', sha256: undefined };
      assert.deepEqual(await asked(who, { urls: [copy] }), none);
      assert.deepEqual(await asked(who, { urls: [copy, view(TAKE)] }), none);
    });

    it('ComfyUI has lost the file and the app’s copy is read: none', async () => {
      const who = userOf(mode);
      const { keepComfyInputCopy } = await import('../comfyui/input-store-server');
      const kept = keepComfyInputCopy(
        { filename: TAKE, subfolder: '', type: 'output' },
        new Uint8Array(comfyFiles.get(TAKE)!)
      );
      assert.equal(kept, true);
      comfyFiles.delete(TAKE);
      assert.deepEqual(await asked(who, { urls: [view(TAKE)] }), {
        status: 200,
        flag: 'adult',
        sha256: undefined,
      });
    });

    it('bytes the page sends: their own', async () => {
      const who = userOf(mode);
      const bytes = picture('a smaller copy');
      assert.deepEqual(await asked(who, { image: bytes.toString('base64') }), {
        status: 200,
        flag: 'adult',
        sha256: sha(bytes),
      });
    });
  });
}
