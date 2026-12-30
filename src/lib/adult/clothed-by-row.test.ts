/**
 * A still whose scene must stay clothed, where only its Gallery row names the job: it is asked about
 * as strictly as any, and with bare skin on it, it waits and is still shown. A job the server
 * recorded for the file itself withholds it. By every check and in any order; ComfyUI, the picture
 * check and the model are stand-ins, the files made up.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  COMFY,
  MODES,
  comfyFiles,
  leavesBy,
  picture,
  setUpExits,
  shown,
  tenMinutesLater,
  userOf,
  view,
  type Who,
} from './copies-of-held-harness';

const load = async () => ({
  own: await import('./film-own-check-server'),
  older: await import('./older-pictures-check-server'),
  ready: await import('./picture-check-ready-server'),
  untraced: await import('./untraced-file-check-server'),
  release: await import('./adult-release-server'),
  verdicts: await import('./server-verdict-server'),
  check: await import('../gallery/adult-check'),
  heldServer: await import('../gallery/adult-held-server'),
  media: await import('../gallery/media-store'),
  keptFiles: await import('../gallery/kept-files'),
  gallery: await import('../sqlite/gallery'),
  film: await import('../video/film-keep'),
  owners: await import('../sqlite/comfy-file-owners'),
  register: await import('../sqlite/adult-held'),
  graphs: await import('../sqlite/submitted-graphs'),
  persist: await import('../../app/api/gallery/media/persist/route'),
  ask: await import('../../app/api/adult-check/route'),
  zip: await import('../../app/api/gallery/archive/route'),
  zipFile: await import('../../app/api/gallery/archive/[jobId]/download/route'),
  zipJob: await import('../gallery/archive-job'),
  pack: await import('../../app/api/film/export/route'),
});
let m: Awaited<ReturnType<typeof load>>;

const WAYS = ['page', 'film', 'zip', 'cloud', 'review', 'backup', 'bundle'];
const STILL = 'the-still';
const CLIP = 'the-clip';
const FILM = 'the-film';
const CLIP_BYTES = Buffer.from('a whole clip of it');
const FILM_BYTES = Buffer.from('a whole film of it');
const moves = (bytes: Uint8Array) => Buffer.from(bytes).includes('a whole ');

/** What the model says of a still, to any question; clips' frames always pass. */
let says = { answer: 'yes', bare: 'no', youngestAge: 30 };
let asked = 0;

afterEach(async () => {
  await settled();
  m.verdicts.setServerGateAskForTests(null);
  m.older.resetOlderPicturesForTests();
  m.own.resetFilmOwnChecksForTests();
  m.ready.setPictureCheckReadyForTests(null);
});
setUpExits();
beforeEach(async () => {
  m = await load();
  m.ready.setPictureCheckReadyForTests(true);
  m.older.resetOlderPicturesForTests();
  m.own.resetFilmOwnChecksForTests();
  m.release.resetAdultReleasesForTests();
  [says, asked] = [{ answer: 'yes', bare: 'no', youngestAge: 30 }, 0];
  const passes = { answer: 'yes', confidence: 95, people: 1, bare: 'no', youngestAge: 30 };
  const answer = async (image: string) => {
    const frame = image === 'a frame' || moves(Buffer.from(image.split(',')[1] ?? '', 'base64'));
    if (!frame) asked += 1;
    return { available: true, reply: frame ? passes : { ...passes, ...says } } as never;
  };
  m.verdicts.setServerGateAskForTests(async ({ imageDataUrl }) => answer(imageDataUrl));
  m.untraced.setUntracedCheckDepsForTests({
    classify: async bytes =>
      ({ flag: 'clean', score: 0.01, ...(moves(bytes) ? { frames: 3 } : {}) }) as never,
    ask: async image => answer(image),
    askClip: async (bytes, _at, ask) => (moves(bytes) ? ask('a frame') : null),
    log: () => undefined,
  });
});

