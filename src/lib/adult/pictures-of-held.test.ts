/**
 * A take with two pictures, by the page's own steps: the picture check reads it, its mark goes on,
 * the Gallery is pushed, and the page's round asks the server about it. What is made from either
 * picture stays in the app while the take is held.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import type { GalleryAdultCheck } from '../gallery/adult-check';
import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery-entry';
import {
  COMFY,
  EVERYWHERE,
  MODES,
  SENDERS,
  TAKE,
  addSecond,
  comfyFiles,
  failsOnce,
  fileTimes,
  histories,
  holdHash,
  keepSmall,
  leavesBy,
  letGo,
  picture,
  pictureCheckAnswers,
  setUpExits,
  shown,
  signIn,
  upload,
  userOf,
  view,
  waysOut,
  type Mode,
  type Who,
} from './copies-of-held-harness';

setUpExits();

/** The page's Gallery. */
let gallery: ComfyGalleryEntry[] = [];
let round: typeof import('../gallery/adult-seal-client').runAdultSealRound;
let classifier: typeof import('./nudity-classifier-server');
before(async () => {
  const real = await import('../gallery/comfyui-gallery');
  mock.module('../gallery/comfyui-gallery', {
    namedExports: {
      ...real,
      loadComfyGallery: () => gallery,
      saveComfyGallery: (entries: ComfyGalleryEntry[]) => void (gallery = entries),
    },
  });
  round = (await import('../gallery/adult-seal-client')).runAdultSealRound;
  classifier = await import('./nudity-classifier-server');
});
after(() => mock.reset());
beforeEach(() => {
  gallery = [];
  asks.length = 0;
  classifier.setNudityClassifierForTests({ scorer: async () => async () => 0.99 });
});
afterEach(() => {
  classifier.setNudityClassifierForTests(null);
  fileTimes.clear();
  failsOnce.clear();
});

const SECOND = 'a-take-2.png';
const LATER = () => Date.now() + 3_600_000;
const file = (filename: string) => ({ filename, subfolder: '', type: 'output' });
const HASH = 'a'.repeat(64);
const entryOf = (id: string, files: readonly string[], adultCheck?: Partial<GalleryAdultCheck>) =>
  ({
    id,
    promptId: `job-of-${id}`,
    prompt: 'a portrait',
    status: 'completed',
    queuedAt: 1,
    completedAt: 2,
    comfyUrl: COMFY,
    images: files.map(file),
    ...(adultCheck ? { adultCheck: { at: 3, ...adultCheck } } : {}),
  }) as ComfyGalleryEntry;
const mark = () => gallery[0]!.adultCheck!;

/** What the page's rounds asked the server about, ask by ask. */
const asks: { id: string; adultCheck: GalleryAdultCheck }[][] = [];
const pageOf = (who: Who, whenAsked?: () => void): typeof fetch =>
  (async (url: string, init?: RequestInit) => {
    const route = await import('../../app/api/adult-check/seal/route');
    const headers = {
      'content-type': 'application/json',
      ...(who.cookie ? { cookie: who.cookie } : {}),
    };
    const request = new Request(new URL(url, 'http://castcut.test'), { ...init, headers });
    if (init?.method !== 'POST') return route.GET(request);
    asks.push(JSON.parse(String(init.body)).items);
    whenAsked?.();
    return route.POST(request);
  }) as typeof fetch;

/** The picture check's read of the take, and the mark it puts on (none after a clean read). */
async function checkReads(who: Who, reads: 'adult' | 'clean' = 'adult'): Promise<void> {
  const { runPictureCheckOnce } = await import('../gallery/picture-check');
  const { POST } = await import('../../app/api/adult-classify/route');
  gallery = [entryOf('the-take', [TAKE, SECOND], { state: 'pending', classify: true })];
  const read = await runPictureCheckOnce(
    {
      entries: () => gallery,
      refs: () => [view(TAKE), view(SECOND)],
      classify: async urls => {
        const answer = await POST(
          new Request('http://castcut.test/api/adult-classify', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              ...(who.cookie ? { cookie: who.cookie } : {}),
            },
            body: JSON.stringify({ urls }),
          })
        );
        assert.equal(answer.status, 200);
        return (await answer.json()) as never;
      },
      release: entry => {
        gallery = [{ ...entry, adultCheck: undefined }];
      },
      mark: (entry, check) => {
        gallery = [{ ...entry, adultCheck: { ...check, at: Date.now() } }];
      },
    },
    new Set()
  );
  assert.equal(read.status, reads);
}

