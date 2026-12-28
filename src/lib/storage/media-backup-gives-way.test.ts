/**
 * While a Pictures backup is prepared and written, the server's other requests get their turn, and
 * preparing stops when the page is gone. Made-up pictures only.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { StatementSync } from 'node:sqlite';
import { before, describe, it, type TestContext } from 'node:test';
import {
  COMFY,
  comfyFiles,
  MODES,
  picture,
  setUpExits,
  userOf,
  type Who,
} from '../adult/copies-of-held-harness';
import { stillPassed } from '../adult/clean-stills-harness';

setUpExits();

async function load() {
  return {
    backup: await import('./media-backup-server'),
    route: await import('../../app/api/storage/media-backup/route'),
    owners: await import('../sqlite/comfy-file-owners'),
    check: await import('../gallery/adult-check'),
    heldServer: await import('../gallery/adult-held-server'),
    seal: await import('../gallery/adult-seal-server'),
    gallery: await import('../sqlite/gallery'),
    media: await import('../gallery/media-store'),
    submitted: await import('../sqlite/submitted-graphs'),
  };
}
let m: Awaited<ReturnType<typeof load>>;
before(async () => {
  m = await load();
});

const COUNT = 30;
const NAMES = Array.from({ length: COUNT }, (_, index) => `take-${index}-`);
const file = (name: string) => ({
  filename: `${name}.png`,
  subfolder: '',
  type: 'output' as const,
});

/** A library of takes that may go, each with its kept copy. */
function library(who: Who) {
  for (const name of NAMES) {
    comfyFiles.set(file(name).filename, picture(name));
    m.owners.recordComfyFileOwner(file(name), who.userId ?? '', 'output', {
      promptId: `job-${name}`,
    });
    stillPassed(m.owners, m.check.adultFileKey(file(name))!,
      m.seal.sha256Hex(picture(name)), 'read as clean');
    m.submitted.recordSubmittedGraph({
      promptId: `job-${name}`,
      graph: { '1': { class_type: 'CLIPTextEncode', inputs: { text: 'a garden' } } },
      scene: { rating: 'pg13' },
    } as never);
    m.gallery.upsertGalleryEntries(
      who.userId ?? '',
      m.check.galleryEntriesForSync([
        {
          id: name,
          promptId: `job-${name}`,
          prompt: 'a garden',
          status: 'completed',
          queuedAt: 1,
          completedAt: 2,
          comfyUrl: COMFY,
          images: [file(name)],
        } as never,
      ]) as never
    );
    m.media.persistGalleryOriginalFile({
      userId: who.userId,
      entryId: name,
      index: 0,
      buffer: picture(name),
      contentType: 'image/png',
      filename: file(name).filename,
    });
  }
}

const reader = (who: Who) =>
  who.userId ? ({ kind: 'user', id: who.userId } as const) : ({ kind: 'local' } as const);
const prepare = (who: Who, comfy: readonly string[]) =>
  m.backup.mediaBackupLeavesOut({
    owner: who.userId ?? '_global',
    comfyUrl: COMFY,
    comfyFiles: comfy.map(file),
    heldIndex: m.heldServer.adultHeldIndexFor(who.userId),
    reader: reader(who),
  });
async function write(
  who: Who,
  comfy: readonly string[],
  bundle?: string[],
  onHeader: (name: string) => void = () => undefined
): Promise<string[]> {
  const found: string[] = [];
  for await (const piece of m.backup.mediaBackupTar({
    owner: who.userId ?? '_global',
    comfyUrl: COMFY,
    comfyFiles: comfy.map(file),
    ...(bundle ? { galleryEntryIds: bundle } : {}),
    reader: reader(who),
  })) {
    const header = Buffer.from(piece);
    if (header.length !== 512 || header.toString('latin1', 257, 262) !== 'ustar') continue;
    found.push(header.toString('utf8', 0, 100).split('\0')[0]!);
    onHeader(found.at(-1)!);
  }
  return found.sort();
}

/** What is looked at during `work`: told of each take whose row is read or whose file is asked for. */
async function watched(
  t: TestContext,
  work: () => Promise<unknown>,
  onTake: (name: string) => void
) {
  const saw = (text: string) => {
    for (const name of text.match(/take-\d+-/g) ?? []) onTake(name);
  };
  for (const how of ['get', 'all'] as const) {
    const real = StatementSync.prototype[how] as (...args: unknown[]) => unknown;
    t.mock.method(StatementSync.prototype, how, function (this: StatementSync, ...args: unknown[]) {
      args.forEach(arg => saw(String(arg)));
      return Reflect.apply(real, this, args);
    });
  }
  const answer = globalThis.fetch;
  globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
    saw(String(args[0]));
    return answer(...args);
  }) as typeof fetch;
  try {
    return await work();
  } finally {
    globalThis.fetch = answer;
    t.mock.restoreAll();
  }
}

