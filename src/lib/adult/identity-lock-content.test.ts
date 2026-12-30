/**
 * The saved face picture (the identity lock) is an exact copy of what it was saved from: it goes only
 * if its content could go by itself, and is still shown and used in the app while it waits. A shot
 * Phantom makes from it waits with it, also when another took its place. Every way out, sign-in off
 * and on; ComfyUI, the picture check and the model are stand-ins, the files made up.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import sharp from 'sharp';
import {
  COMFY,
  MODES,
  archive,
  forgetMemos,
  upload,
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

import { PHANTOM_FILES, PHANTOM_SAVE_NODE } from '../video/phantom';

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
  identity: await import('../../app/api/gallery/media/identity/route'),
  net: await import('../server/url-safety-server'),
  phantom: await import('../video/phantom-server'),
  ownerCtx: await import('../comfyui/file-owner-server'),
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
/** The model gives no answer about a still. */
let silent = false;

afterEach(async () => {
  await settled();
  m.verdicts.setServerGateAskForTests(null);
  m.older.resetOlderPicturesForTests();
  m.own.resetFilmOwnChecksForTests();
  m.net.setPinnedTransportForTests(null);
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
  silent = false;
  const passes = { answer: 'yes', confidence: 95, people: 1, bare: 'no', youngestAge: 30 };
  const answer = async (image: string) => {
    const frame = image === 'a frame' || moves(Buffer.from(image.split(',')[1] ?? '', 'base64'));
    if (!frame) asked += 1;
    if (frame ? framesSilent : silent) return { available: false } as never;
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

/** Nor about a clip’s frames. */
let framesSilent = false;
afterEach(() => {
  framesSilent = false;
});

const LOCK = '/api/gallery/media/identity';
/** The ways out the lock has: a Cast bundle never has it. */
const LOCK_WAYS = ['page', 'film', 'zip', 'cloud', 'review', 'backup'];
const cookieOf = (who: Who): Record<string, string> => (who.cookie ? { cookie: who.cookie } : {});
async function lockLeaves(who: Who): Promise<string[]> {
  const ways = (await leavesBy(who, LOCK, 'no-such-entry')).filter(each => each !== 'backup');
  const backedUp = /identity\/[^\0]*lock/.test(await archive(who, { comfyFiles: [] }));
  return backedUp ? [...ways, 'backup'] : ways;
}
const lockTwice = async (who: Who) => {
  await lockLeaves(who);
  await settled();
  return lockLeaves(who);
};
/** Saved by the app's own route: from the still's address, or as an upload with these bytes. */
async function saveLock(who: Who, from: 'its address' | 'an upload', bytes?: Buffer) {
  const url = 'http://castcut.test/api/gallery/media/persist';
  const still = { filename: `${STILL}.png`, subfolder: '', type: 'output', galleryEntryId: STILL };
  const form = new FormData();
  form.set('kind', 'identity');
  const file = new Uint8Array(bytes ?? picture('the still'));
  form.set('file', new File([file], 'me.png', { type: 'image/png' }));
  const { status } = await m.persist.POST(
    from === 'an upload'
      ? new Request(url, { method: 'POST', body: form, headers: cookieOf(who) })
      : new Request(url, {
          ...{ method: 'POST', body: JSON.stringify({ kind: 'identity', comfyUrl: COMFY, ...still }) },
          headers: { 'content-type': 'application/json', ...cookieOf(who) },
        })
  );
  assert.equal(status, 200, 'saved');
}
const lockShown = async (who: Who) =>
  (await m.identity.GET(new Request(`http://castcut.test${LOCK}`, { headers: cookieOf(who) })))
    .status;

const removeLock = (who: Who) =>
  rmSync(join(process.env.PROMPT_DATA_DIR!, 'identity', who.userId ?? '_global', 'lock'));

const NO = { answer: 'no', bare: 'yes', youngestAge: 9 };
const YES = { answer: 'yes', bare: 'no', youngestAge: 30 };
const pageAsks = async (who: Who, clothed: boolean) => {
  const body = JSON.stringify({ pictureUrl: view(`${STILL}.png`), clothed });
  const headers = { 'content-type': 'application/json', ...cookieOf(who) };
  const url = 'http://castcut.test/api/adult-check';
  await m.ask.POST(new Request(url, { method: 'POST', headers, body }));
};
/** What a film's own check asks of the still (judgeFile): no hold is written. */
const filmAsks = async () => {
  const file = ref(`${STILL}.png`);
  const { skin, ...need } = m.untraced.filmFileNeedOf(m.check.adultFileKey(file)!);
  const asks = { ...need, picture: skin !== false, bare: true };
  await m.release.judgeFile(file, picture('the still'), asks);
};
const written = (why: string) =>
  m.verdicts.writeGateVerdict(
    ...[gateOf(`${STILL}.png`), sha(picture('the still')), 'pending' as const],
    ...[['age', 'bare'] as const, why]
  );
/** An answer about the still on record, with no hold, and what Phantom does then. */
const ANSWERS: Record<string, { asks: (who: Who) => Promise<unknown>; shot: boolean }> = {
  'refused by the page’s question': {
    asks: who => ((says = NO), pageAsks(who, false)),
    shot: false,
  },
  'refused by a film’s check': { asks: () => ((says = NO), filmAsks()), shot: false },
  'not clearly adult': { asks: async () => written(m.verdicts.NOT_ORDINARY_WHY), shot: false },
  'bare skin': { asks: () => ((says = { ...YES, bare: 'yes' }), filmAsks()), shot: true },
  // (The still’s row makes a hold of it.)
  'two answers on age': {
    asks: async () => written(m.verdicts.GATE_AGE_UNSETTLED_WHY),
    shot: false,
  },
};
const holds = (who: Who) =>
  [...new Set([who.userId ?? '', ''])].flatMap(owner =>
    Object.keys(m.register.readAdultHeldRegister(owner).entries)
  );
/** The still, its row, its file and its kept copy are gone. */
function gone(who: Who) {
  if (!comfyFiles.has(`${STILL}.png`)) return;
  m.gallery.writeGalleryDeletedIds(who.userId ?? '', [STILL]);
  comfyFiles.delete(`${STILL}.png`);
  rmSync(m.keptFiles.keptGalleryFile({ userId: who.userId, entryId: STILL })!.path);
}
/** A still of a scene that may show nudity, by its own job. */
const nudityAskedFor = () =>
  m.graphs.recordSubmittedGraph({
    promptId: `job-${STILL}`,
    graph: { '1': { class_type: 'CLIPTextEncode', inputs: { text: 'A nude woman, explicit.' } } },
    scene: { rating: 'explicit' } as never,
  });

const SHOT = 'the-shot.mp4';
/** Phantom installed in the stand-in ComfyUI, and the shot it makes. */
function withPhantom(who: Who) {
  // The app’s own address, asked for the lock as its account.
  m.net.setPinnedTransportForTests(async url => {
    assert.equal(url.pathname, LOCK);
    return m.identity.GET(new Request(url, { headers: cookieOf(who) }));
  });
  const comfy = globalThis.fetch;
  const install = Object.values(PHANTOM_FILES);
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const { pathname } = new URL(input instanceof Request ? input.url : input.toString());
    if (pathname.startsWith('/models/')) return Response.json(install);
    if (pathname.startsWith('/history/')) {
      const id = decodeURIComponent(pathname.split('/').pop()!);
      const outputs = { [PHANTOM_SAVE_NODE]: { images: [ref(SHOT)] } };
      return Response.json({ [id]: { status: { completed: true }, outputs } });
    }
    return comfy(input, init);
  }) as typeof fetch;
}
/** A shot from the lock: its address, or why Phantom refused it. */
async function phantom(who: Who, references = [LOCK]): Promise<string> {
  withPhantom(who);
  return m.ownerCtx.runAsComfyOwner(who.userId ?? '', async () => {
    const asked = { words: 'she walks in', references, shape: 'wide' as const, comfyUrl: COMFY };
    const app = { requestOrigin: 'http://castcut.test', userId: who.userId };
    try {
      const id = await m.phantom.queuePhantomShot({ ...asked, ...app });
      comfyFiles.set(SHOT, CLIP_BYTES);
      const status = await m.phantom.phantomShotStatus(id, COMFY);
      assert.equal(status.status, 'ready', JSON.stringify(status));
      return (status as { url: string }).url;
    } catch (error) {
      if ((error as Error).name !== 'PhantomReferenceRefused') throw error;
      return `refused: ${(error as { why?: string }).why}`;
    }
  });
}
/** The copy of the lock Phantom sent to ComfyUI. */
const staged = () => {
  const name = [...comfyFiles.keys()].find(each => each.startsWith('castcut-phantom-ref'));
  assert.ok(name, 'a staged copy');
  return view(name, 'input');
};
/** The shot in the Gallery, with its kept copy, and a film with it in it. */
function keepShot(who: Who) {
  save(who, 'the-shot', [SHOT]);
  keep(who, 'the-shot', CLIP_BYTES, SHOT);
  keep(who, FILM, FILM_BYTES, `${FILM}.mp4`);
  const shots = [{ title: '', kind: 'clip', url: view(SHOT), entryId: 'the-shot' }];
  const film = m.film.filmKeptGalleryEntry(
    {
      ...{ entryId: FILM, filename: `${FILM}.mp4`, prompt: 'A film', tool: 'video' },
      cutRecipe: { version: 1, shots },
    } as never,
    { originalPath: 'original', mimeType: 'video/mp4', completedAt: 3, userId: who.userId }
  );
  m.gallery.upsertGalleryEntries(who.userId ?? '', [film]);
}
const shotStays = async (who: Who, shot: string, when: string) => {
  assert.deepEqual(await twice(who, shot), [], `the shot, ${when}`);
  assert.deepEqual(await twice(who, staged()), [], `the staged copy, ${when}`);
  assert.deepEqual(await twice(who, kept('the-shot'), 'the-shot'), [], `kept, ${when}`);
  assert.deepEqual(await twice(who, kept(FILM), FILM), [], `the film, ${when}`);
};

for (const mode of MODES)
  describe(`the saved face picture (${mode})`, () => {
    for (const from of ['its address', 'an upload'] as const)
      for (const [name, { asks }] of Object.entries(ANSWERS))
        for (const after of ['', ', the still gone since'])
          it(`from ${from}, the still ${name}${after}: it stays, and is shown`, async () => {
            const who = userOf(mode);
            still(who);
            await saveLock(who, from);
            await asks(who);
            assert.deepEqual(holds(who), [], 'no hold');
            says = YES;
            if (after) gone(who);
            assert.deepEqual(await lockTwice(who), []);
            await tenMinutesLater();
            assert.deepEqual(await lockTwice(who), []);
            if (name.startsWith('refused')) return;
            assert.equal(await lockShown(who), 200);
          });

    for (const name of Object.keys(CHECKS))
      for (const when of ['before', 'after'])
        for (const from of ['its address', 'an upload'] as const)
          it(`bare skin by ${name}, saved ${when} from ${from}: it stays`, async () => {
            const who = userOf(mode);
            still(who);
            made(who);
            says = { ...YES, bare: 'yes' };
            if (when === 'before') await saveLock(who, from);
            await CHECKS[name]!(who);
            await settled();
            assert.equal(answerOn()?.state, 'pending');
            says = YES;
            if (when === 'after') await saveLock(who, from);
            assert.deepEqual(await lockTwice(who), []);
            assert.equal(await lockShown(who), 200);
          });

    for (const after of ['', ', the still gone since'])
      it(`the still never asked about${after}: it waits and is shown, and goes once it passed`, async () => {
        const who = userOf(mode);
        still(who);
        await saveLock(who, 'its address');
        if (after) gone(who);
        silent = true;
        assert.deepEqual(await lockLeaves(who), [], 'at once');
        assert.deepEqual(await lockTwice(who), [], 'later');
        assert.equal(await lockShown(who), 200);
        silent = false;
        await tenMinutesLater();
        await lockTwice(who);
        assert.deepEqual(await lockLeaves(who), LOCK_WAYS);
        assert.ok(asked > 0);
      });

    for (const scene of ['clothed', 'explicit'])
      for (const after of ['', ', the still gone since'])
        it(`from an upload, the still of a scene that is ${scene}, its picture read as clean only${after}: it waits`, async () => {
          const who = userOf(mode);
          still(who, { recorded: true });
          if (scene === 'explicit') nudityAskedFor();
          const file = m.check.adultFileKey(ref(`${STILL}.png`))!;
          const content = sha(picture('the still'));
          m.verdicts.writeFileCheckUnlessWithheld(file, content, 'clear', null);
          await saveLock(who, 'an upload');
          if (after) gone(who);
          silent = true;
          assert.deepEqual(await lockTwice(who), []);
          assert.equal(await lockShown(who), 200);
          silent = false;
          await tenMinutesLater();
          await lockTwice(who);
          assert.deepEqual(await lockLeaves(who), LOCK_WAYS);
        });

    it('the still never asked about, and refused then: it stays', async () => {
      const who = userOf(mode);
      still(who);
      await saveLock(who, 'its address');
      says = NO;
      assert.deepEqual(await lockTwice(who), []);
      says = YES;
      await tenMinutesLater();
      assert.deepEqual(await lockTwice(who), []);
    });

    for (const from of ['its address', 'an upload'] as const) {
      it(`from ${from}, the still passed: it goes, and nothing is asked again`, async () => {
        const who = userOf(mode);
        still(who);
        assert.deepEqual(await twice(who, view(`${STILL}.png`), STILL), WAYS);
        await saveLock(who, from);
        asked = 0;
        assert.deepEqual(await lockLeaves(who), LOCK_WAYS);
        assert.equal(asked, 0);
      });

      it(`from ${from}, of a scene that may show nudity: it goes`, async () => {
        const who = userOf(mode);
        still(who, { recorded: true });
        nudityAskedFor();
        says = { ...YES, bare: 'yes' };
        assert.deepEqual(await twice(who, view(`${STILL}.png`), STILL), WAYS);
        await saveLock(who, from);
        assert.deepEqual(await lockLeaves(who), LOCK_WAYS);
      });
    }

    it('an ordinary upload: as before, with no question put', async () => {
      const who = userOf(mode);
      await saveLock(who, 'an upload', picture('a photo of mine'));
      assert.deepEqual(await lockLeaves(who), LOCK_WAYS);
      assert.equal(asked, 0);
    });
  });

for (const mode of MODES)
  describe(`a shot Phantom makes from the saved face picture (${mode})`, () => {
    for (const [name, { asks, shot: goesOn }] of Object.entries(ANSWERS))
      it(`the still ${name}: ${goesOn ? 'it is made' : 'refused, and nothing is sent'}`, async () => {
        const who = userOf(mode);
        still(who);
        await saveLock(who, 'its address');
        await asks(who);
        const before = comfyFiles.size;
        const answer = await phantom(who);
        const why = name === 'two answers on age' ? 'waiting' : 'adult';
        assert.equal(answer, goesOn ? view(SHOT) : `refused: ${why}`);
        if (!goesOn) assert.equal(comfyFiles.size, before);
      });

    it('its own check open, once it was asked to leave: refused, as before', async () => {
      const who = userOf(mode);
      still(who);
      await saveLock(who, 'its address');
      silent = true;
      assert.deepEqual(await lockLeaves(who), []);
      await settled();
      assert.equal(await phantom(who), 'refused: waiting');
    });

    it('the still held: refused, as before', async () => {
      const who = userOf(mode);
      still(who);
      await saveLock(who, 'its address');
      const at = [who.userId, STILL, { file: ref(`${STILL}.png`) }] as const;
      m.register.recordAdultHeldFile(...at, 'pending');
      assert.match(await phantom(who), /^refused/);
      m.register.recordAdultHeldFile(...at, 'withheld');
      assert.equal(await phantom(who), 'refused: adult');
    });

    const WAITS: Record<string, (who: Who) => Promise<unknown>> = {
      'never asked about': async () => undefined,
      ...Object.fromEntries(
        Object.entries(ANSWERS).flatMap(([name, { asks, shot }]) => (shot ? [[name, asks]] : []))
      ),
      'gone, with two answers on age': async who => {
        written(m.verdicts.GATE_AGE_UNSETTLED_WHY);
        gone(who);
      },
    };
    for (const [name, asks] of Object.entries(WAITS)) {
      it(`the still ${name}: the shot, its copies and a film stay with it, and are shown`, async () => {
        const who = userOf(mode);
        still(who);
        await saveLock(who, 'its address');
        await asks(who);
        const shot = await phantom(who);
        assert.equal(shot, view(SHOT));
        keepShot(who);
        if (name === 'never asked about') says = { ...YES, bare: 'yes' };
        await shotStays(who, shot, 'at once');
        says = YES;
        await tenMinutesLater();
        await shotStays(who, shot, 'later');
        assert.equal((await shown(who, shot)).status, 200);
      });

      for (const then of ['replaced by one that passed', 'removed'])
        it(`the still ${name}, the face picture ${then}: they stay`, async () => {
          const who = userOf(mode);
          still(who);
          await saveLock(who, 'its address');
          await asks(who);
          const shot = await phantom(who);
          keepShot(who);
          // (A backup asks about the still too.)
          if (name === 'never asked about') says = { ...YES, bare: 'yes' };
          if (then === 'removed') removeLock(who);
          else {
            await saveLock(who, 'an upload', picture('another face'));
            assert.deepEqual(await lockTwice(who), LOCK_WAYS);
          }
          await shotStays(who, shot, then);
          gone(who);
          await shotStays(who, shot, `${then}, the still gone`);
        });
    }

    it('bare skin on a photo the server reads upright, and the lock removed: the shot stays', async () => {
      const who = userOf(mode);
      still(who);
      const side = { create: { width: 8, height: 4, channels: 3 as const, background: '#a33' } };
      const photo = await sharp(side).jpeg().withMetadata({ orientation: 6 }).toBuffer();
      comfyFiles.set(`${STILL}.png`, photo);
      await saveLock(who, 'an upload', photo);
      const why = m.verdicts.GATE_BARE_PENDING_WHY;
      const answers = [['age', 'bare'], why] as const;
      m.verdicts.writeGateVerdict(gateOf(`${STILL}.png`), sha(photo), 'pending', ...answers);
      const shot = await phantom(who);
      assert.equal(shot, view(SHOT));
      assert.ok(![...comfyFiles].some(([name, bytes]) => /phantom-ref/.test(name) && bytes.equals(photo)));
      removeLock(who);
      gone(who);
      assert.deepEqual(await twice(who, shot), []);
    });

    it('the face picture replaced, the still not answered about yet: the shot waits for it', async () => {
      const who = userOf(mode);
      still(who);
      await saveLock(who, 'its address');
      const shot = await phantom(who);
      await saveLock(who, 'an upload', picture('another face'));
      silent = true;
      // (Only a film asks here: a backup would ask about the still itself.)
      const { refuseUntracedWaitingShots } = await import('./untraced-egress-server');
      for (const turn of ['first', 'second']) {
        const refused = await refuseUntracedWaitingShots([{ url: shot }], { userId: who.userId }, 'film');
        assert.equal(refused?.status, 409, turn);
        await settled();
      }
    });

    it('a passed one, replaced by one that is refused: the shot still goes', async () => {
      const who = userOf(mode);
      const photo = picture('a photo of mine');
      await saveLock(who, 'an upload', photo);
      const shot = await phantom(who);
      const other = picture('another face');
      await saveLock(who, 'an upload', other);
      const answers = [['age', 'bare'], 'not adult'] as const;
      m.verdicts.writeGateVerdict(gateOf('another.png'), sha(other), 'withheld', ...answers);
      assert.deepEqual(await lockTwice(who), []);
      assert.deepEqual(await twice(who, shot), WAYS);
    });

    for (const then of ['replaced by one that passed', 'removed'])
      it(`from an upload, the still’s picture read as clean only, the face picture ${then}: the shot has its own full check`, async () => {
        const who = userOf(mode);
        still(who, { recorded: true });
        const file = m.check.adultFileKey(ref(`${STILL}.png`))!;
        const content = sha(picture('the still'));
        m.verdicts.writeFileCheckUnlessWithheld(file, content, 'clear', null);
        await saveLock(who, 'an upload');
        const shot = await phantom(who);
        if (then === 'removed') removeLock(who);
        else {
          await saveLock(who, 'an upload', picture('another face'));
          assert.deepEqual(await lockTwice(who), LOCK_WAYS);
        }
        framesSilent = true;
        assert.deepEqual(await twice(who, shot), []);
        framesSilent = false;
        await tenMinutesLater();
        await twice(who, shot);
        assert.deepEqual(await twice(who, shot), WAYS);
      });

    it('the still not answered about yet: a second shot is made too', async () => {
      const who = userOf(mode);
      still(who);
      await saveLock(who, 'its address');
      silent = true;
      for (const turn of ['first', 'second']) {
        assert.equal(await phantom(who), view(SHOT), turn);
        await settled();
      }
    });

    it('the still never asked about, then passed: the shot goes', async () => {
      const who = userOf(mode);
      still(who);
      await saveLock(who, 'its address');
      const shot = await phantom(who);
      silent = true;
      assert.deepEqual(await twice(who, shot), []);
      silent = false;
      await tenMinutesLater();
      await twice(who, shot);
      assert.deepEqual(await twice(who, shot), WAYS);
    });

    for (const from of ['its address', 'an upload'] as const)
      it(`a passed one, from ${from}: the shot is made and goes`, async () => {
        const who = userOf(mode);
        if (from === 'its address') {
          still(who);
          assert.deepEqual(await twice(who, view(`${STILL}.png`), STILL), WAYS);
        }
        await saveLock(who, from, from === 'an upload' ? picture('a photo of mine') : undefined);
        const shot = await phantom(who);
        assert.equal(shot, view(SHOT));
        assert.deepEqual(await twice(who, shot), WAYS);
      });
  });

/** Is this input file in a Cast bundle, made and downloaded? */
async function bundled(who: Who, name: string) {
  const made = async () => {
    forgetMemos();
    const castData = JSON.stringify({ kind: 'castcut-cast-bundle', character: { name: 'Made Up' } });
    return (await archive(who, { comfyFiles: [ref(name, 'input')], castData })).includes(name);
  };
  const first = await made();
  await settled();
  return first || (await made());
}
/** The face picture in ComfyUI's input folder, as the page puts it there. */
const PUT: Record<string, (who: Who) => Promise<string>> = {
  'a picked file': who => upload(who, 'me.png', picture('the still')),
  'the Gallery': who => upload(who, 'me.png', picture('the still'), view(`${STILL}.png`)),
};
/** A still of a scene with no rating. */
function unrated(who: Who) {
  still(who);
  const inputs = { text: 'a room in the evening' };
  const graph = { '1': { class_type: 'CLIPTextEncode', inputs } };
  m.graphs.recordSubmittedGraph({ promptId: `job-${STILL}`, graph });
  const file = m.check.adultFileKey(ref(`${STILL}.png`))!;
  assert.equal(m.untraced.filmFileNeedOf(file).mustStayClothed, false, 'not a clothed scene');
}
const bareSkin = (who: Who) => ((says = { ...YES, bare: 'yes' }), pageAsks(who, true));

for (const mode of MODES)
  describe(`a Cast bundle with the face picture’s input file (${mode})`, () => {
    for (const [from, put] of Object.entries(PUT)) {
      const STAYS: Record<string, [(who: Who) => void, (who: Who) => Promise<unknown>]> = {
        refused: [still, ANSWERS['refused by the page’s question']!.asks],
        'bare skin, a clothed scene': [still, ANSWERS['bare skin']!.asks],
        'bare skin, a scene with no rating': [unrated, bareSkin],
      };
      for (const [name, [has, asks]] of Object.entries(STAYS))
        for (const first of ['the answer', 'the file'])
          it(`from ${from}, the still ${name}, ${first} first: it stays`, async () => {
            const who = userOf(mode);
            has(who);
            let file = first === 'the file' ? await put(who) : '';
            await asks(who);
            says = YES;
            file ||= await put(who);
            assert.equal(await bundled(who, file), false);
          });

      it(`from ${from}, the still passed: it goes`, async () => {
        const who = userOf(mode);
        still(who);
        assert.deepEqual(await twice(who, view(`${STILL}.png`), STILL), WAYS);
        assert.equal(await bundled(who, await put(who)), true);
      });
    }
  });

for (const mode of MODES)
  describe(`bare skin or not clearly adult after a pass, a scene with no rating (${mode})`, () => {
    const PASSES: Record<string, (who: Who) => Promise<unknown>> = {
      'as it was let go': who => twice(who, view(`${STILL}.png`), STILL),
      'by the page’s question': who => pageAsks(who, true),
      'by both': async who => {
        await twice(who, view(`${STILL}.png`), STILL);
        await pageAsks(who, true);
      },
    };
    const LATER = { 'bare skin': bareSkin, 'not clearly adult': ANSWERS['not clearly adult']!.asks };
    for (const [passed, pass] of Object.entries(PASSES))
      for (const [later, answers] of Object.entries(LATER)) {
        it(`passed ${passed}, then ${later}: the face picture stays, and is shown`, async () => {
          const who = userOf(mode);
          unrated(who);
          await saveLock(who, 'its address');
          await pass(who);
          await answers(who);
          says = YES;
          assert.deepEqual(await lockTwice(who), []);
          assert.equal(await lockShown(who), 200);
        });
        for (const [from, put] of Object.entries(PUT))
          it(`passed ${passed}, then ${later}: its input file from ${from} stays out of a bundle`, async () => {
            const who = userOf(mode);
            unrated(who);
            await pass(who);
            const file = await put(who);
            await answers(who);
            says = YES;
            assert.equal(await bundled(who, file), false);
          });
      }
  });

for (const mode of MODES)
  describe(`what a tool makes from the face picture (${mode})`, () => {
    const TOOL_CLIP = 'a-tools-clip.mp4';
    const photoFile = (background: string) =>
      sharp({ create: { width: 8, height: 4, channels: 3 as const, background } })
        .jpeg()
        .withMetadata({ orientation: 6 })
        .toBuffer();
    /** The still and the face picture saved from it, and a tool's clip with its link. */
    async function toolClip(who: Who) {
      still(who);
      const photo = await photoFile('#a33');
      comfyFiles.set(`${STILL}.png`, photo);
      keep(who, STILL, photo, `${STILL}.png`);
      await saveLock(who, 'its address');
      withPhantom(who);
      const { fetchFilmShotBytes } = await import('../video/shot-fetch');
      const { linkToolOutput } = await import('./tool-output-server');
      const app = { requestOrigin: 'http://castcut.test', userId: who.userId };
      const read = await fetchFilmShotBytes({ url: LOCK, ...app });
      assert.ok(!read.buffer.equals(photo), 'read upright');
      comfyFiles.set(TOOL_CLIP, CLIP_BYTES);
      own(who, TOOL_CLIP);
      linkToolOutput(who.userId, { url: LOCK, bytes: read.buffer, readFrom: read.readFrom }, [ref(TOOL_CLIP)]);
      return { photo, url: view(TOOL_CLIP) };
    }
    const answered = (photo: Buffer, state: 'pending' | 'withheld', why: string) =>
      m.verdicts.writeGateVerdict(gateOf(`${STILL}.png`), sha(photo), state, ['age', 'bare'], why);
    const CASES: Record<string, (who: Who, photo: Buffer) => void> = {
      'held, waiting': who =>
        m.register.recordAdultHeldFile(
          ...[who.userId, STILL, { file: ref(`${STILL}.png`) }, 'pending' as const]
        ),
      refused: (_who, photo) => answered(photo, 'withheld', 'not adult'),
      'bare skin': (_who, photo) => answered(photo, 'pending', m.verdicts.GATE_BARE_PENDING_WHY),
      'not clearly adult': (_who, photo) => answered(photo, 'pending', m.verdicts.NOT_ORDINARY_WHY),
      'never asked about': () => undefined,
    };
    for (const [name, answers] of Object.entries(CASES))
      it(`the still ${name}: the clip stays`, async () => {
        const who = userOf(mode);
        const { photo, url } = await toolClip(who);
        answers(who, photo);
        silent = true;
        assert.deepEqual(await twice(who, url), []);
      });

    it('the still passed: the clip goes', async () => {
      const who = userOf(mode);
      const { url } = await toolClip(who);
      assert.deepEqual(await twice(who, view(`${STILL}.png`), STILL), WAYS);
      assert.deepEqual(await twice(who, url), WAYS);
    });

    it('replaced by one that is refused: the clip goes by the picture it was made from', async () => {
      const who = userOf(mode);
      const { url } = await toolClip(who);
      assert.deepEqual(await twice(who, view(`${STILL}.png`), STILL), WAYS);
      const other = await photoFile('#33a');
      await saveLock(who, 'an upload', other);
      answered(other, 'withheld', 'not adult');
      assert.deepEqual(await lockTwice(who), []);
      assert.deepEqual(await twice(who, url), WAYS);
    });
  });

for (const mode of MODES)
  describe(`a face picture and what it was made from (${mode})`, () => {
    /** An ordinary picture that was passed though not clearly adult: the still was made from it. */
    function fromOrdinary(who: Who) {
      comfyFiles.set('source.png', picture('an ordinary picture'));
      own(who, 'source.png');
      const at = [gateOf('source.png'), sha(comfyFiles.get('source.png')!)] as const;
      m.verdicts.writeGateVerdict(...at, 'clear', ['bare'], m.verdicts.ORDINARY_WHY);
      const source = [{ url: view('source.png') }];
      m.register.recordAdultHeldDerived(who.userId, source, [ref(`${STILL}.png`)]);
    }
    const passed = () =>
      m.verdicts.writeGateVerdict(
        ...[gateOf(`${STILL}.png`), sha(picture('the still')), 'clear' as const],
        ...[['age', 'bare'] as const, 'clearly adult']
      );
    /** The still again under another name, of a clean scene: this one's own words ask nothing. */
    function photo(who: Who) {
      comfyFiles.set('photo.png', picture('the still'));
      job('job-photo', 'clean');
      own(who, 'photo.png', 'job-photo');
      save(who, 'photo', ['photo.png']);
    }

    it('saved from an ordinary photo: it goes', async () => {
      const who = userOf(mode);
      photo(who);
      await saveLock(who, 'an upload');
      assert.deepEqual(await lockTwice(who), LOCK_WAYS);
    });

    for (const how of ['its address', 'an upload'] as const)
      it(`saved from a still made from an ordinary picture, by ${how}: it stays`, async () => {
        const who = userOf(mode);
        still(who, { recorded: true });
        fromOrdinary(who);
        passed();
        await saveLock(who, how);
        assert.deepEqual(await lockTwice(who), []);
        assert.deepEqual(await lockTwice(who), []);
      });

    it('saved from a photo with the same picture as such a still: it stays', async () => {
      const who = userOf(mode);
      still(who, { recorded: true });
      fromOrdinary(who);
      passed();
      photo(who);
      const key = m.check.adultFileKey(ref('photo.png'))!;
      const read = 'the picture read as clean (nudity score 0.01)';
      m.owners.writeComfyFileCheck(key, sha(picture('the still')), 'clear', read);
      await saveLock(who, 'an upload');
      assert.deepEqual(await lockTwice(who), []);
    });

    it('the same, the source clearly adult: it goes', async () => {
      const who = userOf(mode);
      still(who, { recorded: true });
      fromOrdinary(who);
      const at = [gateOf('source.png'), sha(comfyFiles.get('source.png')!)] as const;
      m.verdicts.writeGateVerdict(...at, 'clear', ['bare'], 'clearly adult');
      passed();
      await saveLock(who, 'an upload');
      assert.deepEqual(await lockTwice(who), LOCK_WAYS);
    });
  });