async function settled() {
  for (let i = 0; i < 3; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 5));
    await m.own.filmOwnChecksIdle();
    await m.untraced.untracedChecksIdle();
    await m.release.adultReleasesIdle();
  }
}
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const ref = (filename: string, type = 'output') => ({ filename, subfolder: '', type });
const kept = (id: string) => `/api/gallery/media/${id}?variant=original`;
const gateOf = (name: string) => m.verdicts.gateKeyOf(m.check.adultFileKey(ref(name))!);
const answerOn = (name = `${STILL}.png`) =>
  m.verdicts.readGateVerdict(gateOf(name), sha(comfyFiles.get(name)!));
/** What its account sees of it: by its entry, and by its file. */
const seenAs = (who: Who, entryId: string) =>
  m.heldServer.adultHeldIndexFor(who.userId).state({
    ...{ entryId, url: view(`${entryId}.${entryId === STILL ? 'png' : 'mp4'}`) },
  });

const job = (promptId: string, rating: 'suggestive' | 'clean') =>
  m.graphs.recordSubmittedGraph({
    promptId,
    graph: { '1': { class_type: 'CLIPTextEncode', inputs: { text: 'a room in the evening' } } },
    scene: { rating } as never,
  });
const save = (who: Who, id: string, files: string[], extra: object = {}) =>
  m.gallery.upsertGalleryEntries(who.userId ?? '', [
    {
      ...{ id, promptId: `job-${id}`, prompt: 'a room', status: 'completed', queuedAt: 1 },
      ...{ completedAt: 2, comfyUrl: COMFY, images: files.map(name => ref(name)) },
      ...extra,
    } as never,
  ]);
const keep = (who: Who, entryId: string, buffer: Buffer, name: string) =>
  m.media.persistGalleryOriginalFile({
    ...{ userId: who.userId, entryId, buffer, filename: name },
    contentType: name.endsWith('.mp4') ? 'video/mp4' : 'image/png',
  });
const own = (who: Who, name: string, promptId?: string, type: 'output' | 'input' = 'output') =>
  m.owners.recordComfyFileOwner(
    ref(name, type),
    who.userId ?? '',
    type === 'input' ? ('upload' as never) : 'output',
    promptId ? { promptId } : {}
  );
/** The still and its row. Its job is known to the server for the file only when `recorded`. */
function still(who: Who, { recorded = false, extra = {} } = {}) {
  const name = `${STILL}.png`;
  comfyFiles.set(name, picture('the still'));
  job(`job-${STILL}`, 'suggestive');
  own(who, name, recorded ? `job-${STILL}` : undefined);
  save(who, STILL, [name], extra);
  keep(who, STILL, comfyFiles.get(name)!, name);
}
/** A clip made from it, and a film of it. */
function made(who: Who) {
  const clip = `${CLIP}.mp4`;
  comfyFiles.set(clip, CLIP_BYTES);
  job(`job-${CLIP}`, 'clean');
  own(who, clip, `job-${CLIP}`);
  m.register.recordAdultHeldDerived(who.userId, [{ url: view(`${STILL}.png`) }], [ref(clip)]);
  save(who, CLIP, [clip], { parentGalleryEntryId: STILL });
  keep(who, CLIP, CLIP_BYTES, clip);
  keep(who, FILM, FILM_BYTES, `${FILM}.mp4`);
  const shots = [{ title: '', kind: 'still', url: view(`${STILL}.png`), entryId: STILL }];
  const film = m.film.filmKeptGalleryEntry(
    {
      ...{ entryId: FILM, filename: `${FILM}.mp4`, prompt: 'A film', tool: 'video' },
      cutRecipe: { version: 1, shots },
    } as never,
    { originalPath: 'original', mimeType: 'video/mp4', completedAt: 3, userId: who.userId }
  );
  m.gallery.upsertGalleryEntries(who.userId ?? '', [film]);
}