/** The Gallery's second check looks at the held take, and says no. */
async function secondCheckWithholds(): Promise<void> {
  const { runAdultRecheckOnce } = await import('../gallery/adult-recheck');
  const reply = { answer: 'no', confidence: 90, people: 1, youngestAge: 15 };
  const { status } = await runAdultRecheckOnce(
    {
      llmFree: async () => true,
      entries: () => gallery,
      imageUrl: () => view(TAKE),
      check: async () => ({ verdict: 'withhold', reason: 'made up', cause: 'age', reply }) as never,
      setMark: (_id, check) => {
        gallery = [{ ...gallery[0]!, adultCheck: { ...check, at: Date.now() } }];
      },
    },
    new Set()
  );
  assert.equal(status, 'withheld');
}

/**
 * The take lands and waits, the page's read is clean, and the server's own check looks at each
 * picture before it lets the take go: it says no to these, or gives no answer (`no`: null).
 * `gone`: ComfyUI no longer has the first picture, the Gallery keeps it.
 */
async function landsClean(who: Who, no: readonly string[] | null, gone: boolean): Promise<void> {
  const verdicts = await import('./server-verdict-server');
  const release = await import('./adult-release-server');
  const { persistGalleryOriginalFile } = await import('../gallery/media-store');
  release.resetAdultReleasesForTests();
  const refused = no?.map(name => comfyFiles.get(name)!.toString('base64'));
  verdicts.setServerGateAskForTests(async ({ imageDataUrl }) => {
    if (!refused) return { available: false, why: 'made up' } as never;
    const answer = refused.some(bytes => imageDataUrl.endsWith(bytes)) ? 'no' : 'yes';
    const reply = { answer, confidence: 95, people: 1, youngestAge: answer === 'no' ? 15 : 35 };
    return { available: true, reply: { ...reply, bare: 'no' } } as never;
  });
  classifier.setNudityClassifierForTests({ scorer: async () => async () => 0.01 });
  try {
    gallery = [entryOf('the-take', [TAKE, SECOND], { state: 'pending', classify: true })];
    await push(who);
    await checkReads(who, 'clean');
    if (gone) {
      const buffer = comfyFiles.get(TAKE)!;
      persistGalleryOriginalFile({ userId: who.userId, entryId: 'the-take', index: 0, buffer });
      comfyFiles.delete(TAKE);
    }
    await push(who);
    await release.adultReleasesIdle();
    await round(new Map(), pageOf(who));
  } finally {
    verdicts.setServerGateAskForTests(null);
  }
}
async function heldOf(who: Who) {
  const held = await import('../sqlite/adult-held');
  held.resetAdultHeldRegisterCache();
  return held.readAdultHeldRegister(who.userId);
}

async function push(who: Who): Promise<void> {
  const { upsertGalleryEntries } = await import('../sqlite/gallery');
  const { galleryEntriesForSync } = await import('../gallery/adult-check');
  upsertGalleryEntries(who.userId ?? '', galleryEntriesForSync(gallery) as never);
  (await import('../sqlite/adult-held')).resetAdultHeldRegisterCache();
}

/** A result made from a plain copy of this file. */
async function madeFrom(who: Who, name: string) {
  const image = await upload(who, `copy-of-${name}`, comfyFiles.get(name)!);
  const made = await SENDERS['the queue'](who, image);
  assert.ok(made);
  return made;
}

/** A result made from a plain copy of the second picture, sent before the take is held. */
async function start(mode: Mode) {
  const who = userOf(mode);
  await pictureCheckAnswers();
  addSecond(who, SECOND);
  return { who, made: await madeFrom(who, SECOND) };
}

