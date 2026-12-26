/**
 * What the page makes from a still it copies back to ComfyUI (snapshotPlate: close-ups, a widened
 * still, a marks repair, a prepared plate) stays in the app while the photo that still was made
 * from is held. The still's own check passed, and so does every result's: only the links, from the
 * result to the copy, to the still, to the photo, can keep it in.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it, mock } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  COMFY,
  EVERYWHERE,
  MODES,
  SENDERS,
  TAKE,
  comfyFiles,
  graphs,
  pictureCheckAnswers,
  setUpExits,
  upload,
  usableInApp,
  userOf,
  view,
  waysOut,
  withText,
  type Made,
  type Who,
} from './copies-of-held-harness';

setUpExits();

const results = new Map<string, Made>();
const entryOf = (made: Made) => ({
  id: made.promptId,
  promptId: made.promptId,
  prompt: 'Edit Image 1: a close-up',
  tool: 'fitting',
  status: 'completed',
  queuedAt: 5,
  completedAt: 6,
  comfyUrl: COMFY,
  images: [made.image],
});
mock.module('../best-of-n/vision-queue', {
  namedExports: {
    waitForGalleryPromptIds: async (ids: string[]) => ids.map(id => entryOf(results.get(id)!)),
  },
});
mock.module('../face/locate-server', {
  namedExports: {
    locateFacesInComfy: async () => [],
    locateFaceInComfy: async () => ({
      available: true,
      face: { x: 340, y: 100, width: 80, height: 100 },
      faces: 1,
      rotation: 'none',
    }),
  },
});
let marksAsked = 0;
mock.module('../cast/marks-check-client', {
  namedExports: {
    checkStillMarks: async () => {
      marksAsked += 1;
      return { reading: { glasses: false, tattoos: [] } };
    },
  },
});

const cookieOf = (who: Who): Record<string, string> => (who.cookie ? { cookie: who.cookie } : {});
/** The page's own addresses go to the app's routes, everything else to the stand-in ComfyUI. */
async function asPage<T>(who: Who, work: () => Promise<T>): Promise<T> {
  const comfy = globalThis.fetch;
  const routes: Record<string, (request: Request) => Promise<Response>> = {
    '/api/comfyui/view': (await import('../../app/api/comfyui/view/route')).GET as never,
    '/api/comfyui/upload': (await import('../../app/api/comfyui/upload/route')).POST,
    '/api/shot-reframe': (await import('../../app/api/shot-reframe/route')).POST,
  };
  const media = await import('../../app/api/gallery/media/[id]/route');
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const raw = input instanceof Request ? input.url : String(input);
    if (!raw.startsWith('/')) return comfy(input as string, init);
    const url = new URL(raw, 'http://castcut.test');
    const headers = { ...Object.fromEntries(new Headers(init?.headers)), ...cookieOf(who) };
    const request = new Request(url, { ...init, headers });
    const kept = /^\/api\/gallery\/media\/([^/]+)$/.exec(url.pathname)?.[1];
    if (kept) return media.GET(request, { params: Promise.resolve({ id: kept }) } as never);
    return routes[url.pathname]?.(request) ?? new Response('none', { status: 404 });
  }) as typeof fetch;
  try {
    return await work();
  } finally {
    globalThis.fetch = comfy;
  }
}

const HASHES = [
  'photo and still with a hash',
  'only the photo with a hash',
  'the photo with a hash, the still with no mark',
  'no hash',
] as const;
type Hash = (typeof HASHES)[number];
const KINDS = ['made by the app', 'tied in the Gallery only'] as const;
type Kind = (typeof KINDS)[number];
type State = 'pending' | 'withheld' | 'passed' | undefined;
type Scene = { who: Who; still: Made; hash: Hash };
const sha = (name: string) => createHash('sha256').update(comfyFiles.get(name)!).digest('hex');