/** The most takes looked at without another request's turn between them, when each takes long. */
async function mostInOneTurn(t: TestContext, work: () => Promise<unknown>): Promise<number> {
  let inTurn = new Set<string>();
  let most = 0;
  let going = true;
  const turn = () => {
    inTurn = new Set();
    if (going) setImmediate(turn);
  };
  setImmediate(turn);
  let clock = 0;
  try {
    await watched(
      t,
      async () => {
        t.mock.method(performance, 'now', () => (clock += 60));
        await work();
      },
      name => {
        inTurn.add(name);
        most = Math.max(most, inTurn.size);
      }
    );
  } finally {
    going = false;
  }
  assert.ok(most > 0);
  return most;
}

for (const mode of MODES) {
  describe(`the server’s other requests get their turn (${mode})`, () => {
    it('while the takes are looked at before a backup starts', async t => {
      const who = userOf(mode);
      library(who);
      let left = { held: -1, waiting: -1 };
      const most = await mostInOneTurn(t, async () => (left = await prepare(who, [])));
      assert.deepEqual([most <= 2, left.held, left.waiting], [true, 0, 0]);
    });
    it('while the ComfyUI files are written', async t => {
      const who = userOf(mode);
      library(who);
      let made: string[] = [];
      const most = await mostInOneTurn(t, async () => (made = await write(who, NAMES, [])));
      assert.deepEqual([most <= 2, made.length], [true, COUNT + 1]);
    });
    it('while the kept copies are written', async t => {
      const who = userOf(mode);
      library(who);
      let made: string[] = [];
      const most = await mostInOneTurn(t, async () => (made = await write(who, [])));
      assert.deepEqual([most <= 2, made.length > COUNT], [true, true]);
    });
    it('never between the last look at a file and its header', async t => {
      const who = userOf(mode);
      library(who);
      let clock = 0;
      t.mock.method(performance, 'now', () => (clock += 60));
      /** Was there a turn since the last look: at a kept file, at what was written? */
      const turned = { kept: true, written: true };
      const looked = (at: keyof typeof turned) => {
        turned[at] = false;
        setImmediate(() => (turned[at] = true));
      };
      const stat = fs.fstatSync;
      t.mock.method(fs, 'fstatSync', ((...args: Parameters<typeof fs.fstatSync>) => {
        looked('kept');
        return stat(...args);
      }) as never);
      const get = StatementSync.prototype.get as (...args: unknown[]) => unknown;
      t.mock.method(StatementSync.prototype, 'get', function (this: StatementSync, ...args: unknown[]) {
        if (this.sourceSQL.includes('total_changes')) looked('written');
        return Reflect.apply(get, this, args);
      });
      const seen = { kept: [] as boolean[], comfy: [] as boolean[] };
      await write(who, NAMES, undefined, name => {
        if (name.startsWith('gallery-media/')) seen.kept.push(turned.kept || turned.written);
        if (name.startsWith('comfy/')) seen.comfy.push(turned.written);
      });
      assert.deepEqual([seen.kept.length >= COUNT, seen.comfy.length], [true, COUNT]);
      assert.deepEqual([seen.kept.includes(true), seen.comfy.includes(true)], [false, false]);
    });
    it('two backups at once: each has all of it', async () => {
      const who = userOf(mode);
      library(who);
      const alone = await write(who, NAMES);
      assert.ok(alone.length > 2 * COUNT);
      assert.deepEqual(await Promise.all([write(who, NAMES), write(who, NAMES)]), [alone, alone]);
    });
    it('the page goes away while it is prepared: it stops, and there is no download', async t => {
      const who = userOf(mode);
      library(who);
      const page = new AbortController();
      const seen = new Set<string>();
      let clock = 0;
      const response = (await watched(
        t,
        () => {
          t.mock.method(performance, 'now', () => (clock += 60));
          return m.route.POST(
            new Request('http://castcut.test/api/storage/media-backup', {
              method: 'POST',
              signal: page.signal,
              headers: {
                'content-type': 'application/json',
                ...(who.cookie ? { cookie: who.cookie } : {}),
              },
              body: JSON.stringify({ comfyFiles: [] }),
            })
          );
        },
        name => {
          seen.add(name);
          if (seen.size === 3) page.abort();
        }
      )) as Response;
      assert.deepEqual([response.status, seen.size < COUNT], [499, true]);
      assert.equal(await response.text(), '');
    });
  });
}