for (const mode of MODES) {
  describe(`a take with two pictures (${mode})`, () => {
    it('the picture check flags it: a copy of its second picture stays, and goes with the take', async () => {
      const { who, made } = await start(mode);
      await checkReads(who);
      await push(who);
      await round(new Map(), pageOf(who));
      assert.deepEqual(await waysOut(who, made), []);
      letGo(who);
      assert.deepEqual(await waysOut(who, made), EVERYWHERE, 'once the take is let go');
    });

    it('then its second check withholds it: the copy stays, and goes with the take', async () => {
      const { who, made } = await start(mode);
      const asked = new Map<string, number>();
      await checkReads(who);
      await push(who);
      await round(asked, pageOf(who));
      await secondCheckWithholds();
      await push(who);
      await round(asked, pageOf(who));
      assert.match(mark().sha256 ?? '', /^[0-9a-f]{64}$/);
      assert.deepEqual(await waysOut(who, made), []);
      letGo(who);
      assert.deepEqual(await waysOut(who, made), EVERYWHERE, 'once the take is let go');
    });

    for (const state of ['pending', 'withheld'] as const) {
      it(`a take marked before, ${state}: copies of its second picture and of its small copy stay`, async () => {
        const { who, made } = await start(mode);
        const small = await keepSmall(who, SECOND, 1);
        const second = await SENDERS['the queue'](who, await upload(who, 'small.webp', small));
        gallery = [entryOf('the-take', [TAKE, SECOND], { state, sha256: HASH })];
        await push(who);
        await round(new Map(), pageOf(who));
        assert.deepEqual(await waysOut(who, made), []);
        assert.deepEqual(await waysOut(who, second!), []);
      });
    }

    for (const [what, sha256] of [
      ['one way', HASH],
      ['the other way', undefined],
    ] as const) {
      it(`the page asks before its push and after it, ${what}: a copy of its second picture stays`, async () => {
        const { who, made } = await start(mode);
        gallery = [entryOf('the-take', [TAKE, SECOND], { state: 'withheld', sha256 })];
        const asked = new Map<string, number>();
        await round(asked, pageOf(who));
        await push(who);
        await round(asked, pageOf(who));
        assert.deepEqual(await waysOut(who, made), []);
        const before = asks.length;
        await round(asked, pageOf(who));
        assert.equal(asks.length, before, 'answered: not asked again');
      });
    }

    it('ComfyUI fails on its second picture once: asked again, and a copy stays', async () => {
      const { who, made } = await start(mode);
      gallery = [entryOf('the-take', [TAKE, SECOND], { state: 'withheld', sha256: HASH })];
      await push(who);
      const asked = new Map<string, number>();
      failsOnce.add(SECOND);
      await round(asked, pageOf(who));
      await round(asked, pageOf(who));
      assert.deepEqual(await waysOut(who, made), []);
    });

    it('its first picture was written again since: its mark stays as it is, and a copy of the second stays', async () => {
      const { who, made } = await start(mode);
      await checkReads(who);
      await push(who);
      const was = { mark: structuredClone(mark()), hash: holdHash(who) };
      assert.ok(was.hash);
      comfyFiles.set(TAKE, picture('other bytes under its name'));
      fileTimes.set(TAKE, LATER());
      const asked = new Map<string, number>();
      await round(asked, pageOf(who));
      await round(asked, pageOf(who));
      assert.deepEqual({ mark: mark(), hash: holdHash(who) }, was);
      const { readAdultSeals } = await import('../gallery/adult-seal-server');
      assert.deepEqual(readAdultSeals(who.userId).entries, {});
      assert.deepEqual(await waysOut(who, made), []);
    });

    for (const [what, says, no] of [
      ['says no to its first picture', 'withheld', [TAKE]],
      ['says no to its second picture', 'withheld', [SECOND]],
      ['says no to both', 'withheld', [TAKE, SECOND]],
      ['gives no answer', 'pending', null],
    ] as const) {
      for (const gone of [false, true]) {
        it(`the server's own check ${what}${gone ? ', the first one only kept in the Gallery' : ''}: the copies of both`, async () => {
          const { who, made } = await start(mode);
          const first = await madeFrom(who, TAKE);
          const hashes = [TAKE, SECOND].map(name =>
            createHash('sha256').update(comfyFiles.get(name)!).digest('hex')
          );
          await landsClean(who, no, gone);
          assert.equal((await heldOf(who)).entries['the-take']?.s, says);
          assert.deepEqual(await waysOut(who, first), []);
          assert.deepEqual(await waysOut(who, made), []);
          letGo(who);
          // The answers on record count too.
          const refused = (await import('./server-verdict-server')).refusedContents();
          assert.equal(refused.size > 0, Boolean(no));
          const then = (hash: string) => (refused.has(hash) ? [] : EVERYWHERE);
          assert.deepEqual(await waysOut(who, first), then(hashes[0]!), 'its first picture');
          assert.deepEqual(await waysOut(who, made), then(hashes[1]!), 'its second picture');
        });
      }
    }

    it("the server's own check passes both: nothing is kept about them, and copies go", async () => {
      const { who, made } = await start(mode);
      await landsClean(who, [], false);
      assert.equal((await heldOf(who)).entries['the-take'], undefined);
      const { readKv } = await import('../sqlite/kv');
      const { ADULT_LINKS_KEY } = await import('../sqlite/adult-held');
      const scope = who.userId ? `user:${who.userId}` : 'global';
      const kept = Object.keys(
        readKv<{ links: object }>(scope, ADULT_LINKS_KEY)?.links ?? {}
      );
      assert.deepEqual(
        kept.filter(id => id.startsWith('picture:')),
        []
      );
      assert.deepEqual(await waysOut(who, made), EVERYWHERE);
    });

    it('let go while the page asks: nothing is held afterwards', async () => {
      const { who, made } = await start(mode);
      await checkReads(who);
      await push(who);
      await round(
        new Map(),
        pageOf(who, () => letGo(who))
      );
      assert.equal(asks.length, 1);
      assert.deepEqual(await waysOut(who, made), EVERYWHERE);
    });
  });
}

