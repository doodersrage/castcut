/**
 * What an older result was made from, worked out from what the server has: the Gallery's rows (its
 * parent, a film's shots) and its job's kept graph (the picture loaded, by name and by content).
 * It is held while that is and let go with it; nothing is stored. And what the kept links tie to an
 * old page pass waits with it, usable in the app, until the server has asked.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import {
  COMFY,
  EVERYWHERE,
  MODES,
  TAKE,
  comfyFiles,
  letGo,
  picture,
  pictureCheckAnswers,
  setUpExits,
  usableInApp,
  userOf,
  view,
  waysOut,
  withholdTake,
  type Who,
} from './copies-of-held-harness';

setUpExits();

const file = (filename: string, type = 'output') => ({ filename, subfolder: '', type });
const sha = (name: string) => createHash('sha256').update(comfyFiles.get(name)!).digest('hex');
const held = () => import('../sqlite/adult-held');
const forget = async () => (await held()).resetAdultHeldRegisterCache();

/** An older result of this account. */
async function older(who: Who, row: Record<string, unknown> = {}, graph?: object, name = 'older.png') {
  comfyFiles.set(name, picture(name));
  const promptId = `job-of-${name}`;
  const owners = await import('../sqlite/comfy-file-owners');
  owners.recordComfyFileOwner(file(name), who.userId ?? '', 'output');
  if (graph) {
    (await import('../sqlite/submitted-graphs')).recordSubmittedGraph({ promptId, graph });
  }
  (await import('../sqlite/gallery')).upsertGalleryEntries(who.userId ?? '', [
    {
      id: `entry-of-${name}`,
      promptId,
      prompt: 'a pier',
      status: 'completed',
      queuedAt: 1,
      completedAt: 2,
      comfyUrl: COMFY,
      images: [file(name)],
      ...row,
    } as never,
  ]);
  return { url: view(name), image: file(name), promptId, entryId: `entry-of-${name}` } as never;
}
const loads = (image: string) => ({ 1: { class_type: 'LoadImage', inputs: { image } } });

/** How the server can tell. */
const TOLD: Record<string, (who: Who) => Promise<never>> = {
  'the take named as its parent': who => older(who, { parentGalleryEntryId: 'the-take' }),
  'a film with the take among its shots': who =>
    older(who, { cutRecipe: { version: 1, shots: [{ entryId: 'the-take', url: view(TAKE) }] } }),
  'its graph loads the take by its name': who => older(who, {}, loads(`${TAKE} [output]`)),
  'its graph loads a copy with the take’s content': async who => {
    comfyFiles.set('old-copy.png', comfyFiles.get(TAKE)!);
    const owners = await import('../sqlite/comfy-file-owners');
    const { adultFileKey } = await import('../gallery/adult-check');
    owners.recordComfyFileOwner(file('old-copy.png', 'input'), who.userId ?? '', 'upload');
    owners.noteComfyInputSha(adultFileKey(file('old-copy.png', 'input'))!, sha('old-copy.png'));
    return older(who, {}, loads('old-copy.png'));
  },
  'two steps back': async who => {
    await older(who, { parentGalleryEntryId: 'the-take' }, undefined, 'between.png');
    return older(who, {}, loads('between.png [output]'));
  },
};

