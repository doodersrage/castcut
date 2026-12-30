/**
 * The picture check's queue under a whole library (a backup, a ZIP), asked again and again in the
 * same order: every file is read, then the ones with no final answer take turns for a second look.
 * The real queue and its stored rows; the check itself is a stand-in.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

let queue: typeof import('./untraced-file-check-server');
let db: typeof import('../sqlite/studio-db');
let held: typeof import('../sqlite/adult-held');
let adultFileKey: typeof import('../gallery/adult-check').adultFileKey;
let dir = '';
const saved = process.env.PROMPT_DATA_DIR;
let now = 0;

before(async () => {
  queue = await import('./untraced-file-check-server');
  db = await import('../sqlite/studio-db');
  held = await import('../sqlite/adult-held');
  ({ adultFileKey } = await import('../gallery/adult-check'));
  mock.method(Date, 'now', () => (now += 0.001));
});
beforeEach(() => {
  db.closeStudioDb();
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-queue-'));
  process.env.PROMPT_DATA_DIR = dir;
  now = 1_700_000_000_000;
});
after(() => {
  queue.setUntracedCheckDepsForTests(null);
  mock.restoreAll();
  db.closeStudioDb();
  fs.rmSync(dir, { recursive: true, force: true });
  if (saved === undefined) delete process.env.PROMPT_DATA_DIR;
  else process.env.PROMPT_DATA_DIR = saved;
});

const PLACES = 200;
/** 57 of every 100 files are flagged; of those, the model gives no usable answer for a fifth. */
const flagged = (file: number) => (file * 37) % 100 < 57;
const unusable = (file: number) => (file * 13) % 5 === 0;
const shaOf = (file: number) => createHash('sha256').update(String(file)).digest('hex');
const keyOf = (file: number) => queue.untracedCheckKey(adultFileKey(nameOf(file))!);
const nameOf = (file: number) => ({ filename: `made-up-${file}.png`, subfolder: '', type: 'output' });

/** Every read, in order. `model`: none there, or one with no usable answer for a fifth. */
function standInCheck(model: 'none' | 'fifth unusable'): number[] {
  const reads: number[] = [];
  let file = -1;
  queue.setUntracedCheckDepsForTests({
    classify: async bytes => {
      file = Number(Buffer.from(bytes).toString());
      reads.push(file);
      return flagged(file) ? { flag: 'adult', score: 0.9 } : { flag: 'clean', score: 0.01 };
    },
    ask: async () =>
      (model === 'none' || unusable(file)
        ? { available: false, error: 'no vision model found' }
        : { available: true, reply: {} }) as never,
    askClip: async () => null,
    passes: () => true,
    log: () => {},
  });
  return reads;
}
const askFor = (file: number, onDone?: () => void) =>
  queue.ensureUntracedFileCheck({
    ...(onDone ? { onDone } : {}),
    file: nameOf(file),
    sha256: shaOf(file),
    load: async () => new Uint8Array(Buffer.from(String(file))),
  });
/** One backup: every file asked about, in the same order as always, then the queue runs empty. */
async function backup(files: number) {
  for (let file = 0; file < files; file += 1) askFor(file);
  await queue.untracedChecksIdle();
}
const rowOf = (file: number) => {
  const key = db
    .getStudioDb()
    .prepare("SELECT state, reason FROM comfy_file_checks WHERE sha256 = ? AND file_key NOT LIKE 'gate:%'")
    .get(shaOf(file)) as { state: string; reason: string } | undefined;
  return key ?? { state: 'none', reason: '' };
};

describe('a library asked about again and again', () => {
  for (const files of [600, 1669]) {
    for (const minutes of [4, 11]) {
      for (const model of ['none', 'fifth unusable'] as const) {
        // The big library once: every hold is written into one list, which makes it slow.
        if (files > 600 && (minutes !== 4 || model === 'none')) continue;
        it(`${files} files, every ${minutes} minutes, model: ${model}`, async () => {
          const reads = standInCheck(model);
          // Nothing is read while a backup asks: one place each, so as many asks as it takes.
          const asksForAll = Math.ceil(files / PLACES);
          const open = Array.from({ length: files }, (_, file) => file).filter(
            file => flagged(file) && (model === 'none' || unusable(file))
          );
          const clean = new Set<number>();
          const lookAround = () => {
            const seen = new Set(reads);
            for (let file = 0; file < files; file += 1) {
              const { state, reason } = rowOf(file);
              if (clean.has(file)) assert.equal(state, 'clear', `file ${file} stays clear`);
              if (state === 'clear') clean.add(file);
              if (seen.has(file)) assert.notEqual(reason, 'waiting for the picture check');
            }
          };
          for (let ask = 1; ask <= asksForAll; ask += 1) {
            await backup(files);
            now += minutes * 60_000;
          }
          assert.equal(new Set(reads).size, files, `all read within ${asksForAll} asks`);
          lookAround();
          assert.equal(clean.size, files - open.length);

          // From here on only second looks: the oldest answers first, so each gets its turn.
          const before = reads.length;
          const rounds = Math.ceil(open.length / PLACES) + 3;
          for (let ask = 1; ask <= rounds; ask += 1) {
            await backup(files);
            now += minutes * 60_000;
          }
          const again = new Set(reads.slice(before));
          assert.deepEqual(open.filter(file => !again.has(file)), [], `looked at again within ${rounds} asks`);
          assert.deepEqual([...again].filter(file => !open.includes(file)), [], 'only those');
          lookAround();
        });
      }
    }
  }
});