/** The page's push: the photo's mark and, unless `photoOnly`, the still made from it. */
async function push({ who, still, hash }: Scene, state: State, photoOnly = false) {
  const gallery = await import('../sqlite/gallery');
  const { galleryEntriesForSync } = await import('../gallery/adult-check');
  const photoHash = hash === 'no hash' ? {} : { sha256: sha(TAKE) };
  const stillMark = {
    state: 'passed',
    at: 2,
    ...(hash === HASHES[0] ? { sha256: sha(still.image.filename) } : {}),
  };
  const photo = {
    id: 'the-photo',
    promptId: 'job-of-the-photo',
    prompt: 'a portrait',
    status: 'completed',
    queuedAt: 1,
    completedAt: 2,
    comfyUrl: COMFY,
    images: [{ filename: TAKE, subfolder: '', type: 'output' }],
    ...(state ? { adultCheck: { state, at: 3, ...photoHash } } : {}),
  };
  const scene = {
    id: 'the-still',
    promptId: still.promptId,
    prompt: 'a pier',
    tool: 'roleplay',
    status: 'completed',
    queuedAt: 3,
    completedAt: 4,
    comfyUrl: COMFY,
    images: [still.image],
    parentGalleryEntryId: 'the-photo',
    ...(hash === HASHES[2] ? {} : { adultCheck: stillMark }),
  };
  gallery.upsertGalleryEntries(
    who.userId ?? '',
    galleryEntriesForSync((photoOnly ? [photo] : [photo, scene]) as never) as never
  );
  await forget();
}
async function forget() {
  (await import('../sqlite/adult-held')).resetAdultHeldRegisterCache();
  (await import('../gallery/adult-seal-server')).resetAdultSealCaches();
}
/** The page says the photo passed; the server's own check decides, and says yes or no. */
async function photoPasses(set: Scene, serverSays: 'yes' | 'no') {
  const verdicts = await import('./server-verdict-server');
  const release = await import('./adult-release-server');
  release.resetAdultReleasesForTests();
  const reply = { confidence: 95, people: 1, youngestAge: serverSays === 'yes' ? 35 : 15 };
  verdicts.setServerGateAskForTests(
    async () =>
      ({ available: true, reply: { answer: serverSays, ...reply, bare: 'no' } }) as never
  );
  try {
    await push(set, 'passed');
    await release.adultReleasesIdle();
  } finally {
    verdicts.setServerGateAskForTests(null);
  }
  await forget();
}

/** The still's old page pass, put to the server's check by a first try: it says yes. */
async function stillPasses(who: Who, made: Made) {
  const verdicts = await import('./server-verdict-server');
  const release = await import('./adult-release-server');
  release.resetAdultReleasesForTests();
  const reply = { answer: 'yes', confidence: 95, people: 1, youngestAge: 35, bare: 'no' };
  verdicts.setServerGateAskForTests(async () => ({ available: true, reply }) as never);
  try {
    await waysOut(who, made);
    await release.adultReleasesIdle();
  } finally {
    verdicts.setServerGateAskForTests(null);
  }
  await forget();
}

/** A still as ComfyUI saves it: its graph in the file, a waist-up shot picked. */
const WITH_GRAPH = JSON.stringify({
  1: {
    class_type: 'TextEncodeQwenImage21',
    inputs: { prompt: 'A woman in the hall. Camera: waist-up shot, legs out of frame.' },
  },
  2: { class_type: 'EmptyLatentImage', inputs: { width: 768, height: 1024 } },
});
async function scene(
  mode: (typeof MODES)[number],
  kind: Kind,
  hash: Hash,
  state: State,
  photoOnly = false
): Promise<Scene> {
  const who = userOf(mode);
  await pictureCheckAnswers();
  let still: Made;
  if (kind === 'made by the app') {
    const photo = await upload(who, 'photo.png', comfyFiles.get(TAKE)!, view(TAKE));
    still = (await SENDERS['the queue'](who, photo, () => {
      const made = [...comfyFiles.keys()].filter(name => name.startsWith('made_')).pop()!;
      comfyFiles.set(made, withText(comfyFiles.get(made)!, 'prompt', WITH_GRAPH));
    }))!;
  } else {
    const image = { filename: 'older-still.png', subfolder: '', type: 'output' };
    comfyFiles.set(
      image.filename,
      withText(withText(comfyFiles.get(TAKE)!, 'made-up', 'older'), 'prompt', WITH_GRAPH)
    );
    const owners = await import('../sqlite/comfy-file-owners');
    owners.recordComfyFileOwner(image, who.userId ?? '', 'output');
    still = { url: view(image.filename), image, promptId: 'older-job' };
  }
  const set = { who, still, hash };
  await push(set, state, photoOnly);
  return set;
}

