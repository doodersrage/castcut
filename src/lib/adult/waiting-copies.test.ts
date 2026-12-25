/**
 * An unnamed copy of a picture that waits for its check is told by its content alone. Its owner
 * may go on working with it; no way out of the app lets it go before the check has: a file ComfyUI
 * has, or another engine's, whose owner is known.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import {
  COMFY,
  EVERYWHERE,
  MODES,
  TAKE,
  addSecond,
  comfyFiles,
  letGo,
  picture,
  pictureCheckAnswers,
  setUpExits,
  shown,
  upload,
  usableInApp,
  userOf,
  view,
  waysOut,
  withholdTake,
  type Who,
} from './copies-of-held-harness';

setUpExits();

const JOB = '00000001-1111-4222-8333-444444444444';
const FILE = `${JOB}.png`;
const AT_ENGINE = `/api/diffusers/view?filename=${FILE}&subfolder=&type=output`;

/** Another engine made these bytes for this user: a file with an owner record. */
async function engineFile(who: Who, bytes: Buffer) {
  const { recordEngineJobOwner } = await import('../engine/engine-file-owner-server');
  comfyFiles.set(FILE, bytes);
  await recordEngineJobOwner('diffusers', JOB, who.userId ?? '');
}
/** A film's own ask, and its read as it is made. */
async function film(who: Who) {
  const { refuseUntracedWaitingShots } = await import('./untraced-egress-server');
  const { fetchFilmShotBytes } = await import('../video/shot-fetch');
  const asked = await refuseUntracedWaitingShots([{ url: AT_ENGINE, title: 'The shot' }], {
    userId: who.userId,
  });
  const read = await fetchFilmShotBytes({
    url: AT_ENGINE,
    userId: who.userId,
    leaving: true,
  }).then(
    () => 'read',
    (error: { reason?: string }) => error.reason
  );
  return { asked: asked?.status ?? 'go', read };
}
/** The server's ZIP of a take the engine made. */
async function zip(who: Who): Promise<{ packed: number; leftOut: string[] }> {
  const jobs = await import('../gallery/archive-job');
  const entry = {
    id: 'an-engine-take',
    promptId: JOB,
    prompt: 'made up',
    status: 'completed',
    queuedAt: 1,
    engineId: 'diffusers',
    comfyUrl: COMFY,
    images: [{ filename: FILE, subfolder: '', type: 'output' }],
  } as never;
  const job = jobs.createGalleryArchiveJob({
    ownerId: who.userId ?? '_global',
    entries: [entry],
  } as never);
  await jobs.runGalleryArchiveJob(job.id, [entry]);
  const done = jobs.readGalleryArchiveJob(job.id)!;
  return { packed: done.imageCount ?? 0, leftOut: done.leftOut?.ids ?? [] };
}
async function cloud(who: Who): Promise<number | 'go'> {
  const { refuseAdultHeldCloudUpload } = await import('../gallery/adult-held-server');
  const answer = await refuseAdultHeldCloudUpload(
    new Request('http://castcut.test/api/fal/upload', { method: 'POST' }),
    { sourceUrl: AT_ENGINE },
    { userId: who.userId }
  );
  return answer?.status ?? 'go';
}

for (const mode of MODES) {
  describe(`an unnamed copy of a waiting picture (${mode})`, () => {
    it("at another engine's address: not in a film, a ZIP or a cloud upload; its owner sees it", async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      await engineFile(who, comfyFiles.get(TAKE)!);
      withholdTake(who, true, [TAKE], 'pending');
      assert.deepEqual(await film(who), { asked: 409, read: 'waiting' });
      assert.deepEqual(await zip(who), { packed: 0, leftOut: ['an-engine-take'] });
      assert.equal(await cloud(who), 409);
      assert.equal(await usableInApp(who, AT_ENGINE), true);
      letGo(who);
      assert.deepEqual(await film(who), { asked: 'go', read: 'read' });
      assert.equal((await zip(who)).packed, 1);
      assert.equal(await cloud(who), 'go');
    });

    it("at another engine's address, another picture: goes", async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      await engineFile(who, picture('something else'));
      withholdTake(who, true, [TAKE], 'pending');
      assert.deepEqual(await film(who), { asked: 'go', read: 'read' });
      assert.equal((await zip(who)).packed, 1);
    });

    it('waiting under one entry, passed under another: stays until the waiting one is passed', async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      const bytes = comfyFiles.get(TAKE)!;
      addSecond(who, 'a-twin.png');
      comfyFiles.set('a-twin.png', bytes);
      const image = { filename: 'a-twin.png', subfolder: '', type: 'output' };
      const made = { url: view(image.filename), image, promptId: 'job-of-the-copy' };
      // The server's own check passes it too.
      const verdicts = await import('./server-verdict-server');
      const release = await import('./adult-release-server');
      release.resetAdultReleasesForTests();
      verdicts.setServerGateAskForTests(
        async () =>
          ({
            available: true,
            reply: { answer: 'yes', confidence: 95, people: 1, youngestAge: 35, bare: 'no' },
          }) as never
      );
      const { resetAdultHeldRegisterCache } = await import('../sqlite/adult-held');
      const { upsertGalleryEntries } = await import('../sqlite/gallery');
      const { galleryEntriesForSync } = await import('../gallery/adult-check');
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      for (const state of ['pending', 'passed'] as const) {
      upsertGalleryEntries(
        who.userId ?? '',
        galleryEntriesForSync([
          {
            id: 'the-passed-one',
            promptId: 'job-of-the-copy',
            prompt: 'a portrait',
            status: 'completed',
            queuedAt: 1,
            completedAt: 2,
            comfyUrl: COMFY,
            images: [image],
            adultCheck: { state, at: state === 'passed' ? 5 : 4, sha256 },
          } as never,
        ]) as never
      );
        resetAdultHeldRegisterCache();
      }
      await release.adultReleasesIdle();
      verdicts.setServerGateAskForTests(null);
      assert.deepEqual(await waysOut(who, made), EVERYWHERE, 'passed');
      withholdTake(who, true, [TAKE], 'pending');
      assert.deepEqual(await waysOut(who, made), []);
      assert.equal((await shown(who, made.url)).status, 200, 'its owner sees it');
      letGo(who);
      assert.deepEqual(await waysOut(who, made), EVERYWHERE);
    });

    it("withheld in the server's list, its Gallery row says passed: the list wins, in a new job too", async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      withholdTake(who, true);
      const copy = await upload(who, 'copy.png', comfyFiles.get(TAKE)!);
      const { getStudioDb } = await import('../sqlite/studio-db');
      const row = getStudioDb()
        .prepare("SELECT rowid AS n, * FROM gallery_entries WHERE id = 'the-take'")
        .get() as Record<string, unknown>;
      const column = Object.keys(row).find(key => String(row[key]).includes('"withheld"'))!;
      getStudioDb()
        .prepare(`UPDATE gallery_entries SET ${column} = ? WHERE rowid = ?`)
        .run(String(row[column]).replaceAll('"withheld"', '"passed"'), row.n as number);
      const { SENDERS } = await import('./copies-of-held-harness');
      const made = await SENDERS['the queue'](who, copy);
      assert.ok(made);
      assert.deepEqual(await waysOut(who, made), []);
    });
  });
}
