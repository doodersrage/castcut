/**
 * A picture made from a held one stays in the app, whichever name its graph loads it under and
 * whichever part of the server sends the graph: a copy in ComfyUI's input folder, the take itself,
 * a picture held by its own check. The result's own picture check reads it as CLEAN throughout, so
 * only the link to its source can keep it in.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  EVERYWHERE,
  MODES,
  SENDERS,
  TAKE,
  addSecond,
  carries,
  comfyFiles,
  fileTimes,
  failsOnce,
  holdHash,
  keepSmall,
  letGo,
  loadedBy,
  picture,
  pictureCheckAnswers,
  sealRound,
  setUpExits,
  shown,
  tryUpload,
  upload,
  usableInApp,
  userOf,
  view,
  waysOut,
  withholdTake,
  type Who,
} from './copies-of-held-harness';

setUpExits();

const take = () => comfyFiles.get(TAKE)!;
const UNNAMED = 'a copy with no source named';
/** How the take reaches a graph: the name it is loaded under. */
const NAMED: Record<string, (who: Who) => Promise<string>> = {
  'the take itself, by its output name': async () => `${TAKE} [output]`,
  'a copy that names its source': who => upload(who, 'copy.png', take(), view(TAKE)),
  'a cut-out of the take': who =>
    upload(who, 'cut-out.png', picture('a cut-out'), view(TAKE)),
};
const COPIES: typeof NAMED = {
  ...NAMED,
  [UNNAMED]: who => upload(who, 'copy.png', take()),
};

