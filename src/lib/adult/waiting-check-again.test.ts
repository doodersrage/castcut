/**
 * A page asks about a file that waits for the server's own picture check (/api/adult-check/held):
 * the check starts again once its time has come, as the file's next way out would start it. The
 * real routes; ComfyUI and the checks are stand-ins.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  COMFY,
  MODES,
  comfyFiles,
  leavesBy,
  picture,
  setUpExits,
  userOf,
  view,
  type Who,
} from './copies-of-held-harness';
import { UNTRACED_RETRY_AFTER_MS } from './untraced-waiting';

setUpExits();

const load = async () => ({
  untraced: await import('./untraced-file-check-server'),
  again: await import('./waiting-check-again-server'),
  route: await import('../../app/api/adult-check/held/route'),
  gallery: await import('../sqlite/gallery'),
  check: await import('../gallery/adult-check'),
  owners: await import('../sqlite/comfy-file-owners'),
});
let m: Awaited<ReturnType<typeof load>>;
type Says = 'yes' | 'no' | 'nobody' | null;
let says: Says = null;
/** Pictures put to the model, and files read from ComfyUI. */
let asked = 0;
let read: string[] = [];
const realNow = Date.now;
const realFetch = globalThis.fetch;
const MIN = 60_000;
const passes = (ms: number) => {
  const now = Date.now();
  Date.now = () => now + ms;
};

beforeEach(async () => {
  m = await load();
  m.again.resetWaitingCheckTries();
  [says, asked, read] = [null, 0, []];
  const fetchNow = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes('/view?')) read.push(new URL(url).searchParams.get('filename') ?? '');
    return fetchNow(input, init);
  }) as typeof fetch;
  m.untraced.setUntracedCheckDepsForTests({
    classify: async () => ({ flag: 'adult', score: 0.99 }) as never,
    ask: async () => {
      asked += 1;
      if (!says) return { available: false, reply: null } as never;
      const people = says === 'nobody' ? 0 : 1;
      const youngestAge = says === 'yes' ? 30 : undefined;
      const answer = says === 'no' ? 'no' : 'yes';
      return {
        available: true,
        reply: { answer, confidence: 95, people, bare: 'no', ...(youngestAge ? { youngestAge } : {}) },
      } as never;
    },
    askClip: async () => null,
    log: () => undefined,
  });
});
afterEach(() => {
  Date.now = realNow;
  globalThis.fetch = realFetch;
});

/** A job's still, asked for once (a film) while the model gave no answer: it waits. */
async function waiting(who: Who, name: string) {
  comfyFiles.set(name, picture(`the bytes of ${name}`));
  const image = { filename: name, subfolder: '', type: 'output' };
  const row = {
    id: `row-${name}`,
    promptId: `job-${name}`,
    prompt: 'a portrait in a garden',
    status: 'completed',
    queuedAt: 1,
    completedAt: 2,
    comfyUrl: COMFY,
    images: [image],
  };
  m.gallery.upsertGalleryEntries(
    who.userId ?? '',
    m.check.galleryEntriesForSync([row as never]) as never
  );
  m.owners.recordComfyFileOwner(image, who.userId ?? '', 'output', { promptId: row.promptId });
  await leavesBy(who, view(name));
  await settled();
  [asked, read] = [0, []];
}
async function settled() {
  for (let i = 0; i < 5; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 10));
    await m.untraced.untracedChecksIdle();
  }
}
/** What /held says of these to this account, and then all it started. */
async function held(who: Who, ...names: string[]) {
  const answer = await m.route.POST(
    new Request('http://castcut.test/api/adult-check/held', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(who.cookie ? { cookie: who.cookie } : {}) },
      body: JSON.stringify({ urls: names.map(name => view(name)) }),
    })
  );
  const body = (await answer.json()) as { held: { url: string; why?: string }[] };
  await settled();
  return body.held.map(item => item.url);
}

for (const mode of MODES) {
  describe(`a page asks about a file that waits (${mode})`, () => {
    it('the model answers again: the check is started, the answer to the page is as before, and the next is clear', async () => {
      const who = userOf(mode);
      await waiting(who, 'one.png');
      says = 'yes';
      passes(UNTRACED_RETRY_AFTER_MS + 1000);
      assert.deepEqual(await held(who, 'one.png'), [view('one.png')]);
      assert.deepEqual([asked, read.length > 0], [1, true]);
      assert.deepEqual(await held(who, 'one.png'), []);
      assert.equal(asked, 1);
    });

    it('30 asks within 10 minutes: nothing is asked and no file is read', async () => {
      const who = userOf(mode);
      await waiting(who, 'one.png');
      for (let i = 0; i < 30; i += 1) {
        passes(19_000);
        assert.deepEqual(await held(who, 'one.png'), [view('one.png')]);
      }
      assert.deepEqual([asked, read], [0, []]);
    });

    it('three starts without an answer, then once an hour; its next way out keeps its 10 minutes', async () => {
      const who = userOf(mode);
      await waiting(who, 'one.png');
      const counts: number[] = [];
      for (let i = 0; i < 9; i += 1) {
        passes(11 * MIN);
        await held(who, 'one.png');
        counts.push(asked);
      }
      assert.deepEqual(counts, [1, 2, 3, 3, 3, 3, 3, 3, 4]);
      const before = asked;
      passes(11 * MIN);
      await leavesBy(who, view('one.png'));
      await settled();
      assert.equal(asked > before, true);
    });

    it('withheld, or nobody seen: nothing starts', async () => {
      const who = userOf(mode);
      for (const [name, answer] of [
        ['no.png', 'no'],
        ['nobody.png', 'nobody'],
      ] as const) {
        says = null;
        await waiting(who, name);
        says = answer;
        passes(11 * MIN);
        await held(who, name);
        assert.equal(asked, 1, `${name}: asked once`);
        read = [];
        for (let i = 0; i < 3; i += 1) {
          passes(2 * 60 * MIN);
          assert.deepEqual(await held(who, name), [view(name)]);
        }
        assert.deepEqual([asked, read], [1, []], name);
      }
    });

    it('many at once: 8 are started, those that waited longest first', async () => {
      const who = userOf(mode);
      const names = Array.from({ length: 10 }, (_, i) => `many-${i}.png`);
      for (const name of [...names].reverse()) {
        await waiting(who, name);
        passes(1000);
      }
      passes(11 * MIN);
      says = 'yes';
      await held(who, ...names);
      assert.deepEqual([...new Set(read)].sort(), names.slice(2).sort());
      assert.equal(asked, 8);
    });
  });
}

it("another account's address: nothing starts, and its owner's ask still does", async () => {
  const who = userOf('sign-in on');
  await waiting(who, 'one.png');
  const auth = await import('../auth/store');
  const session = await import('../auth/session');
  auth.upsertUser({
    id: 'bob',
    username: 'bob',
    password: 'bob-password-long-enough',
    role: 'user',
    groupIds: [],
    blockedFeatures: [],
    enabled: true,
  });
  const token = session.createSessionToken({ userId: 'bob', username: 'bob', role: 'user' });
  const bob: Who = { userId: 'bob', cookie: `prompt-studio-session=${token}` };
  says = 'yes';
  passes(11 * MIN);
  await held(bob, 'one.png');
  assert.deepEqual([asked, read], [0, []]);
  await held(who, 'one.png');
  assert.equal(asked, 1);
  assert.deepEqual(await held(who, 'one.png'), []);
});
