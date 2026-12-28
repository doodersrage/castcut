/**
 * A ComfyUI file made from another, and the answers about both: each source its link names is asked
 * about.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';


import { adultFileKey } from '../gallery/adult-check';
import {
  carries,
  comfyFiles,
  leavesBy,
  picture,
  pictureCheckAnswers,
  setUpExits,
  signIn,
  tenMinutesLater,
  userOf,
  view,
  type Mode,
  type Who,
} from './copies-of-held-harness';

setUpExits();

const ALL = ['page', 'film', 'zip', 'cloud', 'review', 'backup', 'bundle'];
const MODES: Mode[] = ['sign-in off', 'sign-in on'];
const file = (name: string) => ({ filename: name, subfolder: '', type: 'output' });
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const shaOf = (name: string) => sha(comfyFiles.get(name)!);

const load = async () => ({
  held: await import('../sqlite/adult-held'),
  owners: await import('../sqlite/comfy-file-owners'),
  gallery: await import('../sqlite/gallery'),
  untraced: await import('./untraced-file-check-server'),
  egress: await import('./untraced-egress-server'),
});

/** A picture of a job this user queued. */
async function made(owner: string | null, name: string, text = name): Promise<void> {
  comfyFiles.set(name, picture(text));
  const job = { promptId: `job-of-${name}` };
  (await load()).owners.recordComfyFileOwner(file(name), owner ?? '', 'output', job);
}
type Source = { url?: string; entryId?: string; sha256?: string };
/** `name` is linked to its source. `addresses`: those kept with the link (not given: its own). */
async function from(who: Who, name: string, source: Source, addresses?: string[]) {
  (await load()).held.recordAdultHeldDerived(who.userId, source, [file(name)], addresses);
}
/** A Gallery row that lists this file. */
async function row(owner: string | null, id: string, name: string): Promise<void> {
  (await load()).gallery.upsertGalleryEntries(owner ?? '', [
    {
      id,
      promptId: `job-of-${name}`,
      prompt: 'a room',
      status: 'completed',
      queuedAt: 1,
      images: [file(name)],
    } as never,
  ]);
}
/** Asked for until every check it starts has run: its first check, and those of its sources. */
async function inTheEnd(who: Who, name: string): Promise<string[]> {
  for (let round = 0; round < 2; round += 1) {
    await leavesBy(who, view(name));
    await (await load()).untraced.untracedChecksIdle();
  }
  return leavesBy(who, view(name));
}
/** ComfyUI can't be reached for this file. The way back is returned. */
function outOfReach(name: string): () => void {
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    if (url.searchParams.get('filename') === name) throw new TypeError('fetch failed');
    return real(input, init);
  }) as typeof fetch;
  return () => {
    globalThis.fetch = real;
  };
}
/** The picture check reads every picture as clean; the full check answers this, and is counted. */
async function fullCheckSays(answer: 'yes' | 'no' | null): Promise<{ about: (hash: string) => boolean }> {
  const asked = new Set<string>();
  (await load()).untraced.setUntracedCheckDepsForTests({
    classify: async () => ({ flag: 'clean', score: 0.01 }) as never,
    ask: async image => {
      asked.add(sha(Buffer.from(image.split(',')[1]!, 'base64')));
      if (!answer) return { available: false } as never;
      const youngestAge = answer === 'yes' ? 35 : 15;
      const reply = { answer, confidence: 90, people: 1, youngestAge, bare: 'no' };
      return { available: true, reply } as never;
    },
    askClip: async () => null,
    passes: said => (said as { answer?: string } | null)?.answer === 'yes',
    log: () => undefined,
  });
  return { about: hash => asked.has(hash) };
}
const needsFull = async (name: string) =>
  (await load()).held.markAdultFileFullCheck(file(name));