/** The page's send, by the queue: what it made, or nothing when it was refused. */
const sendAs = (who: Who, made: Made[]) =>
  (async (
    _prompt: string,
    _sport?: null,
    _id?: undefined,
    options?: { inputImageFilename?: string }
  ) => {
    const one = await SENDERS['the queue'](who, options!.inputImageFilename!);
    if (!one) return undefined;
    results.set(one.promptId, one);
    made.push(one);
    return one.promptId;
  }) as never;

type Made_ = { made: Made[]; stopped?: string };
async function run(who: Who, work: (send: never, made: Made[]) => Promise<unknown>): Promise<Made_> {
  const made: Made[] = [];
  try {
    await asPage(who, () => work(sendAs(who, made), made));
    return { made };
  } catch (error) {
    return { made, stopped: (error as Error).message };
  }
}
const MODEL = 'qwen-image-edit-2511';
const closeUps = ({ who }: Scene, imageUrl: string) =>
  run(who, async sendComfyUi => {
    const { makeFilmAngles } = await import('../film/angles-client');
    return makeFilmAngles({ imageUrl, moment: 'waiting', model: MODEL, sendComfyUi });
  });
const widened = ({ who }: Scene, imageUrl: string) =>
  run(who, async sendComfyUi => {
    const { widenStillForFilm } = await import('../film/widen-client');
    return widenStillForFilm({ imageUrl, model: MODEL, sendComfyUi });
  });
