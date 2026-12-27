/**
 * A page asks about a file that waits for the server's own picture check (/api/adult-check/held):
 * the check starts again once its time has come, as the file's next way out would start it. So it
 * does when a finished film with the file is downloaded, or its review link is made or opened. The
 * real routes; ComfyUI and the checks are stand-ins.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  COMFY,
  MODES,
  comfyFiles,
  leavesBy,
  picture,
  setUpExits,
  signIn,
  userOf,
  view,
  type Who,
} from './copies-of-held-harness';
import { UNTRACED_RETRY_AFTER_MS } from './untraced-waiting';

setUpExits();

const load = async () => ({
  untraced: await import('./untraced-file-check-server'),
  again: await import('./waiting-check-again-server'),
  route: await import('../../app/api/adult-check/held/route'),
  gallery: await import('../sqlite/gallery'),
  check: await import('../gallery/adult-check'),
  owners: await import('../sqlite/comfy-file-owners'),
  held: await import('../sqlite/adult-held'),
  heldServer: await import('../gallery/adult-held-server'),
  egress: await import('./untraced-egress-server'),
  reviews: await import('../film/review-store'),
  share: await import('../../app/api/film/review/route'),
  link: await import('../../app/api/review/[token]/route'),
  video: await import('../../app/api/review/[token]/video/route'),
  media: await import('../gallery/media-store'),
  persist: await import('../../app/api/gallery/media/persist/route'),
  files: await import('../comfyui/file-owner-server'),
});
let m: Awaited<ReturnType<typeof load>>;
type Says = 'yes' | 'no' | 'nobody' | null;
let says: Says = null;
/** Pictures put to the model, and files read from ComfyUI. */
let asked = 0;
let read: string[] = [];
const realNow = Date.now;
const realFetch = globalThis.fetch;
const MIN = 60_000;
const passes = (ms: number) => {
  const now = Date.now();
  Date.now = () => now + ms;
};

beforeEach(async () => {
  m = await load();
  m.again.resetWaitingCheckTries();
  m.egress.resetUntracedReviewAnswersForTests();
  [says, asked, read] = [null, 0, []];
  const fetchNow = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes('/view?')) read.push(new URL(url).searchParams.get('filename') ?? '');
    return fetchNow(input, init);
  }) as typeof fetch;
  m.untraced.setUntracedCheckDepsForTests({
    classify: async () => ({ flag: 'adult', score: 0.99 }) as never,
    ask: async () => {
      asked += 1;
      if (!says) return { available: false, reply: null } as never;
      const people = says === 'nobody' ? 0 : 1;
      const youngestAge = says === 'yes' ? 30 : undefined;
      const answer = says === 'no' ? 'no' : 'yes';
      return {
        available: true,
        reply: { answer, confidence: 95, people, bare: 'no', ...(youngestAge ? { youngestAge } : {}) },
      } as never;
    },
    askClip: async () => null,
    log: () => undefined,
  });
});
afterEach(() => {
  Date.now = realNow;
  globalThis.fetch = realFetch;
});

/** A job's still, asked for once (a film) while the model gave no answer: it waits. */
async function waiting(who: Who, name: string) {
  comfyFiles.set(name, picture(`the bytes of ${name}`));
  const image = { filename: name, subfolder: '', type: 'output' };
  const row = {
    id: `row-${name}`,
    promptId: `job-${name}`,
    prompt: 'a portrait in a garden',
    status: 'completed',
    queuedAt: 1,
    completedAt: 2,
    comfyUrl: COMFY,
    images: [image],
  };
  m.gallery.upsertGalleryEntries(
    who.userId ?? '',
    m.check.galleryEntriesForSync([row as never]) as never
  );
  m.owners.recordComfyFileOwner(image, who.userId ?? '', 'output', { promptId: row.promptId });
  await leavesBy(who, view(name));
  await settled();
  [asked, read] = [0, []];
}
async function settled() {
  for (let i = 0; i < 5; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 10));
    await m.untraced.untracedChecksIdle();
  }
}
/** What /held says of these to this account, and then all it started. */
async function held(who: Who, ...names: string[]) {
  const answer = await m.route.POST(
    new Request('http://castcut.test/api/adult-check/held', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(who.cookie ? { cookie: who.cookie } : {}) },
      body: JSON.stringify({ urls: names.map(name => view(name)) }),
    })
  );
  const body = (await answer.json()) as { held: { url: string; why?: string }[] };
  await settled();
  return body.held.map(item => item.url);
}