/** ComfyUI ran the take's job, and its history says so. */
async function ran(who: Who, files: readonly string[]): Promise<void> {
  const { recordComfyJobOwner } = await import('../sqlite/comfy-file-owners');
  recordComfyJobOwner('job-of-the-take', who.userId ?? '', { comfyUrl: COMFY });
  histories.set('job-of-the-take', { files: [...files], endedAt: Date.now() - 3_600_000 });
}
/** How often each file is read from ComfyUI while this runs. */
async function readsWhile(run: () => Promise<unknown>): Promise<Record<string, number>> {
  const reads: Record<string, number> = {};
  const base = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    if (url.pathname === '/view' && init?.method !== 'HEAD') {
      const name = url.searchParams.get('filename')!;
      reads[name] = (reads[name] ?? 0) + 1;
    }
    return base(input, init);
  }) as typeof fetch;
  try {
    await run();
  } finally {
    globalThis.fetch = base;
  }
  return reads;
}
const seen = async (who: Who, name = TAKE) => (await shown(who, view(name))).status;

for (const mode of MODES) {
  describe(`a take whose mark has a hash (${mode})`, () => {
    for (const files of [[TAKE], [TAKE, SECOND]]) {
      const start = async () => {
        const who = userOf(mode);
        await pictureCheckAnswers();
        if (files.length > 1) addSecond(who, SECOND);
        gallery = [entryOf('the-take', files, { state: 'withheld', sha256: HASH })];
        await push(who);
        return who;
      };

      it(`of ${files.length}: the server reads it`, async () => {
        const who = await start();
        await ran(who, files);
        const was = structuredClone(mark());
        const asked = new Map<string, number>();
        assert.equal((await readsWhile(() => round(asked, pageOf(who))))[TAKE], 1);
        assert.equal(asks.length, 1);
        const again = await readsWhile(() => round(new Map(), pageOf(who)));
        assert.equal(again[TAKE] ?? 0, 0, 'another page load: already kept, not read');
        assert.equal(asks.length, 2);
        asks.length = 1;
        await round(asked, pageOf(who));
        assert.equal(asks.length, 1, 'done: not asked again');
        assert.deepEqual(mark(), was);
        assert.equal(holdHash(who), HASH);

        const old = comfyFiles.get(TAKE)!;
        assert.equal(await seen(who), 404);
        comfyFiles.set(TAKE, picture('a new picture'));
        assert.equal(await seen(who), 200);
        comfyFiles.set(TAKE, old);
        assert.equal(await seen(who), 404);
        assert.deepEqual(await leavesBy(who, view(TAKE)), []);
      });

      it(`of ${files.length}: its job is not in ComfyUI's history`, async () => {
        const who = await start();
        const asked = new Map<string, number>();
        const reads = await readsWhile(async () => {
          for (let i = 0; i < 6; i += 1) await round(asked, pageOf(who));
        });
        assert.equal(asks.length, files.length > 1 ? 1 : 4);
        assert.equal(reads[TAKE] ?? 0, 0, 'not read: it could not be proven');
        if (files.length > 1) assert.equal(reads[SECOND], 1);
        const kept = Object.keys((await heldOf(who)).entries);
        assert.equal(kept.some(id => id.startsWith('link:read:')), false);
        comfyFiles.set(TAKE, picture('a new picture'));
        assert.equal(await seen(who), 404);
        assert.deepEqual(await leavesBy(who, view(TAKE)), []);
      });

      it(`of ${files.length}: its file is on record for another job`, async () => {
        const who = await start();
        await ran(who, files);
        const { recordComfyFileOwner } = await import('../sqlite/comfy-file-owners');
        recordComfyFileOwner(file(TAKE), who.userId ?? '', 'output', { promptId: 'a-later-job' });
        const reads = await readsWhile(() => round(new Map(), pageOf(who)));
        assert.equal(reads[TAKE] ?? 0, 0);
        comfyFiles.set(TAKE, picture('a new picture'));
        assert.equal(await seen(who), 404);
      });
    }
  });
}

