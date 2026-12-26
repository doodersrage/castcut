/**
 * A held picture is known by its content once the server itself has read its file for the hold.
 * ComfyUI and the picture check are stand-ins.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import { adultFileKey, adultReadLinkId, galleryEntriesForSync } from '../gallery/adult-check';
import { upsertGalleryEntries } from '../sqlite/gallery';
import { readAdultHeldRegister } from '../sqlite/adult-held';
import { getStudioDb } from '../sqlite/studio-db';
import {
  MODES,
  TAKE,
  addSecond,
  COMFY,
  comfyFiles,
  fileTimes,
  histories,
  otherComfys,
  leavesBy,
  letGo,
  picture,
  pictureCheckAnswers,
  sealRound,
  setUpExits,
  shown,
  userOf,
  view,
  withholdTake,
  type Who,
} from './copies-of-held-harness';

setUpExits();

const sum = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const newer = () => picture('a newer picture under its name');
/** What the page made of the picture: not the file's own hash. */
const WRONG = sum(Buffer.from('a smaller copy the page made'));
const fileOf = (filename: string) => ({ filename, subfolder: '', type: 'output' });
const keyOf = (filename: string) => adultFileKey(fileOf(filename))!;
const seen = async (who: Who, name = TAKE) => (await shown(who, view(name))).status;
/** The take's bytes under another name of this user's. */
const copyUnder = async (who: Who, name: string, bytes: Buffer) => {
  const { recordComfyFileOwner } = await import('../sqlite/comfy-file-owners');
  comfyFiles.set(name, bytes);
  recordComfyFileOwner(fileOf(name), who.userId ?? '', 'output');
};
/** ComfyUI ran the take's job, and its history says so: these files, and when it ended. */
const JOB = 'job-of-the-take';
const ENDED = Date.now() - 60 * 60_000;
async function ran(
  who: Who,
  files = [TAKE],
  { job = JOB, comfyUrl = COMFY as string | null, endedAt = ENDED } = {}
) {
  const { recordComfyJobOwner } = await import('../sqlite/comfy-file-owners');
  recordComfyJobOwner(job, who.userId ?? '', { comfyUrl });
  histories.set(job, { files, endedAt });
}
/** The server read this file for the take's hold: is what it read kept with it? */
async function proven(who: Who, filename = TAKE, comfyUrl = COMFY): Promise<boolean> {
  const { proveHoldReads } = await import('./hold-reads-server');
  const bytes = comfyFiles.get(filename)!;
  const modifiedMs = fileTimes.get(filename) ?? 0;
  const keys = await proveHoldReads(who.userId, 'the-take', [
    { file: fileOf(filename), sha256: sum(bytes), modifiedMs, comfyUrl },
  ]);
  return keys.includes(keyOf(filename));
}
const push = (who: Who, ...rows: object[]) =>
  upsertGalleryEntries(who.userId ?? '', galleryEntriesForSync(rows as never) as never);

