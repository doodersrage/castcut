/**
 * A film with a still in it that the server has a "no" or a wait about on record
 * and no hold: it stays by every way out, and its account still sees it. ComfyUI and the checks are
 * stand-ins, the files made up.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  COMFY,
  MODES,
  comfyFiles,
  leavesBy,
  picture,
  setUpExits,
  tenMinutesLater,
  userOf,
  view,
  type Who,
} from './copies-of-held-harness';

const load = async () => ({
  own: await import('./film-own-check-server'),
  untraced: await import('./untraced-file-check-server'),
  release: await import('./adult-release-server'),
  verdicts: await import('./server-verdict-server'),
  check: await import('../gallery/adult-check'),
  heldServer: await import('../gallery/adult-held-server'),
  media: await import('../gallery/media-store'),
  gallery: await import('../sqlite/gallery'),
  film: await import('../video/film-keep'),
  owners: await import('../sqlite/comfy-file-owners'),
  register: await import('../sqlite/adult-held'),
  graphs: await import('../sqlite/submitted-graphs'),
  ask: await import('../../app/api/adult-check/route'),
});
let m: Awaited<ReturnType<typeof load>>;

const WAYS = ['page', 'film', 'zip', 'cloud', 'review', 'backup', 'bundle'];
const STILL = 'the-still';
const FILM = 'the-film';
const FILM_AT = `/api/gallery/media/${FILM}?variant=original`;
const moves = (bytes: Uint8Array) => Buffer.from(bytes).includes('a whole ');

/** What the model says of the still: to both questions together, and to age alone. */
type Reply = { answer: string; bare: string; youngestAge: number };
const YES: Reply = { answer: 'yes', bare: 'no', youngestAge: 30 };
let both = YES;
let age = YES;

const answer = async (clothed?: boolean) =>
  ({
    available: true,
    reply: { confidence: 95, people: 1, ...(clothed ? both : age) },
  }) as never;

async function settled() {
  for (let i = 0; i < 3; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 5));
    await m.own.filmOwnChecksIdle();
    await m.untraced.untracedChecksIdle();
    await m.release.adultReleasesIdle();
  }
}
afterEach(async () => {
  await settled();
  m.verdicts.setServerGateAskForTests(null);
  m.own.resetFilmOwnChecksForTests();
});
setUpExits();
beforeEach(async () => {
  m = await load();
  m.own.resetFilmOwnChecksForTests();
  m.release.resetAdultReleasesForTests();
  [both, age] = [YES, YES];
  m.verdicts.setServerGateAskForTests(async ({ clothed }) => answer(clothed));
  m.untraced.setUntracedCheckDepsForTests({
    classify: async bytes =>
      ({ flag: 'clean', score: 0.01, ...(moves(bytes) ? { frames: 3 } : {}) }) as never,
    ask: async (_image, clothed) => answer(clothed),
    askClip: async (bytes, _at, ask) => (moves(bytes) ? ask('a frame') : null),
    log: () => undefined,
  });
});

const file = { filename: `${STILL}.png`, subfolder: '', type: 'output' };
/** The still of an ordinary job, with no check mark on its row, and a film of it. */
function begin(who: Who) {
  comfyFiles.set(file.filename, picture('the still'));
  m.graphs.recordSubmittedGraph({
    promptId: `job-${STILL}`,
    graph: { '1': { class_type: 'CLIPTextEncode', inputs: { text: 'a room in the evening' } } },
    scene: { rating: 'clean' } as never,
  });
  m.owners.recordComfyFileOwner(file, who.userId ?? '', 'output', { promptId: `job-${STILL}` });
  const still = {
    ...{ id: STILL, promptId: `job-${STILL}`, prompt: 'a room', status: 'completed', queuedAt: 1 },
    ...{ completedAt: 2, comfyUrl: COMFY, images: [file] },
  };
  const shots = [{ title: '', kind: 'still', url: view(file.filename), entryId: STILL }];
  const film = m.film.filmKeptGalleryEntry(
    {
      ...{ entryId: FILM, filename: `${FILM}.mp4`, prompt: 'A film', tool: 'video' },
      cutRecipe: { version: 1, shots },
    } as never,
    { originalPath: 'original', mimeType: 'video/mp4', completedAt: 3, userId: who.userId }
  );
  assert.deepEqual([film.promptId, film.images?.length], [`film-${FILM}`, 1]);
  m.gallery.upsertGalleryEntries(who.userId ?? '', [still as never, film]);
  for (const [entryId, buffer, contentType, filename] of [
    [STILL, comfyFiles.get(file.filename)!, 'image/png', file.filename],
    [FILM, Buffer.from('a whole film of it'), 'video/mp4', `${FILM}.mp4`],
  ] as const)
    m.media.persistGalleryOriginalFile({
      ...{ userId: who.userId, entryId, buffer, contentType, filename },
    });
}
const fileKey = () => m.check.adultFileKey(file)!;
const stored = () => {
  const sha256 = createHash('sha256').update(comfyFiles.get(file.filename)!).digest('hex');
  const { state, why } = m.verdicts.readGateVerdict(m.verdicts.gateKeyOf(fileKey()), sha256)!;
  return { state, why };
};
const holds = (who: Who) =>
  [...new Set([who.userId ?? '', ''])].flatMap(owner =>
    Object.keys(m.register.readAdultHeldRegister(owner).entries)
  );