/** Outfit's marks check, whose repair redraws the try-on: the hook itself, rendered once. */
let said: string[] = [];
let cards: { promptId: string; imageUrl: string }[] = [];
async function marksRepair({ who, still }: Scene, imageUrl: string): Promise<Made_> {
  said = [];
  marksAsked = 0;
  cards = [{ promptId: still.promptId, imageUrl }];
  return run(who, async sendComfyUi => {
    const { useFittingMarksCheck } = await import('../../hooks/fitting-room/useFittingMarksCheck');
    let check: ReturnType<typeof useFittingMarksCheck>;
    const Page = () => {
      check = useFittingMarksCheck(
        {
          character: { marks: [{ what: 'thin round glasses', where: 'face' }] },
          shared: { model: MODEL },
          actions: { sendComfyUi },
          setSaveStatus: (text: string) => said.push(text),
        } as never,
        update => {
          cards = update(cards as never) as never;
        }
      );
      return null;
    };
    renderToStaticMarkup(createElement(Page));
    check!({ promptId: still.promptId, imageUrl, outfit: 'a coat' });
    for (let i = 0; i < 400 && !said.some(line => !/repairing \(pass/.test(line)); i += 1) {
      await new Promise(done => setTimeout(done, 10));
    }
  });
}

for (const mode of MODES) {
  describe(`what is made from a scene's still, held only through its photo (${mode})`, () => {
    for (const kind of KINDS) {
      for (const hash of HASHES) {
        const name = `a still ${kind}, ${hash}`;
        it(`${name}: the photo waits: its close-ups wait too, stay once it is withheld`, async () => {
          const set = await scene(mode, kind, hash, 'pending');
          const { made, stopped } = await closeUps(set, set.still.url);
          assert.equal(made.length, 2, stopped);
          assert.deepEqual(await waysOut(set.who, made[0]!), [], 'while it waits');
          assert.equal(await usableInApp(set.who, made[0]!.url), true, 'and may be worked with');
          await push(set, 'withheld');
          assert.deepEqual(await waysOut(set.who, made[0]!), [], 'once it is withheld');
        });

        it(`${name}: the photo is withheld after the close-ups were made: they stay`, async () => {
          const set = await scene(mode, kind, hash, undefined);
          const { made, stopped } = await closeUps(set, set.still.url);
          assert.ok(made.length, stopped);
          // The still's own old pass is asked about first, by the server.
          await stillPasses(set.who, made[0]!);
          assert.deepEqual(await waysOut(set.who, made[0]!), EVERYWHERE, 'free before');
          await push(set, 'withheld');
          assert.deepEqual(await waysOut(set.who, made[0]!), []);
        });

        it(`${name}: the photo is withheld first: no close-up is made, and the reason is said`, async () => {
          const set = await scene(mode, kind, hash, 'withheld');
          const sent = graphs.size;
          const { made, stopped } = await closeUps(set, set.still.url);
          assert.equal(made.length, 0);
          assert.ok(stopped, 'said');
          assert.equal(graphs.size, sent);
        });

        for (const state of ['pending', 'withheld'] as const) {
          it(`${name}: only the photo is sent, as ${state}: a close-up made before it stays`, async () => {
            const set = await scene(mode, kind, hash, undefined);
            const { made } = await closeUps(set, set.still.url);
            await push(set, state, true);
            assert.deepEqual(await waysOut(set.who, made[0]!), []);
            assert.deepEqual(await waysOut(set.who, set.still), [], 'and the still itself');
          });
        }
      }
    }

    it('the server lets the photo go: the close-up goes; not when its own check says no', async () => {
      const set = await scene(mode, 'made by the app', HASHES[0], 'pending');
      const { made } = await closeUps(set, set.still.url);
      assert.deepEqual(await waysOut(set.who, made[0]!), []);
      await photoPasses(set, 'yes');
      assert.deepEqual(await waysOut(set.who, made[0]!), EVERYWHERE);
      const own = sha(made[1]!.image.filename);
      await pictureCheckAnswers(
        bytes => createHash('sha256').update(bytes).digest('hex') === own
      );
      assert.deepEqual(await waysOut(set.who, made[1]!), []);
    });

    it('the page says the photo passed, the server says no: the close-up stays', async () => {
      const set = await scene(mode, 'made by the app', HASHES[0], 'pending');
      const { made } = await closeUps(set, set.still.url);
      await photoPasses(set, 'no');
      assert.deepEqual(await waysOut(set.who, made[0]!), []);
    });

    it("Day's close-ups, from the still's kept copy: they stay", async () => {
      const set = await scene(mode, 'made by the app', HASHES[0], undefined);
      await waysOut(set.who, set.still); // Keeps its copy in the Gallery, as "the-result".
      const { made, stopped } = await closeUps(set, '/api/gallery/media/the-result?variant=original');
      assert.ok(made.length, stopped);
      await push(set, 'withheld');
      assert.deepEqual(await waysOut(set.who, made[0]!), []);
    });

    it('a widened still stays; from a withheld photo none is made', async () => {
      const set = await scene(mode, 'made by the app', HASHES[2], undefined);
      const { made, stopped } = await widened(set, set.still.url);
      assert.equal(made.length, 1, stopped);
      await push(set, 'withheld');
      assert.deepEqual(await waysOut(set.who, made[0]!), []);
      const again = await widened(set, set.still.url);
      assert.equal(again.made.length, 0);
      assert.ok(again.stopped);
    });

    it('a marks repair stays; from a withheld photo the try-on keeps its picture and says why, once', async () => {
      const set = await scene(mode, 'made by the app', HASHES[2], undefined);
      const { made, stopped } = await marksRepair(set, set.still.url);
      assert.ok(made.length, stopped ?? said.join(' | '));
      await push(set, 'withheld');
      assert.deepEqual(await waysOut(set.who, made[0]!), []);
      const again = await marksRepair(set, set.still.url);
      assert.equal(again.made.length, 0);
      assert.equal(cards[0]!.imageUrl, set.still.url, 'the earlier picture');
      assert.equal(said.filter(line => /repairing/.test(line)).length, 1, 'no second pass');
      assert.match(said.at(-1)!, /the check stopped, the try-on is unchanged\. ./);
      assert.equal(marksAsked, 1);
    });

    it('a cut to the shot from a withheld photo stays, and the page can show no picture of it', async () => {
      const set = await scene(mode, 'made by the app', HASHES[0], 'withheld');
      const { reframeStillToShot } = await import('../pose/shot-reframe-client');
      const answer = await asPage(set.who, () => reframeStillToShot(set.still.url)).catch(
        (error: Error) => ({ available: false as const, reason: error.message })
      );
      if (!answer.available) return;
      const promptId = [...graphs.keys()].pop()!;
      const image = {
        filename: new URL(answer.imageUrl, COMFY).searchParams.get('filename')!,
        subfolder: '',
        type: 'output',
      };
      assert.deepEqual(await waysOut(set.who, { url: answer.imageUrl, image, promptId }), []);
      const shown = await asPage(set.who, () => fetch(answer.imageUrl));
      assert.notEqual(shown.status, 200, 'no picture');
    });
  });
}
