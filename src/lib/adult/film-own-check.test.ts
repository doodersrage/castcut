/**
 * A film whose clips left the Gallery goes once the server's own checks passed every file in it
 * and the film's own file, and only while they stand (film-own-check-server.ts). Every way out, on
 * the real routes; ComfyUI and the checks are stand-ins.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import sharp from 'sharp';
import {
  COMFY,
  MODES,
  comfyFiles,
  leavesBy,
  picture,
  setUpExits,
  signIn,
  upload,
  userOf,
  view,
  type Who,
} from './copies-of-held-harness';
import { ADULT_COMPUTED_HOLD_REASONS as SAYS } from '../gallery/adult-check';

const load = async () => ({
  own: await import('./film-own-check-server'),
  ready: await import('./picture-check-ready-server'),
  untraced: await import('./untraced-file-check-server'),
  release: await import('./adult-release-server'),
  verdict: await import('./server-verdict-server'),
  classifier: await import('./nudity-classifier-server'),
  again: await import('./waiting-check-again-server'),
  egress: await import('./untraced-egress-server'),
  seal: await import('../gallery/adult-seal-server'),
  heldServer: await import('../gallery/adult-held-server'),
  check: await import('../gallery/adult-check'),
  media: await import('../gallery/media-store'),
  gallery: await import('../sqlite/gallery'),
  owners: await import('../sqlite/comfy-file-owners'),
  register: await import('../sqlite/adult-held'),
  graphs: await import('../sqlite/submitted-graphs'),
  notices: await import('../sqlite/server-notices'),
  reviews: await import('../film/review-store'),
  share: await import('../../app/api/film/review/route'),
  link: await import('../../app/api/review/[token]/route'),
  video: await import('../../app/api/review/[token]/video/route'),
  pack: await import('../../app/api/film/export/route'),
});
let m: Awaited<ReturnType<typeof load>>;

const FILM = 'the-film';
/** A picture the app itself keeps with no row (gallery/files-without-a-row.ts). */
const PLATE = 'cast-plate-char-0f8fad5b-d9cb-469f-a165-70867728950e';
const FILM_AT = `/api/gallery/media/${FILM}?variant=original`;
const media = (id: string) => `/api/gallery/media/${id}?variant=original`;
const MIN = 60_000;
type Says = 'yes' | 'no' | null;
/** What the model says of the film's frames, and of anything else. */
let ofFilm: Says = 'yes';
let ofRest: Says = 'yes';
/** How often the film's own file was opened, and its frames put to the model. */
let opened = 0;
let framesAsked = 0;
/** Does the picture read flag the film? */
let flagged = false;
const realNow = Date.now;
const passes = (ms: number) => {
  const now = Date.now();
  Date.now = () => now + ms;
};
const reply = (says: Says) =>
  (says
    ? {
        available: true,
        reply: { answer: says, confidence: 95, people: 1, bare: 'no', youngestAge: says === 'yes' ? 30 : 12 },
      }
    : { available: false, reply: null }) as never;

// (Before the harness's own: what still runs is waited for while its stand-ins are there.)
afterEach(async () => {
  await settled();
  Date.now = realNow;
  m.own.setFilmMaxBytesForTests(null);
  m.verdict.setServerGateAskForTests(null);
  m.classifier.setNudityClassifierForTests(null);
  m.ready.setPictureCheckReadyForTests(null);
});
setUpExits();

beforeEach(async () => {
  m = await load();
  m.ready.setPictureCheckReadyForTests(true);
  m.own.resetFilmOwnChecksForTests();
  m.release.resetAdultReleasesForTests();
  m.again.resetWaitingCheckTries();
  m.egress.resetUntracedReviewAnswersForTests();
  [ofFilm, ofRest, opened, framesAsked, flagged] = ['yes', 'yes', 0, 0, false];
  // A film's bytes say so; a frame of it is one red dot.
  const dot = async () => ({ data: new Uint8Array([200, 30, 30]), width: 1, height: 1 });
  m.classifier.setNudityClassifierForTests({
    scorer: async () => async () => (flagged ? 0.99 : 0.01),
    openSource: async bytes => {
      if (!bytes.includes('a whole film')) return { kind: 'still', rgb: dot };
      opened += 1;
      return { kind: 'clip', durationSec: 2, samples: [0, 1].map(at => ({ at, rgb: dot })), frameAt: dot };
    },
  });
  m.verdict.setServerGateAskForTests(async ({ imageDataUrl }) => {
    // (One of its files, not a frame of the film.)
    for (const bytes of comfyFiles.values())
      if (imageDataUrl.includes(bytes.toString('base64'))) return reply(ofRest);
    framesAsked += 1;
    return reply(ofFilm);
  });
  m.untraced.setUntracedCheckDepsForTests({
    ask: async () => reply(ofRest),
    askClip: async () => null,
    log: () => undefined,
  });
});

async function settled() {
  for (let i = 0; i < 4; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 5));
    await m.own.filmOwnChecksIdle();
    await m.untraced.untracedChecksIdle();
    await m.release.adultReleasesIdle();
  }
}

const row = (id: string, files: string[], extra: object = {}) => ({
  id,
  promptId: `job-${id}`,
  prompt: 'a portrait in a garden',
  status: 'completed',
  queuedAt: 1,
  completedAt: 2,
  comfyUrl: COMFY,
  images: files.map(filename => ({ filename, subfolder: '', type: 'output' })),
  ...extra,
});
const save = (who: Who, ...rows: object[]) =>
  m.gallery.upsertGalleryEntries(who.userId ?? '', rows as never);
const keep = (who: Who, entryId: string, buffer: Buffer, filename: string) =>
  m.media.persistGalleryOriginalFile({
    userId: who.userId,
    entryId,
    buffer,
    contentType: filename.endsWith('.mp4') ? 'video/mp4' : 'image/png',
    filename,
  });
/** A job's output in ComfyUI. */
function made(who: Who, name: string, graph = false) {
  comfyFiles.set(name, picture(`the bytes of ${name}`));
  const promptId = `job-of-${name}`;
  m.owners.recordComfyFileOwner({ filename: name, subfolder: '', type: 'output' }, who.userId ?? '', 'output', {
    promptId,
  });
  if (graph)
    m.graphs.recordSubmittedGraph({
      promptId,
      graph: { '1': { class_type: 'CLIPTextEncode', inputs: { text: 'a garden, morning light' } } },
    });
}
/** What this file, or this entry, was made from: a picture that needs the full check. */
function madeFromAdult(who: Who, { file, entryId }: { file?: string; entryId?: string }) {
  made(who, 'the-source.png');
  m.graphs.recordSubmittedGraph({
    promptId: 'job-of-the-source.png',
    graph: { '1': { class_type: 'CLIPTextEncode', inputs: { text: 'A nude woman, explicit.' } } },
  });
  const source = { url: view('the-source.png') };
  if (file) {
    const it = { filename: file, subfolder: '', type: 'output' };
    m.register.recordAdultHeldDerived(who.userId, [source], [it]);
  }
  if (entryId) m.register.recordAdultMadeCopy(who.userId, entryId, source);
}
const filmBytes = (which = '1') => Buffer.from(`a whole film, take ${which}`);