for (const mode of MODES) {
  describe(`a page asks about a file that waits (${mode})`, () => {
    it('the model answers again: the check is started, the answer to the page is as before, and the next is clear', async () => {
      const who = userOf(mode);
      await waiting(who, 'one.png');
      says = 'yes';
      passes(UNTRACED_RETRY_AFTER_MS + 1000);
      assert.deepEqual(await held(who, 'one.png'), [view('one.png')]);
      assert.deepEqual([asked, read.length > 0], [1, true]);
      assert.deepEqual(await held(who, 'one.png'), []);
      assert.equal(asked, 1);
    });

    it('30 asks within 10 minutes: nothing is asked and no file is read', async () => {
      const who = userOf(mode);
      await waiting(who, 'one.png');
      for (let i = 0; i < 30; i += 1) {
        passes(19_000);
        assert.deepEqual(await held(who, 'one.png'), [view('one.png')]);
      }
      assert.deepEqual([asked, read], [0, []]);
    });

    it('three starts without an answer, then once an hour; its next way out keeps its 10 minutes', async () => {
      const who = userOf(mode);
      await waiting(who, 'one.png');
      const counts: number[] = [];
      for (let i = 0; i < 9; i += 1) {
        passes(11 * MIN);
        await held(who, 'one.png');
        counts.push(asked);
      }
      assert.deepEqual(counts, [1, 2, 3, 3, 3, 3, 3, 3, 4]);
      const before = asked;
      passes(11 * MIN);
      await leavesBy(who, view('one.png'));
      await settled();
      assert.equal(asked > before, true);
    });

    it('withheld, or nobody seen: nothing starts', async () => {
      const who = userOf(mode);
      for (const [name, answer] of [
        ['no.png', 'no'],
        ['nobody.png', 'nobody'],
      ] as const) {
        says = null;
        await waiting(who, name);
        says = answer;
        passes(11 * MIN);
        await held(who, name);
        assert.equal(asked, 1, `${name}: asked once`);
        read = [];
        for (let i = 0; i < 3; i += 1) {
          passes(2 * 60 * MIN);
          assert.deepEqual(await held(who, name), [view(name)]);
        }
        assert.deepEqual([asked, read], [1, []], name);
      }
    });

    it('many at once: 8 are started, those that waited longest first', async () => {
      const who = userOf(mode);
      const names = Array.from({ length: 10 }, (_, i) => `many-${i}.png`);
      for (const name of [...names].reverse()) {
        await waiting(who, name);
        passes(1000);
      }
      passes(11 * MIN);
      says = 'yes';
      await held(who, ...names);
      assert.deepEqual([...new Set(read)].sort(), names.slice(2).sort());
      assert.equal(asked, 8);
    });
  });
}

/** Another account, signed in. */
const secondUser = (): Who => ({ userId: 'bob', cookie: signIn('bob') });

it("another account's address: nothing starts, and its owner's ask still does", async () => {
  const who = userOf('sign-in on');
  await waiting(who, 'one.png');
  const bob = secondUser();
  says = 'yes';
  passes(11 * MIN);
  await held(bob, 'one.png');
  assert.deepEqual([asked, read], [0, []]);
  await held(who, 'one.png');
  assert.equal(asked, 1);
  assert.deepEqual(await held(who, 'one.png'), []);
});

/** A finished film of these takes, kept in the Gallery before any of them waits. */
type Extras = { line?: string; music?: string; overlay?: string; logo?: string };
function filmOf(who: Who, names: readonly string[], extras: Extras = {}, file?: string) {
  const at = (name?: string) => (name ? view(name) : undefined);
  const shots = names.map(name => ({
    url: view(name),
    entryId: `row-${name}`,
    title: '',
    kind: 'still',
    ...(extras.line ? { narrationUrl: at(extras.line) } : {}),
    ...(extras.overlay ? { pipUrl: at(extras.overlay) } : {}),
  }));
  const logo = extras.logo ? { url: at(extras.logo) } : undefined;
  const audioBedUrl = at(extras.music);
  const film = {
    id: 'a-film',
    promptId: 'a-film',
    status: 'completed',
    derivedKind: 'film',
    ...(file ? { images: [{ filename: file, subfolder: '', type: 'output' }] } : {}),
  };
  m.gallery.upsertGalleryEntries(who.userId ?? '', [
    { ...film, cutRecipe: { version: 1, shots, logo, audioBedUrl } } as never,
  ]);
  const { token } = m.reviews.createFilmReview({
    entryId: 'a-film',
    ownerId: who.userId,
    title: 'F',
  });
  // As the server lists a finished film: its shots, then its own sounds.
  const refs = {
    shots: [...shots, ...(audioBedUrl ? [{ url: audioBedUrl, sound: true }] : [])],
    logo: logo?.url,
  };
  return { refs, link: { params: Promise.resolve({ token }) } };
}
type Film = ReturnType<typeof filmOf>;
const noRequest = () => new Request('http://castcut.test/x');
// (No kept copy of the film here: a 404, said only once it may go.)
const goes = (status: number) => (status === 404 ? 200 : status);