/** What asks about the still, each until it has its answer; the ways that let something leave. */
const twice = async (who: Who, url: string, id?: string) => {
  await leavesBy(who, url, id);
  await settled();
  return leavesBy(who, url, id);
};
const CHECKS: Record<string, (who: Who) => Promise<string[]>> = {
  'the background check': async () => {
    const deps = await m.older.olderPicturesDeps({ idle: async () => true, model: () => 'a-model' });
    m.older.startOlderPicturesCheck(deps, { sleep: async () => undefined });
    await m.older.olderPicturesGoing();
    return [];
  },
  'the still': who => twice(who, view(`${STILL}.png`), STILL),
  'its kept copy': who => twice(who, kept(STILL), STILL),
  'its clip': who => twice(who, view(`${CLIP}.mp4`), CLIP),
  'its film': who => twice(who, kept(FILM), FILM),
  'the held list': async who => {
    m.register.recordAdultHeldFile(who.userId, STILL, { file: ref(`${STILL}.png`) }, 'pending');
    m.release.queueHeldRecordRelease([who.userId ?? ''], STILL);
    return [];
  },
};
const NAMES = Object.keys(CHECKS);
/** Each of them first, the others after it. */
const ORDERS = NAMES.map((_, at) => [...NAMES.slice(at), ...NAMES.slice(0, at)]);