type Shot = { url?: string; entryId?: string; pipUrl?: string };
/** Three shots: one listed by a row, one kept by its row's address, one whose row is gone. */
function shotsOf(who: Who): Shot[] {
  made(who, 'listed.png');
  made(who, 'by-row.png');
  save(who, row('listed', ['listed.png']), row('by-row', ['by-row.png']));
  keep(who, 'gone', picture('a still whose row is gone'), 'gone.png');
  return [
    { url: view('listed.png'), entryId: 'listed' },
    { url: media('by-row'), entryId: 'by-row' },
    { url: media('gone'), entryId: 'gone' },
  ];
}
type Of = { shots?: Shot[]; logo?: string; extra?: object };
function filmOf(who: Who, { shots = shotsOf(who), logo, extra = {} }: Of = {}) {
  keep(who, FILM, filmBytes(), 'the-film.mp4');
  save(who, {
    ...row(FILM, ['the-film.mp4'], { prompt: 'Assembled film · A day', derivedKind: 'film' }),
    cutRecipe: {
      version: 1,
      shots: shots.map(shot => ({ title: '', kind: 'still', ...shot })),
      ...(logo ? { logo: { url: logo } } : {}),
    },
    ...extra,
  });
}
const stored = (who: Who) => JSON.stringify(m.gallery.readGalleryEntryById(who.userId ?? '', FILM));
const why = (who: Who) =>
  m.heldServer.adultHeldIndexFor(who.userId).marks?.({ entryId: FILM })[0]?.why ?? null;
const headers = (who: Who) => ({
  'content-type': 'application/json',
  ...(who.cookie ? { cookie: who.cookie } : {}),
});
/** Every way out of the film: its own, and as a shot of another film or an editor package. */
async function goesBy(who: Who): Promise<string[]> {
  const out = await leavesBy(who, FILM_AT, FILM);
  const post = (url: string, body: object) =>
    new Request(`http://castcut.test${url}`, { method: 'POST', headers: headers(who), body: JSON.stringify(body) });
  if ((await m.share.POST(post('/api/film/review', { entryId: FILM }))).status === 200) out.push('link');
  const shots = [{ url: FILM_AT, entryId: FILM, title: 'F', kind: 'clip' }];
  const packed = await m.pack.POST(post('/api/film/export', { recipe: { version: 1, shots }, name: 'F' }));
  if (packed.status !== 409) out.push('package');
  await settled();
  return out;
}
const ALL = ['page', 'film', 'zip', 'cloud', 'review', 'backup', 'bundle', 'link', 'package'];
/** Asked for once, and checked. */
async function checked(who: Who, of: Of = {}) {
  filmOf(who, of);
  const first = await goesBy(who);
  assert.deepEqual(first, [], 'held when first asked for');
}
const openLink = (who: Who) => {
  const { token } = m.reviews.createFilmReview({ entryId: FILM, ownerId: who.userId, title: 'F' });
  const context = { params: Promise.resolve({ token }) };
  return async (by: 'link' | 'video' = 'link') => {
    const answer = await m[by].GET(new Request('http://castcut.test/x'), context);
    return { status: answer.status, said: answer.status === 200 ? '' : ((await answer.json()) as { error: string }).error };
  };
};
const db = async () => (await import('../sqlite/studio-db')).getStudioDb();
const sha = (bytes: Buffer) => m.seal.sha256Hex(new Uint8Array(bytes));
async function answerKeys(bytes: Buffer): Promise<string[]> {
  const rows = (await db())
    .prepare('SELECT file_key AS key FROM comfy_file_checks WHERE sha256 = ? ORDER BY file_key')
    .all(sha(bytes)) as { key: string }[];
  return rows.map(({ key }) => key);
}