/** The take's picture kept in the Gallery, as the page keeps it. */
async function kept(who: Who, name: string) {
  const answer = await m.files.runAsComfyOwner(who.userId ?? '', () =>
    m.persist.POST(
      new Request('http://castcut.test/api/gallery/media/persist', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(who.cookie ? { cookie: who.cookie } : {}) },
        body: JSON.stringify({
          galleryEntryId: `row-${name}`,
          filename: name,
          subfolder: '',
          type: 'output',
          comfyUrl: COMFY,
        }),
      })
    )
  );
  assert.equal(answer.status, 200);
  await settled();
}

/** One ask for the film, by each way: how it was answered. */
const FILM_ASKS = {
  'its download': async (who: Who, { refs }: Film) =>
    (await m.heldServer.refuseHeldFilmDownload(who.userId, refs as never))?.status ?? 200,
  'making its review link': async (who: Who) => {
    const headers = {
      'content-type': 'application/json',
      ...(who.cookie ? { cookie: who.cookie } : {}),
    };
    const body = JSON.stringify({ entryId: 'a-film' });
    const url = 'http://castcut.test/api/film/review';
    return goes((await m.share.POST(new Request(url, { method: 'POST', headers, body }))).status);
  },
  'opening its review link': async (_: Who, { link }: Film) =>
    (await m.link.GET(noRequest(), link)).status,
  'playing its review link': async (_: Who, { link }: Film) =>
    goes((await m.video.GET(noRequest(), link)).status),
};
type FilmAsk = keyof typeof FILM_ASKS;
const OWNER_ASKS: FilmAsk[] = ['its download', 'making its review link'];
const GUEST_ASKS: FilmAsk[] = ['opening its review link', 'playing its review link'];
async function film(ask: FilmAsk, who: Who, of: Film) {
  const status = await FILM_ASKS[ask](who, of);
  await settled();
  return status;
}