for (const mode of MODES) {
  describe(`what a file was made from, ${mode}`, () => {
    /** A cut of a wide. `addresses`: those its link keeps. */
    const cut = async (addresses?: string[], known = false) => {
      const who = userOf(mode);
      await made(who.userId, 'wide.png', 'the wide');
      await made(who.userId, 'cut.png', 'the cut');
      const sha256 = known ? { sha256: shaOf('wide.png') } : {};
      await from(who, 'cut.png', { url: view('wide.png'), ...sha256 }, addresses);
      return who;
    };
    /** wide, cut, and the cut with its face finished. */
    const finished = async () => {
      const who = await cut();
      await made(who.userId, 'finished.png', 'the finished');
      await from(who, 'finished.png', { url: view('cut.png') });
      return who;
    };

    it('the cut is asked for first, the wide is refused', async () => {
      const who = await cut();
      await pictureCheckAnswers(carries('the wide'));
      assert.deepEqual(await inTheEnd(who, 'cut.png'), []);
    });
    it('the wide is asked for first, and refused', async () => {
      const who = await cut();
      await pictureCheckAnswers(carries('the wide'));
      assert.deepEqual(await inTheEnd(who, 'wide.png'), []);
      assert.deepEqual(await inTheEnd(who, 'cut.png'), []);
    });
    it('both pass', async () => {
      const who = await cut();
      assert.deepEqual(await leavesBy(who, view('cut.png')), []);
      await pictureCheckAnswers();
      assert.deepEqual(await inTheEnd(who, 'cut.png'), ALL);
    });
    it('the wide passes, the cut is refused', async () => {
      const who = await cut();
      await pictureCheckAnswers(carries('the cut'));
      assert.deepEqual(await inTheEnd(who, 'cut.png'), []);
      assert.deepEqual(await inTheEnd(who, 'wide.png'), ALL);
    });

    for (const [when, known] of [
      ['before', false],
      ['before', true],
      ['after', false],
      ['after', true],
    ] as const) {
      for (const gone of [false, true]) {
        const how = `${known ? 'its content known' : 'by its name'}${gone ? ', gone since' : ''}`;
        it(`an answer about its wide, from ${when} the link (${how})`, async () => {
          const who = userOf(mode);
          await made(who.userId, 'wide.png', 'the wide');
          await made(who.userId, 'cut.png', 'the cut');
          const sha256 = shaOf('wide.png');
          const { owners } = await load();
          const no = () =>
            owners.writeComfyFileCheck(
              adultFileKey(file('wide.png'))!,
              sha256,
              'withheld',
              'said no'
            );
          if (when === 'before') no();
          await from(who, 'cut.png', { url: view('wide.png'), ...(known ? { sha256 } : {}) });
          if (when === 'after') no();
          if (gone) comfyFiles.delete('wide.png');
          await pictureCheckAnswers();
          assert.deepEqual(await inTheEnd(who, 'cut.png'), []);
        });
      }
    }

    it('its wide is gone', async () => {
      const who = await cut();
      await pictureCheckAnswers();
      comfyFiles.delete('wide.png');
      assert.deepEqual(await inTheEnd(who, 'cut.png'), ALL);
      const { held } = await load();
      held.recordAdultHeldFile(who.userId, 'the-wide', { file: file('wide.png') }, 'withheld');
      assert.deepEqual(await leavesBy(who, view('cut.png')), []);
    });
    for (const answer of ['yes', 'no'] as const) {
      it(`its wide is gone, the full check (${answer})`, async () => {
        const who = await cut();
        const check = await fullCheckSays(answer);
        await needsFull('wide.png');
        comfyFiles.delete('wide.png');
        assert.deepEqual(await inTheEnd(who, 'cut.png'), answer === 'yes' ? ALL : []);
        assert.equal(check.about(shaOf('cut.png')), true);
      });
    }

    it('its wide can’t be reached, and then it can', async () => {
      const who = await cut();
      await pictureCheckAnswers();
      const back = outOfReach('wide.png');
      assert.deepEqual(await inTheEnd(who, 'cut.png'), []);
      const { egress } = await load();
      const asker = { userId: who.userId };
      const refused = await egress.refuseUntracedWaitingShots([{ url: view('cut.png') }], asker);
      const body = (await refused!.json()) as { error?: string };
      assert.equal(String(body.error).includes(egress.SOURCE_UNREAD_NOTE), true);
      back();
      assert.deepEqual(await inTheEnd(who, 'cut.png'), ALL);
    });
    for (const full of [false, true]) {
      it(`its wide passed, and can’t be reached now${full ? ' (the full check)' : ''}`, async () => {
        const who = await cut(undefined, true);
        if (full) await needsFull('wide.png');
        await fullCheckSays('yes');
        assert.deepEqual(await inTheEnd(who, 'wide.png'), ALL);
        outOfReach('wide.png');
        assert.deepEqual(await inTheEnd(who, 'cut.png'), ALL);
      });
    }
    it('its wide needs the full check, and can’t be reached', async () => {
      const who = await cut(undefined, true);
      await pictureCheckAnswers();
      assert.deepEqual(await inTheEnd(who, 'wide.png'), ALL);
      // On record: its picture read alone.
      const { getStudioDb } = await import('../sqlite/studio-db');
      getStudioDb().exec("DELETE FROM comfy_file_checks WHERE file_key LIKE 'gate:%'");
      await needsFull('wide.png');
      outOfReach('wide.png');
      assert.deepEqual(await inTheEnd(who, 'cut.png'), []);
    });

    it('two steps, the last asked for first, the wide refused', async () => {
      const who = await finished();
      await pictureCheckAnswers(carries('the wide'));
      assert.deepEqual(await inTheEnd(who, 'finished.png'), []);
    });
    it('two steps, all pass', async () => {
      const who = await finished();
      await pictureCheckAnswers();
      assert.deepEqual(await inTheEnd(who, 'finished.png'), ALL);
    });
    it('two steps, both gone, the full check', async () => {
      const who = await finished();
      const check = await fullCheckSays('no');
      await needsFull('wide.png');
      comfyFiles.delete('wide.png');
      comfyFiles.delete('cut.png');
      assert.deepEqual(await inTheEnd(who, 'finished.png'), []);
      assert.equal(check.about(shaOf('finished.png')), true);
    });
    it('two that name each other, both pass', async () => {
      const who = await cut();
      await from(who, 'wide.png', { url: view('cut.png') });
      await pictureCheckAnswers();
      assert.deepEqual(await inTheEnd(who, 'cut.png'), ALL);
    });
    it('two that name each other, one refused', async () => {
      const who = await cut();
      await from(who, 'wide.png', { url: view('cut.png') });
      await pictureCheckAnswers(carries('the wide'));
      assert.deepEqual(await inTheEnd(who, 'cut.png'), []);
      assert.deepEqual(await inTheEnd(who, 'wide.png'), []);
    });
    it('a very long chain', async () => {
      const who = userOf(mode);
      for (let at = 0; at <= 36; at += 1) {
        await made(who.userId, `step-${at}.png`);
        if (at > 0) await from(who, `step-${at}.png`, { url: view(`step-${at - 1}.png`) });
      }
      await pictureCheckAnswers();
      const { egress, untraced } = await load();
      const ask = () => egress.untracedAddressLeaving(view('step-36.png'), { userId: who.userId });
      await ask();
      await untraced.untracedChecksIdle();
      assert.equal(await ask(), 'waiting');
    });

    describe('a link without an address', () => {
      for (const by of ['row', 'entry'] as const) {
        /** A cut and its wide. `known`: the link has the wide's content. */
        const old = async (known: boolean) => {
          const who = userOf(mode);
          await made(who.userId, 'wide.png', 'the wide');
          await made(who.userId, 'cut.png', 'the cut');
          await row(who.userId, 'the-wide', 'wide.png');
          const source = by === 'row' ? { url: view('wide.png') } : { entryId: 'the-wide' };
          const sha256 = known ? { sha256: shaOf('wide.png') } : {};
          await from(who, 'cut.png', { ...source, ...sha256 }, []);
          return who;
        };
        it(`by its ${by}: the wide is refused`, async () => {
          const who = await old(false);
          await pictureCheckAnswers(carries('the wide'));
          assert.deepEqual(await inTheEnd(who, 'cut.png'), []);
        });
        it(`by its ${by}: the same picture`, async () => {
          const who = await old(true);
          await needsFull('wide.png');
          const check = await fullCheckSays('yes');
          assert.deepEqual(await inTheEnd(who, 'cut.png'), ALL);
          assert.equal(check.about(shaOf('wide.png')), true);
          // Made from one that needs the full check, it has that check too.
          assert.equal(check.about(shaOf('cut.png')), true);
        });
        it(`by its ${by}: two pictures, one name`, async () => {
          const who = await old(true);
          const then = shaOf('wide.png');
          comfyFiles.set('wide.png', picture('another'));
          const { held } = await load();
          await needsFull('wide.png');
          // Its own full check starts at the first try, and it waits for that.
          const none = await fullCheckSays(null);
          assert.deepEqual(await inTheEnd(who, 'cut.png'), []);
          assert.equal(none.about(shaOf('cut.png')), true);
          const check = await fullCheckSays('yes');
          await tenMinutesLater();
          assert.deepEqual(await inTheEnd(who, 'cut.png'), ALL);
          assert.equal(check.about(shaOf('cut.png')), true);
          const wide = { file: file('elsewhere.png'), sha256: then };
          held.recordAdultHeldFile(who.userId, 'the-wide-then', wide, 'withheld');
          assert.deepEqual(await leavesBy(who, view('cut.png')), []);
        });
        it(`by its ${by}: a link without a hash, a yes`, async () => {
          const who = await old(false);
          comfyFiles.set('wide.png', picture('another'));
          await pictureCheckAnswers();
          assert.deepEqual(await inTheEnd(who, 'cut.png'), ALL);
        });
        it(`by its ${by}: a link without a hash, a no`, async () => {
          const who = await old(false);
          comfyFiles.set('wide.png', picture('another'));
          await pictureCheckAnswers(carries('another'));
          assert.deepEqual(await inTheEnd(who, 'cut.png'), []);
        });
      }
      it('a link without a place', async () => {
        const who = await cut([]);
        await pictureCheckAnswers();
        assert.deepEqual(await inTheEnd(who, 'cut.png'), ALL);
      });
      it('a link without a place, the full check', async () => {
        const who = await cut([]);
        const check = await fullCheckSays('no');
        await needsFull('wide.png');
        assert.deepEqual(await inTheEnd(who, 'cut.png'), []);
        assert.equal(check.about(shaOf('cut.png')), true);
      });
    });

    it('a new link keeps where its source is', async () => {
      const who = await cut();
      const { held } = await load();
      const links = held.adultFileSources(who.userId, view('cut.png'));
      assert.deepEqual(links.flatMap(link => link.addresses), [view('wide.png')]);
    });
  });
}