for (const mode of MODES)
  describe(`a film whose clips left the Gallery (${mode})`, () => {
    it('every file in it passed, and the film by its frames: it goes everywhere, its row as it was', async () => {
      const who = userOf(mode);
      filmOf(who);
      const before = stored(who);
      assert.equal(why(who), SAYS.filmChecking);
      assert.deepEqual(await goesBy(who), []);
      assert.deepEqual([opened > 0, framesAsked > 0], [true, true]);
      assert.deepEqual((await goesBy(who)).sort(), [...ALL].sort());
      assert.equal(stored(who), before);
      assert.equal(m.verdict.entryConfirmed(who.userId, FILM), false, 'no marker');
      // As after a restart: the stored answers say so again, once the file was read. It is never
      // read while someone waits for the answer.
      const asked = [opened, framesAsked];
      m.own.resetFilmOwnChecksForTests();
      const read = mock.method(fs, 'readSync');
      try {
        assert.equal(why(who), SAYS.filmChecking);
        assert.equal(read.mock.callCount(), 0);
      } finally {
        read.mock.restore();
      }
      await settled();
      assert.equal(why(who), null);
      assert.deepEqual([opened, framesAsked], asked, 'and not checked again');
    });

    it('its frames passed in an earlier version (age-passes.ts): asked once more', async () => {
      const who = userOf(mode);
      await checked(who);
      assert.deepEqual((await goesBy(who)).sort(), [...ALL].sort());
      // As an earlier version wrote it.
      const old = (await db()).prepare(
        "UPDATE comfy_file_checks SET reason = replace(reason, 'ages,', '') WHERE sha256 = ? AND reason LIKE 'asked=%frames%'"
      );
      assert.equal(old.run(sha(filmBytes())).changes > 0, true);
      m.own.resetFilmOwnChecksForTests();
      const asked = framesAsked;
      assert.deepEqual(await goesBy(who), []);
      assert.deepEqual((await goesBy(who)).sort(), [...ALL].sort());
      const again = framesAsked;
      assert.equal(again > asked, true, 'asked');
      await goesBy(who);
      assert.equal(framesAsked, again, 'and only once');
      // The model doesn't say it is about grown-ups now: the film stays.
      old.run(sha(filmBytes()));
      m.own.resetFilmOwnChecksForTests();
      ofFilm = 'no';
      await goesBy(who);
      assert.deepEqual(await goesBy(who), []);
    });

    for (const now of ['yes', 'no'] as const)
      it(`a shot in it passed before, asked once more: ${now === 'yes' ? 'the film goes' : 'it stays'}`, async () => {
        const who = userOf(mode);
        // (Its scene is plain, but it reads as adult: otherwise a clean read is enough.)
        flagged = true;
        made(who, 'plain.png', true);
        await checked(who, { shots: [{ url: view('plain.png') }] });
        await goesBy(who);
        assert.deepEqual((await goesBy(who)).sort(), [...ALL].sort());
        // As an earlier version left it: the full check's pass, and its text under the file's name.
        const { writeComfyFileCheck } = m.owners;
        const key = m.check.adultFileKey({ filename: 'plain.png', subfolder: '', type: 'output' })!;
        const of = sha(comfyFiles.get('plain.png')!);
        writeComfyFileCheck(m.verdict.gateKeyOf(key), of, 'clear', 'asked=age,bare|clearly adult (95%)');
        writeComfyFileCheck(key, of, 'clear', 'the adult check passed it');
        m.own.resetFilmOwnChecksForTests();
        ofRest = now;
        let asks = 0;
        m.untraced.setUntracedCheckDepsForTests({
          ask: async () => ((asks += 1), reply(ofRest)),
          askClip: async () => null,
          log: () => undefined,
        });
        assert.equal(why(who) === null, false, 'the film waits for it');
        for (let i = 0; i < 3; i += 1) await goesBy(who);
        assert.deepEqual((await goesBy(who)).sort(), now === 'yes' ? [...ALL].sort() : []);
        assert.equal(asks, 1, 'asked once');
      });

    for (const there of [true, false])
      it(`one check of the film answers its ways out too (its file ${there ? 'is' : 'isn’t'} in ComfyUI)`, async () => {
        const who = userOf(mode);
        if (there) comfyFiles.set('the-film.mp4', filmBytes());
        await checked(who);
        const asked = [opened, framesAsked];
        assert.deepEqual((await goesBy(who)).sort(), [...ALL].sort());
        assert.deepEqual([opened, framesAsked], asked);
      });

    for (const [how, reason] of [
      ['an ordinary picture', () => m.verdict.ORDINARY_WHY],
      ['a clearly adult one', () => 'clearly adult'],
    ] as const)
      it(`a shot is the app’s converted copy of a still made from ${how}: the film ${how === 'an ordinary picture' ? 'stays' : 'goes'}`, async () => {
        const who = userOf(mode);
        const flat = { width: 64, height: 32, channels: 3 as const, background: '#aa3333' };
        const turned = sharp({ create: flat }).withMetadata({ orientation: 6 });
        const copy = await upload(who, 'a-copy.jpg', await turned.jpeg().toBuffer());
        // The still it is a copy of, of a scene that must stay clothed, and what that was made from.
        for (const name of ['the-still.png', 'source.png']) {
          made(who, name);
          if (name === 'the-still.png') comfyFiles.set(name, await turned.clone().jpeg().toBuffer());
          const file = { filename: name, subfolder: '', type: 'output' };
          const why = name === 'source.png' ? reason() : 'clearly adult';
          const key = m.verdict.gateKeyOf(m.check.adultFileKey(file)!);
          m.verdict.writeGateVerdict(key, sha(comfyFiles.get(name)!), 'clear', ['bare'], why);
        }
        m.graphs.recordSubmittedGraph({
          promptId: 'job-of-the-still.png',
          graph: { '1': { class_type: 'CLIPTextEncode', inputs: { text: 'a room in the evening' } } },
          scene: { rating: 'suggestive' } as never,
        });
        save(who, row('the-still', ['the-still.png'], { promptId: 'job-of-the-still.png' }));
        const source = { url: view('source.png') };
        const file = { filename: 'the-still.png', subfolder: '', type: 'output' };
        m.register.recordAdultHeldDerived(who.userId, [source], [file]);
        filmOf(who, { shots: [...shotsOf(who), { url: view(copy, 'input') }] });
        for (let i = 0; i < 2; i += 1) await goesBy(who);
        const stays = how === 'an ordinary picture';
        assert.deepEqual((await goesBy(who)).sort(), stays ? [] : [...ALL].sort());
        const said = why(who);
        assert.equal(stays ? said !== null && said.length > 0 : said === null, true, 'says why');
      });

    it('its file refused: withheld, and not asked about again', async () => {
      const who = userOf(mode);
      ofFilm = 'no';
      await checked(who);
      const asked = framesAsked;
      const open = openLink(who);
      passes(11 * MIN);
      assert.deepEqual(await goesBy(who), []);
      assert.equal(m.heldServer.adultHeldIndexFor(who.userId).state({ entryId: FILM }), 'withheld');
      assert.equal((await open()).status, 410);
      assert.equal(framesAsked, asked);
    });

    it('no answer on its file: it waits, said so, and is asked again after 10 minutes', async () => {
      const who = userOf(mode);
      ofFilm = null;
      await checked(who);
      assert.equal(why(who), SAYS.filmNoAnswer);
      const asked = framesAsked;
      ofFilm = 'yes';
      for (let i = 0; i < 9; i += 1) {
        passes(MIN);
        why(who);
        await settled();
      }
      assert.equal(framesAsked, asked);
      passes(2 * MIN);
      why(who);
      await settled();
      assert.deepEqual((await goesBy(who)).sort(), [...ALL].sort());
    });

    it('a file in it can’t be had and has no check: the film stays, and is not read', async () => {
      const who = userOf(mode);
      const shots = shotsOf(who);
      comfyFiles.delete('listed.png');
      let asks = 0;
      const real = globalThis.fetch;
      globalThis.fetch = ((...args: Parameters<typeof fetch>) => {
        if (String(args[0]).includes('listed.png')) asks += 1;
        return real(...args);
      }) as typeof fetch;
      filmOf(who, { shots });
      why(who);
      await settled();
      const once = asks;
      for (let i = 0; i < 9; i += 1) {
        passes(MIN);
        why(who);
        await settled();
      }
      assert.deepEqual([once > 0, asks], [true, once], 'at most every 10 minutes');
      globalThis.fetch = real;
      passes(2 * MIN);
      assert.deepEqual(await goesBy(who), []);
      assert.deepEqual([opened, framesAsked, why(who)], [0, 0, SAYS.clipsGone]);
      // The same film with that file there.
      made(who, 'listed.png');
      passes(11 * MIN);
      why(who);
      await settled();
      assert.deepEqual((await goesBy(who)).sort(), [...ALL].sort());
    });

    describe('a file in it whose check gives no answer at first', () => {
      type Read = 'clean' | 'none' | 'adult';
      let asks = 0;
      let toModel = 0;
      let read: Read = 'none';
      let said: ReturnType<typeof reply>;
      let during: () => unknown = () => undefined;
      /**
       * The reads of this file and the questions to the model about it are counted; `read` and
       * `said` are the answers.
       */
      const film = (who: Who, name: string, at: 'row' | 'file', kept = false) => {
        [asks, toModel, read, said, during] = [0, 0, 'none', reply(null), () => undefined];
        const shots = shotsOf(who);
        made(who, name);
        const its = comfyFiles.get(name)!;
        save(who, row('asked', [name]));
        if (kept) keep(who, 'asked', its, name);
        const base64 = its.toString('base64');
        m.untraced.setUntracedCheckDepsForTests({
          classify: async bytes => {
            if (!Buffer.from(bytes).equals(its)) return { flag: 'clean', score: 0.01 };
            asks += 1;
            await during();
            if (read === 'none') throw new Error('not now');
            return read === 'clean' ? { flag: 'clean', score: 0.01 } : { flag: 'adult', score: 0.99 };
          },
          ask: async image => {
            // (The kept still with no row is asked about too.)
            if (!image.includes(base64)) return reply('yes');
            toModel += 1;
            return said;
          },
          askClip: async () => null,
          log: () => undefined,
        });
        m.verdict.setServerGateAskForTests(async ({ imageDataUrl }) => {
          if (!imageDataUrl.includes(base64)) return reply(ofFilm);
          toModel += 1;
          return said;
        });
        shots.push({ url: at === 'row' ? media('asked') : view(name), entryId: 'asked' });
        filmOf(who, { shots });
      };
      /** The film is asked for, and the checks that starts end. */
      const ask = async (who: Who) => {
        m.own.askFilmOwnCheck(who.userId, FILM);
        await settled();
      };

      for (const name of ['asked.png', 'asked.mp4'])
        for (const [how, at, kept] of [
          ['by its row, with no kept file', 'row', false],
          ['by its row, with a kept file', 'row', true],
          ['by its file', 'file', false],
        ] as const)
          it(`${name}, named ${how}: asked again after 10 minutes, and the film goes`, async () => {
            const who = userOf(mode);
            film(who, name, at, kept);
            await ask(who);
            const first = asks;
            assert.deepEqual([first > 0, why(who) === null], [true, false]);
            [read, said] = ['clean', reply('yes')];
            passes(9 * MIN);
            await ask(who);
            assert.equal(asks, first);
            passes(2 * MIN);
            await ask(who);
            assert.deepEqual([asks > first, why(who)], [true, null]);
            assert.deepEqual((await goesBy(who)).sort(), [...ALL].sort());
          });

      it('still no answer: one check in 10 minutes, however often the film is asked for', async () => {
        const who = userOf(mode);
        film(who, 'asked.png', 'row');
        const each: number[] = [];
        for (let i = 0; i < 44; i += 1) {
          const before = asks;
          await ask(who);
          if (asks > before) each.push(asks - before);
          passes(MIN);
        }
        assert.deepEqual([each, toModel], [[1, 1, 1, 1, 1], 5]);
        assert.equal(why(who), SAYS.filmNoAnswer);
      });

      it('its check runs already, for another way out: the film waits for that one', async () => {
        const who = userOf(mode);
        film(who, 'asked.png', 'row');
        await ask(who);
        passes(11 * MIN);
        let end: () => void = () => undefined;
        const held = new Promise<void>(resolve => (end = resolve));
        during = () => held;
        await leavesBy(who, view('asked.png'));
        for (let i = 0; i < 100 && asks < 2; i += 1) await new Promise(done => setTimeout(done, 5));
        assert.equal(asks, 2, 'the other one runs');
        m.own.askFilmOwnCheck(who.userId, FILM);
        await new Promise(done => setTimeout(done, 20));
        end();
        await settled();
        // (The film reads the picture once more, and the model isn't asked again.)
        assert.deepEqual([asks, toModel], [3, 2]);
      });

      it('another way out had it checked a minute ago: the film asks after 10 minutes', async () => {
        const who = userOf(mode);
        film(who, 'asked.png', 'row');
        await ask(who);
        passes(11 * MIN);
        await leavesBy(who, view('asked.png'));
        await settled();
        const known = asks;
        passes(MIN);
        await ask(who);
        // (The film reads the picture once more, and the model isn't asked again.)
        assert.deepEqual([asks, toModel], [known, 2]);
        [read, said] = ['clean', reply('yes')];
        passes(11 * MIN);
        await ask(who);
        assert.deepEqual([asks > known, why(who)], [true, null]);
      });

      for (const [clock, moves] of [
        ['is set back while it is checked', () => passes(-5 * MIN)],
        ['stands still', () => undefined],
      ] as const)
        it(`the clock ${clock}: one check`, async () => {
          const who = userOf(mode);
          film(who, 'asked.png', 'row');
          await ask(who);
          passes(11 * MIN);
          const still = Date.now();
          Date.now = () => still;
          during = moves;
          await ask(who);
          assert.deepEqual([asks, toModel], [2, 2]);
        });

      for (const answer of ['a "no"', 'nobody seen'])
        it(`${answer} when asked again: the film stays, and it isn’t asked about any more`, async () => {
          const who = userOf(mode);
          film(who, 'asked.png', 'row');
          await ask(who);
          read = 'adult';
          said =
            answer === 'a "no"'
              ? reply('no')
              : ({
                  available: true,
                  reply: { answer: 'yes', confidence: 95, people: 0, bare: 'no', youngestAge: null },
                } as never);
          passes(11 * MIN);
          await ask(who);
          assert.deepEqual([asks, why(who)], [2, SAYS.clipsGone]);
          for (let i = 0; i < 3; i += 1) {
            passes(61 * MIN);
            await ask(who);
          }
          assert.equal(asks, 2);
          assert.deepEqual(await goesBy(who), []);
        });

      for (const [answer, reads, says, then, times] of [
        ['a pass', 'clean', reply('yes'), null, 2],
        ['a "no"', 'adult', reply('no'), SAYS.clipsGone, 2],
        ['no answer', 'none', reply(null), SAYS.filmNoAnswer, 2],
      ] as const)
        it(`${answer}, with the film asked about while it is checked: that answer counts at once`, async () => {
          const who = userOf(mode);
          film(who, 'asked.png', 'row');
          await ask(who);
          [read, said] = [reads, says];
          // What is kept in memory is filled right before the answer is written.
          const seen: (string | null)[] = [];
          during = () => seen.push(why(who), why(who));
          passes(11 * MIN);
          await ask(who);
          assert.deepEqual([seen.length > 0, seen.includes(null)], [true, false]);
          assert.deepEqual([asks, why(who)], [times, then]);
        });

      it('a file with two contents on record: its own is read once', async () => {
        const who = userOf(mode);
        film(who, 'asked.png', 'row');
        m.owners.writeComfyFileCheck(
          m.check.adultFileKey({ filename: 'asked.png', subfolder: '', type: 'output' })!,
          sha(picture('two of them')),
          'pending',
          'the picture check could not read it',
          Date.now() - 60 * MIN
        );
        [read, said] = ['clean', reply('yes')];
        const each: number[] = [];
        for (let i = 0; i < 44; i += 1) {
          const before = asks;
          await ask(who);
          if (asks > before) each.push(asks - before);
          passes(MIN);
        }
        assert.deepEqual(each, [1]);
        assert.equal(why(who), SAYS.filmNoAnswer);
      });
    });

    it('a file ComfyUI no longer has, whose kept original is there: checked as that', async () => {
      const who = userOf(mode);
      const shots = shotsOf(who);
      keep(who, 'listed', comfyFiles.get('listed.png')!, 'listed.png');
      comfyFiles.delete('listed.png');
      await checked(who, { shots });
      assert.equal(why(who), null);
    });

    it('its file in ComfyUI is another one: each has its own check', async () => {
      const who = userOf(mode);
      comfyFiles.set('the-film.mp4', filmBytes('4'));
      await checked(who);
      assert.equal(why(who), null, 'its kept file passed');
      ofFilm = 'no';
      ofRest = 'no';
      assert.equal((await leavesBy(who, view('the-film.mp4'))).includes('zip'), false);
      await settled();
      assert.deepEqual(await leavesBy(who, view('the-film.mp4')), []);
      assert.equal(why(who) === null, false);
    });

    it('a file in it with no words on record: the film is checked by its frames', async () => {
      const who = userOf(mode);
      made(who, 'untold.png');
      await checked(who, { shots: [{ url: view('untold.png'), entryId: 'gone' }] });
      assert.deepEqual([why(who), framesAsked > 0], [null, true]);
    });

    for (const part of ['shot', 'overlay', 'logo'] as const)
      it(`${part} with no pass: it stays`, async () => {
        const who = userOf(mode);
        const shots = shotsOf(who);
        made(who, 'other.png');
        const other = view('other.png');
        if (part === 'shot') shots.push({ url: other });
        if (part === 'overlay') shots[0]!.pipUrl = other;
        await checked(who, { shots, ...(part === 'logo' ? { logo: other } : {}) });
        assert.equal(why(who), null, 'the control: all passed');
        const key = m.check.adultFileKey({ filename: 'other.png', subfolder: '', type: 'output' })!;
        (await db()).prepare('DELETE FROM comfy_file_checks WHERE file_key IN (?, ?)').run(key, `gate:${key}`);
        m.verdict.markEntryConfirmed(who.userId, FILM, sha(filmBytes()));
        assert.equal(why(who) === null, false);
      });

    describe('an answer since holds it again at once', () => {
      /** What another account is answered for it (with sign-in off there is none). */
      const others = (who: Who, otherwise: string) =>
        who.userId ? m.seal.adultFileVerdict('someone-else', { entryId: FILM }).verdict : otherwise;
      const later = {
        'a "no" on a shot': async () => {
          const [key] = await answerKeys(comfyFiles.get('listed.png')!);
          m.owners.writeComfyFileCheck(key!.replace('gate:', ''), 'f'.repeat(64), 'withheld', 'no');
        },
        'a wait on a shot': async () => {
          const [key] = await answerKeys(comfyFiles.get('by-row.png')!);
          m.owners.writeComfyFileCheck(key!.replace('gate:', ''), 'e'.repeat(64), 'pending', 'waits');
        },
        'a "no" on the still whose row is gone': async () => {
          m.owners.writeComfyFileCheck('f:other', sha(picture('a still whose row is gone')), 'withheld', 'no');
        },
        'a "no" on the film, under another name': async () => {
          m.owners.writeComfyFileCheck('f:other', sha(filmBytes()), 'withheld', 'no');
        },
        'a wait on the film, under another name': async () => {
          m.owners.writeComfyFileCheck('f:other', sha(filmBytes()), 'pending', 'waits');
        },
      };
      for (const [name, write] of Object.entries(later))
        it(name, async () => {
          const who = userOf(mode);
          await checked(who);
          assert.deepEqual([why(who), others(who, 'serve')], [null, 'serve']);
          passes(1000);
          await write();
          // A "no" isn't said as something still being checked.
          if (name.startsWith('a "no"')) assert.equal(why(who), SAYS.clipsGone);
          else assert.equal(why(who) === null, false);
          assert.equal(others(who, 'refuse'), 'refuse');
          assert.deepEqual(await leavesBy(who, FILM_AT, FILM), []);
        });

      it('another file in the film’s place: held, and checked anew', async () => {
        const who = userOf(mode);
        await checked(who);
        assert.deepEqual([why(who), others(who, 'serve')], [null, 'serve']);
        ofFilm = 'no';
        keep(who, FILM, filmBytes('2'), 'the-film.mp4');
        assert.deepEqual([why(who) === null, others(who, 'refuse')], [false, 'refuse']);
        passes(11 * MIN);
        why(who);
        await settled();
        assert.equal(m.heldServer.adultHeldIndexFor(who.userId).state({ entryId: FILM }), 'withheld');
      });
    });

    it('a kept still gets the check of its file: the film waits for it', async () => {
      const who = userOf(mode);
      const still = picture('a plate');
      keep(who, PLATE, still, 'plate.png');
      await checked(who, { shots: [{ url: media(PLATE) }] });
      assert.equal(why(who), null, 'the control: a plate needs no more');
      const { recordAdultKeptCopy } = await import('../sqlite/adult-held');
      const source = { filename: 'its-source.png', subfolder: '', type: 'output' };
      recordAdultKeptCopy(who.userId, PLATE, { file: source, sha256: sha(still) });
      assert.equal(why(who) === null, false);
    });

    it('a clean read of the film, where its frames are needed: it stays until they passed', async () => {
      const who = userOf(mode);
      filmOf(who);
      const file = { filename: 'the-film.mp4', subfolder: '', type: 'output' };
      ofFilm = null;
      await m.release.judgeFile(file, filmBytes(), { picture: true, bare: false, mustStayClothed: false, bareWithholds: false });
      assert.equal((await answerKeys(filmBytes())).length, 1, 'a clean read is stored');
      why(who);
      await settled();
      assert.equal(why(who), SAYS.filmNoAnswer);
      ofFilm = 'yes';
      passes(11 * MIN);
      why(who);
      await settled();
      assert.equal(why(who), null);
    });

    for (const then of ['yes', 'no'] as const)
      it(`a kept file in it with no row waits for the full check, and the film with it: ${then}`, async () => {
        const who = userOf(mode);
        ofRest = null;
        await checked(who);
        assert.deepEqual([opened, framesAsked], [0, 0], 'not before that file passed');
        ofRest = then;
        passes(11 * MIN);
        await goesBy(who);
        assert.deepEqual((await goesBy(who)).sort(), then === 'yes' ? [...ALL].sort() : []);
      });

    describe('a take in it whose file has new content: an older pass on fewer questions', () => {
      const older = () => picture('the older file');
      const comfyRef = (filename: string) => ({ filename, subfolder: '', type: 'output' });
      const newer = () => picture('the newer file');
      /** `was`: what the server's answer about the older content says. */
      const renewed = async (who: Who, was: 'too little' | 'no' | 'waits', comfy: 'gone' | 'older') => {
        const { gateKeyOf, writeGateVerdict, GATE_BARE_PENDING_WHY } = m.verdict;
        made(who, 'swap.png');
        comfyFiles.set('swap.png', older());
        save(who, row('swap', ['swap.png'], { prompt: 'A nude woman, explicit.' }));
        const key = gateKeyOf(m.check.adultFileKey(comfyRef('swap.png'))!);
        const answers = {
          'too little': ['clear', ['age'], 'passed'],
          no: ['withheld', ['age'], 'no'],
          waits: ['pending', ['age', 'bare'], GATE_BARE_PENDING_WHY],
        } as const;
        const [state, asked, why_] = answers[was];
        writeGateVerdict(key, sha(older()), state, asked, why_);
        if (comfy === 'gone') comfyFiles.delete('swap.png');
        keep(who, 'swap', newer(), 'swap.png');
        filmOf(who, { shots: [...shotsOf(who), { url: media('swap'), entryId: 'swap' }] });
        for (let tries = 0; tries < 3; tries += 1) {
          await goesBy(who);
          passes(11 * MIN);
        }
      };
      for (const comfy of ['gone', 'older'] as const) {
        it(`the newer one passed in full: the film goes (ComfyUI’s file: ${comfy})`, async () => {
          const who = userOf(mode);
          await renewed(who, 'too little', comfy);
          assert.equal(why(who), null);
          assert.deepEqual((await goesBy(who)).sort(), [...ALL].sort());
        });
        for (const was of ['no', 'waits'] as const)
          it(`the older answer is one that stands (${was}): the film stays (${comfy})`, async () => {
            const who = userOf(mode);
            await renewed(who, was, comfy);
            assert.deepEqual(await goesBy(who), []);
          });
      }
      it('no copy is kept, and ComfyUI has the newer one: the film goes', async () => {
        const who = userOf(mode);
        made(who, 'swap.png');
        save(who, row('swap', ['swap.png'], { prompt: 'A nude woman, explicit.' }));
        const key = m.verdict.gateKeyOf(m.check.adultFileKey(comfyRef('swap.png'))!);
        m.verdict.writeGateVerdict(key, sha(older()), 'clear', ['age'], 'passed');
        filmOf(who, { shots: [...shotsOf(who), { url: view('swap.png'), entryId: 'swap' }] });
        for (let tries = 0; tries < 3; tries += 1) {
          await goesBy(who);
          passes(11 * MIN);
        }
        assert.deepEqual((await goesBy(who)).sort(), [...ALL].sort());
      });
      it('marked as new content: an older pass isn’t enough, the newer one’s own is', async () => {
        const who = userOf(mode);
        filmOf(who);
        for (let tries = 0; tries < 2; tries += 1) await goesBy(who);
        assert.deepEqual((await goesBy(who)).sort(), [...ALL].sort());
        const { keptFileMarkKey } = await import('./kept-file-marks-server');
        const key = keptFileMarkKey(who.userId, 'by-row', 0, 'original');
        m.register.markKeptFileContent(who.userId, key, false);
        keep(who, 'by-row', newer(), 'by-row.png');
        assert.notEqual(why(who), null);
        for (let tries = 0; tries < 3; tries += 1) {
          await goesBy(who);
          passes(11 * MIN);
        }
        assert.deepEqual((await goesBy(who)).sort(), [...ALL].sort());
        const file = m.check.adultFileKey(comfyRef('by-row.png'))!;
        assert.equal(m.owners.readComfyFileCheck(file, sha(newer()))?.state, 'clear');
      });
      it('named by its address in ComfyUI: the file there is what counts, not the kept copy', async () => {
        const who = userOf(mode);
        made(who, 'swap.png');
        save(who, row('swap', ['swap.png'], { prompt: 'A nude woman, explicit.' }));
        const key = m.verdict.gateKeyOf(m.check.adultFileKey(comfyRef('swap.png'))!);
        m.verdict.writeGateVerdict(key, sha(older()), 'clear', ['age', 'bare'], 'passed');
        m.verdict.writeGateVerdict(key, sha(newer()), 'clear', ['age'], 'passed');
        keep(who, 'swap', older(), 'swap.png');
        comfyFiles.set('swap.png', newer());
        filmOf(who, { shots: [...shotsOf(who), { url: view('swap.png'), entryId: 'swap' }] });
        assert.deepEqual(await goesBy(who), []);
        for (let tries = 0; tries < 3; tries += 1) {
          await goesBy(who);
          passes(11 * MIN);
        }
        assert.deepEqual((await goesBy(who)).sort(), [...ALL].sort());
        const now = m.verdict.readGateVerdict(key, sha(newer()));
        assert.equal(now?.asked.has('bare'), true, 'the one in ComfyUI was asked about in full');
      });
      it('the newer one didn’t pass: the film stays', async () => {
        const who = userOf(mode);
        ofRest = null;
        m.verdict.setServerGateAskForTests(async () => reply(null));
        await renewed(who, 'too little', 'gone');
        assert.deepEqual(await goesBy(who), []);
      });
      it('the film’s own file didn’t pass: it stays', async () => {
        const who = userOf(mode);
        ofFilm = 'no';
        await renewed(who, 'too little', 'gone');
        assert.deepEqual(await goesBy(who), []);
      });
    });

    it('a clip made from a picture with the full check: the film is checked by its frames', async () => {
      const who = userOf(mode);
      const shot = { url: view('plain.png'), entryId: 'gone' };
      made(who, 'plain.png', true);
      madeFromAdult(who, { file: 'plain.png' });
      await checked(who, { shots: [shot] });
      assert.deepEqual([why(who), framesAsked > 0], [null, true]);
    });

    it('such a clip waits for the full check, and the film with it', async () => {
      const who = userOf(mode);
      made(who, 'plain.png', true);
      await checked(who, { shots: [{ url: view('plain.png'), entryId: 'gone' }] });
      assert.deepEqual([why(who), framesAsked], [null, 0], 'the control: nothing it was made from');
      // On record: nobody is in it. Enough so far, and not for what it needs next.
      const reason = `asked=bare|${m.verdict.NOBODY_WHY}`;
      (await db())
        .prepare("UPDATE comfy_file_checks SET reason = ? WHERE sha256 = ? AND file_key LIKE 'gate:%'")
        .run(reason, sha(comfyFiles.get('plain.png')!));
      madeFromAdult(who, { file: 'plain.png' });
      ofRest = null;
      for (let tries = 0; tries < 2; tries += 1) {
        assert.equal(why(who) === null, false);
        assert.deepEqual(await goesBy(who), []);
        passes(11 * MIN);
      }
      assert.equal(framesAsked, 0, 'the film isn’t asked about before its clip passed');
      ofRest = 'yes';
      why(who);
      await settled();
      assert.deepEqual([why(who), framesAsked > 0], [null, true]);
    });

    for (const [name, shot, of] of [
      ['a clip with no words on record', { url: view('listed.png'), entryId: 'gone' }, { file: 'listed.png' }],
      ['a kept still', { url: media('gone'), entryId: 'gone' }, { entryId: 'gone' }],
    ] as const)
      for (const read of ['clean', 'adult'] as const)
        for (const from of [true, false])
          it(`${name}, read as ${read}${from ? ', made from such a picture' : ''}: passed in full, the film goes`, async () => {
            const who = userOf(mode);
            shotsOf(who);
            if (from) madeFromAdult(who, of);
            if (read === 'adult')
              m.untraced.setUntracedCheckDepsForTests({
                classify: async () => ({ flag: 'adult', score: 0.99, why: 'stand-in' }) as never,
                ask: async () => reply(ofRest),
                askClip: async () => null,
                log: () => undefined,
              });
            filmOf(who, { shots: [shot] });
            for (let tries = 0; tries < 3; tries += 1) {
              why(who);
              await settled();
              passes(11 * MIN);
            }
            assert.equal(why(who), null);
          });

    for (const [seen, goes] of [['no skin', true], ['skin', false], ['no answer', false]] as const)
      it(`a kept still in the film, read as adult, is asked about age and skin: ${seen}`, async () => {
        const who = userOf(mode);
        keep(who, PLATE, picture('a plate'), 'plate.png');
        m.untraced.setUntracedCheckDepsForTests({
          classify: async () => ({ flag: 'adult', score: 0.99, why: 'stand-in' }) as never,
          ask: async () => reply('yes'),
          askClip: async () => null,
          log: () => undefined,
        });
        let skinAsked = 0;
        let says: string = seen;
        m.verdict.setServerGateAskForTests(async ({ clothed }) => {
          if (!clothed) return reply('yes');
          skinAsked += 1;
          if (says === 'no answer') return reply(null);
          const bare = says === 'skin' ? 'yes' : 'no';
          return {
            available: true,
            reply: { answer: 'yes', confidence: 95, people: 1, youngestAge: 30, bare },
          } as never;
        });
        const own = async () => (await leavesBy(who, media(PLATE), PLATE)).sort();
        await own();
        await settled();
        const before = await own();
        assert.equal(before.length, 7);
        filmOf(who, { shots: [{ url: media(PLATE) }] });
        const tryAgain = async () => {
          passes(11 * MIN);
          why(who);
          await settled();
          return why(who) === null;
        };
        const went = (await tryAgain()) || (await tryAgain());
        assert.deepEqual([went, skinAsked > 0], [goes, true]);
        assert.deepEqual(await own(), before);
        const asks = skinAsked;
        says = 'no skin';
        const later = await tryAgain();
        // Seen: that stands. No answer: asked again.
        assert.deepEqual([later, skinAsked > asks], [seen !== 'skin', seen === 'no answer']);
        assert.deepEqual(await own(), before);
      });

    it('a kept still made from such a picture: the same', async () => {
      const who = userOf(mode);
      keep(who, PLATE, picture('a plate'), 'plate.png');
      await checked(who, { shots: [{ url: media(PLATE) }] });
      assert.equal(why(who), null, 'the control');
      madeFromAdult(who, { entryId: PLATE });
      ofRest = null;
      assert.equal(why(who) === null, false);
      assert.deepEqual(await goesBy(who), []);
      ofRest = 'yes';
      passes(11 * MIN);
      why(who);
      await settled();
      assert.equal(why(who), null);
    });

    it('guard: ordinary files: the picture read of the film is enough', async () => {
      const who = userOf(mode);
      made(who, 'plain.png', true);
      await checked(who, { shots: [{ url: view('plain.png'), entryId: 'gone' }] });
      assert.deepEqual([why(who), framesAsked], [null, 0]);
      // Flagged by that read: its frames are asked about.
      flagged = true;
      ofFilm = 'no';
      m.classifier.setNudityClassifierForTests({
        scorer: async () => async () => 0.99,
        openSource: async () => {
          const rgb = async () => ({ data: new Uint8Array([1, 2, 3]), width: 1, height: 1 });
          return { kind: 'clip', durationSec: 2, samples: [{ at: 0, rgb }], frameAt: rgb };
        },
      });
      keep(who, FILM, filmBytes('3'), 'the-film.mp4');
      passes(11 * MIN);
      why(who);
      await settled();
      assert.equal(m.heldServer.adultHeldIndexFor(who.userId).state({ entryId: FILM }), 'withheld');
    });

    for (const [name, change] of Object.entries<(shots: Shot[]) => void>({
      'no clip list': (shots: Shot[]) => void shots.splice(0),
      'a shot that names no file': (shots: Shot[]) => void shots.push({ entryId: 'listed' }),
      'a shot sent inline': (shots: Shot[]) => void shots.push({ url: 'data:image/png;base64,AAAA' }),
      'a shot of another engine': (shots: Shot[]) =>
        void shots.push({ url: '/api/fal/view?filename=listed.png&subfolder=&type=output' }),
      'a shot whose row and kept file are gone': (shots: Shot[]) =>
        void shots.push({ url: media('nowhere'), entryId: 'nowhere' }),
    }))
      it(`${name}: it stays, and nothing is asked`, async () => {
        const who = userOf(mode);
        const shots = shotsOf(who);
        change(shots);
        filmOf(who, { shots });
        assert.equal(why(who), shots.length === 0 ? SAYS.noClipList : SAYS.clipsGone);
        assert.deepEqual(await goesBy(who), []);
        passes(11 * MIN);
        assert.deepEqual(await goesBy(who), []);
        assert.deepEqual([opened, framesAsked], [0, 0]);
      });

    for (const own of ['none', 'pending'])
      it(`every file in it passed, the film’s own answer: ${own}: it stays`, async () => {
        const who = userOf(mode);
        ofFilm = null;
        await checked(who);
        const bytes = own === 'none' ? filmBytes('5') : filmBytes();
        if (own === 'none') keep(who, FILM, bytes, 'the-film.mp4');
        assert.equal((await answerKeys(bytes)).length > 0, own === 'pending');
        m.verdict.markEntryConfirmed(who.userId, FILM, sha(bytes));
        assert.equal(why(who) === null, false);
        assert.deepEqual(await leavesBy(who, FILM_AT, FILM), []);
      });

    it('its file’s frames can’t be read: it stays', async () => {
      const who = userOf(mode);
      filmOf(who);
      keep(who, FILM, Buffer.from('not a clip at all'), 'the-film.mp4');
      why(who);
      await settled();
      assert.deepEqual([why(who), framesAsked], [SAYS.filmNoAnswer, 0]);
    });

    it('a stitch: it stays', async () => {
      const who = userOf(mode);
      filmOf(who, { shots: shotsOf(who).slice(2), extra: { prompt: 'Stitched film · 3 clips', userTags: ['film', 'stitch'] } });
      assert.equal(why(who), SAYS.clipsGone);
      await settled();
      assert.equal(opened, 0);
      // Its kept file is read by the ways out themselves too.
      for (let i = 0; i < 3; i += 1) assert.deepEqual(await goesBy(who), []);
      assert.equal(why(who), SAYS.clipsGone);
    });

    it('too large to be checked: said, not read, and told to the administrator', async () => {
      const who = userOf(mode);
      m.own.setFilmMaxBytesForTests(filmBytes().length - 1);
      filmOf(who);
      assert.equal(why(who), SAYS.filmTooLarge);
      await settled();
      assert.equal(opened, 0);
      const told = m.notices.readServerNotices({ owner: who.userId, sinceAt: 0 }).notices;
      assert.equal(told.some(notice => notice.body?.includes('too large to be checked')), true);
      // On the administrator's list, once, with no Release.
      const list = () =>
        m.notices
          .readServerNotices({ owner: null, sinceAt: 0 })
          .notices.filter(({ key }) => key.startsWith('adult-film-too-large:'));
      const { seq } = m.notices.readServerNotices({ owner: null, sinceAt: 0 });
      assert.deepEqual([list().length, list()[0]!.body?.includes(FILM)], [1, true]);
      assert.equal(/release/i.test(JSON.stringify(list())), false);
      passes(11 * MIN);
      assert.deepEqual(await goesBy(who), []);
      assert.deepEqual([list().length, opened], [1, 0]);
      assert.equal(typeof seq, 'number');
      m.own.setFilmMaxBytesForTests(filmBytes().length);
      passes(11 * MIN);
      why(who);
      await settled();
      assert.equal(why(who), null);
    });

    it('guard: a pass the server confirmed: the film goes', async () => {
      const who = userOf(mode);
      const shots = shotsOf(who);
      shots.push({ url: media('nowhere'), entryId: 'nowhere' });
      comfyFiles.set('the-film.mp4', filmBytes());
      filmOf(who, { shots, extra: { adultCheck: { state: 'passed', at: 5 } } });
      const index = () => m.heldServer.adultHeldIndexFor(who.userId);
      assert.equal(index().held({ entryId: FILM }), true);
      await settled();
      assert.equal(m.verdict.entryConfirmed(who.userId, FILM), true);
      assert.equal(index().held({ entryId: FILM }), false);
    });

    it('its open link: waiting (409) while it is checked, one check in 10 minutes, then it plays', async () => {
      const who = userOf(mode);
      ofFilm = null;
      await checked(who);
      const open = openLink(who);
      const asked = framesAsked;
      for (let i = 0; i < 20; i += 1) {
        passes(20_000);
        for (const by of ['link', 'video'] as const) {
          const { status, said } = await open(by);
          assert.deepEqual([status, /has no answer about it yet/.test(said)], [409, true]);
        }
      }
      await settled();
      assert.equal(framesAsked, asked);
      ofFilm = 'yes';
      passes(5 * MIN);
      assert.equal((await open()).status, 409);
      await settled();
      for (const by of ['link', 'video'] as const) assert.equal((await open(by)).status, 200);
    });

    it('its file changes while it is read: that is no answer', async () => {
      const who = userOf(mode);
      filmOf(who);
      m.verdict.setServerGateAskForTests(async () => {
        const root = path.join(process.env.PROMPT_DATA_DIR!, 'gallery-media', who.userId ?? '_global');
        fs.writeFileSync(path.join(root, FILM, 'original'), filmBytes('9'));
        return reply('yes');
      });
      why(who);
      await settled();
      assert.deepEqual(await answerKeys(filmBytes()), []);
      assert.equal(why(who) === null, false);
    });
  });

