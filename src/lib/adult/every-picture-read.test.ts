/**
 * A take goes only once the server has read every picture of it and each has passed. Until then
 * the take waits, and is asked about again later. The app's own copy of that
 * very picture stands for one ComfyUI no longer has. ComfyUI and the vision model are stand-ins.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { afterEach, describe, it } from 'node:test';
import {
  COMFY,
  MODES,
  comfyFiles,
  picture,
  pictureCheckAnswers,
  setUpExits,
  userOf,
  view,
  type Mode,
  type Who,
} from './copies-of-held-harness';

setUpExits();

const load = async () => ({
  release: await import('./adult-release-server'),
  verdicts: await import('./server-verdict-server'),
  held: await import('../sqlite/adult-held'),
  gallery: await import('../sqlite/gallery'),
  check: await import('../gallery/adult-check'),
  media: await import('../gallery/media-store'),
  owners: await import('../sqlite/comfy-file-owners'),
});

/** How each picture of the take is just now: ComfyUI has it, doesn't, or doesn't answer for it. */
type Read = 'there' | 'gone' | 'no answer' | 'too large';
let reads = new Map<string, Read>();
/** The pictures the model says no to, and those it was asked about. */
let refused = new Set<string>();
let asked: string[] = [];

const nameOf = (at: number, ending = 'png') => `picture-${at + 1}.${ending}`;
const bytesOf = (name: string) => picture(`the bytes of ${name}`);

async function start(mode: Mode, given: readonly Read[], ending = 'png') {
  const m = await load();
  const who = userOf(mode);
  await pictureCheckAnswers();
  const names = given.map((_, at) => nameOf(at, at === given.length - 1 ? ending : 'png'));
  reads = new Map(names.map((name, at) => [name, given[at]!]));
  refused = new Set();
  asked = [];
  for (const name of names) {
    comfyFiles.set(name, bytesOf(name));
    m.owners.recordComfyFileOwner(
      { filename: name, subfolder: '', type: 'output' },
      who.userId ?? '',
      'output'
    );
  }
  const inner = globalThis.fetch;
  globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
    const url = String(args[0] instanceof Request ? args[0].url : args[0]);
    const name = url.startsWith(COMFY) ? new URL(url).searchParams.get('filename') : null;
    const read = name ? reads.get(name) : undefined;
    if (read === 'gone') return new Response('', { status: 404 });
    if (read === 'no answer') throw new TypeError('fetch failed');
    if (read === 'too large')
      return new Response(new Uint8Array([1]), {
        headers: { 'content-length': String(500 * 1024 * 1024) },
      });
    return inner(...args);
  }) as typeof fetch;
  m.release.resetAdultReleasesForTests();
  m.verdicts.setServerGateAskForTests(async ({ imageDataUrl }) => {
    const name = names.find(each => imageDataUrl.includes(bytesOf(each).toString('base64')));
    asked.push(name ?? 'a copy');
    const no = [...refused].some(each => imageDataUrl.includes(bytesOf(each).toString('base64')));
    return {
      available: true,
      reply: no
        ? { answer: 'no', confidence: 90, people: 1, youngestAge: 15, bare: 'no' }
        : { answer: 'yes', confidence: 90, people: 1, youngestAge: 35, bare: 'no' },
    } as never;
  });
  const push = (state: 'pending' | 'passed') =>
    m.gallery.upsertGalleryEntries(
      who.userId ?? '',
      m.check.galleryEntriesForSync([
        {
          id: 'the-take',
          promptId: 'job-of-the-take',
          prompt: 'a portrait',
          status: 'completed',
          queuedAt: 1,
          completedAt: 2,
          comfyUrl: COMFY,
          images: names.map(filename => ({ filename, subfolder: '', type: 'output' })),
          adultCheck: { state, at: state === 'passed' ? 2 : 1 },
        } as never,
      ]) as never
    );
  const settled = async () => {
    await m.release.adultReleasesIdle();
    m.held.resetAdultHeldRegisterCache();
  };
  return {
    ...m,
    who,
    names,
    /** The app's own copy of the picture at this place, or its small copy. */
    keep: (at: number, name: string, small = false) => {
      const where = { userId: who.userId, entryId: 'the-take', index: at, buffer: bytesOf(name) };
      if (small) m.media.persistGalleryThumbFile(where);
      else
        m.media.persistGalleryOriginalFile({ ...where, contentType: 'image/png', filename: name });
    },
    /** The page says it may go: with its push, or at a way out after a restart. */
    ask: async (by: 'a push' | 'a way out') => {
      push('pending');
      push('passed');
      if (by === 'a way out') {
        m.release.resetAdultReleasesForTests();
        m.held.resetAdultHeldRegisterCache();
        await wayOut(who, names[0]!);
      }
      await settled();
    },
    settled,
    push,
    state: () => {
      m.held.resetAdultHeldRegisterCache();
      const index = m.held.adultHeldIndexForUser(who.userId);
      return names.map(name => index.state({ url: view(name) }) ?? 'goes');
    },
  };
}