for (const mode of MODES) {
  for (const [sender, send] of Object.entries(SENDERS)) {
    describe(`${sender} (${mode})`, () => {
      for (const sealed of [true, false]) {
        const hold = sealed ? 'withheld' : 'withheld, by its name';
        for (const [copy, name] of Object.entries(sealed ? COPIES : NAMED)) {
          it(`${copy}, the take ${hold} before the job is sent: the result stays`, async () => {
            const who = userOf(mode);
            await pictureCheckAnswers();
            const image = await name(who);
            withholdTake(who, sealed);
            const made = await send(who, image);
            if (!made) return; // Nothing was sent: nothing can leave.
            assert.equal(loadedBy(made), image);
            assert.deepEqual(await waysOut(who, made), []);
          });

          it(`${copy}, the take ${hold} after the job was sent: the result stays`, async () => {
            const who = userOf(mode);
            await pictureCheckAnswers();
            const made = await send(who, await name(who), () => withholdTake(who, sealed));
            assert.ok(made);
            assert.deepEqual(await waysOut(who, made), []);
          });

          it(`${copy}, the take ${hold} after the result landed: the result stays`, async () => {
            const who = userOf(mode);
            await pictureCheckAnswers();
            const made = await send(who, await name(who));
            assert.ok(made);
            assert.deepEqual(await waysOut(who, made), EVERYWHERE, 'free before the hold');
            withholdTake(who, sealed);
            assert.deepEqual(await waysOut(who, made), []);
          });
        }
      }

      it('a copy with no source named, uploaded once the take is withheld: the result stays', async () => {
        const who = userOf(mode);
        await pictureCheckAnswers();
        withholdTake(who, true);
        const copy = await tryUpload(who, 'copy.png', take());
        if (copy.status !== 200) return;
        const made = await send(who, copy.name!);
        if (!made) return;
        assert.deepEqual(await waysOut(who, made), []);
      });

      it('an upload withheld by its own check: the result stays', async () => {
        const who = userOf(mode);
        await pictureCheckAnswers(carries('explicit'));
        const image = await upload(who, 'mine.png', picture('explicit'));
        const made = await send(who, image);
        if (!made) return;
        assert.deepEqual(await waysOut(who, made), []);
      });

      for (const [copy, name] of Object.entries(COPIES)) {
        it(`${copy}, the take waiting for its check: usable, stays, and goes once the take is let go`, async () => {
          const who = userOf(mode);
          await pictureCheckAnswers();
          withholdTake(who, true, [TAKE], 'pending');
          const made = await send(who, await name(who));
          assert.ok(made, 'a waiting picture may be worked with');
          assert.deepEqual(await waysOut(who, made), [], 'while it waits');
          assert.equal(await usableInApp(who, made.url), true);
          letGo(who);
          assert.deepEqual(await waysOut(who, made), EVERYWHERE, 'once it is let go');
        });

        it(`${copy}, the take clean: the result goes`, async () => {
          const who = userOf(mode);
          await pictureCheckAnswers();
          const made = await send(who, await name(who));
          assert.ok(made);
          assert.deepEqual(await waysOut(who, made), EVERYWHERE);
        });
      }
    });
  }

  describe(`a hold and its content hash (${mode})`, () => {
    for (const [sender, send] of Object.entries(SENDERS)) {
      it(`${sender}: ${UNNAMED}: the result stays`, async () => {
        const who = userOf(mode);
        await pictureCheckAnswers();
        withholdTake(who, false);
        const made = await send(who, await upload(who, 'copy.png', take()));
        assert.ok(made);
        await sealRound(who);
        assert.deepEqual(await waysOut(who, made), []);
      });
    }

    it("a page that names another picture, another take, or a file written since can't put a hash there", async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      withholdTake(who, false);
      comfyFiles.set('another.png', picture('another'));
      await sealRound(who, 'the-take', 'another.png');
      await sealRound(who, 'no-such-take', TAKE);
      fileTimes.set(TAKE, Date.now());
      await sealRound(who);
      fileTimes.clear();
      assert.equal(holdHash(who), undefined);
      await sealRound(who);
      const first = holdHash(who);
      assert.match(first ?? '', /^[0-9a-f]{64}$/);
      comfyFiles.set(TAKE, picture('other bytes under its name'));
      await sealRound(who);
      assert.equal(holdHash(who), first, 'a hash is never replaced');
    });
  });

  describe(`a withheld take with two pictures (${mode})`, () => {
    const SECOND = 'a-take-2.png';
    const second = {
      url: view(SECOND),
      image: { filename: SECOND, subfolder: '', type: 'output' },
      promptId: 'job-of-the-take',
    };
    const two = async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      addSecond(who, SECOND);
      return who;
    };

    it('its second picture stays, and is not shown, once the first has its hash', async () => {
      const who = await two();
      const stays = async (when: string) => {
        assert.equal((await shown(who, second.url)).status, 404, `${when}: in full`);
        assert.equal((await shown(who, second.url, true)).status, 404, `${when}: as a thumbnail`);
        assert.deepEqual(await waysOut(who, second), [], when);
      };
      withholdTake(who, false, [TAKE, SECOND]);
      await stays('before the seal round');
      await sealRound(who, 'the-take', TAKE, SECOND);
      assert.ok(holdHash(who));
      await stays('after it');
      withholdTake(who, true, [TAKE, SECOND]);
      await stays('after the next save');
      const { encodeFilmPlaylistServer } = await import('../video/server-encode');
      await assert.rejects(
        encodeFilmPlaylistServer(
          [{ url: second.url, title: 'shot', kind: 'still', holdSec: 1 } as never],
          { userId: who.userId } as never,
          'http://castcut.test'
        ),
        { name: 'ComfyFileRefused' }
      );
      // Written again since: which of the take's pictures it was can't be told, so it stays.
      comfyFiles.set(SECOND, picture('other bytes under its name'));
      await stays('written again since');
    });

    for (const [sender, send] of Object.entries(SENDERS)) {
      for (const state of ['withheld', 'pending'] as const) {
        it(`${sender}: a copy of its second picture, the take ${state}: the result stays, and goes with the take`, async () => {
          const who = await two();
          withholdTake(who, false, [TAKE, SECOND], state);
          const made = await send(who, await upload(who, 'copy.png', comfyFiles.get(SECOND)!));
          assert.ok(made);
          await sealRound(who, 'the-take', TAKE, SECOND);
          assert.deepEqual(await waysOut(who, made), []);
          const copy = await tryUpload(who, 'again.png', comfyFiles.get(SECOND)!);
          const again = copy.name ? await send(who, copy.name) : null;
          if (again) assert.deepEqual(await waysOut(who, again), [], 'one made after it');
          letGo(who);
          assert.deepEqual(await waysOut(who, made), EVERYWHERE, 'once the take is let go');
        });
      }
    }

    it('a copy of a small copy, of either picture: the result stays', async () => {
      const who = await two();
      const small = [await keepSmall(who, TAKE, 0), await keepSmall(who, SECOND, 1)];
      withholdTake(who, false, [TAKE, SECOND]);
      const made = [];
      for (const bytes of small) {
        made.push(await SENDERS['the queue'](who, await upload(who, 'copy.webp', bytes)));
      }
      await sealRound(who, 'the-take', TAKE, SECOND);
      for (const one of made) assert.deepEqual(await waysOut(who, one!), []);
    });

    it('ComfyUI fails on the second picture once: the take is asked about again, then linked', async () => {
      const who = await two();
      withholdTake(who, false, [TAKE, SECOND]);
      const made = await SENDERS['the queue'](
        who,
        await upload(who, 'copy.png', comfyFiles.get(SECOND)!)
      );
      failsOnce.add(SECOND);
      assert.deepEqual(await sealRound(who, 'the-take', TAKE, SECOND), {}, 'not answered');
      assert.ok(holdHash(who), 'what was read is kept');
      const again = await sealRound(who, 'the-take', TAKE, SECOND);
      assert.ok(again['the-take']);
      assert.deepEqual(await waysOut(who, made!), []);
    });

    it('its first picture is gone: the second is still told by its content', async () => {
      const who = await two();
      withholdTake(who, false, [TAKE, SECOND]);
      comfyFiles.delete(TAKE);
      const made = await SENDERS['the queue'](
        who,
        await upload(who, 'copy.png', comfyFiles.get(SECOND)!)
      );
      await sealRound(who, 'the-take', TAKE, SECOND);
      assert.equal(holdHash(who), undefined, "the hold's own hash is the first picture's only");
      assert.deepEqual(await waysOut(who, made!), []);
    });

    it('a second picture written since the mark is not taken for the held one', async () => {
      const who = await two();
      withholdTake(who, false, [TAKE, SECOND]);
      const other = picture('written since');
      comfyFiles.set(SECOND, other);
      fileTimes.set(SECOND, Date.now());
      await sealRound(who, 'the-take', TAKE, SECOND);
      fileTimes.clear();
      const made = await SENDERS['the queue'](who, await upload(who, 'copy.png', other));
      assert.deepEqual(await waysOut(who, made!), EVERYWHERE);
    });
  });

  describe(`an upload that names a withheld source (${mode})`, () => {
    for (const sealed of [true, false]) {
      for (const [what, bytes] of [
        ['a copy', take],
        ['a cut-out', () => picture('a cut-out')],
      ] as const) {
        it(`${what}, ${sealed ? 'with' : 'without'} a content hash: refused, and nothing is written`, async () => {
          const who = userOf(mode);
          await pictureCheckAnswers();
          withholdTake(who, sealed);
          const before = [...comfyFiles.keys()];
          const answer = await tryUpload(who, 'copy.png', bytes(), view(TAKE));
          assert.notEqual(answer.status, 200, 'refused');
          assert.ok(answer.error?.trim(), 'and says why');
          assert.deepEqual([...comfyFiles.keys()], before, 'nothing in ComfyUI');
        });
      }
    }
  });
}
