/**
 * A big file is read for its check when that runs: each answer goes with the content it is about.
 */
import { cleanStillsPass } from './clean-stills-harness';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { beforeEach, describe, it } from 'node:test';

import {
  carries,
  comfyFiles,
  leavesBy,
  MODES,
  picture,
  setUpExits,
  tenMinutesLater,
  userOf,
  view,
  type Who,
} from './copies-of-held-harness';

setUpExits();

const WAYS = 7;
const sum = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
/** Over the size kept with a waiting check. */
const big = (text: string) => Buffer.concat([picture(text), Buffer.alloc(9 * 1024 * 1024)]);
const ref = (filename: string) => ({ filename, subfolder: '', type: 'output' });

/** The pictures the checks were given, and what each read finds. */
let checked: string[] = [];
let swap: { name: string; at: number; to: Buffer } | null = null;
let reads = 0;
beforeEach(async () => {
  checked = [];
  swap = null;
  reads = 0;
  const comfy = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.pathname === '/view' && init?.method !== 'HEAD') {
      reads += 1;
      if (swap && url.searchParams.get('filename') === swap.name && reads === swap.at) {
        comfyFiles.set(swap.name, swap.to);
      }
    }
    return comfy(input, init);
  }) as typeof fetch;
  const { setUntracedCheckDepsForTests } = await import('./untraced-file-check-server');
  setUntracedCheckDepsForTests(cleanStillsPass({
    classify: async bytes => {
      checked.push(sum(bytes));
      return (carries('good')(bytes)
        ? { flag: 'clean', score: 0.01 }
        : { flag: 'adult', score: 0.99 }) as never;
    },
    ask: async image => {
      const bytes = Buffer.from(image.split(',')[1]!, 'base64');
      return {
        available: true,
        reply: carries('empty')(bytes)
          ? { answer: 'yes', confidence: 95, people: 0 }
          : { answer: 'no', confidence: 90, people: 1, youngestAge: 15 },
      } as never;
    },
    askClip: async () => null,
    passes: said => (said as { answer?: string } | null)?.answer === 'yes',
    log: () => undefined,
  }));
});

async function own(who: Who, name: string, bytes: Buffer): Promise<void> {
  const { recordComfyFileOwner } = await import('../sqlite/comfy-file-owners');
  comfyFiles.set(name, bytes);
  recordComfyFileOwner(ref(name), who.userId ?? '', 'output', { promptId: `job-of-${name}` });
}
const idle = async () => (await import('./untraced-file-check-server')).untracedChecksIdle();
/** Read to leave the app once, and its check run. */
async function askOnce(who: Who, name: string): Promise<string> {
  const { fetchFilmShotBytes } = await import('../video/shot-fetch');
  const answer = await fetchFilmShotBytes({
    url: view(name),
    userId: who.userId,
    leaving: true,
  }).then(
    () => 'read',
    (error: { reason?: string }) => error.reason ?? String(error)
  );
  await idle();
  return answer;
}
async function stored(name: string, bytes: Uint8Array) {
  const { adultFileKey } = await import('../gallery/adult-check');
  const { readComfyFileCheck } = await import('../sqlite/comfy-file-owners');
  const { gateFileKey } = await import('./server-verdict-server');
  const own = readComfyFileCheck(adultFileKey(ref(name))!, sum(bytes));
  return {
    state: own?.state,
    reason: own?.reason,
    full: readComfyFileCheck(gateFileKey(ref(name))!, sum(bytes))?.state,
  };
}
async function ways(who: Who, url: string, kept?: string): Promise<number> {
  await leavesBy(who, url, kept);
  await idle();
  return (await leavesBy(who, url, kept)).length;
}
async function notices(): Promise<number> {
  const db = (await import('../sqlite/studio-db')).getStudioDb();
  const { count } = db.prepare("SELECT count(*) AS count FROM server_notices").get() as {
    count: number;
  };
  return count;
}
const CHANGED = {
  state: 'pending',
  reason: 'its file changed since it was checked',
  full: undefined,
};

