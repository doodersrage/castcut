/**
 * The record of a picture's versions (picture-versions.ts) beside everything else that is stored: a
 * version that doesn't know it opens the same database, and its lists, checks and pictures work as
 * before. Only names from before the record are used here, so that this file runs on that version.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import sharp from 'sharp';
import {
  MODES,
  comfyFiles,
  leavesBy,
  setUpExits,
  upload,
  userOf,
  view,
} from '../adult/copies-of-held-harness';

setUpExits();
const reply = { answer: 'yes', confidence: 95, people: 1, bare: 'no', youngestAge: 30 };
beforeEach(async () => {
  const untraced = await import('../adult/untraced-file-check-server');
  untraced.setUntracedCheckDepsForTests({
    classify: async () => ({ flag: 'clean', score: 0.01 }) as never,
    ask: async () => ({ available: true, reply }) as never,
    askClip: async () => null,
    log: () => undefined,
  });
});
afterEach(async () => {
  const { untracedChecksIdle } = await import('../adult/untraced-file-check-server');
  await untracedChecksIdle();
});

const KEY = `picture-version:${'a'.repeat(64)}:${'b'.repeat(64)}`;

for (const mode of MODES)
  describe(`a database holding the pairs of a picture’s versions (${mode})`, () => {
    it('opens, and everything else in it is read as before', async () => {
      const who = userOf(mode);
      const { closeStudioDb, getStudioDb } = await import('./studio-db');
      const check = await import('../gallery/adult-check');
      const owners = await import('./comfy-file-owners');
      const untraced = await import('../adult/untraced-file-check-server');
      const put = 'INSERT INTO kv (scope, key, json, updated_at) VALUES (?, ?, ?, ?)';
      getStudioDb().prepare(put).run('global', KEY, JSON.stringify({ v: 1 }), 1);
      const picture = (background: string) =>
        sharp({ create: { width: 48, height: 32, channels: 3, background } })
          .png()
          .toBuffer();
      const [one, other] = [await picture('#aa3333'), await picture('#3333aa')];
      const passed = await upload(who, 'one.png', one);
      const refused = await upload(who, 'other.png', other);
      const file = { filename: refused, subfolder: '', type: 'input' };
      const { createHash } = await import('node:crypto');
      const sha256 = createHash('sha256').update(comfyFiles.get(refused)!).digest('hex');
      owners.writeComfyFileCheck(check.adultFileKey(file)!, sha256, 'withheld', 'withheld');
      // Closed and opened again, with the record in it.
      closeStudioDb();
      const ways = async (name: string) => {
        await leavesBy(who, view(name, 'input'));
        await untraced.untracedChecksIdle();
        return leavesBy(who, view(name, 'input'));
      };
      assert.deepEqual(await ways(passed), ['page', 'film', 'zip', 'cloud', 'review']);
      assert.deepEqual(await ways(refused), []);
      const row = getStudioDb().prepare('SELECT json FROM kv WHERE key = ?').get(KEY) as {
        json: string;
      };
      assert.equal(typeof row.json, 'string', 'the record is still there');
    });
  });
