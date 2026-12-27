/**
 * Links kept in the operator's earlier list are read with the others: what one says was made from a
 * held picture waits with it, and leaves once that is free. That list is only read.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';

import { adultRefKeys } from '../gallery/adult-check';
import {
  comfyFiles,
  EVERYWHERE,
  letGo,
  type Made,
  MODES,
  picture,
  pictureCheckAnswers,
  setUpExits,
  signIn,
  TAKE,
  userOf,
  view,
  waysOut,
  type Who,
  withholdTake,
} from './copies-of-held-harness';

setUpExits();

const OLD_SCOPE = 'user:@admin';
const RESULT = 'made-before.png';

/** The result of an old operator job, linked to the take in the operator's own list only. */
async function oldLink(who: Who): Promise<Made> {
  comfyFiles.set(RESULT, picture('made before'));
  const { recordComfyFileOwner } = await import('../sqlite/comfy-file-owners');
  const file = { filename: RESULT, subfolder: '', type: 'output' };
  recordComfyFileOwner(file, who.userId ?? '', 'output', { promptId: 'an-old-job' });
  const { ADULT_LINKS_KEY } = await import('../sqlite/adult-held');
  const { writeKv } = await import('../sqlite/kv');
  const [key] = adultRefKeys({ url: view(RESULT) });
  const sha = createHash('sha256').update(comfyFiles.get(TAKE)!).digest('hex');
  writeKv(OLD_SCOPE, ADULT_LINKS_KEY, {
    v: 1,
    links: {
      [`file:${key}`]: {
        k: [key],
        src: [...adultRefKeys({ url: view(TAKE) }), `h:${sha}`],
        t: 1,
        from: [{ a: view(TAKE) }],
      },
    },
  });
  return { promptId: 'an-old-job', url: view(RESULT), image: file } as Made;
}

async function oldRow(): Promise<string> {
  const { getStudioDb } = await import('../sqlite/studio-db');
  return JSON.stringify(
    getStudioDb().prepare('SELECT * FROM kv WHERE scope = ?').all(OLD_SCOPE)
  );
}

/** Whose list the hold on the source is in. */
const LISTS: Record<string, (who: Who) => Who> = {
  'the shared list': () => ({ userId: null }),
  'its own list': who => who,
  'another account’s list': () => ({ userId: 'someone-else', cookie: signIn('someone-else') }),
};

for (const mode of MODES) {
  describe(`links kept in the operator’s own list (${mode})`, () => {
    for (const [list, ownerOf] of Object.entries(LISTS)) {
      // With sign-in off there is one list.
      if (mode === 'sign-in off' && list !== 'the shared list') continue;
      for (const state of ['withheld', 'pending'] as const) {
        it(`its source ${state} in ${list}: it stays in at each way out, and leaves once that passes`, async () => {
          const who = userOf(mode);
          await pictureCheckAnswers();
          const made = await oldLink(who);
          const before = await oldRow();
          const holder = ownerOf(who);
          withholdTake(holder, true, [TAKE], state);
          assert.deepEqual(await waysOut(who, made), []);
          letGo(holder);
          assert.deepEqual(await waysOut(who, made), EVERYWHERE);
          assert.equal((await oldRow()) === before, true, 'the old list is as it was');
        });
      }
    }

    it('its source free: it leaves by each way', async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      assert.deepEqual(await waysOut(who, await oldLink(who)), EVERYWHERE);
    });

    it('a sound linked only there has a record', async () => {
      const who = userOf(mode);
      await oldLink(who);
      const { soundHasSource } = await import('../comfyui/graph-job-sources-server');
      const { currentComfyReader } = await import('../comfyui/graph-file-access-server');
      const { runAsComfyOwner } = await import('../comfyui/file-owner-server');
      const reader = await runAsComfyOwner(who.userId ?? '', () => currentComfyReader());
      const asked = (filename: string) =>
        soundHasSource(reader, { filename, subfolder: '', type: 'output' }, view(filename));
      assert.equal(asked(RESULT), true);
      assert.equal(asked('another.png'), false);
    });

    it('what its file was made from is found there', async () => {
      const who = userOf(mode);
      const { adultFileSources } = await import('../sqlite/adult-held');
      assert.equal(adultFileSources(who.userId, view(RESULT)).length, 0);
      await oldLink(who);
      assert.equal(adultFileSources(who.userId, view(RESULT)).length, 1);
      assert.equal(adultFileSources(who.userId, view('another.png')).length, 0);
    });

    it('a link written, changed or gone since the last ask counts at once', async () => {
      const who = userOf(mode);
      const { adultFileKey } = await import('../gallery/adult-check');
      const { writeComfyFileCheck } = await import('../sqlite/comfy-file-owners');
      const { fromRefusedContent } = await import('./known-content-server');
      const { deleteKv } = await import('../sqlite/kv');
      const { ADULT_LINKS_KEY } = await import('../sqlite/adult-held');
      const asked = () => fromRefusedContent([{ url: view(RESULT) }]);
      const sha = createHash('sha256').update(comfyFiles.get(TAKE)!).digest('hex');
      const take = adultFileKey({ filename: TAKE, subfolder: '', type: 'output' })!;
      writeComfyFileCheck(take, sha, 'withheld', 'said no');
      assert.equal(asked(), false);
      await oldLink(who);
      assert.equal(asked(), true);
      assert.equal(asked(), true);
      deleteKv(OLD_SCOPE, ADULT_LINKS_KEY);
      assert.equal(asked(), false);
    });

    it('a refusal doesn’t say whose list it is in', async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      const made = await oldLink(who);
      withholdTake({ userId: null }, true);
      const { refuseHeldShotsFor, refuseHeldZipDownload } =
        await import('../gallery/adult-held-server');
      for (const answer of [
        await refuseHeldShotsFor(who.userId, [{ url: made.url, title: 'A' }], 'film', [], undefined, true),
        await refuseHeldZipDownload(who.userId, { entries: [{ entryId: 'zip', urls: [made.url] }] }),
      ]) {
        assert.equal(answer !== null, true, 'refused');
        assert.equal(/admin|operator|another|someone/i.test(await answer!.text()), false);
      }
    });
  });
}

it('the operator asks: its own list is that one, the shared list is not', async () => {
  userOf('sign-in on');
  const { adultHeldElsewhere, recordAdultHeldDerived } = await import('../sqlite/adult-held');
  const file = { filename: RESULT, subfolder: '', type: 'output' };
  recordAdultHeldDerived('', { url: view(TAKE) }, [file], view(TAKE));
  withholdTake({ userId: null }, true);
  // Its own index covers the shared list: nothing of another list is found.
  assert.equal(adultHeldElsewhere('@admin')({ url: view(RESULT) }), null);
});