describe('a second look and its place', () => {
  const FILES = Array.from({ length: 600 }, (_, file) => file);
  /** 250 flagged files with no final answer, the last 50 answered later; all due again. */
  const allDue = async () => {
    const reads = standInCheck('none');
    const due = FILES.filter(flagged).slice(0, 250);
    for (const part of [due.slice(0, 200), due.slice(200)]) {
      for (const file of part) askFor(file);
      await queue.untracedChecksIdle();
      now += 60_000;
    }
    now += 11 * 60_000;
    reads.length = 0;
    return { reads, due };
  };
  const heldNow = (file: number) => {
    const { entries } = held.readAdultHeldRegister('');
    return Object.values(entries).some(record => record.h === shaOf(file) && record.s === 'pending');
  };

  it('a file never read is read first, and takes a waiting one’s place, not a running one’s', async () => {
    const { reads, due } = await allDue();
    // The first asked for is taken at once: it runs while the rest wait.
    askFor(due[249]!);
    await new Promise(resolve => setImmediate(resolve));
    for (const file of due.slice(0, 200)) askFor(file);
    const answer = rowOf(due[199]!);
    for (let file = 1000; file < 1200; file += 1) askFor(file);
    // None waits any more: each is held, with its answer, and its age.
    for (const file of due.slice(0, 200)) {
      assert.equal(queue.untracedCheckWaiting(keyOf(file), shaOf(file)), false);
      assert.equal(heldNow(file), true, `file ${file} stays held`);
    }
    assert.deepEqual(rowOf(due[199]!), answer);
    assert.match(answer.reason, /^held for the adult check: the picture read as adult/);
    await queue.untracedChecksIdle();
    assert.equal(reads[0], due[249]);
    assert.deepEqual(reads.slice(1).sort((a, b) => a - b), Array.from({ length: 200 }, (_, at) => 1000 + at));
    // And the next ask queues them again.
    for (const file of due.slice(0, 200)) askFor(file);
    await queue.untracedChecksIdle();
    assert.deepEqual(reads.slice(201).sort((a, b) => a - b), due.slice(0, 200));
    for (const file of due.slice(0, 200)) assert.equal(heldNow(file), true);
  });

  it('the longest-ago answer goes first, whatever the order they are asked for in', async () => {
    const { reads, due } = await allDue();
    for (const file of [...due].reverse()) askFor(file);
    await queue.untracedChecksIdle();
    // The 200 places went to the 200 answered first, though they were asked for last.
    assert.equal(reads.length, 200);
    assert.deepEqual(new Set(reads), new Set(due.slice(0, 200)));
  });

  it('the one that loses its place is told so', async () => {
    const { due } = await allDue();
    let told = 0;
    for (const file of due.slice(0, 200)) askFor(file, () => (told += 1));
    for (let file = 1000; file < 1200; file += 1) askFor(file);
    assert.equal(told, 199 + (queue.untracedCheckWaiting(keyOf(due[0]!), shaOf(due[0]!)) ? 0 : 1));
    await queue.untracedChecksIdle();
    assert.equal(told, 200);
  });
});

describe('a restart midway', () => {
  for (const model of ['none', 'fifth unusable'] as const) {
    it(`600 files, model: ${model}: every one is read, none forgets that it was`, async () => {
      const reads = standInCheck(model);
      await backup(600);
      now += 11 * 60_000;
      await backup(600);
      now += 11 * 60_000;
      // Asked again, and cut short with a full queue: what waited is gone from memory.
      for (let file = 0; file < 600; file += 1) askFor(file);
      const read = new Set(reads);
      queue.setUntracedCheckDepsForTests(null);
      await queue.untracedChecksIdle();
      for (const file of read) {
        assert.notEqual(rowOf(file).reason, 'waiting for the picture check', `file ${file}`);
      }
      const more = standInCheck(model);
      now += 11 * 60_000;
      await backup(600);
      const all = new Set([...reads, ...more]);
      assert.equal(all.size, 600);
      for (let file = 0; file < 600; file += 1) {
        assert.equal(rowOf(file).state === 'clear', !flagged(file) || (model !== 'none' && !unusable(file)));
      }
    });
  }
});

it('one asked for as the last check ends', async () => {
  const reads = standInCheck('none');
  const files = Array.from({ length: 24 }, (_, at) => at + 1);
  let later = Promise.resolve();
  // Each a step further from the end of the first one's check.
  for (const file of files) {
    await queue.untracedChecksIdle();
    askFor(0 - file, () => {
      later = (async () => {
        for (let step = 1; step < file; step += 1) await null;
        askFor(file);
      })();
    });
    await queue.untracedChecksIdle();
    await later;
    await queue.untracedChecksIdle();
    assert.equal(reads.includes(file), true, `${file} steps after it`);
  }
});