it("two accounts, one file name, once the server read the first", async () => {
  const who = userOf('sign-in on');
  await pictureCheckAnswers();
  gallery = [entryOf('the-take', [TAKE], { state: 'withheld', sha256: HASH })];
  await push(who);
  await ran(who, [TAKE]);
  await round(new Map(), pageOf(who));
  const old = comfyFiles.get(TAKE)!;
  const other: Who = { userId: 'another', cookie: signIn('another') };
  comfyFiles.set(TAKE, picture('a new picture'));
  const { recordComfyFileOwner } = await import('../sqlite/comfy-file-owners');
  recordComfyFileOwner(file(TAKE), 'another', 'output', { promptId: 'another-job' });
  await leavesBy(other, view(TAKE));
  await pictureCheckAnswers();
  assert.equal((await leavesBy(other, view(TAKE))).length, 7);
  comfyFiles.set(TAKE, old);
  assert.deepEqual(await leavesBy(other, view(TAKE)), []);
});

describe('what the page asks about', () => {
  it('not a passed take, one with no mark, nor one still running', async () => {
    const who = userOf('sign-in off');
    gallery = [
      entryOf('passed', [TAKE, SECOND], { state: 'passed', sha256: HASH }),
      entryOf('passed-one', [TAKE], { state: 'passed', sha256: HASH }),
      entryOf('no-mark', [TAKE, SECOND]),
      {
        ...entryOf('running', [TAKE, SECOND], { state: 'pending', sha256: HASH }),
        status: 'running',
      } as ComfyGalleryEntry,
    ];
    await round(new Map(), pageOf(who));
    assert.deepEqual(asks, []);
  });

  it('at most 25 at once, in their order', async () => {
    const who = userOf('sign-in off');
    const many = Array.from({ length: 25 }, (_, at) =>
      entryOf(`plain-${at}`, [TAKE], { state: 'withheld' })
    );
    gallery = [entryOf('two', [TAKE, SECOND], { state: 'withheld', sha256: HASH }), ...many];
    const asked = new Map<string, number>();
    await round(asked, pageOf(who));
    await round(asked, pageOf(who));
    assert.deepEqual(
      asks.map(items => items.map(item => item.id)),
      // Then those with a hash, the ones that just got theirs included.
      [many.map(entry => entry.id), ['two', ...many.slice(0, 24).map(entry => entry.id)]]
    );
  });

  for (const files of [[TAKE, SECOND], [TAKE]]) {
    it(`a take of ${files.length} the server has no hold for: again three times, then no more`, async () => {
      const who = userOf('sign-in off');
      gallery = [entryOf('the-take', files, { state: 'withheld', sha256: HASH })];
      const asked = new Map<string, number>();
      for (let i = 0; i < 6; i += 1) await round(asked, pageOf(who));
      assert.equal(asks.length, 4);
    });
  }
});
