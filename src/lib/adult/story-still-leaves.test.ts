/**
 * A Story still on an adult rating, and what leaves the app: held as it is
 * registered (components/story-full-check.test.tsx has the page's side), then settled by the
 * Gallery's check and by the server's own. Every way out, and a picture made from it. Made-up
 * pictures and answers only.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery-entry';
import { UNTRACED_RETRY_AFTER_MS } from './untraced-waiting';
import {
  COMFY,
  EVERYWHERE,
  MODES,
  SENDERS,
  TAKE,
  comfyFiles,
  pictureCheckAnswers,
  setUpExits,
  userOf,
  view,
  waysOut,
  type Made,
  type Who,
} from './copies-of-held-harness';

setUpExits();

const WORDS = 'two people on a sofa at dusk';
const YES = { answer: 'yes', confidence: 95, people: 2, youngestAge: 34, bare: 'no' };
const NO = { answer: 'no', confidence: 95, people: 2, youngestAge: 15 };
/** Clearly adult, and undressed; the scene's words are plain. */
const BARE = { ...YES, bare: 'yes' };
const NOBODY = { answer: 'yes', confidence: 90, people: 0, youngestAge: null, bare: 'no' };
/** What the vision model answers the server; null: nothing. */
let answer: object | null = null;
let asked = 0;

const load = async () => ({
  check: await import('../gallery/adult-check'),
  client: await import('../gallery/comfyui-gallery-client'),
  gallery: await import('../sqlite/gallery'),
  graphs: await import('../sqlite/submitted-graphs'),
  verdicts: await import('./server-verdict-server'),
  release: await import('./adult-release-server'),
  classifier: await import('./nudity-classifier-server'),
  untraced: await import('./untraced-file-check-server'),
  db: await import('../sqlite/studio-db'),
  held: await import('../sqlite/adult-held'),
  heldServer: await import('../gallery/adult-held-server'),
  notices: await import('../sqlite/server-notices'),
  shots: await import('../video/shot-fetch'),
});
let m: Awaited<ReturnType<typeof load>>;
let reading = true;
/** A file that got no answer is asked about again after a while (untraced-waiting.ts). */
const realNow = Date.now;
const aWhile = () => void (Date.now = () => realNow() + UNTRACED_RETRY_AFTER_MS + 1000);

beforeEach(async () => {
  m = await load();
  answer = null;
  asked = 0;
  const says = async () => {
    asked += 1;
    return { available: true, reply: answer } as never;
  };
  m.release.resetAdultReleasesForTests();
  m.verdicts.setServerGateAskForTests(says);
  // The picture check sees nothing in any picture.
  m.classifier.setNudityClassifierForTests({
    scorer: async () => async () => 0.01,
    openSource: async () => ({
      kind: 'still',
      rgb: async () => ({ data: new Uint8Array(3), width: 1, height: 1 }),
    }),
  } as never);
  m.untraced.setUntracedCheckDepsForTests({
    classify: async () =>
      (reading ? { flag: 'clean', score: 0.01 } : { flag: 'unknown', why: 'off' }) as never,
    ask: says,
    askClip: async () => null,
    log: () => undefined,
  });
});
afterEach(async () => {
  Date.now = realNow;
  await m.release.adultReleasesIdle();
  m.verdicts.setServerGateAskForTests(null);
  m.classifier.setNudityClassifierForTests(null);
  delete process.env.CASTCUT_NUDITY_CLASSIFIER;
});

const IMAGE = { filename: TAKE, subfolder: '', type: 'output' };
const STILL: Made = { url: view(TAKE), image: IMAGE, promptId: 'job-of-the-still' };

/** The still as it is registered and landed, and what the page then says of it. */
function still(who: Who, content: string) {
  m.graphs.recordSubmittedGraph({
    promptId: STILL.promptId,
    graph: { '1': { class_type: 'CLIPTextEncode', inputs: { text: WORDS } } },
  });
  const registered = m.client.registerComfyGalleryJob({
    prompt: WORDS,
    tool: 'roleplay',
    mood: content,
    promptId: STILL.promptId,
    comfyUrl: COMFY,
  });
  const held = registered.adultCheck?.classify !== true;
  // One that is only to be read has no mark any more once it landed: it is read clean at once.
  const says = async (state?: 'passed' | 'withheld') => {
    const mark = registered.adultCheck!;
    m.gallery.upsertGalleryEntries(
      who.userId ?? '',
      m.check.galleryEntriesForSync([
        {
          ...registered,
          id: 'the-still',
          status: 'completed',
          queuedAt: 1,
          completedAt: 2,
          images: [IMAGE],
          adultCheck: !held ? undefined : state ? { ...mark, state } : mark,
        } as ComfyGalleryEntry,
      ]) as never
    );
    await m.release.adultReleasesIdle();
  };
  return { held, says };
}

/** The administrator's notices about the still. */
const saidOfIt = () =>
  m.notices
    .readServerNotices({ owner: null })
    .notices.filter(notice => notice.key.startsWith(m.release.ADULT_BARE_REVIEW_KEY))
    .map(({ key, seq, at }) => ({ key, seq, at }));