for (const mode of MODES) {
  describe(`the kept copy of a take, by what its file was made from, ${mode}`, () => {
    /** A take's kept copy, its file the cut of a wide. Only the copy is asked for, not the file. */
    const kept = async (link = true) => {
      const who = userOf(mode);
      await made(who.userId, 'wide.png', 'the wide');
      await made(who.userId, 'cut.png', 'the cut');
      const sha256 = shaOf('wide.png');
      if (link) await from(who, 'cut.png', { url: view('wide.png'), sha256 });
      await row(who.userId, 'the-cut', 'cut.png');
      const { persistGalleryOriginalFile } = await import('../gallery/media-store');
      const buffer = comfyFiles.get('cut.png')!;
      persistGalleryOriginalFile({ userId: who.userId, entryId: 'the-cut', index: 0, buffer });
      const ways = async () => {
        const ask = () => leavesBy(who, '/api/gallery/media/the-cut?variant=original', 'the-cut');
        for (let round = 0; round < 2; round += 1) {
          await ask();
          await (await load()).untraced.untracedChecksIdle();
        }
        return ask();
      };
      return { who, sha256, ways };
    };
    it('its wide is refused', async () => {
      const { ways } = await kept();
      await pictureCheckAnswers(carries('the wide'));
      assert.deepEqual(await ways(), []);
    });
    it('its wide passes', async () => {
      const { ways } = await kept();
      await pictureCheckAnswers();
      assert.deepEqual(await ways(), ALL);
    });
    it('a link that names nothing', async () => {
      const { ways } = await kept(false);
      await pictureCheckAnswers();
      assert.deepEqual(await ways(), ALL);
    });
    it('an answer about its wide', async () => {
      const { sha256, ways } = await kept();
      const key = adultFileKey(file('wide.png'))!;
      (await load()).owners.writeComfyFileCheck(key, sha256, 'withheld', 'said no');
      await pictureCheckAnswers();
      assert.deepEqual(await ways(), []);
    });
    it('its wide is gone', async () => {
      const { ways } = await kept();
      comfyFiles.delete('wide.png');
      await pictureCheckAnswers();
      assert.deepEqual(await ways(), ALL);
    });
    for (const answer of ['yes', 'no'] as const) {
      it(`its wide is gone, the full check (${answer})`, async () => {
        const { ways } = await kept();
        const check = await fullCheckSays(answer);
        await needsFull('wide.png');
        comfyFiles.delete('wide.png');
        assert.deepEqual(await ways(), answer === 'yes' ? ALL : []);
        assert.equal(check.about(shaOf('cut.png')), true);
      });
    }
    it('its wide can’t be reached, then it can, then it can’t', async () => {
      const { ways } = await kept();
      await pictureCheckAnswers();
      const back = outOfReach('wide.png');
      assert.deepEqual(await ways(), []);
      back();
      assert.deepEqual(await ways(), ALL);
      outOfReach('wide.png');
      assert.deepEqual(await ways(), ALL);
    });
  });
}

