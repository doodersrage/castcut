/**
 * The stored answers of both checks count by content. Other bytes are judged by themselves.
 * Made-up answers and pictures: no model is asked.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import type { AdultGateReply } from './adult-appearance-gate';
import {
  comfyFiles,
  EVERYWHERE,
  MODES,
  picture,
  pictureCheckAnswers,
  setUpExits,
  TAKE,
  userOf,
  view,
  leavesBy,
  waysOut,
  type Who,
} from './copies-of-held-harness';

setUpExits();

const YES: AdultGateReply = {
  answer: 'yes',
  confidence: 95,
  people: 1,
  youngestAge: 30,
  bare: 'no',
};
const NO: AdultGateReply = { ...YES, answer: 'no', youngestAge: 15 };
const TWIN = 'the-same-picture.png';
const COPY = '/api/gallery/media/the-result?variant=original';
const fileOf = (filename: string) => ({ filename, subfolder: '', type: 'output' });
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const verdictsOf = () => import('./server-verdict-server');
const dbOf = async () => (await import('../sqlite/studio-db')).getStudioDb();

/** The page asks about the picture at this address, and saves nothing of the answer. */
async function pageAsks(
  who: Who,
  reply: AdultGateReply,
  url: string,
  by: 'pictureUrl' | 'durableUrl' = 'pictureUrl'
) {
  const verdicts = await verdictsOf();
  const { POST } = await import('../../app/api/adult-check/route');
  let asked = 0;
  verdicts.setServerGateAskForTests(async () => {
    asked += 1;
    return { available: true, reply };
  });
  try {
    const answer = await POST(
      new Request('http://castcut.test/api/adult-check', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(who.cookie ? { cookie: who.cookie } : {}),
        },
        body: JSON.stringify({ [by]: url }),
      })
    );
    assert.equal(answer.status, 200);
    return { asked, said: (await answer.json()) as { stands?: boolean; reply?: unknown } };
  } finally {
    verdicts.setServerGateAskForTests(null);
  }
}
const leaves = (who: Who, name = TAKE) =>
  waysOut(who, { url: view(name), image: fileOf(name), promptId: 'job-of-the-take' });
async function begin(mode: (typeof MODES)[number]): Promise<Who> {
  const who = userOf(mode);
  comfyFiles.set(TWIN, comfyFiles.get(TAKE)!);
  const { recordComfyFileOwner } = await import('../sqlite/comfy-file-owners');
  recordComfyFileOwner(fileOf(TWIN), who.userId ?? '', 'output');
  await pictureCheckAnswers();
  assert.deepEqual(await leaves(who), EVERYWHERE);
  return who;
}
/** Its files' owner and job were taken from saved data, and the server confirmed its row: it speaks. */
async function fromSavedData(who: Who): Promise<Who> {
  const { recordComfyJobOwner } = await import('../sqlite/comfy-file-owners');
  const db = await dbOf();
  db.prepare('DELETE FROM comfy_owned_jobs').run();
  recordComfyJobOwner('job-of-the-take', who.userId ?? '', { origin: 'before' });
  db.prepare("UPDATE comfy_owned_files SET origin = 'before'").run();
  db.prepare('DELETE FROM comfy_file_checks').run();
  const { queuedOutputNeedsLeaveCheck } = await import('./tool-output-check');
  const { comfyFileOwners } = await import('../sqlite/comfy-file-owners');
  const file = fileOf(TAKE);
  assert.equal(queuedOutputNeedsLeaveCheck(file, comfyFileOwners(file)), true);
  const { markEntryConfirmed } = await verdictsOf();
  const confirmed = sha(comfyFiles.get(TAKE)!);
  markEntryConfirmed(who.userId, 'the-result', confirmed);
  // (Confirmed on both questions: a still is asked about both.)
  const { writeComfyFileCheck } = await import('../sqlite/comfy-file-owners');
  const key = (await verdictsOf()).gateFileKey(file)!;
  writeComfyFileCheck(key, confirmed, 'clear', 'asked=age,ages,bare|it passed');
  assert.equal(queuedOutputNeedsLeaveCheck(file, comfyFileOwners(file), confirmed), false);
  // Only for those bytes; not read yet: it is read.
  assert.equal(queuedOutputNeedsLeaveCheck(file, comfyFileOwners(file), sha(Buffer.from('x'))), true);
  assert.equal(queuedOutputNeedsLeaveCheck(file, comfyFileOwners(file)), true);
  assert.deepEqual(await leaves(who), EVERYWHERE);
  return who;
}
/** What an answer of "not sure" about age is stored with. */
async function unsureReason(): Promise<string> {
  const { decideAdultGate } = await import('./adult-appearance-gate');
  return decideAdultGate({
    visionAvailable: true,
    reply: { ...YES, answer: 'unsure', confidence: 50 },
    strongTake: true,
    clothed: false,
  }).reason;
}
/** May this upload go to a cloud engine, once its own check has run? */
const cloud = async (who: Who, bytes: Uint8Array) => {
  const { cloudUploadBytesLeaving } = await import('./cloud-upload-check-server');
  const { untracedChecksIdle } = await import('./untraced-file-check-server');
  const ask = () => cloudUploadBytesLeaving({ userId: who.userId, bytes, mime: 'image/png' });
  await ask();
  await untracedChecksIdle();
  return ask();
};
/** Read to leave the app: may it? */
const readToLeave = async (who: Who, url: string) => {
  const { fetchFilmShotBytes } = await import('../video/shot-fetch');
  return fetchFilmShotBytes({ url, userId: who.userId, leaving: true }).then(
    () => 'read',
    (error: { reason?: string }) => error.reason ?? String(error)
  );
};