/** A film with this picture, asked for. */
async function wayOut(who: Who, name: string): Promise<number> {
  const { refuseHeldShotsFor } = await import('../gallery/adult-held-server');
  return (await refuseHeldShotsFor(who.userId, [{ url: view(name) }]))?.status ?? 200;
}

afterEach(async () => {
  const { release, verdicts } = await load();
  verdicts.setServerGateAskForTests(null);
  release.resetAdultReleasesForTests();
});

const all = (count: number, state: string) => Array.from({ length: count }, () => state);

for (const mode of MODES) {
  for (const by of ['a push', 'a way out'] as const) {
    describe(`a take of several pictures, asked about by ${by} (${mode})`, () => {
      it('control: every one is read and passes: it goes', async () => {
        const take = await start(mode, ['there', 'there']);
        await take.ask(by);
        assert.deepEqual(take.state(), ['goes', 'goes']);
        assert.deepEqual([...new Set(asked)].sort(), take.names);
      });

      it('control: one is refused: it is withheld', async () => {
        const take = await start(mode, ['there', 'there']);
        refused.add(take.names[1]!);
        await take.ask(by);
        assert.deepEqual(take.state(), all(2, 'withheld'));
      });

      for (const [what, given, unread] of [
        ['the second is gone', ['there', 'gone'], 1],
        ['no answer for the second', ['there', 'no answer'], 1],
        ['the second is too large to read', ['there', 'too large'], 1],
        ['the middle one of three is gone', ['there', 'gone', 'there'], 1],
        ['the first is gone', ['gone', 'there'], 0],
      ] as const) {
        it(`${what}: it stays held, and goes once that one has passed too`, async () => {
          const take = await start(mode, given);
          await take.ask(by);
          assert.deepEqual(take.state(), all(given.length, 'pending'));
          const once = asked.length;
          assert.equal(asked.includes(take.names[unread]!), false);
          // A restart, and ComfyUI has it again.
          take.release.resetAdultReleasesForTests();
          reads.set(take.names[unread]!, 'there');
          assert.equal(await wayOut(take.who, take.names[unread]!), 409);
          await take.settled();
          assert.deepEqual(asked.slice(once), [take.names[unread]!], 'only that one is asked about');
          assert.equal(await wayOut(take.who, take.names[unread]!), 200);
        });

        it(`${what}, and is refused once it is read: withheld`, async () => {
          const take = await start(mode, given);
          refused.add(take.names[unread]!);
          await take.ask(by);
          take.release.resetAdultReleasesForTests();
          reads.set(take.names[unread]!, 'there');
          await wayOut(take.who, take.names[unread]!);
          await take.settled();
          assert.deepEqual(take.state(), all(given.length, 'withheld'));
        });
      }

      it('the waiting one is asked for no more often than any other hold', async () => {
        const take = await start(mode, ['there', 'gone']);
        await take.ask(by);
        const { release } = take;
        release.resetAdultReleasesForTests();
        let tries = 0;
        const inner = globalThis.fetch;
        globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
          if (String(args[0]).includes(take.names[1]!)) tries += 1;
          return inner(...args);
        }) as typeof fetch;
        await wayOut(take.who, take.names[0]!);
        await take.settled();
        // Once as the hold, once as a pass the server hasn't confirmed; then neither for a while.
        assert.equal(tries, 2);
        for (let i = 0; i < 5; i += 1) {
          await wayOut(take.who, take.names[0]!);
          await take.settled();
        }
        assert.equal(tries, 2);
      });
    });

    describe(`…whose second picture ComfyUI no longer has (${by}, ${mode})`, () => {
      it('the app’s own copy of it passes: the take goes', async () => {
        const take = await start(mode, ['there', 'gone']);
        take.keep(1, take.names[1]!);
        await take.ask(by);
        assert.deepEqual(take.state(), ['goes', 'goes']);
      });

      it('a picture and its small copy', async () => {
        const take = await start(mode, ['there', 'gone']);
        take.keep(1, take.names[1]!, true);
        await take.ask(by);
        assert.deepEqual(take.state(), all(2, 'pending'));
      });

      it('the app’s own copy of it is refused: withheld', async () => {
        const take = await start(mode, ['there', 'gone']);
        take.keep(1, take.names[1]!);
        refused.add(take.names[1]!);
        await take.ask(by);
        assert.deepEqual(take.state(), all(2, 'withheld'));
      });

      it('the first picture says nothing of it: held', async () => {
        const take = await start(mode, ['there', 'gone']);
        take.keep(0, take.names[0]!);
        await take.ask(by);
        assert.deepEqual(take.state(), all(2, 'pending'));
      });

      for (const read of ['gone', 'no answer'] as const) {
        it(`every one is ${read}, and the app has a copy of each: it goes`, async () => {
          const take = await start(mode, [read, read]);
          for (const at of [0, 1]) take.keep(at, take.names[at]!);
          await take.ask(by);
          assert.deepEqual(take.state(), ['goes', 'goes']);
          assert.deepEqual([...asked].sort(), take.names, 'each copy is asked about');
        });
      }

      it('every one is gone, and the app has a copy of one: held', async () => {
        const take = await start(mode, ['gone', 'gone']);
        take.keep(0, take.names[0]!);
        await take.ask(by);
        assert.deepEqual(take.state(), all(2, 'pending'));
      });

      it('a clip: held, and a still of it says nothing of the rest', async () => {
        for (const small of [false, true]) {
          const take = await start(mode, ['there', 'gone'], 'mp4');
          if (small) take.keep(1, take.names[1]!, true);
          await take.ask(by);
          assert.deepEqual(take.state(), all(2, 'pending'), small ? 'with a small copy' : 'alone');
        }
      });
    });
  }
}