it('with a file of someone else’s: it stays, with the words of a file that can’t be had', async () => {
  const alice = userOf('sign-in on');
  const bob: Who = { userId: 'bob', cookie: signIn('bob') };
  made(bob, 'theirs.png');
  await leavesBy(bob, view('theirs.png'));
  await settled();
  const shots = [...shotsOf(alice), { url: view('theirs.png') }];
  filmOf(alice, { shots });
  assert.equal(why(alice), SAYS.clipsGone);
  await settled();
  assert.deepEqual([await goesBy(alice), opened], [[], 0]);
});

for (const says of ['yes', 'no'] as const)
  it(`the film’s own file ${says === 'yes' ? 'passed' : 'refused'}: the answer is kept under this account’s names only`, async () => {
    const alice = userOf('sign-in on');
    const bob: Who = { userId: 'bob', cookie: signIn('bob') };
    const theirs = { filename: 'theirs.mp4', subfolder: '', type: 'output' };
    const key = m.check.adultFileKey(theirs)!;
    made(bob, 'theirs.mp4');
    ofFilm = says;
    filmOf(alice, { extra: { images: [theirs], promptId: 'job-of-theirs.mp4' } });
    why(alice);
    await settled();
    assert.equal(framesAsked > 0, true, 'the film was checked');
    const index = m.heldServer.adultHeldIndexFor(alice.userId);
    if (says === 'yes') assert.equal(why(alice), null);
    else assert.equal(index.state({ entryId: FILM }), 'withheld');
    const { adultFileKeyNeedsFullCheck } = await import('../sqlite/adult-held');
    const rows = (await db())
      .prepare('SELECT COUNT(*) AS n FROM comfy_file_checks WHERE file_key IN (?, ?)')
      .get(key, `gate:${key}`) as { n: number };
    assert.deepEqual(
      [rows.n, m.untraced.storedFilePassStands(key), adultFileKeyNeedsFullCheck(key)],
      [0, false, false]
    );
    // Each account's file goes by its own check.
    if (says === 'no') {
      m.gallery.removeGalleryEntriesByPromptIds('alice', ['job-of-theirs.mp4']);
      const { readAdultHeldRegister } = await import('../sqlite/adult-held');
      assert.equal(readAdultHeldRegister('alice').entries[FILM]?.s, 'withheld', 'still held');
    }
    await leavesBy(bob, view('theirs.mp4'));
    await settled();
    assert.deepEqual(
      (await leavesBy(bob, view('theirs.mp4'))).sort(),
      ['backup', 'bundle', 'cloud', 'film', 'page', 'review', 'zip']
    );
  });