for (const mode of MODES) {
  describe(`a withheld picture and its content hash (${mode})`, () => {
    it('another one: it stays held', async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      withholdTake(who, WRONG);
      assert.equal(await seen(who), 404);
      assert.deepEqual(await leavesBy(who, view(TAKE)), []);
    });

    it('none first, another one later, or its own last: the same', async () => {
      for (const hashes of [
        [false, WRONG],
        [WRONG, true],
      ] as const) {
        const who = userOf(mode);
        await pictureCheckAnswers();
        for (const hash of hashes) withholdTake(who, hash);
        assert.equal(await seen(who), 404, String(hashes));
        letGo(who);
      }
    });

    it('once the server read the file, it is held under another name too', async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      const bytes = comfyFiles.get(TAKE)!;
      await ran(who);
      withholdTake(who, WRONG);
      await copyUnder(who, 'copy.png', bytes);
      assert.equal(await seen(who, 'copy.png'), 200, 'not known yet');
      await sealRound(who);
      assert.equal(await seen(who, 'copy.png'), 404);
      assert.equal(await seen(who), 404);
    });
  });

  describe(`a new picture under a held picture's name (${mode})`, () => {
    it('is shown when the server had read the file; the old bytes stay held under any name', async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      const old = comfyFiles.get(TAKE)!;
      await ran(who);
      withholdTake(who, WRONG);
      await sealRound(who);
      comfyFiles.set(TAKE, newer());
      await copyUnder(who, 'copy.png', old);
      assert.equal(await seen(who), 200);
      assert.equal(await seen(who, 'copy.png'), 404);
      comfyFiles.set(TAKE, old);
      assert.equal(await seen(who), 404);
    });

    it('of a take of two, only the file that was read lets it by', async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      addSecond(who, 'second.png');
      await ran(who, [TAKE, 'second.png']);
      withholdTake(who, true, [TAKE, 'second.png']);
      await sealRound(who);
      comfyFiles.set(TAKE, newer());
      comfyFiles.set('second.png', newer());
      assert.deepEqual([await seen(who), await seen(who, 'second.png')], [200, 404]);
    });

    it('there before the server read it: held by its name', async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      await ran(who);
      comfyFiles.set(TAKE, newer());
      fileTimes.set(TAKE, Date.now() - 5 * 60_000);
      // The hold is written again with each push, later than the file; so is the take's own time.
      for (const completedAt of [2, Date.now()]) {
        push(who, {
          id: 'the-take',
          promptId: JOB,
          prompt: 'a portrait',
          status: 'completed',
          queuedAt: 1,
          completedAt,
          comfyUrl: COMFY,
          images: [fileOf(TAKE)],
          adultCheck: { state: 'withheld', at: Date.now(), sha256: WRONG },
        });
      }
      await sealRound(who);
      assert.equal(await proven(who), false);
      comfyFiles.set(TAKE, picture('one more under its name'));
      assert.equal(await seen(who), 404);
    });
  });

  describe(`what the server read is kept only when it is the hold's (${mode})`, () => {
    const start = async (options: Parameters<typeof ran>[2] = {}, files = [TAKE]) => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      await ran(who, files, options);
      return who;
    };
    const record = (sql: string, ...values: (string | null)[]) =>
      getStudioDb()
        .prepare(sql)
        .run(...values);

    it('control: the job’s own file, as its ComfyUI has it', async () => {
      const who = await start();
      withholdTake(who, WRONG);
      assert.equal(await proven(who), true);
    });

    it('a file the job didn’t make, named on the hold: not kept', async () => {
      const who = await start();
      addSecond(who, 'second.png');
      withholdTake(who, WRONG, [TAKE, 'second.png']);
      assert.deepEqual([await proven(who), await proven(who, 'second.png')], [true, false]);
    });

    it('the hold names another job, which wrote the same name later: not kept', async () => {
      const who = await start();
      await ran(who, [TAKE], { job: 'a-later-job', endedAt: Date.now() });
      withholdTake(who, WRONG);
      push(who, {
        id: 'the-take',
        promptId: 'a-later-job',
        prompt: '',
        status: 'completed',
        queuedAt: 1,
        completedAt: 2,
        comfyUrl: COMFY,
        images: [fileOf(TAKE)],
        adultCheck: { state: 'withheld', at: 1 },
      });
      assert.equal(await proven(who), false);
    });

    it('a later job of the same account wrote the same name: not kept', async () => {
      const who = await start();
      withholdTake(who, WRONG);
      // Control: the file is this job's alone.
      assert.equal(await proven(who), true);
      letGo(who);
      withholdTake(who, WRONG);
      const { recordComfyJobOwner, recordComfyJobOutputs } =
        await import('../sqlite/comfy-file-owners');
      recordComfyJobOwner('a-later-job', who.userId ?? '', { comfyUrl: COMFY });
      recordComfyJobOutputs('a-later-job', [fileOf(TAKE)]);
      assert.equal(await proven(who), false);
    });

    it('another account’s record names another job for the file: not kept', async () => {
      const who = await start();
      withholdTake(who, WRONG);
      record(
        `INSERT INTO comfy_owned_files (file_key, owner, origin, prompt_id, at)
         VALUES (?, 'bob', 'output', 'another-job', 1)`,
        keyOf(TAKE)
      );
      assert.equal(await proven(who), false);
    });

    it('a file on record for no job: not kept', async () => {
      const who = await start();
      withholdTake(who, WRONG);
      record('UPDATE comfy_owned_files SET prompt_id = NULL');
      assert.equal(await proven(who), false);
    });

    it('a file on record from before owners were kept: not kept', async () => {
      const who = await start();
      withholdTake(who, WRONG);
      record(`UPDATE comfy_owned_files SET origin = 'before' WHERE file_key = ?`, keyOf(TAKE));
      assert.equal(await proven(who), false);
    });

    it('its ComfyUI no longer says when the job ended: not kept', async () => {
      const who = await start();
      withholdTake(who, WRONG);
      histories.clear();
      assert.equal(await proven(who), false);
    });

    it('the name was written again since: not kept', async () => {
      const who = await start();
      // The app learns of the job only now; meanwhile a job it never queued wrote the name again.
      comfyFiles.set(TAKE, newer());
      fileTimes.set(TAKE, ENDED + 30 * 60_000);
      withholdTake(who, WRONG);
      record('UPDATE gallery_entries SET completed_at = ?', String(Date.now()));
      assert.equal(await proven(who), false);
      // Control: written as the job ended.
      fileTimes.set(TAKE, ENDED);
      assert.equal(await proven(who), true);
    });

    it('the take was done before the file was written, by the page: not kept', async () => {
      const who = await start();
      withholdTake(who, WRONG);
      fileTimes.set(TAKE, ENDED);
      assert.equal(await proven(who), false);
    });

    it('no modified time in the answer: not kept', async () => {
      const who = await start();
      withholdTake(who, WRONG);
      fileTimes.set(TAKE, Number.NaN);
      assert.equal(await proven(who), false);
    });

    it('two ComfyUIs: only what came from the one that ran the job', async () => {
      const other = 'http://127.0.0.1:8199';
      otherComfys.add(new URL(other).host);
      process.env.COMFYUI_POOL = `${COMFY},${other}`;
      try {
        const who = await start({ comfyUrl: other });
        withholdTake(who, WRONG);
        assert.deepEqual([await proven(who), await proven(who, TAKE, other)], [false, true]);
        record('UPDATE comfy_owned_jobs SET comfy_url = NULL');
        letGo(who);
        withholdTake(who, WRONG);
        assert.equal(await proven(who), false, 'not known which one');
      } finally {
        delete process.env.COMFYUI_POOL;
      }
    });

    it('another engine’s file: only when it is named for the hold’s job', async () => {
      const who = await start();
      const { proveHoldReads } = await import('./hold-reads-server');
      const id = '11111111-2222-4333-8444-555555555555';
      for (const [promptId, kept] of [
        [`diffusers::${id}`, 1],
        ['diffusers::another', 0],
      ] as const) {
        const file = fileOf(`${id}.png`);
        const holdId = `take-${kept}`;
        push(who, {
          id: holdId,
          promptId,
          prompt: '',
          status: 'completed',
          queuedAt: 1,
          completedAt: 2,
          comfyUrl: '',
          images: [file],
          adultCheck: { state: 'withheld', at: 1 },
        });
        const read = { file, sha256: sum(newer()), engine: 'diffusers' };
        assert.equal((await proveHoldReads(who.userId, holdId, [read])).length, kept);
      }
    });

    it('a hold that came off and is written again needs its own read', async () => {
      const who = await start();
      withholdTake(who, WRONG);
      assert.equal(await proven(who), true);
      letGo(who);
      withholdTake(who, WRONG);
      comfyFiles.set(TAKE, newer());
      assert.equal(await seen(who), 404);
    });
  });

  describe(`the server's own records (${mode})`, () => {
    it('entries named like the server’s own records change nothing', async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      withholdTake(who, WRONG);
      const link = adultReadLinkId('the-take', keyOf(TAKE), WRONG);
      for (const id of [`link:${link}`, link, `clip:${keyOf(TAKE)}`, `untraced:${keyOf(TAKE)}`]) {
        push(who, {
          id,
          promptId: 'another-job',
          prompt: '',
          status: 'completed',
          queuedAt: 1,
          completedAt: 2,
          comfyUrl: '',
          images: [fileOf(TAKE)],
          adultCheck: { state: 'withheld', at: 1, sha256: WRONG },
        });
        assert.equal(await seen(who), 404, id.split(':')[0]);
      }
    });

    it('a hold is let go: what was read for it holds nothing', async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      await ran(who);
      withholdTake(who, WRONG);
      await sealRound(who);
      await copyUnder(who, 'copy.png', comfyFiles.get(TAKE)!);
      letGo(who);
      assert.deepEqual([await seen(who), await seen(who, 'copy.png')], [200, 200]);
      assert.deepEqual(Object.keys(readAdultHeldRegister(who.userId).entries), []);
    });
  });
}