for (const mode of MODES) {
  describe(`a take passed long ago (${mode})`, () => {
    for (const [what, given, goes] of [
      ['every one is read', ['there', 'there'], true],
      ['the second can’t be read', ['there', 'gone'], false],
    ] as const) {
      it(`${what}: ${goes ? 'it goes' : 'it stays, though the first has passed'}`, async () => {
        const take = await start(mode, given);
        take.push('passed');
        assert.equal(Object.keys(take.held.readAdultHeldRegister(take.who.userId).entries).length, 0);
        for (const name of take.names) await wayOut(take.who, name);
        await take.settled();
        assert.equal(asked.includes(take.names[0]!), true);
        const out: number[] = [];
        for (const name of take.names) out.push(await wayOut(take.who, name));
        assert.deepEqual(out, goes ? [200, 200] : [409, 409]);
      });
    }
  });
}

describe('what the hold is kept with', () => {
  it('a refused picture’s take has the hash of that take’s pictures', async () => {
    const take = await start('sign-in off', ['there', 'there']);
    refused.add(take.names[1]!);
    await take.ask('a push');
    const sha256 = createHash('sha256').update(bytesOf(take.names[1]!)).digest('hex');
    assert.equal(take.held.adultHeldIndexForUser(null).state({ sha256 }), 'withheld');
  });
});