describe('what a file was made from is another account’s', () => {
  const cutOfBobs = async () => {
    const who = userOf('sign-in on');
    signIn('bob');
    await made('bob', 'wide.png', 'the wide');
    await made(who.userId, 'cut.png', 'the cut');
    await from(who, 'cut.png', { url: view('wide.png') });
    return who;
  };
  const said = async (who: Who) =>
    (await load()).egress.untracedAddressLeaving(view('cut.png'), { userId: who.userId });

  it('both pass', async () => {
    const who = await cutOfBobs();
    assert.deepEqual(await leavesBy(who, view('cut.png')), []);
    await pictureCheckAnswers();
    assert.deepEqual(await inTheEnd(who, 'cut.png'), ALL);
  });
  it('the other account’s is refused', async () => {
    const who = await cutOfBobs();
    await pictureCheckAnswers(carries('the wide'));
    assert.deepEqual(await inTheEnd(who, 'cut.png'), []);
  });
  it('the other account’s is held', async () => {
    const who = await cutOfBobs();
    await pictureCheckAnswers();
    const wide = { file: file('wide.png'), sha256: shaOf('wide.png') };
    (await load()).held.recordAdultHeldFile('bob', 'bobs-wide', wide, 'withheld');
    assert.deepEqual(await inTheEnd(who, 'cut.png'), []);
    assert.equal(await said(who), 'waiting');
  });
  it('the other account’s is refused by its own check', async () => {
    const who = await cutOfBobs();
    await pictureCheckAnswers(carries('the wide'));
    await inTheEnd(who, 'cut.png');
    const { POST } = await import('../../app/api/adult-check/held/route');
    const answer = await POST(
      new Request('http://castcut.test/api/adult-check/held', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: who.cookie! },
        body: JSON.stringify({ urls: [view('cut.png')] }),
      })
    );
    const body = await answer.text();
    assert.deepEqual(
      (JSON.parse(body) as { held: { url: string }[] }).held.map(each => each.url),
      [view('cut.png')]
    );
    const { egress } = await load();
    const { refuseHeldShotsFor } = await import('../gallery/adult-held-server');
    const shots = [{ url: view('cut.png') }];
    const refused =
      (await egress.refuseUntracedWaitingShots(shots, { userId: who.userId })) ??
      (await refuseHeldShotsFor(who.userId, shots, 'film'));
    const all = body + (await refused!.text());
    assert.equal(/bob|wide/i.test(all), false);
  });
  it('the other account is gone', async () => {
    const who = await cutOfBobs();
    (await import('../auth/store')).deleteUser('bob');
    await pictureCheckAnswers(carries('the wide'));
    assert.deepEqual(await inTheEnd(who, 'cut.png'), []);
  });
  it('it was made from one that is refused', async () => {
    const who = await cutOfBobs();
    await made('bob', 'first.png', 'the first');
    await from({ userId: 'bob' }, 'wide.png', { url: view('first.png') });
    await pictureCheckAnswers(carries('the first'));
    assert.deepEqual(await inTheEnd(who, 'cut.png'), []);
  });
  it('a row of another account', async () => {
    const who = userOf('sign-in on');
    signIn('bob');
    await made(who.userId, 'wide.png', 'the wide');
    await made(who.userId, 'cut.png', 'the cut');
    await row('bob', 'bobs-row', 'wide.png');
    await from(who, 'cut.png', { url: view('wide.png') }, []);
    const [link] = (await load()).held.adultFileSources(who.userId, view('cut.png'));
    assert.deepEqual(link!.files.map(each => each.address), [undefined]);
  });
});