for (const mode of MODES) {
  for (const name of ['big.png', 'big.mp4']) {
    describe(`${name}, read for its check (${mode})`, () => {
      it('two pictures, one after the other: the first and its kept copy', async () => {
        const who = userOf(mode);
        const old = big('bad');
        await own(who, name, old);
        const { persistGalleryOriginalFile } = await import('../gallery/media-store');
        const { upsertGalleryEntries } = await import('../sqlite/gallery');
        const row = {
          id: 'kept',
          promptId: `job-of-${name}`,
          prompt: 'a room',
          status: 'completed',
          queuedAt: 1,
          images: [ref(name)],
        };
        upsertGalleryEntries(who.userId ?? '', [row] as never);
        persistGalleryOriginalFile({
          userId: who.userId,
          entryId: 'kept',
          index: 0,
          buffer: old,
          filename: name,
          contentType: name.endsWith('.png') ? 'image/png' : 'video/mp4',
        });
        swap = { name, at: 2, to: big('good') };
        assert.equal(await askOnce(who, name), 'waiting');
        assert.equal(reads, 2);
        const [said, asked] = [await stored(name, old), [...checked]];
        assert.equal(await ways(who, '/api/gallery/media/kept?variant=original', 'kept'), 0);
        assert.deepEqual([said, asked], [CHANGED, []]);
        // Each is judged by itself.
        assert.equal(await askOnce(who, name), 'waiting');
        assert.equal(await askOnce(who, name), 'read');
        await own(who, name, old);
        assert.equal((await askOnce(who, name)) === 'read', false);
      });

      it('two pictures, one after the other: the second', async () => {
        const who = userOf(mode);
        const old = big('good');
        const next = big('bad');
        await own(who, name, old);
        swap = { name, at: 2, to: next };
        assert.equal(await askOnce(who, name), 'waiting');
        assert.deepEqual(await stored(name, old), CHANGED);
        const { readAdultHeldRegister } = await import('../sqlite/adult-held');
        const holds = Object.values(readAdultHeldRegister('').entries);
        assert.deepEqual(
          holds.map(({ s, h }) => [s, h]),
          [['pending', sum(old)]]
        );
        assert.equal(await askOnce(who, name), 'waiting');
        assert.equal((await stored(name, next)).state, 'withheld');
        assert.equal(await ways(who, view(name)), 0);
        const { refusedContents } = await import('./server-verdict-server');
        assert.deepEqual([...refusedContents()], [sum(next)]);
      });

      it('a kept copy is read by itself', async () => {
        const who = userOf(mode);
        const old = big('good');
        await own(who, name, old);
        const { persistGalleryOriginalFile } = await import('../gallery/media-store');
        const { upsertGalleryEntries } = await import('../sqlite/gallery');
        const row = {
          id: 'kept',
          promptId: `job-of-${name}`,
          prompt: 'a room',
          status: 'completed',
          queuedAt: 1,
          images: [ref(name)],
        };
        upsertGalleryEntries(who.userId ?? '', [row] as never);
        persistGalleryOriginalFile({
          userId: who.userId,
          entryId: 'kept',
          index: 0,
          buffer: old,
          filename: name,
          contentType: name.endsWith('.png') ? 'image/png' : 'video/mp4',
        });
        swap = { name, at: 2, to: big('good, another') };
        assert.equal(await askOnce(who, name), 'waiting');
        await tenMinutesLater();
        assert.equal(await ways(who, '/api/gallery/media/kept?variant=original', 'kept'), WAYS);
        assert.equal(checked.includes(sum(old)), true);
      });

      it('a notice is about its own picture', async () => {
        const who = userOf(mode);
        await own(who, name, big('good'));
        const before = await notices();
        swap = { name, at: 2, to: big('empty') };
        await askOnce(who, name);
        assert.equal(await notices(), before);
      });

      it('a kept copy’s answer is about its own picture', async () => {
        const who = userOf(mode);
        const { persistGalleryOriginalFile } = await import('../gallery/media-store');
        const { keptFileCheckState } = await import('./kept-copy-server');
        const keep = (buffer: Buffer) =>
          persistGalleryOriginalFile({
            userId: who.userId,
            entryId: 'kept',
            index: 0,
            buffer,
            filename: name,
            contentType: name.endsWith('.png') ? 'image/png' : 'video/mp4',
          });
        keep(big('good'));
        const before = await notices();
        const asked = { owner: who.userId, entryId: 'kept', index: 0, source: null, engineId: null };
        assert.equal(keptFileCheckState(asked), 'pending');
        keep(big('bad'));
        await idle();
        assert.equal(await notices(), before);
        assert.deepEqual(checked, []);
      });

      it('guard: one picture, one check', async () => {
        const who = userOf(mode);
        const old = big('good');
        await own(who, name, old);
        assert.equal(await askOnce(who, name), 'waiting');
        assert.equal(await askOnce(who, name), 'read');
        assert.deepEqual(checked, [sum(old)]);
        assert.equal(await ways(who, view(name)), WAYS);
      });
    });
  }
}