/** The page's own question about the still, by its route. */
async function pageAsks(who: Who, clothed: boolean) {
  const headers = {
    'content-type': 'application/json',
    ...(who.cookie ? { cookie: who.cookie } : {}),
  };
  const body = JSON.stringify({ pictureUrl: view(file.filename), clothed });
  const url = 'http://castcut.test/api/adult-check';
  const { status } = await m.ask.POST(new Request(url, { method: 'POST', headers, body }));
  assert.equal(status, 200);
}
async function leaves(who: Who) {
  await leavesBy(who, FILM_AT, FILM);
  await settled();
  return leavesBy(who, FILM_AT, FILM);
}

const NO: Reply = { answer: 'no', bare: 'no', youngestAge: 9 };
/** How the answer came to be on record, and what it is. */
const CASES: Record<string, { asks: (who: Who) => Promise<unknown>; state: string; why?: string }> = {
  'refused by the page’s question': {
    asks: async who => {
      [both, age] = [NO, NO];
      await pageAsks(who, false);
    },
    state: 'withheld',
  },
  'two different answers on age, by the page’s question': {
    asks: async who => {
      both = { answer: 'no', bare: 'no', youngestAge: 30 };
      await pageAsks(who, true);
    },
    state: 'pending',
    why: 'GATE_AGE_UNSETTLED_WHY',
  },
  'waiting for bare skin, by the page’s question': {
    asks: async who => {
      both = { ...YES, bare: 'yes' };
      await pageAsks(who, true);
    },
    state: 'pending',
    why: 'GATE_BARE_PENDING_WHY',
  },
  // (judgeFile, with what that check asks of a file.)
  'refused by the question another film’s own check puts': {
    asks: async () => {
      [both, age] = [{ ...NO, bare: 'yes' }, NO];
      const { skin, ...need } = m.untraced.filmFileNeedOf(fileKey());
      await m.release.judgeFile(file, comfyFiles.get(file.filename)!, {
        ...{ ...need, picture: !need.full, bare: skin !== false },
      });
    },
    state: 'withheld',
  },
};

for (const mode of MODES)
  describe(`a film of a still with an answer on record and no hold (${mode})`, () => {
    for (const [name, { asks, state, why }] of Object.entries(CASES))
      it(`${name}: the film stays, and is seen`, async () => {
        const who = userOf(mode);
        begin(who);
        await asks(who);
        assert.equal(stored().state, state);
        if (why) assert.equal(stored().why, m.verdicts[why as 'GATE_BARE_PENDING_WHY']);
        assert.deepEqual(holds(who), [], 'no hold');
        // Whatever is answered from now on.
        [both, age] = [YES, YES];
        assert.deepEqual(await leavesBy(who, FILM_AT, FILM), [], 'at once');
        assert.deepEqual(await leaves(who), []);
        await tenMinutesLater();
        assert.deepEqual(await leaves(who), []);
        const seen = m.heldServer.adultHeldIndexFor(who.userId).state({ entryId: FILM });
        assert.notEqual(seen, 'withheld');
      });

    it('the still passed: the film goes', async () => {
      const who = userOf(mode);
      begin(who);
      assert.deepEqual(await leaves(who), WAYS);
    });
  });