for (const mode of MODES) {
  describe(`an older result, told by the server's own rows (${mode})`, () => {
    for (const [how, make] of Object.entries(TOLD)) {
      for (const state of ['pending', 'withheld'] as const) {
        it(`${how}: free, then stays once the take is ${state}`, async () => {
          const who = userOf(mode);
          await pictureCheckAnswers();
          const made = await make(who);
          assert.deepEqual(await waysOut(who, made), EVERYWHERE, 'free before');
          withholdTake(who, true, [TAKE], state);
          assert.deepEqual(await waysOut(who, made), []);
          assert.equal(await usableInApp(who, view('older.png')), state === 'pending');
        });
      }

      it(`${how}: goes again once the take is let go, and nothing of it was stored`, async () => {
        const who = userOf(mode);
        await pictureCheckAnswers();
        const made = await make(who);
        await waysOut(who, made);
        const { ADULT_LINKS_KEY, readAdultHeldRegister } = await held();
        const { readKv } = await import('../sqlite/kv');
        const scope = who.userId ? `user:${who.userId}` : 'global';
        const links = JSON.stringify(readKv(scope, ADULT_LINKS_KEY));
        withholdTake(who, true, [TAKE], 'pending');
        assert.deepEqual(await waysOut(who, made), []);
        assert.equal(JSON.stringify(readKv(scope, ADULT_LINKS_KEY)), links);
        // (A film's shots are linked by its push already.)
        if (!how.startsWith('a film')) assert.ok(
          !Object.values(readAdultHeldRegister(who.userId).entries).some(record =>
            record.k.includes('e:entry-of-older.png')
          )
        );
        letGo(who);
        assert.deepEqual(await waysOut(who, made), EVERYWHERE);
      });
    }

    it('another picture’s result is not held with it', async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      const made = await older(who, {}, loads('something-else.png [output]'));
      withholdTake(who, true);
      assert.deepEqual(await waysOut(who, made), EVERYWHERE);
    });

    it('rows that aren’t known just now: everything waits', async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      await older(who);
      withholdTake(who, true);
      const { getStudioDb } = await import('../sqlite/studio-db');
      getStudioDb().exec('ALTER TABLE submitted_graphs RENAME TO moved');
      await forget();
      const { adultHeldIndexFor } = await import('../gallery/adult-held-server');
      const errors = console.error;
      console.error = () => undefined;
      try {
        assert.ok(adultHeldIndexFor(who.userId).unreadable);
      } finally {
        console.error = errors;
        getStudioDb().exec('ALTER TABLE moved RENAME TO submitted_graphs');
      }
    });
  });

  describe(`what the kept links tie to an old page pass (${mode})`, () => {
    /** A picture made from the take by a link of the server's own; the take: an old page pass. */
    async function tied(who: Who, serverSays: 'yes' | 'no') {
      const release = await import('./adult-release-server');
      const verdicts = await import('./server-verdict-server');
      release.resetAdultReleasesForTests();
      const made = await older(who);
      (await held()).recordAdultHeldDerived(who.userId, { url: view(TAKE) }, [file('older.png')]);
      withholdTake(who, true, [TAKE], 'passed');
      const reply = { confidence: 95, people: 1, youngestAge: serverSays === 'yes' ? 35 : 15 };
      verdicts.setServerGateAskForTests(
        async () =>
          ({ available: true, reply: { answer: serverSays, ...reply, bare: serverSays === 'no' ? 'yes' : 'no' } }) as never
      );
      // (The files' own checks ask the same model.)
      const untraced = await import('./untraced-file-check-server');
      const bare = serverSays === 'no' ? 'yes' : 'no';
      untraced.setUntracedCheckDepsForTests({
        classify: async () => ({ flag: 'clean', score: 0.01 }) as never,
        ask: async () =>
          ({ available: true, reply: { answer: serverSays, ...reply, bare } }) as never,
        askClip: async () => null,
        log: () => undefined,
      });
      return {
        made,
        settle: async () => {
          await release.adultReleasesIdle();
          await forget();
        },
        done: () => verdicts.setServerGateAskForTests(null),
      };
    }
    const film = async (who: Who) => {
      const { refuseUntracedWaitingShots } = await import('./untraced-egress-server');
      const { refuseHeldShotsFor } = await import('../gallery/adult-held-server');
      const shots = [{ url: view('older.png'), title: 'The shot' }];
      return (
        (await refuseUntracedWaitingShots(shots, { userId: who.userId }, 'film')) ??
        (await refuseHeldShotsFor(who.userId, shots, 'film'))
      );
    };

    it('the first try stays in, says why and that trying again may work; it goes once asked', async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      const { made, settle, done } = await tied(who, 'yes');
      try {
        const first = await film(who);
        assert.equal(first?.status, 409);
        const { error } = (await first!.json()) as { error: string };
        assert.match(error, /waiting for the server’s picture check/);
        assert.match(error, /trying again shortly may work/);
        assert.equal(await usableInApp(who, view('older.png')), true, 'usable meanwhile');
        await settle();
        assert.equal(await film(who), null, 'the first try had it asked');
        assert.deepEqual(await waysOut(who, made), EVERYWHERE);
      } finally {
        done();
      }
    });

    it('the server says no: it stays', async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      const { made, settle, done } = await tied(who, 'no');
      try {
        assert.equal((await film(who))?.status, 409);
        await settle();
        assert.deepEqual(await waysOut(who, made), []);
      } finally {
        done();
      }
    });
  });
}