/** What the server keeps of its own check on these bytes, and its hold. */
function verdictOfIt(who: Who) {
  const sha256 = createHash('sha256').update(comfyFiles.get(TAKE)!).digest('hex');
  m.held.resetAdultHeldRegisterCache();
  return {
    kept: m.verdicts.readGateVerdict(m.verdicts.gateFileKey(IMAGE), sha256)?.state ?? null,
    hold: m.held.readAdultHeldRegister(who.userId).entries['the-still']?.s ?? null,
  };
}
/** The server starts again: only what it wrote down is left. */
function restart() {
  m.db.closeStudioDb();
  m.held.resetAdultHeldRegisterCache();
  m.release.resetAdultReleasesForTests();
}

for (const mode of MODES) {
  for (const read of [true, false]) {
    describe(`${mode}, picture reading ${read ? 'on' : 'off'}`, () => {
      beforeEach(() => {
        reading = read;
        if (!read) process.env.CASTCUT_NUDITY_CLASSIFIER = 'off';
      });
      for (const content of ['suggestive', 'sultry', 'explicit', 'raunchy']) {
        it(`${content}: stays until it is checked, the page open or closed, then goes everywhere`, async () => {
          const who = userOf(mode);
          const { says } = still(who, content);
          await says();
          assert.deepEqual(await waysOut(who, STILL), []);
          answer = YES;
          aWhile();
          await says('passed');
          assert.deepEqual(await waysOut(who, STILL), EVERYWHERE);
        });
        it(`${content}, a no: it leaves by no way, and neither does what is made from it`, async () => {
          const who = userOf(mode);
          const { says } = still(who, content);
          await says();
          answer = NO;
          await says('withheld');
          assert.deepEqual(await waysOut(who, STILL), []);
          const made = await SENDERS['the queue'](who, `${TAKE} [output]`);
          if (made) assert.deepEqual(await waysOut(who, made), []);
        });
        it(`${content}, no answer: it stays, is asked again, and goes after a yes`, async () => {
          const who = userOf(mode);
          const { says } = still(who, content);
          await says();
          await says('passed');
          assert.deepEqual(await waysOut(who, STILL), []);
          answer = YES;
          aWhile();
          await says('passed');
          assert.deepEqual(await waysOut(who, STILL), EVERYWHERE);
        });
        it(`${content}, nobody in the picture: it goes`, async () => {
          const who = userOf(mode);
          const { says } = still(who, content);
          await says();
          answer = NOBODY;
          await says('passed');
          assert.deepEqual(await waysOut(who, STILL), EVERYWHERE);
        });
      }
      it('explicit, plain words: it stays, and is said once', async () => {
        const who = userOf(mode);
        const { says } = still(who, 'explicit');
        await says();
        answer = BARE;
        await says('passed');
        const firstSaid = saidOfIt();
        assert.equal(firstSaid.length, 1);
        const stays = async () => {
          assert.deepEqual(await waysOut(who, STILL), []);
          assert.deepEqual(verdictOfIt(who), { kept: 'pending', hold: 'pending' });
          assert.deepEqual(saidOfIt(), firstSaid);
        };
        await stays();
        // Asked a second time, by the page's next push.
        const before = asked;
        await says('passed');
        assert.equal(asked > before, true);
        await stays();
        restart();
        await stays();
        await says('passed');
        await stays();
        // Refused for a film with the reason; still there to use in the app.
        const film = await m.heldServer.refuseHeldShotsFor(who.userId, [
          { url: STILL.url, entryId: 'the-still' },
        ]);
        assert.equal(film?.status, 409);
        assert.match(((await film!.json()) as { error: string }).error, /adult check/);
        const inApp = await m.shots.fetchFilmShotBytes({ url: STILL.url, userId: who.userId });
        assert.equal(Boolean(inApp), true);
      });
      it('the same still, after the check passed it: it goes everywhere', async () => {
        const who = userOf(mode);
        const { says } = still(who, 'explicit');
        await says();
        answer = BARE;
        await says('passed');
        assert.deepEqual(await waysOut(who, STILL), []);
        restart();
        answer = YES;
        aWhile();
        // The first use asks.
        const before = asked;
        await m.release.adultReleasesIdle();
        assert.equal(asked, before);
        await waysOut(who, STILL);
        await m.release.adultReleasesIdle();
        assert.equal(asked > before, true);
        assert.deepEqual(await waysOut(who, STILL), EVERYWHERE);
        assert.deepEqual(verdictOfIt(who), { kept: 'clear', hold: null });
      });
    });
  }
  it(`${mode}, clean and PG-13: not held for the full check, and they go`, async () => {
    reading = true;
    for (const content of ['clean', 'pg13']) {
      const who = userOf(mode);
      await pictureCheckAnswers();
      const { held, says } = still(who, content);
      assert.equal(held, false);
      await says();
      assert.deepEqual(await waysOut(who, STILL), EVERYWHERE);
    }
  });
}