for (const mode of MODES) {
  describe(`the stored answers count by content, ${mode}`, () => {
    it('about the app’s own picture: its file too', async () => {
      const who = await begin(mode);
      await pageAsks(who, NO, COPY);
      assert.deepEqual(await leaves(who), []);
    });

    it('about the file: the app’s own picture too', async () => {
      const who = await begin(mode);
      // Judged by its row and its content.
      (await dbOf()).prepare("UPDATE comfy_owned_files SET origin = 'before'").run();
      await pageAsks(who, NO, view(TAKE));
      assert.deepEqual(
        (await leaves(who)).filter(each => each.startsWith('copy: ')),
        []
      );
    });

    it('the same bytes under another name', async () => {
      const who = await begin(mode);
      assert.deepEqual(await leaves(who, TWIN), EVERYWHERE);
      await pageAsks(who, NO, view(TAKE));
      assert.deepEqual(await leaves(who, TWIN), []);
    });

    it('the picture check’s own "no" under another name', async () => {
      const who = await begin(mode);
      const { writeComfyFileCheck } = await import('../sqlite/comfy-file-owners');
      writeComfyFileCheck('f:somewhere-else', sha(comfyFiles.get(TAKE)!), 'withheld', 'no');
      assert.deepEqual(await leaves(who), []);
    });

    it('an unsure answer an earlier version kept as waiting', async () => {
      const who = await begin(mode);
      const { writeComfyFileCheck } = await import('../sqlite/comfy-file-owners');
      const reason = await unsureReason();
      const bytes = sha(comfyFiles.get(TAKE)!);
      writeComfyFileCheck('gate:f:somewhere-else', bytes, 'pending', `asked=age|${reason}`);
      assert.deepEqual(await leaves(who), []);
    });

    for (const [about, url] of [
      ['its kept copy', COPY],
      ['the file', view(TAKE)],
      ['another name', view(TWIN)],
    ] as const) {
      it(`a file from saved data: a "no" about ${about}`, async () => {
        const who = await fromSavedData(await begin(mode));
        await pageAsks(who, NO, url);
        assert.deepEqual(await leaves(who), []);
      });
    }

    it('a file from saved data: an unsure answer kept as waiting by an earlier version', async () => {
      const who = await fromSavedData(await begin(mode));
      const { writeComfyFileCheck } = await import('../sqlite/comfy-file-owners');
      const { gateFileKey } = await verdictsOf();
      const why = `asked=age|${await unsureReason()}`;
      writeComfyFileCheck(gateFileKey(fileOf(TAKE))!, sha(comfyFiles.get(TAKE)!), 'pending', why);
      assert.deepEqual(await leaves(who), []);
    });

    it('a file from saved data with other bytes since its "no": checked by itself, then it goes', async () => {
      const who = await fromSavedData(await begin(mode));
      await pageAsks(who, NO, view(TAKE));
      const now = picture('rendered again');
      comfyFiles.set(TAKE, now);
      const { untracedChecksIdle } = await import('./untraced-file-check-server');
      const files = async () => (await leaves(who)).filter(each => each.startsWith('file: '));
      await files();
      await untracedChecksIdle();
      const own = (await dbOf())
        .prepare("SELECT state FROM comfy_file_checks WHERE file_key LIKE 'f:%' AND sha256 = ?")
        .all(sha(now)) as { state: string }[];
      assert.deepEqual(own.map(each => each.state), ['clear']);
      assert.equal((await files()).length, 7);
    });

    it('a file from saved data with a stored "yes", another picture refused: it leaves', async () => {
      const who = await fromSavedData(await begin(mode));
      await pageAsks(who, YES, view(TAKE));
      const { writeComfyFileCheck } = await import('../sqlite/comfy-file-owners');
      writeComfyFileCheck('gate:f:elsewhere', sha(picture('another')), 'withheld', 'asked=age|no');
      assert.deepEqual(await leaves(who), EVERYWHERE);
    });

    it('sent as an upload', async () => {
      const who = await begin(mode);
      const bytes = comfyFiles.get(TAKE)!;
      assert.equal(await cloud(who, bytes), 'go');
      await pageAsks(who, NO, view(TAKE));
      assert.equal(await cloud(who, bytes), 'adult');
      assert.equal(await cloud(who, picture('another')), 'go');
    });

    it('the file’s own check answers "no"', async () => {
      const who = await begin(mode);
      const { ensureUntracedFileCheck } = await import('./untraced-file-check-server');
      const bytes = comfyFiles.get(TAKE)!;
      const check = () =>
        ensureUntracedFileCheck({
          file: fileOf(TAKE),
          sha256: sha(bytes),
          load: async () => bytes,
        });
      assert.equal(check(), 'clear');
      await pageAsks(who, NO, view(TWIN));
      assert.equal(check(), 'withheld');
    });

    it('a file of ComfyUI, and one of another engine', async () => {
      const who = await begin(mode);
      (await dbOf()).prepare("UPDATE comfy_owned_files SET origin = 'before'").run();
      const { recordEngineJobOwner } = await import('../engine/engine-file-owner-server');
      const job = 'aaaaaaaa-1111-4222-8333-444444444444';
      await recordEngineJobOwner('diffusers', job, who.userId ?? '');
      comfyFiles.set(`${job}.png`, comfyFiles.get(TAKE)!);
      const theirs = `/api/diffusers/view?${new URLSearchParams(fileOf(`${job}.png`))}`;
      for (const url of [view(TAKE), theirs]) assert.equal(await readToLeave(who, url), 'read');
      const { writeComfyFileCheck } = await import('../sqlite/comfy-file-owners');
      writeComfyFileCheck('f:somewhere-else', sha(comfyFiles.get(TAKE)!), 'withheld', 'no');
      for (const url of [view(TAKE), theirs]) assert.equal(await readToLeave(who, url), 'adult');
    });

    it('other bytes under the same name are judged by themselves', async () => {
      const who = await begin(mode);
      await pageAsks(who, NO, view(TAKE));
      comfyFiles.set(TAKE, picture('rendered again'));
      // The first one's copy stays, so there is no new copy to leave.
      assert.deepEqual(
        await leaves(who),
        EVERYWHERE.filter(way => way.startsWith('file: '))
      );
      // Once it is gone, the new bytes are kept, and leave.
      const { keptGalleryFile } = await import('../gallery/kept-files');
      fs.rmSync(keptGalleryFile({ userId: who.userId, entryId: 'the-result' })!.path);
      assert.deepEqual(await leaves(who), EVERYWHERE);
    });

    it('a stored "yes" still leaves', async () => {
      const who = await begin(mode);
      await pageAsks(who, YES, view(TAKE));
      await pageAsks(who, YES, COPY);
      assert.deepEqual(await leaves(who), EVERYWHERE);
      assert.deepEqual(await leaves(who, TWIN), EVERYWHERE);
    });

    it('the stored answers aren’t known just now: everything waits', async () => {
      const who = await begin(mode);
      // Judged by its row and the stored answers.
      const db = await dbOf();
      db.prepare("UPDATE comfy_owned_files SET origin = 'before'").run();
      assert.deepEqual(await leaves(who), EVERYWHERE);
      db.exec('ALTER TABLE comfy_file_checks RENAME COLUMN state TO state_moved');
      try {
        // (A backup says that it could not read them, and makes no archive.)
        assert.deepEqual(await leavesBy(who, view(TAKE), undefined, true), []);
        assert.deepEqual(await leavesBy(who, COPY, 'the-result', true), []);
        assert.notEqual(await cloud(who, comfyFiles.get(TAKE)!), 'go');
      } finally {
        db.exec('ALTER TABLE comfy_file_checks RENAME COLUMN state_moved TO state');
      }
      assert.deepEqual(await leaves(who), EVERYWHERE);
    });

    it('a new one counts at once', async () => {
      const who = await begin(mode);
      const { DatabaseSync } = await import('node:sqlite');
      const at = (await dbOf()).prepare('PRAGMA database_list').get() as { file: string };
      const second = new DatabaseSync(at.file);
      second
        .prepare(
          `INSERT INTO comfy_file_checks (file_key, sha256, state, reason, at)
           VALUES ('gate:f:elsewhere', ?, 'withheld', 'asked=age|no', 1)`
        )
        .run(sha(comfyFiles.get(TAKE)!));
      second.close();
      assert.deepEqual(await leaves(who), []);
    });

    it('a "yes" kept under another name: its take waits', async () => {
      const who = await begin(mode);
      const { writeGateVerdict, gateKeptKey, entryConfirmed } = await verdictsOf();
      const release = await import('./adult-release-server');
      const { galleryEntriesForSync } = await import('../gallery/adult-check');
      const { upsertGalleryEntries } = await import('../sqlite/gallery');
      const held = await import('../sqlite/adult-held');
      const bytes = sha(comfyFiles.get(TAKE)!);
      await pageAsks(who, NO, view(TWIN));
      writeGateVerdict(gateKeptKey(who.userId, 'the-take'), bytes, 'clear', ['age', 'bare'], 'yes');
      const row = (state: 'pending' | 'passed') =>
        upsertGalleryEntries(
          who.userId ?? '',
          galleryEntriesForSync([
            {
              id: 'the-take',
              promptId: 'job-of-the-take',
              prompt: 'a portrait',
              status: 'completed',
              queuedAt: 1,
              completedAt: 2,
              comfyUrl: 'http://127.0.0.1:8188',
              images: [fileOf(TAKE)],
              adultCheck: { state, at: 1 },
            },
          ] as never)
        );
      const verdicts = await verdictsOf();
      verdicts.setServerGateAskForTests(async () => ({ available: true, reply: YES }));
      try {
        row('pending');
        row('passed');
        await release.adultReleasesIdle();
      } finally {
        verdicts.setServerGateAskForTests(null);
      }
      assert.equal(entryConfirmed(who.userId, 'the-take'), false);
      held.resetAdultHeldRegisterCache();
      assert.equal(held.readAdultHeldRegister(who.userId).entries['the-take']?.s, 'withheld');
    });

    for (const [how, by, url] of [
      ['by its address', 'pictureUrl', view(TAKE)],
      ['by its kept copy', 'durableUrl', COPY],
    ] as const) {
      it(`asked again ${how}: the first answer stands, and nobody is asked`, async () => {
        const who = await begin(mode);
        if (by === 'durableUrl') {
          // Read for the question only while its take is held.
          const { upsertGalleryEntries } = await import('../sqlite/gallery');
          upsertGalleryEntries(who.userId ?? '', [
            {
              id: 'the-result',
              promptId: 'job-of-the-take',
              prompt: 'a woman at a table',
              status: 'completed',
              queuedAt: 1,
              comfyUrl: 'http://127.0.0.1:8188',
              images: [fileOf(TAKE)],
              adultCheck: { state: 'pending', at: 1 },
            } as never,
          ]);
        }
        const first = await pageAsks(who, NO, url, by);
        assert.deepEqual([first.asked, first.said.stands], [1, undefined]);
        const again = await pageAsks(who, YES, url, by);
        assert.deepEqual([again.asked, again.said.stands, again.said.reply], [0, true, null]);
      });
    }
  });
}