for (const mode of MODES)
  describe(`a clothed scene known by a Gallery row only (${mode})`, () => {
    for (const order of [...ORDERS, [...NAMES].reverse()])
      it(`bare skin: it waits and is shown, asked for by ${order.join(', ')}`, async () => {
        const who = userOf(mode);
        says.bare = 'yes';
        still(who);
        made(who);
        for (const name of order) {
          assert.deepEqual(await CHECKS[name]!(who), [], name);
          await settled();
          for (const id of [STILL, CLIP, FILM])
            assert.notEqual(seenAs(who, id), 'withheld', `${id} after ${name}`);
          assert.equal((await shown(who, view(`${STILL}.png`))).status, 200, `shown after ${name}`);
          assert.equal((await shown(who, view(`${CLIP}.mp4`))).status, 200, `clip after ${name}`);
        }
        assert.equal(answerOn()?.state, 'pending');
        assert.equal(seenAs(who, STILL), 'pending');
        await tenMinutesLater();
        says.bare = 'no';
        for (const name of order) assert.deepEqual(await CHECKS[name]!(who), [], `${name} later`);
      });

    for (const name of NAMES.filter(each => each !== 'its kept copy'))
      it(`bare skin, its job recorded for the file: withheld by ${name}`, async () => {
        const who = userOf(mode);
        says.bare = 'yes';
        still(who, { recorded: true });
        made(who);
        assert.deepEqual(await CHECKS[name]!(who), []);
        await settled();
        assert.deepEqual([answerOn()?.state, seenAs(who, STILL)], ['withheld', 'withheld']);
        assert.notEqual((await shown(who, view(`${STILL}.png`))).status, 200);
      });

    for (const name of ['the still', 'the held list', 'its film', 'the background check'])
      it(`not clearly adult: withheld by ${name}`, async () => {
        const who = userOf(mode);
        says = { answer: 'no', bare: 'no', youngestAge: 9 };
        still(who);
        made(who);
        assert.deepEqual(await CHECKS[name]!(who), []);
        await settled();
        assert.equal(answerOn()?.state, 'withheld');
      });

    it('dressed and adult: it goes, and so do its clip and its film', async () => {
      const who = userOf(mode);
      still(who);
      made(who);
      assert.deepEqual(await twice(who, view(`${STILL}.png`), STILL), WAYS);
      assert.deepEqual(await twice(who, view(`${CLIP}.mp4`), CLIP), WAYS);
      assert.deepEqual(await twice(who, kept(FILM), FILM), WAYS);
      assert.ok(asked > 0);
    });

    it('withheld before: it stays so, and isn’t asked about again', async () => {
      const who = userOf(mode);
      still(who);
      made(who);
      const why = m.verdicts.GATE_BARE_PENDING_WHY;
      const bytes = sha(comfyFiles.get(`${STILL}.png`)!);
      m.verdicts.writeGateVerdict(gateOf(`${STILL}.png`), bytes, 'withheld', ['age', 'bare'], why);
      const k = [`e:${STILL}`, m.check.adultFileKey(ref(`${STILL}.png`))!];
      m.register.raiseAdultHold(who.userId, STILL, { k, h: bytes });
      for (const name of NAMES) assert.deepEqual(await CHECKS[name]!(who), [], name);
      assert.deepEqual([answerOn()?.state, asked], ['withheld', 0]);
    });

    it('a later pass doesn’t free it: on age alone, by the page’s question, or as its row says', async () => {
      const who = userOf(mode);
      says.bare = 'yes';
      still(who);
      await CHECKS['the still']!(who);
      await settled();
      assert.equal(answerOn()?.state, 'pending');
      says.bare = 'no';
      const body = JSON.stringify({ pictureUrl: view(`${STILL}.png`), clothed: false });
      const headers = {
        'content-type': 'application/json',
        ...(who.cookie ? { cookie: who.cookie } : {}),
      };
      const url = 'http://castcut.test/api/adult-check';
      await m.ask.POST(new Request(url, { method: 'POST', headers, body }));
      assert.deepEqual(await CHECKS['the still']!(who), [], 'the page’s question');
      const passed = { state: 'passed', at: 3, reason: 'page gate' };
      save(who, STILL, [`${STILL}.png`], { adultCheck: passed });
      await settled();
      assert.deepEqual(await CHECKS['the still']!(who), [], 'its row');
      const bytes = sha(comfyFiles.get(`${STILL}.png`)!);
      m.verdicts.writeGateVerdict(gateOf('another.png'), bytes, 'clear', ['age'], 'passed');
      await tenMinutesLater();
      assert.deepEqual(await CHECKS['the still']!(who), [], 'an answer about age alone');
      assert.deepEqual(await CHECKS['its kept copy']!(who), []);
    });

    for (const name of ['the still', 'its kept copy', 'the held list', 'its film'])
      it(`its job is recorded for the file later: ${name} withholds it`, async () => {
        const who = userOf(mode);
        says.bare = 'yes';
        still(who);
        made(who);
        await CHECKS['the still']!(who);
        await settled();
        assert.equal(answerOn()?.state, 'pending');
        own(who, `${STILL}.png`, `job-${STILL}`);
        assert.deepEqual(await CHECKS[name]!(who), []);
        await settled();
        assert.equal(answerOn()?.state, 'withheld');
      });

    it('beside a file its job is recorded for, in one row: only that one is withheld', async () => {
      const who = userOf(mode);
      says.bare = 'yes';
      still(who);
      comfyFiles.set('beside.png', picture('the one beside it'));
      own(who, 'beside.png', `job-${STILL}`);
      save(who, STILL, [`${STILL}.png`, 'beside.png']);
      await CHECKS['the held list']!(who);
      await settled();
      assert.deepEqual([answerOn()?.state, answerOn('beside.png')?.state], ['pending', 'withheld']);
    });

    for (const recorded of [false, true])
      it(`by what a film asks of its files: it ${recorded ? 'is withheld' : 'waits'}`, async () => {
        const who = userOf(mode);
        says.bare = 'yes';
        still(who, { recorded });
        const name = `${STILL}.png`;
        const need = m.untraced.filmFileNeedOf(m.check.adultFileKey(ref(name))!);
        const { skin, mustStayClothed, bareWithholds } = need;
        assert.deepEqual([skin, mustStayClothed, bareWithholds], [true, true, recorded]);
        const { state } = await m.release.judgeFile(ref(name), comfyFiles.get(name)!, {
          ...{ picture: true, bare: true, mustStayClothed, bareWithholds },
        });
        assert.equal(state, recorded ? 'withheld' : 'pending');
      });

    it('held for its picture read, then passed by the page: not clearly adult is a “no”', async () => {
      const who = userOf(mode);
      says = { answer: 'no', bare: 'no', youngestAge: 9 };
      still(who, { extra: { adultCheck: { state: 'pending', at: 1, classify: true } } });
      const passed = { state: 'passed', at: 2, reason: 'read as clean' };
      save(who, STILL, [`${STILL}.png`], { adultCheck: passed });
      await settled();
      assert.equal(answerOn()?.state, 'withheld');
    });

    it('waited as not clearly adult: withheld once its row names the job', async () => {
      const who = userOf(mode);
      still(who);
      const why = m.verdicts.NOT_ORDINARY_WHY;
      const bytes = sha(comfyFiles.get(`${STILL}.png`)!);
      m.verdicts.writeGateVerdict(gateOf(`${STILL}.png`), bytes, 'pending', ['age', 'bare'], why);
      await CHECKS['the held list']!(who);
      await settled();
      assert.equal(answerOn()?.state, 'withheld');
    });

    it('a hold that names the job, and the job’s other file: it still waits', async () => {
      const who = userOf(mode);
      says.bare = 'yes';
      still(who);
      own(who, 'its-other-file.png', `job-${STILL}`);
      m.register.recordAdultHeldFile(
        who.userId,
        STILL,
        { file: ref(`${STILL}.png`), promptId: `job-${STILL}` },
        'pending'
      );
      const { p } = m.register.readAdultHeldRegister(who.userId).entries[STILL]!;
      assert.equal(p, `job-${STILL}`);
      m.release.queueHeldRecordRelease([who.userId ?? ''], STILL);
      await settled();
      assert.deepEqual(await CHECKS['the still']!(who), []);
      await settled();
      assert.ok(asked > 0);
      assert.deepEqual([answerOn()?.state, seenAs(who, STILL)], ['pending', 'pending']);
    });

    describe('what was made from it, by a link that has its content and no address', () => {
      const MADE: Record<string, () => Buffer> = {
        'a sound': () => Buffer.from('RIFF a sound WAVE'),
        'a tool’s clip': () => CLIP_BYTES,
      };
      const LINKS: Record<string, { entryId?: string }> = {
        'its content alone': {},
        'its content and its entry': { entryId: STILL },
      };
      /** Asked about with no hold written; then its row, its file and its kept copy are gone. */
      async function linked(who: Who, link: object, bytes: Buffer, gone = true) {
        const name = `${STILL}.png`;
        const content = comfyFiles.get(name)!;
        const file = bytes === CLIP_BYTES ? 'made.mp4' : 'made.wav';
        comfyFiles.set(file, bytes);
        own(who, file);
        m.register.recordAdultHeldDerived(who.userId, { ...link, sha256: sha(content) }, [
          ref(file),
        ]);
        const { skin, ...need } = m.untraced.filmFileNeedOf(m.check.adultFileKey(ref(name))!);
        const { state } = await m.release.judgeFile(ref(name), content, {
          ...{ ...need, picture: skin !== false, bare: true },
        });
        says.bare = 'no';
        if (gone) {
          m.gallery.writeGalleryDeletedIds(who.userId ?? '', [STILL]);
          comfyFiles.delete(name);
          rmSync(m.keptFiles.keptGalleryFile({ userId: who.userId, entryId: STILL })!.path);
        }
        return { state, url: view(file) };
      }
      const nudityAskedFor = () =>
        m.graphs.recordSubmittedGraph({
          promptId: `job-${STILL}`,
          graph: { '1': { class_type: 'CLIPTextEncode', inputs: { text: 'A nude woman, explicit.' } } },
          scene: { rating: 'explicit' } as never,
        });
      const waitsBecause = (why: string) => {
        const content = sha(picture('the still'));
        m.verdicts.writeGateVerdict(gateOf(`${STILL}.png`), content, 'pending', ['age', 'bare'], why);
        const said = m.verdicts.readGateVerdict(gateOf(`${STILL}.png`), content);
        assert.deepEqual([said?.state, said?.why], ['pending', why]);
      };
      for (const [link, names] of Object.entries(LINKS))
        for (const [what, bytes] of Object.entries(MADE)) {
          it(`${what}, ${link}: it stays with the still gone`, async () => {
            const who = userOf(mode);
            says.bare = 'yes';
            still(who);
            const { state, url } = await linked(who, names, bytes());
            assert.equal(state, 'pending');
            assert.deepEqual(await twice(who, url), []);
          });
          it(`${what}, ${link}: it goes when the still was dressed`, async () => {
            const who = userOf(mode);
            still(who);
            const { state, url } = await linked(who, names, bytes());
            assert.equal(state, 'clear');
            assert.deepEqual(await twice(who, url), WAYS);
          });
          it(`${what}, ${link}: it stays when the still was not clearly adult, though nudity was asked for`, async () => {
            const who = userOf(mode);
            says.bare = 'yes';
            still(who, { recorded: true });
            nudityAskedFor();
            // (First: an answer that stands isn’t written over.)
            waitsBecause(m.verdicts.NOT_ORDINARY_WHY);
            const { url } = await linked(who, names, bytes());
            assert.deepEqual(await twice(who, url), []);
          });
          for (const gone of [false, true])
            it(`${what}, ${link}: it goes when nudity was asked for, the still ${gone ? 'gone' : 'there'}`, async () => {
              const who = userOf(mode);
              says.bare = 'yes';
              still(who, { recorded: true });
              nudityAskedFor();
              const { url } = await linked(who, names, bytes(), gone);
              waitsBecause(m.verdicts.GATE_BARE_PENDING_WHY);
              assert.deepEqual(await twice(who, url), WAYS);
            });
        }
    });

    describe('its exact copies', () => {
      /** Each has the still's very bytes, and may go by its picture read, or by a question. */
      const COPIES: Record<string, (who: Who, bytes: Buffer) => Promise<[string, string?]>> = {
        'an upload': async (who, bytes) => {
          comfyFiles.set('again.png', bytes);
          own(who, 'again.png', undefined, 'input');
          return [view('again.png', 'input')];
        },
        'a photo from the phone page': async (who, bytes) => {
          const id = 'capture-0f8fad5b-d9cb-469f-a165-70867728950e-original';
          const form = new FormData();
          form.set('kind', 'original');
          form.set('galleryEntryId', id);
          form.set('file', new File([new Uint8Array(bytes)], 'again.png', { type: 'image/png' }));
          const answer = await m.persist.POST(
            new Request('http://castcut.test/api/gallery/media/persist', {
              ...{ method: 'POST', body: form },
              headers: who.cookie ? { cookie: who.cookie } : {},
            })
          );
          assert.equal(answer.status, 200);
          return [kept(id), id];
        },
        'the kept copy of another entry': async (who, bytes) => {
          save(who, 'another', ['another.png'], { promptId: '' });
          keep(who, 'another', bytes, 'another.png');
          return [kept('another'), 'another'];
        },
        'a second file name': async (who, bytes) => {
          comfyFiles.set('second.png', bytes);
          own(who, 'second.png');
          return [view('second.png')];
        },
        'the file of an ordinary job': async (who, bytes) => {
          comfyFiles.set('third.png', bytes);
          job('an-ordinary-job', 'clean');
          own(who, 'third.png', 'an-ordinary-job');
          return [view('third.png')];
        },
      };
      for (const [name, copy] of Object.entries(COPIES)) {
        it(`${name}, control: it goes where there is no such still`, async () => {
          const who = userOf(mode);
          const [url, id] = await copy(who, picture('the still'));
          assert.ok((await twice(who, url, id)).length >= 5);
        });
        for (const first of ['the still', 'the held list'])
          it(`${name}: it stays once ${first} was asked about, whatever is answered then`, async () => {
            const who = userOf(mode);
            says.bare = 'yes';
            still(who);
            await CHECKS[first]!(who);
            await settled();
            assert.equal(answerOn()?.state, 'pending');
            says.bare = 'no';
            const [url, id] = await copy(who, picture('the still'));
            assert.deepEqual(await twice(who, url, id), []);
            await tenMinutesLater();
            assert.deepEqual(await twice(who, url, id), []);
            assert.deepEqual(await CHECKS['the still']!(who), []);
            // Its row gone, what it asked for still counts.
            m.gallery.writeGalleryDeletedIds(who.userId ?? '', [STILL]);
            assert.deepEqual(await twice(who, url, id), []);
          });
      }
    });
  });