for (const mode of MODES) {
  for (const ask of [...OWNER_ASKS, ...GUEST_ASKS])
    describe(`a finished film with a file that waits: ${ask} (${mode})`, () => {
      it('one ask after 10 minutes starts the check, is answered as before, and a later one goes', async () => {
        const who = userOf(mode);
        const of = filmOf(who, ['one.png']);
        await waiting(who, 'one.png');
        says = 'yes';
        assert.deepEqual([await film(ask, who, of), asked], [409, 0]);
        passes(11 * MIN);
        assert.deepEqual([await film(ask, who, of), asked], [409, 1]);
        passes(2 * MIN);
        assert.deepEqual([await film(ask, who, of), asked], [200, 1]);
      });

      it('withheld: it is not asked about again', async () => {
        const who = userOf(mode);
        const of = filmOf(who, ['no.png']);
        await waiting(who, 'no.png');
        says = 'no';
        passes(11 * MIN);
        await held(who, 'no.png');
        [asked, read] = [0, []];
        for (let i = 0; i < 3; i += 1) {
          passes(2 * 60 * MIN);
          assert.equal((await film(ask, who, of)) >= 409, true);
        }
        assert.equal(asked, 0);
      });
    });

  for (const ask of OWNER_ASKS)
    describe(`what else waits in a finished film: ${ask} (${mode})`, () => {
      it('a shot ComfyUI no longer has, with a kept original: that is read, and a later ask goes', async () => {
        const who = userOf(mode);
        const of = filmOf(who, ['one.png']);
        await waiting(who, 'one.png');
        await kept(who, 'one.png');
        comfyFiles.delete('one.png');
        [says, asked] = ['yes', 0];
        passes(11 * MIN);
        assert.deepEqual([await film(ask, who, of), asked], [409, 1]);
        passes(2 * MIN);
        assert.deepEqual([await film(ask, who, of), asked], [200, 1]);
      });

      for (const part of ['line', 'music', 'overlay', 'logo'] as const)
        for (const made of part === 'line' || part === 'music' ? [false, true] : [false])
          it(`its ${part}${made ? ', a sound made from the file that waits' : ''}: the check starts, and a later ask goes`, async () => {
            const who = userOf(mode);
            const of = filmOf(who, ['shot.png'], { [part]: made ? 'made.wav' : 'one.png' });
            await waiting(who, 'shot.png');
            says = 'yes';
            passes(11 * MIN);
            await held(who, 'shot.png');
            says = null;
            await waiting(who, 'one.png');
            if (made) {
              comfyFiles.set('made.wav', Buffer.from('a sound'));
              const sound = { filename: 'made.wav', subfolder: '', type: 'output' };
              m.owners.recordComfyFileOwner(sound, who.userId ?? '', 'output', { promptId: 'job-w' });
              m.held.recordAdultHeldDerived(who.userId, { url: view('one.png') }, [sound]);
            }
            says = 'yes';
            assert.deepEqual([await film(ask, who, of), asked], [409, 0]);
            passes(11 * MIN);
            assert.deepEqual([await film(ask, who, of), asked > 0], [409, true]);
            passes(2 * MIN);
            assert.equal(await film(ask, who, of), 200);
          });
    });

  describe(`a kept film, as its review link is made (${mode})`, () => {
    const ask = 'making its review link';
    /** The film with a kept file, a picture here: what is read of it is the same. */
    const keptFilm = (who: Who) => {
      const of = filmOf(who, ['shot.png'], {}, 'the-film.png');
      m.media.persistGalleryOriginalFile({
        userId: who.userId,
        entryId: 'a-film',
        buffer: picture('the bytes of the film'),
        contentType: 'image/png',
        filename: 'the-film.png',
      });
      return of;
    };
    const FILM = '/api/gallery/media/a-film?variant=original';

    it('its own file waits: that check starts, and a later ask goes', async () => {
      const who = userOf(mode);
      const of = keptFilm(who);
      await waiting(who, 'shot.png');
      says = 'yes';
      passes(11 * MIN);
      await held(who, 'shot.png');
      says = null;
      await leavesBy(who, FILM, 'a-film');
      await settled();
      [says, asked] = ['yes', 0];
      passes(2 * MIN);
      assert.deepEqual([await film(ask, who, of), asked], [409, 0]);
      passes(11 * MIN);
      assert.deepEqual([await film(ask, who, of), asked], [409, 1]);
      passes(2 * MIN);
      assert.deepEqual([await film(ask, who, of), asked], [200, 1]);
    });

    it('saved again while its shot waits: the shot’s check starts', async () => {
      const who = userOf(mode);
      filmOf(who, ['shot.png']);
      await waiting(who, 'shot.png');
      const of = filmOf(who, ['shot.png']);
      passes(11 * MIN);
      assert.deepEqual([await film(ask, who, of), asked], [409, 1]);
    });
  });

  for (const ask of OWNER_ASKS)
    describe(`the limits: ${ask} (${mode})`, () => {
      it('still no answer: three starts, then once an hour', async () => {
        const who = userOf(mode);
        const of = filmOf(who, ['one.png']);
        await waiting(who, 'one.png');
        const counts: number[] = [];
        for (let i = 0; i < 9; i += 1) {
          passes(11 * MIN);
          assert.equal(await film(ask, who, of), 409);
          counts.push(asked);
        }
        assert.deepEqual(counts, [1, 2, 3, 3, 3, 3, 3, 3, 4]);
      });

      it('30 asks within 10 minutes: nothing is asked and no file is read', async () => {
        const who = userOf(mode);
        const of = filmOf(who, ['one.png']);
        await waiting(who, 'one.png');
        for (let i = 0; i < 30; i += 1) {
          passes(19_000);
          assert.equal(await film(ask, who, of), 409);
        }
        assert.deepEqual([asked, read], [0, []]);
      });

      it('10 of its files wait: 8 are started', async () => {
        const who = userOf(mode);
        const names = Array.from({ length: 10 }, (_, i) => `many-${i}.png`);
        const of = filmOf(who, names);
        for (const name of names) await waiting(who, name);
        passes(11 * MIN);
        says = 'yes';
        assert.equal(await film(ask, who, of), 409);
        assert.equal(asked, 8);
      });

      it('one of its files is withheld: what waits beside it is not asked about', async () => {
        const who = userOf(mode);
        const of = filmOf(who, ['no.png', 'one.png']);
        await waiting(who, 'no.png');
        says = 'no';
        passes(11 * MIN);
        await held(who, 'no.png');
        says = null;
        await waiting(who, 'one.png');
        says = 'yes';
        passes(2 * 60 * MIN);
        assert.equal(await film(ask, who, of), 409);
        assert.deepEqual([asked, read], [0, []]);
      });
    });

  it(`a review link opened and played 40 times in 10 minutes: one start (${mode})`, async () => {
    const who = userOf(mode);
    const of = filmOf(who, ['one.png']);
    await waiting(who, 'one.png');
    passes(11 * MIN);
    for (let i = 0; i < 40; i += 1) {
      passes(14_000);
      for (const ask of GUEST_ASKS) assert.equal(await film(ask, who, of), 409);
    }
    assert.equal(asked, 1);
  });
}

it('a film with a file another account made: that file is not asked about', async () => {
  const who = userOf('sign-in on');
  const bob = secondUser();
  const of = filmOf(bob, ['one.png']);
  await waiting(who, 'one.png');
  says = 'yes';
  passes(11 * MIN);
  for (const ask of [...OWNER_ASKS, ...GUEST_ASKS]) {
    await film(ask, bob, of);
    assert.equal(asked, 0, ask);
  }
});
