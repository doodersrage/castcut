/**
 * A film with a still in it that the server has a "no" or a wait about on record
 * and no hold: it stays by every way out, and its account still sees it. ComfyUI and the checks are
 * stand-ins, the files made up.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  COMFY,
  archive,
  forgetMemos,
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
  egress: await import('./untraced-egress-server'),
  storage: await import('../../app/api/storage/route'),
  persist: await import('../../app/api/gallery/media/persist/route'),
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
type FilmRow = { promptId: string; images: { filename: string; subfolder?: string; type?: string }[] };
/** The still of an ordinary job, with no check mark on its row, and a film of it (`as`: its row). */
function begin(who: Who, as: (film: FilmRow) => Partial<FilmRow> = () => ({})) {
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
  const saved = { ...film, ...as(film as never) } as typeof film;
  m.gallery.upsertGalleryEntries(who.userId ?? '', [still as never, saved]);
  for (const [entryId, buffer, contentType, filename] of [
    [STILL, comfyFiles.get(file.filename)!, 'image/png', file.filename],
    [FILM, Buffer.from('a whole film of it'), 'video/mp4', `${FILM}.mp4`],
  ] as const)
    m.media.persistGalleryOriginalFile({
      ...{ userId: who.userId, entryId, buffer, contentType, filename },
    });
  return saved;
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
async function pageAsks(who: Who, clothed: boolean, name = file.filename) {
  const headers = {
    'content-type': 'application/json',
    ...(who.cookie ? { cookie: who.cookie } : {}),
  };
  const body = JSON.stringify({ pictureUrl: view(name), clothed });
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

/** Removed from the Gallery by the page: its row goes, the app's copy stays until it is cleaned up. */
async function removed(who: Who, id: string) {
  const headers = {
    'content-type': 'application/json',
    ...(who.cookie ? { cookie: who.cookie } : {}),
  };
  const body = JSON.stringify({ namespace: 'gallery-deleted-ids', data: { ids: [id] } });
  const url = 'http://castcut.test/api/storage';
  const { status } = await m.storage.POST(new Request(url, { method: 'POST', headers, body }));
  assert.equal(status, 200);
  assert.equal(m.gallery.readGalleryEntryById(who.userId ?? '', id), null);
}
/** The server's own link of the film to what is in it, as a film it encoded is kept. */
const linked = (who: Who, shots: readonly unknown[]) =>
  m.register.recordAdultKeptFilm(
    [who.userId, ''],
    FILM,
    m.check.adultFilmRefsOf(shots as never)
  );
const SHOT = { url: view(file.filename), entryId: STILL };
const FILM_FILE = { filename: `${FILM}.mp4`, subfolder: '', type: 'output' };

/** A film whose row isn't as the app saves one, or that has none any more. */
const ODD: Record<string, (who: Who) => unknown> = {
  'another job name': who => begin(who, () => ({ promptId: 'job-of-a-film' })),
  'two pictures': who =>
    begin(who, film => ({ images: [...film.images, { ...film.images[0]!, filename: 'more.mp4' }] })),
  'a copy of a file no one is traced to': who => {
    begin(who);
    const sha256 = createHash('sha256').update('a whole film of it').digest('hex');
    m.register.recordAdultKeptCopy(who.userId ?? '', FILM, { file: FILM_FILE, sha256 });
  },
  'a row that names no shots': who => {
    begin(who, () => ({ cutRecipe: undefined }) as never);
    linked(who, [SHOT]);
  },
  'no row, by the link of a film the server made': async who => {
    begin(who);
    linked(who, [SHOT]);
    await removed(who, FILM);
  },
  'no row, by the link its row was saved with': async who => {
    const film = begin(who);
    m.register.recordAdultHeldPush(who.userId ?? '', [film as never]);
    await removed(who, FILM);
  },
  'no row, and none of the still': async who => {
    begin(who);
    linked(who, [SHOT]);
    await removed(who, FILM);
    await removed(who, STILL);
  },
};
for (const mode of MODES)
  describe(`a film saved another way, of a still with an answer on record and no hold (${mode})`, () => {
    for (const [how, make] of Object.entries(ODD)) {
      for (const [name, { asks, state }] of Object.entries(CASES))
        it(`${how}; ${name}: it stays`, async () => {
          const who = userOf(mode);
          await make(who);
          await asks(who);
          assert.equal(stored().state, state);
          assert.deepEqual(holds(who), [], 'no hold');
          [both, age] = [YES, YES];
          assert.deepEqual(await leavesBy(who, FILM_AT, FILM), [], 'at once');
          assert.deepEqual(await leaves(who), []);
          await tenMinutesLater();
          assert.deepEqual(await leaves(who), []);
        });

      it(`${how}; the still passed: it goes`, async () => {
        const who = userOf(mode);
        await make(who);
        await pageAsks(who, true);
        await leaves(who);
        assert.deepEqual(await leaves(who), WAYS);
      });

      it(`${how}; the still gone, nothing on record: it goes`, async () => {
        const who = userOf(mode);
        await make(who);
        await gone(who);
        await leaves(who);
        assert.deepEqual(await leaves(who), WAYS);
      });
    }

    for (const refused of [true, false])
      it(`packed in a ZIP, then removed with its copy; the still ${refused ? 'refused: it stays' : 'passed: it goes'}`, async () => {
        const who = userOf(mode);
        begin(who);
        linked(who, [SHOT]);
        await leaves(who);
        const sha256 = createHash('sha256').update('a whole film of it').digest('hex');
        const url = `${COMFY}${view(FILM_FILE.filename)}`;
        const packed = [{ name: FILM_FILE.filename, sha256, url }];
        await removed(who, FILM);
        copyGone(who, FILM);
        // (Its own check passed it: nothing of it is asked again.)
        const key = m.check.adultFileKey(FILM_FILE)!;
        const { gateKeyOf, writeGateVerdict } = m.verdicts;
        writeGateVerdict(gateKeyOf(key), sha256, 'clear', ['age', 'bare'], 'passed');
        if (refused) await CASES['refused by the page’s question']!.asks(who);
        else await pageAsks(who, true);
        const entries = [{ entryId: FILM, urls: [url], packed }] as never;
        const ask = () => m.heldServer.refuseHeldZipDownload(who.userId, { entries });
        await ask();
        await settled();
        const answer = await ask();
        assert.equal(answer?.status ?? 200, refused ? 409 : 200);
      });

    it('the still gone, refused by its name: it stays', async () => {
      const who = userOf(mode);
      begin(who, () => ({ promptId: 'job-of-a-film' }));
      await CASES['refused by the page’s question']!.asks(who);
      [both, age] = [YES, YES];
      await gone(who);
      assert.deepEqual(await leaves(who), []);
    });
  });
/** The still, its row and the app's copy of it are there no more. */
async function gone(who: Who) {
  await removed(who, STILL);
  comfyFiles.delete(file.filename);
  copyGone(who, STILL);
}
function copyGone(who: Who, id: string) {
  const kept = path.join(process.env.PROMPT_DATA_DIR!, 'gallery-media', who.userId ?? '_global');
  fs.rmSync(path.join(kept, id), { recursive: true });
  forgetMemos();
}

/** What leaves of the film's own file in ComfyUI, asked together with the film's entry. */
async function withEntry(who: Who): Promise<string[]> {
  const asksAll = async () => {
    forgetMemos();
    const { heldServer: held, egress } = m;
    const shots = [{ url: view(FILM_FILE.filename), entryId: FILM }];
    const out: string[] = [];
    const film =
      (await egress.refuseUntracedWaitingShots(shots, { userId: who.userId }, 'film')) ??
      (await held.refuseHeldShotsFor(who.userId, shots, 'film'));
    if (!film) out.push('film');
    const entries = [{ entryId: FILM, urls: [shots[0]!.url] }];
    if (!(await held.refuseHeldZipDownload(who.userId, { entries }))) out.push('zip');
    const cut = { id: 'a-cut', cutRecipe: { shots } } as never;
    const review =
      (await egress.untracedFilmShareRefusal(who.userId, 'a-cut', 'review link', () => cut)) ??
      (await held.adultHeldFilmRefusal(who.userId, 'a-cut', 'review link', {
        readEntries: () => [cut],
      }));
    if (!review) out.push('review');
    const both = { comfyFiles: [FILM_FILE], galleryEntryIds: [FILM] };
    const character = { name: 'Made Up' };
    const castData = JSON.stringify({ kind: 'castcut-cast-bundle', character });
    for (const [way, body] of [
      ['backup', both],
      ['bundle', { ...both, castData }],
    ] as const)
      if ((await archive(who, body)).includes(`comfy/output/${FILM_FILE.filename}`)) out.push(way);
    return out;
  };
  await asksAll();
  await settled();
  return asksAll();
}
const bare = async (who: Who) => {
  const at = view(FILM_FILE.filename);
  await leavesBy(who, at);
  await settled();
  return leavesBy(who, at);
};
for (const mode of MODES)
  for (const [there, bytes] of [
    ['the film', 'a whole film of it'],
    ['another file', 'a whole other clip'],
  ] as const)
    describe(`a film’s own name in ComfyUI’s output folder, ${there} (${mode})`, () => {
      const put = () => comfyFiles.set(FILM_FILE.filename, Buffer.from(bytes));
      for (const [name, { asks }] of Object.entries(CASES))
        it(`${name}: it stays, by its address and with its entry`, async () => {
          const who = userOf(mode);
          begin(who);
          put();
          await asks(who);
          [both, age] = [YES, YES];
          assert.deepEqual(holds(who), [], 'no hold');
          assert.deepEqual(await bare(who), []);
          assert.deepEqual(await withEntry(who), []);
          assert.deepEqual(await leaves(who), []);
        });

      it('its row removed, by its link: it stays', async () => {
        const who = userOf(mode);
        const film = begin(who);
        m.register.recordAdultHeldPush(who.userId ?? '', [film as never]);
        put();
        await CASES['refused by the page’s question']!.asks(who);
        [both, age] = [YES, YES];
        await removed(who, FILM);
        assert.deepEqual(await bare(who), []);
      });

      it('the still passed: it goes', async () => {
        const who = userOf(mode);
        begin(who);
        put();
        await pageAsks(who, true);
        assert.deepEqual(await bare(who), WAYS);
        assert.deepEqual(await withEntry(who), ['film', 'zip', 'review', 'backup', 'bundle']);
        assert.deepEqual(await leaves(who), WAYS);
      });
    });

/** A film as the app saves it, by its route, and linked by the server to all that is in it. */
for (const mode of MODES)
  for (const [how, there, refused] of [
    ['all passed: it goes', true, null],
    ['the rest gone, nothing on record: it goes', false, null],
    ['its overlay refused: it stays', true, 'overlay.png'],
    ['its logo refused: it stays', true, 'logo.png'],
    ['its logo gone, refused by its name: it stays', false, 'logo.png'],
  ] as const)
    it(`a film with an overlay, a logo, a line and music, ${how} (${mode})`, async () => {
      const who = userOf(mode);
      const film = begin(who) as never as Record<string, unknown> & { cutRecipe: object };
      const user = who.userId ?? '';
      const parts = ['overlay.png', 'logo.png', 'line.wav', 'music.wav'].map(filename => ({
        ...{ filename, subfolder: '', type: 'output' },
      }));
      for (const part of parts) {
        const promptId = `job-${part.filename}`;
        m.graphs.recordSubmittedGraph({
          promptId,
          graph: { '1': { class_type: 'CLIPTextEncode', inputs: { text: 'a garden' } } },
          scene: { rating: 'clean' } as never,
        });
        m.owners.recordComfyFileOwner(part, user, 'output', { promptId });
        comfyFiles.set(
          part.filename,
          part.filename.endsWith('.png') ? picture(part.filename) : Buffer.from('RIFF a sound')
        );
      }
      const [overlay, logo, line, music] = parts.map(part => view(part.filename));
      const shot = { ...SHOT, title: '', kind: 'still', pipUrl: overlay, narrationUrl: line };
      const row = { ...film, cutRecipe: { ...film.cutRecipe, shots: [shot], audioBedUrl: music } };
      const headers = {
        'content-type': 'application/json',
        ...(who.cookie ? { cookie: who.cookie } : {}),
      };
      const data = m.check.galleryEntriesForSync([row] as never);
      const body = JSON.stringify({ namespace: 'comfy-gallery', data });
      const request = { method: 'POST', headers, body };
      const url = 'http://castcut.test/api/storage';
      assert.equal((await m.storage.POST(new Request(url, request))).status, 200);
      const refs = m.check.adultFilmRefsOf([shot] as never, logo, [{ url: music }]);
      m.register.recordAdultKeptFilm([who.userId, ''], FILM, refs);
      await pageAsks(who, true);
      if (refused) {
        [both, age] = [NO, NO];
        await pageAsks(who, false, refused);
        [both, age] = [YES, YES];
      }
      if (!there) for (const part of parts) comfyFiles.delete(part.filename);
      forgetMemos();
      assert.deepEqual(holds(who), [], 'no hold');
      await leaves(who);
      assert.deepEqual(await leaves(who), refused ? [] : WAYS);
    });

/** A clip in both the account's Gallery and the shared one, linked to the still by the account alone. */
function clipInBothGalleries(user: string) {
  const clip = { filename: 'a-clip.mp4', subfolder: '', type: 'output' };
  comfyFiles.set(clip.filename, Buffer.from('a whole clip of it'));
  const promptId = 'job-a-clip';
  m.graphs.recordSubmittedGraph({
    promptId,
    graph: { '1': { class_type: 'CLIPTextEncode', inputs: { text: 'a room in the evening' } } },
    scene: { rating: 'clean' } as never,
  });
  const row = { id: 'a-clip', promptId, prompt: 'a room', status: 'completed', queuedAt: 1 };
  for (const owner of [user, '']) {
    m.owners.recordComfyFileOwner(clip, owner, 'output', { promptId });
    const saved = { ...row, completedAt: 2, comfyUrl: COMFY, images: [clip] };
    m.gallery.upsertGalleryEntries(owner, [saved as never]);
  }
  m.register.recordAdultHeldDerived(user, [{ url: view(file.filename) }], [clip]);
  return clip;
}

/**
 * That clip. The film has a film in it that the shared list alone says has the clip.
 */
for (const refused of [true, false])
  it(`a clip asked about for the shared Gallery first, then for the account, the still ${refused ? 'refused: it stays' : 'passed: it goes'}`, async () => {
    const who = userOf('sign-in on');
    const user = who.userId!;
    begin(who);
    const clip = clipInBothGalleries(user);
    const [inner, outer] = ['a-film-in-it', 'the-film-with-it'];
    for (const entryId of [inner, outer])
      m.media.persistGalleryOriginalFile({
        ...{ userId: user, entryId, buffer: Buffer.from(`a whole film, ${entryId}`) },
        ...{ contentType: 'video/mp4', filename: `${entryId}.mp4` },
      });
    const at = { url: view(clip.filename) };
    m.register.recordAdultKeptFilm([''], inner, m.check.adultFilmRefsOf([at]));
    const shots = [{ entryId: inner }, at];
    m.register.recordAdultKeptFilm([user], outer, m.check.adultFilmRefsOf(shots));
    if (refused) await CASES['refused by the page’s question']!.asks(who);
    else await pageAsks(who, true);
    [both, age] = [YES, YES];
    forgetMemos();
    assert.deepEqual(holds(who), [], 'no hold');
    const url = `/api/gallery/media/${outer}?variant=original`;
    await leavesBy(who, url, outer);
    await settled();
    assert.deepEqual(await leavesBy(who, url, outer), refused ? [] : WAYS);
  });

/** The same, of a tool's result: a file made earlier, which the shared list says is from the clip's entry. */
for (const refused of [true, false])
  it(`a tool’s result, its clip asked about for the shared Gallery first, the still ${refused ? 'refused: it stays' : 'passed: it goes'}`, async () => {
    const who = userOf('sign-in on');
    const user = who.userId!;
    begin(who);
    const clip = clipInBothGalleries(user);
    const [earlier, result] = ['an-earlier-result.png', 'the-result.png'].map(filename => {
      const made = { filename, subfolder: '', type: 'output' };
      comfyFiles.set(filename, picture(filename));
      m.owners.recordComfyFileOwner(made, user, 'output', {});
      return made;
    });
    m.register.recordAdultHeldDerived(null, { entryId: 'a-clip' }, [earlier!]);
    const sources = [earlier!, clip].map(({ filename }) => ({ url: view(filename) }));
    m.register.recordAdultHeldDerived(user, sources, [result!], sources.map(each => each.url));
    if (refused) await CASES['refused by the page’s question']!.asks(who);
    else await pageAsks(who, true);
    [both, age] = [YES, YES];
    forgetMemos();
    assert.deepEqual(holds(who), [], 'no hold');
    const url = view(result!.filename);
    await leavesBy(who, url);
    await settled();
    assert.deepEqual(await leavesBy(who, url), refused ? [] : WAYS);
  });

/** A second film with the same output name, of a still that passed. */
async function second(who: Who) {
  const id = 'another-film';
  const other = { filename: 'another-still.png', subfolder: '', type: 'output' };
  const shot = { ...SHOT, url: view(other.filename), entryId: 'another-still' };
  comfyFiles.set(other.filename, picture('another still'));
  const promptId = 'job-another-still';
  m.graphs.recordSubmittedGraph({
    promptId,
    graph: { '1': { class_type: 'CLIPTextEncode', inputs: { text: 'a garden' } } },
    scene: { rating: 'clean' } as never,
  });
  m.owners.recordComfyFileOwner(other, who.userId ?? '', 'output', { promptId });
  const film = m.gallery.readGalleryEntryById(who.userId ?? '', FILM)!;
  const row = { ...film, id: 'another-still', promptId, images: [other], cutRecipe: undefined };
  const cutRecipe = { version: 1, shots: [shot] };
  m.gallery.upsertGalleryEntries(who.userId ?? '', [
    row as never,
    { ...film, id, promptId: `film-${id}`, cutRecipe } as never,
  ]);
  const at = { userId: who.userId, contentType: 'video/mp4', filename: FILM_FILE.filename };
  m.media.persistGalleryOriginalFile({
    ...{ ...at, entryId: id, buffer: Buffer.from('a whole film of another') },
  });
  return { id, url: `/api/gallery/media/${id}?variant=original` };
}
for (const mode of MODES)
  describe(`two films with one output name, a still of the first answered about (${mode})`, () => {
    for (const [name, { asks, state }] of Object.entries(CASES))
      for (const [there, bytes, own] of [
        ['neither', null, null],
        ['the first', 'a whole film of it', false],
        ['the second', 'a whole film of another', true],
        ['something else', 'a whole other clip', false],
      ] as const)
        it(`${name}; in ComfyUI: ${there}`, async () => {
          const who = userOf(mode);
          begin(who);
          const other = await second(who);
          if (bytes) comfyFiles.set(FILM_FILE.filename, Buffer.from(bytes));
          await asks(who);
          [both, age] = [YES, YES];
          await leavesBy(who, other.url, other.id);
          await settled();
          assert.deepEqual(await leavesBy(who, other.url, other.id), WAYS, 'the second');
          assert.deepEqual(await leaves(who), [], 'the first');
          // (A wait is recorded for the first film, and its hold goes by the name they share.)
          const goes = own && state === 'withheld';
          if (bytes) assert.deepEqual(await bare(who), goes ? WAYS : [], 'the file');
        });
  });

for (const mode of MODES)
  for (const frames of [YES, NO])
  it(`a film the page built and kept, with no row and no link, its own frames ${frames === YES ? 'passed: it goes' : 'refused: it stays'} (${mode})`, async () => {
    const who = userOf(mode);
    begin(who);
    await CASES['refused by the page’s question']!.asks(who);
    [both, age] = [frames, frames];
    const id = 'a-page-film';
    const form = new FormData();
    form.set('kind', 'original');
    form.set('galleryEntryId', id);
    form.set('file', new File(['a whole film the page built'], `${id}.mp4`, { type: 'video/mp4' }));
    const url = 'http://castcut.test/api/gallery/media/persist';
    const headers = who.cookie ? { cookie: who.cookie } : undefined;
    const { status } = await m.persist.POST(new Request(url, { method: 'POST', body: form, headers }));
    assert.equal(status, 200);
    const at = `/api/gallery/media/${id}?variant=original`;
    assert.equal((await leavesBy(who, at, id)).includes('page'), false, 'not before it was checked');
    await settled();
    // (Nothing says what is in it. Its own frames are asked about.)
    assert.deepEqual(await leavesBy(who, at, id), frames === YES ? WAYS : []);
  });