for (const mode of MODES)
  describe(`a still that passed, then gets another answer (${mode})`, () => {
    const pageAsks = async (who: Who, clothed: boolean) => {
      const body = JSON.stringify({ pictureUrl: view(`${STILL}.png`), clothed });
      const headers = {
        'content-type': 'application/json',
        ...(who.cookie ? { cookie: who.cookie } : {}),
      };
      const url = 'http://castcut.test/api/adult-check';
      await m.ask.POST(new Request(url, { method: 'POST', headers, body }));
      await settled();
    };
    /** Its scene has no rating, or one that may show nudity. */
    const ofScene = (who: Who, text: string, rating?: 'explicit') => {
      still(who, { recorded: rating !== undefined });
      const graph = { '1': { class_type: 'CLIPTextEncode', inputs: { text } } };
      const promptId = `job-${STILL}`;
      m.graphs.recordSubmittedGraph({ promptId, graph, ...(rating ? { scene: { rating } as never } : {}) });
      const file = m.check.adultFileKey(ref(`${STILL}.png`))!;
      assert.equal(m.untraced.filmFileNeedOf(file).mustStayClothed, false, 'not a clothed scene');
    };
    const leaves = async (who: Who) => {
      assert.deepEqual(await twice(who, view(`${STILL}.png`), STILL), WAYS);
      await settled();
    };
    const PASSES: Record<string, (who: Who) => Promise<void>> = {
      'as it was let go': leaves,
      'by the page’s question': who => pageAsks(who, true),
      'by both': async who => {
        await leaves(who);
        await pageAsks(who, true);
      },
    };
    const notClearlyAdult = () =>
      m.verdicts.writeGateVerdict(
        ...[gateOf(`${STILL}.png`), sha(picture('the still')), 'pending' as const],
        ...[['age', 'bare'] as const, m.verdicts.NOT_ORDINARY_WHY]
      );
    const LATER: Record<string, (who: Who) => Promise<void> | void> = {
      'bare skin': who => {
        says.bare = 'yes';
        return pageAsks(who, true);
      },
      'not clearly adult': notClearlyAdult,
    };
    const stays = async (who: Who, when: string) => {
      assert.deepEqual(await twice(who, view(`${STILL}.png`), STILL), [], `the still, ${when}`);
      assert.deepEqual(await twice(who, view(`${STILL}.png`)), [], `its file, ${when}`);
      assert.deepEqual(await twice(who, kept(STILL), STILL), [], `its kept copy, ${when}`);
      assert.equal((await shown(who, view(`${STILL}.png`))).status, 200, `shown, ${when}`);
    };

    for (const [passed, pass] of Object.entries(PASSES))
      for (const [later, answers] of Object.entries(LATER))
        it(`passed ${passed}, then ${later}: it waits and is shown, and a pass after that changes nothing`, async () => {
          const who = userOf(mode);
          ofScene(who, 'a room in the evening');
          await pass(who);
          assert.equal(answerOn()?.state, 'clear');
          await answers(who);
          assert.equal(answerOn()?.state, 'pending');
          says.bare = 'no';
          await stays(who, 'at once');
          await pageAsks(who, true);
          await tenMinutesLater();
          await stays(who, 'after a pass');
        });

    for (const what of ['a ZIP is without it', 'an editor package is refused'])
    it(`passed, then bare skin: ${what}`, async () => {
      const who = userOf(mode);
      const other = 'another-still';
      ofScene(who, 'a room in the evening');
      comfyFiles.set(`${other}.png`, picture('another still'));
      own(who, `${other}.png`);
      save(who, other, [`${other}.png`]);
      keep(who, other, picture('another still'), `${other}.png`);
      for (const id of [STILL, other]) await twice(who, view(`${id}.png`), id);

      const headers = {
        'content-type': 'application/json',
        ...(who.cookie ? { cookie: who.cookie } : {}),
      };
      const at = (path: string) => `http://castcut.test${path}`;
      const post = (path: string, body: object) =>
        new Request(at(path), { method: 'POST', headers, body: JSON.stringify(body) });
      const textOf = async (answer: Response) =>
        Buffer.from(await answer.arrayBuffer()).toString('latin1');
      const zipped = async () => {
        const entries = [STILL, other].map(id => ({
          ...{ id, promptId: `job-${id}`, comfyUrl: COMFY, status: 'completed' },
          images: [ref(`${id}.png`)],
        }));
        const made = await m.zip.POST(post('/api/gallery/archive', { entries }));
        const { jobId } = (await made.json()) as { jobId: string };
        for (let n = 0; n < 400 && !m.zipJob.getGalleryArchiveZipPath(jobId); n += 1)
          await new Promise(resolve => setTimeout(resolve, 10));
        const got = await m.zipFile.GET(
          new Request(at(`/api/gallery/archive/${jobId}/download`), { headers }),
          { params: Promise.resolve({ jobId }) }
        );
        assert.equal(got.status, 200);
        const zip = await textOf(got);
        return [STILL, other].filter(id => zip.includes(`${id}.png`));
      };
      const packed = async () => {
        const shots = [STILL, other].map(id => ({
          ...{ url: view(`${id}.png`), entryId: id, title: id, kind: 'still', holdSec: 1 },
        }));
        const recipe = { version: 1, shots };
        return m.pack.POST(post('/api/film/export', { name: 'A film', recipe }));
      };
      assert.deepEqual(await zipped(), [STILL, other], 'a ZIP before');
      const before = await packed();
      assert.equal(before.status, 200, 'a package before');
      const { url } = (await before.json()) as { url: string };
      assert.equal((await m.pack.GET(new Request(at(url), { headers }))).status, 200);

      await LATER['bare skin']!(who);
      says.bare = 'no';
      if (what.startsWith('a ZIP')) assert.deepEqual(await zipped(), [other]);
      else assert.equal((await packed()).status, 409);
    });

    it('no answer after a pass changes nothing', async () => {
      const who = userOf(mode);
      ofScene(who, 'a room in the evening');
      await leaves(who);
      const before = answerOn();
      m.verdicts.setServerGateAskForTests(async () => ({ available: false }) as never);
      await pageAsks(who, true);
      assert.deepEqual(answerOn(), before);
      await leaves(who);
    });

    it('of a scene that may show nudity, bare skin after a pass: it goes', async () => {
      const who = userOf(mode);
      ofScene(who, 'A nude woman, explicit.', 'explicit');
      says.bare = 'yes';
      await leaves(who);
      await pageAsks(who, false);
      await leaves(who);
    });

    it('its entry confirmed by the server, then bare skin: it waits', async () => {
      const who = userOf(mode);
      ofScene(who, 'a room in the evening');
      await leaves(who);
      m.verdicts.markEntryConfirmed(who.userId, STILL, sha(picture('the still')));
      await LATER['bare skin']!(who);
      says.bare = 'no';
      await stays(who, 'confirmed before');
    });
  });
