/**
 * Finished takes get their kept copy even when the server refuses some for now (#635): a few at a
 * time, again after a refusal, after a reload, and never for a take held in the meantime.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { installSyncTestBrowser, type SyncTestServer } from '../storage/sync-test-browser';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';

const PERSIST = '/api/gallery/media/persist';
const WAITING_KEY = 'castcut-gallery-copies-waiting-v1';
const MINUTE = 60_000;

type Sent = { id: string; index: number; at: number };
type Answer = { status: number; body?: unknown; headers?: Record<string, string> };

const kept = ({ id, index }: Sent): Answer => ({
  status: 200,
  body: { path: `kept/${id}/thumb-${index}`, originalPath: `kept/${id}/original-${index}` },
});
const refused = (seconds = 30): Answer => ({
  status: 429,
  body: { error: 'Rate limit exceeded.' },
  headers: { 'Retry-After': String(seconds) },
});

const take = (id: string, images = 1): ComfyGalleryEntry =>
  ({
    id,
    promptId: `prompt-${id}`,
    prompt: 'a red coat',
    status: 'completed',
    queuedAt: Date.now(),
    completedAt: Date.now(),
    images: Array.from({ length: images }, (_, index) => ({ filename: `${id}-${index}.png` })),
  }) as unknown as ComfyGalleryEntry;

describe('kept copies of finished takes', () => {
  let browser: SyncTestServer;
  let startsAt = new Date('2026-12-23T12:00:00Z').getTime();
  let sent: Sent[] = [];
  let open = 0;
  let mostOpen = 0;
  let answer: (sent: Sent) => Answer | Promise<Answer> = kept;

  beforeEach(() => {
    browser = installSyncTestBrowser();
    sent = [];
    open = 0;
    mostOpen = 0;
    answer = kept;
    const others = globalThis.fetch;
    globalThis.fetch = (async (input: string, init?: RequestInit) => {
      if (String(input) !== PERSIST) return others(input, init);
      const body = JSON.parse(String(init?.body)) as { galleryEntryId: string; index: number };
      const call = { id: body.galleryEntryId, index: body.index, at: Date.now() };
      sent.push(call);
      open += 1;
      mostOpen = Math.max(mostOpen, open);
      await new Promise(resolve => setImmediate(resolve));
      const { status, body: reply, headers } = await answer(call);
      open -= 1;
      return new Response(JSON.stringify(reply ?? {}), { status, headers });
    }) as typeof fetch;
    mock.timers.enable({
      apis: ['setTimeout', 'setInterval', 'Date'],
      // The page's queue lives through every test here, so its clock never goes back.
      now: (startsAt += 60 * MINUTE),
    });
  });
  afterEach(async () => {
    // Nothing of this test's still waits when the next one starts.
    answer = kept;
    await pass(10 * MINUTE);
    const { getSystemTrayMessages, dismissSystemTrayMessage } =
      await import('../app/system-tray-messages');
    for (const message of getSystemTrayMessages()) dismissSystemTrayMessage(message.id);
    mock.timers.reset();
    browser.restore();
  });

  const flush = async () => {
    for (let i = 0; i < 20; i += 1) await new Promise(resolve => setImmediate(resolve));
  };
  /** Time goes by, in steps, with what each step started let through. */
  const pass = async (ms: number) => {
    await flush();
    for (let left = ms; left > 0; left -= 1000) {
      mock.timers.tick(Math.min(1000, left));
      await flush();
    }
  };
  const gallery = () => import('./comfyui-gallery');
  const hold = async (...entries: ComfyGalleryEntry[]) =>
    (await gallery()).saveComfyGallery(entries, { skipMaintenance: true });
  const stored = async (id: string) =>
    (await gallery()).loadComfyGallery().find(entry => entry.id === id);
  const land = async (...entries: ComfyGalleryEntry[]) => {
    const { persistCompletedGalleryMedia } = await import('./comfyui-gallery-client');
    for (const entry of entries) void persistCompletedGalleryMedia(entry);
    await flush();
  };
  const notices = async () =>
    (await import('../app/system-tray-messages')).getSystemTrayMessages();
  const waiting = () => JSON.parse(window.localStorage.getItem(WAITING_KEY) ?? '{}');
  const list = (value: unknown) => window.localStorage.setItem(WAITING_KEY, JSON.stringify(value));

  it('makes a refused copy once the server allows it, and not before', async () => {
    const entry = take('late');
    await hold(entry);
    answer = refused.bind(null, 30);
    await land(entry);
    await pass(29_000);
    assert.equal(sent.length, 1);
    answer = kept;
    await pass(2_000);
    assert.equal(sent.length, 2);
    assert.equal((await stored('late'))?.durableOriginalPath, 'kept/late/original-0');
    assert.deepEqual((await stored('late'))?.durableThumbPaths, ['kept/late/thumb-0']);
    assert.deepEqual(await notices(), []);
    assert.deepEqual(waiting(), {});
  });

  it('142 takes at once: three at a time, under the limit, and every one kept', async () => {
    const entries = Array.from({ length: 142 }, (_, index) => take(`many-${index}`));
    await hold(...entries);
    // The server's own rule (api-rate-limit.ts): 120 in a window of a minute.
    let windowEnds = 0;
    let count = 0;
    let refusals = 0;
    answer = call => {
      if (call.at >= windowEnds) {
        windowEnds = call.at + MINUTE;
        count = 0;
      }
      count += 1;
      if (count <= 120) return kept(call);
      refusals += 1;
      return refused(Math.ceil((windowEnds - call.at) / 1000));
    };
    await land(...entries);
    await pass(3 * MINUTE);
    assert.equal(refusals, 0);
    assert.ok(mostOpen <= 3, `${mostOpen} at once`);
    const { loadComfyGallery } = await gallery();
    assert.equal(loadComfyGallery().filter(entry => entry.durableOriginalPath).length, 142);
    assert.equal(sent.length, 142);
  });

  it('a take held while its copy waited is not copied, nor one deleted', async () => {
    const entries = [take('held'), take('gone'), take('fine')];
    await hold(...entries);
    answer = refused.bind(null, 30);
    await land(...entries);
    const before = sent.length;
    await hold(
      { ...entries[0]!, adultCheck: { state: 'pending', at: 1 } } as ComfyGalleryEntry,
      entries[2]!
    );
    answer = kept;
    await pass(MINUTE);
    assert.deepEqual(
      sent.slice(before).map(call => call.id),
      ['fine']
    );
    assert.equal((await stored('held'))?.durableOriginalPath, undefined);
    assert.equal(waiting().held?.at, 0, 'still listed, and no page has it');
  });

  it('held while its copy waited, then passed by its mark alone: the next page copies it', async () => {
    const entry = take('passed');
    await hold(entry);
    answer = refused.bind(null, 30);
    await land(entry);
    await hold({ ...entry, adultCheck: { state: 'pending', at: 1 } } as ComfyGalleryEntry);
    answer = kept;
    await pass(MINUTE);
    const { createKeptCopies } = await import('./kept-copies');
    // Still held on the next page: not copied, and still listed.
    createKeptCopies().resume();
    await flush();
    assert.equal(sent.length, 1);
    assert.deepEqual(Object.keys(waiting()), ['passed']);

    await hold(entry);
    createKeptCopies().resume();
    await flush();
    assert.equal((await stored('passed'))?.durableOriginalPath, 'kept/passed/original-0');
    assert.deepEqual(waiting(), {});
    assert.deepEqual(await notices(), []);
  });

  it('withheld while its copy waited: not copied, and off the list', async () => {
    const entry = take('withheld');
    await hold(entry);
    answer = refused.bind(null, 30);
    await land(entry);
    await hold({ ...entry, adultCheck: { state: 'withheld', at: 1 } } as ComfyGalleryEntry);
    answer = kept;
    await pass(MINUTE);
    assert.equal(sent.length, 1);
    assert.deepEqual(waiting(), {});
  });

  it('a take held while its copy was being made does not record it', async () => {
    const entry = take('mid');
    await hold(entry);
    answer = async call => {
      await hold({ ...entry, adultCheck: { state: 'withheld', at: 1 } } as ComfyGalleryEntry);
      return kept(call);
    };
    await land(entry);
    assert.equal(sent.length, 1);
    assert.equal((await stored('mid'))?.durableOriginalPath, undefined);
  });

  it('copies turned off while waiting: none is made', async () => {
    const entry = take('off');
    await hold(entry);
    answer = refused.bind(null, 30);
    await land(entry);
    const { loadSettingsCache, saveSettingsCache } = await import('../settings/cache');
    const settings = loadSettingsCache();
    saveSettingsCache({ ...settings, shared: { ...settings.shared, galleryBackupCopies: false } });
    try {
      await pass(2 * MINUTE);
      assert.equal(sent.length, 1);
      assert.deepEqual(waiting(), {});
    } finally {
      saveSettingsCache(settings);
    }
  });

  it('a page closed while copies wait: the next one makes them', async () => {
    const entry = take('reload', 2);
    await hold(entry);
    const { createKeptCopies } = await import('./kept-copies');
    answer = call => (call.index === 0 ? kept(call) : refused(600));
    createKeptCopies().add(entry);
    await flush();
    assert.deepEqual(Object.keys(waiting()), ['reload']);
    browser.dispatch('pagehide');
    const left = waiting();
    assert.equal(left.reload.at, 0);

    // The next page: its own queue, the same browser storage.
    const next = createKeptCopies();
    answer = kept;
    next.resume();
    await flush();
    assert.deepEqual((await stored('reload'))?.durableOriginalPaths, [
      'kept/reload/original-0',
      'kept/reload/original-1',
    ]);
    assert.deepEqual(waiting(), {});
  });

  it('leaves the copies another open page is making, and takes them over if that page is gone', async () => {
    const entry = take('other');
    await hold(entry);
    list({ other: { at: Date.now(), since: Date.now(), rounds: 0 }, junk: 7 });
    const { createKeptCopies } = await import('./kept-copies');
    createKeptCopies().resume();
    await flush();
    assert.equal(sent.length, 0);
    await pass(3 * MINUTE + 1000);
    assert.deepEqual(
      sent.map(call => call.id),
      ['other']
    );
  });

  it('copies that cannot be made: one notice for all, and Try again makes them', async () => {
    const entries = [take('a'), take('b'), take('c')];
    await hold(...entries);
    answer = () => ({ status: 502, body: { error: 'ComfyUI view returned HTTP 500' } });
    await land(...entries);
    await pass(MINUTE);
    assert.equal(sent.length, 9);
    const said = await notices();
    assert.equal(said.length, 1);
    assert.match(said[0]!.text, /3 takes/);
    assert.equal(said[0]!.sticky, true);
    assert.equal(said[0]!.actionLabel, 'Try again');
    // The next page load tries them too.
    assert.deepEqual(Object.keys(waiting()).sort(), ['a', 'b', 'c']);

    answer = kept;
    said[0]!.onAction!();
    (await import('../app/system-tray-messages')).dismissSystemTrayMessage(said[0]!.id);
    await flush();
    assert.equal((await stored('b'))?.durableOriginalPath, 'kept/b/original-0');
    assert.deepEqual(await notices(), []);
    assert.deepEqual(waiting(), {});
  });

  it('one that failed for good is not lost when the page closes before saying so', async () => {
    const entries = [take('bad'), take('paused')];
    await hold(...entries);
    answer = call => (call.id === 'bad' ? { status: 400 } : refused(600));
    const { createKeptCopies } = await import('./kept-copies');
    const page = createKeptCopies();
    for (const entry of entries) page.add(entry);
    await flush();
    assert.deepEqual(await notices(), []);
    browser.dispatch('pagehide');
    assert.deepEqual(Object.keys(waiting()).sort(), ['bad', 'paused']);

    answer = call => (call.id === 'bad' ? { status: 400 } : kept(call));
    createKeptCopies().resume();
    await flush();
    assert.match((await notices())[0]!.text, /1 take/);
    // Said: not tried on every page load.
    assert.equal(waiting().bad, undefined);
  });

  const notFound: Answer = { status: 404, body: { error: 'Not found.' } };

  it('a 404 while the server does not know the owner yet: tried again, and copied', async () => {
    const entry = take('early');
    await hold(entry);
    answer = () => notFound;
    await land(entry);
    answer = kept;
    await pass(6_000);
    assert.equal(sent.length, 2);
    assert.equal((await stored('early'))?.durableOriginalPath, 'kept/early/original-0');
    assert.deepEqual(await notices(), []);
    assert.deepEqual(waiting(), {});
  });

  it('a 404 that stays is said for a take that is shown, and not for a held one', async () => {
    const shown = take('shown');
    const held = take('held-404');
    await hold(shown, held);
    answer = async call => {
      if (call.id === 'held-404') {
        await hold(shown, {
          ...held,
          adultCheck: { state: 'pending', at: 1 },
        } as ComfyGalleryEntry);
      }
      return notFound;
    };
    await land(shown, held);
    await pass(MINUTE);
    const said = await notices();
    assert.equal(said.length, 1);
    assert.match(said[0]!.text, /1 take\./);
    assert.deepEqual(Object.keys(waiting()).sort(), ['held-404', 'shown']);
    assert.equal(waiting()['held-404'].rounds, 0, 'being held is not a failed round');
  });

  it('one failure mended as another appears: the new one is said', async () => {
    const [first, second] = [take('mended'), take('new')];
    await hold(first, second);
    const { createKeptCopies } = await import('./kept-copies');
    const page = createKeptCopies();
    answer = () => ({ status: 400 });
    page.add(first);
    await flush();
    const before = (await notices()).map(message => message.id);
    assert.equal(before.length, 1);
    answer = call => (call.id === 'mended' ? kept(call) : { status: 400 });
    page.add(first);
    page.add(second);
    await flush();
    const after = (await notices()).map(message => message.id);
    assert.equal(after.length, 1);
    assert.notDeepEqual(after, before);
  });

  it('says nothing about a take that has its copy already, or with storage off', async () => {
    const upload = { ...take('upload'), durableOriginalPath: 'kept/upload' };
    const entry = take('no-store');
    await hold(upload, entry);
    answer = call =>
      call.id === 'upload'
        ? { status: 400 }
        : { status: 200, body: { skipped: true, reason: 'storage-disabled' } };
    await land(upload, entry);
    await pass(MINUTE);
    assert.equal(sent.length, 2);
    assert.deepEqual(await notices(), []);
    assert.equal((await stored('upload'))?.durableOriginalPath, 'kept/upload');
  });

  for (const [copyRefused, now, says] of [
    ['film', 'kept/film/original', /^“film-0\.png”.*different file now.*keeps the copy it had/],
    ['anothers', undefined, /^“film-0\.png”.*belongs to another film.*couldn't keep a copy/],
  ] as const) {
    it(`a film whose file’s name another took (${copyRefused}): said once, and not tried again`, async () => {
      const entry = take('film');
      await hold(entry);
      answer = () => ({ status: 409, body: { error: 'no', copyRefused, originalPath: now } });
      await land(entry);
      await pass(5 * MINUTE);
      assert.equal(sent.length, 1);
      assert.equal((await stored('film'))?.durableOriginalPath, now);
      const said = await notices();
      assert.equal(said.length, 1);
      assert.match(said[0]!.text, says);
      assert.equal(said[0]!.actionLabel, 'Show in Gallery');
      assert.deepEqual(waiting(), {});
    });
  }

  it('a film that has its copy here is told too that its file is another one now', async () => {
    const entry = { ...take('film'), durableOriginalPath: 'kept/film/original' };
    await hold(entry);
    answer = () => ({
      status: 409,
      body: { error: 'no', copyRefused: 'film', originalPath: 'kept/film/original' },
    });
    await land(entry);
    await pass(MINUTE);
    assert.equal((await notices()).length, 1);
  });

  const usedAgain = (sent: Sent): Answer => ({
    status: 409,
    body: {
      ...{ error: 'no', copyRefused: 'take', path: `here/${sent.id}/thumb-${sent.index}` },
      originalPath: `here/${sent.id}/original-${sent.index}`,
    },
  });

  it('takes whose files’ names were used again: one notice with their number', async () => {
    const entries = Array.from({ length: 40 }, (_, index) => take(`used-${index}`, 2));
    await hold(...entries);
    answer = usedAgain;
    await land(...entries);
    await pass(5 * MINUTE);
    assert.equal(sent.length, 80, 'each picture asked once');
    assert.deepEqual(
      (await notices()).map(message => message.text),
      [
        "ComfyUI has different files under the names of 40 takes now. The Gallery didn't save them, and keeps the copies it had.",
      ]
    );
    const one = await stored('used-7');
    assert.deepEqual(one?.durableOriginalPaths, ['here/used-7/original-0', 'here/used-7/original-1']);
    assert.deepEqual(one?.durableThumbPaths, ['here/used-7/thumb-0', 'here/used-7/thumb-1']);
    assert.deepEqual(waiting(), {});
  });

  it('one more take while that notice shows is added to it; after it was closed, counted anew', async () => {
    const [first, second, third] = [take('one'), take('two'), take('three')];
    await hold(first, second, third);
    answer = usedAgain;
    await land(first);
    await pass(MINUTE);
    const [alone] = await notices();
    assert.match(alone!.text, /under the name of 1 take now/);
    assert.equal(alone!.href, '/gallery?focus=one');
    await land(second);
    await pass(MINUTE);
    const both = await notices();
    assert.equal(both.length, 1);
    assert.match(both[0]!.text, /names of 2 takes now/);
    const { dismissSystemTrayMessage } = await import('../app/system-tray-messages');
    dismissSystemTrayMessage(both[0]!.id);
    await land(third);
    await pass(MINUTE);
    assert.deepEqual(
      (await notices()).map(message => message.href),
      ['/gallery?focus=three']
    );
  });

  describe('a take that has an old copy, and the server doesn’t know its new file yet', () => {
    const OLD = ['old/new-file/original-0', 'old/new-file/original-1'];
    const notYet: Answer = { status: 503, body: { error: 'no', copyRefused: 'later' } };
    /** Its second picture is the new one; the first one's copy is right. */
    const landed = async () => {
      const entry = {
        ...take('new-file', 2),
        ...{ durableOriginalPath: OLD[0], durableOriginalPaths: OLD },
      } as ComfyGalleryEntry;
      await hold(entry);
      answer = call => (call.index === 1 ? notYet : kept(call));
      await land(entry);
      await pass(2 * MINUTE);
      return (await notices()).map(message => message.text);
    };
    const SAID =
      "The Gallery couldn't keep its own copy of 1 take. If ComfyUI deletes its file, the take is gone.";
    const asked = () => sent.filter(call => call.index === 1).length;

    it('the tries run out: one notice, still listed, and Try again asks and saves it', async () => {
      assert.deepEqual(await landed(), [SAID]);
      assert.equal(asked(), 3);
      assert.deepEqual(Object.keys(waiting()), ['new-file']);
      assert.equal((await stored('new-file'))?.durableOriginalPaths?.[1], OLD[1]);

      // Again and again without a change: asked each time, said each time, never off the list.
      for (const round of [2, 3, 4]) {
        const [notice] = await notices();
        assert.equal(notice!.actionLabel, 'Try again');
        const { dismissSystemTrayMessage } = await import('../app/system-tray-messages');
        dismissSystemTrayMessage(notice!.id);
        notice!.onAction!();
        await pass(2 * MINUTE);
        assert.equal(asked(), 3 * round);
        assert.deepEqual(
          (await notices()).map(message => message.text),
          [SAID]
        );
        assert.deepEqual(Object.keys(waiting()), ['new-file']);
      }

      answer = kept;
      (await notices())[0]!.onAction!();
      await pass(MINUTE);
      assert.equal(
        (await stored('new-file'))?.durableOriginalPaths?.[1],
        'kept/new-file/original-1'
      );
      assert.deepEqual(waiting(), {});
    });

    it('the next page load asks for it, and saves it once the server knows the file', async () => {
      await landed();
      const before = asked();
      const { createKeptCopies } = await import('./kept-copies');
      createKeptCopies().resume();
      await pass(2 * MINUTE);
      assert.equal(asked() - before, 3);
      assert.deepEqual(Object.keys(waiting()), ['new-file']);
      answer = kept;
      createKeptCopies().resume();
      await pass(MINUTE);
      assert.equal(
        (await stored('new-file'))?.durableOriginalPaths?.[1],
        'kept/new-file/original-1'
      );
      assert.deepEqual(waiting(), {});
    });
  });

  it('reads a list from storage, keeping a week-old take for one final try (#1030)', async () => {
    const { normalizeWaitingCopies } = await import('./kept-copies');
    const now = Date.now();
    const oldSince = now - 8 * 24 * 60 * MINUTE;
    assert.deepEqual(normalizeWaitingCopies([1], now), {});
    assert.deepEqual(
      normalizeWaitingCopies(
        { old: { since: oldSince }, bare: { since: now }, bad: 'x' },
        now
      ),
      {
        old: { at: 0, since: oldSince, rounds: 2 },
        bare: { at: 0, since: now, rounds: 0 },
      }
    );
  });

  it('week-old take whose copy succeeds is kept and removed from the list (#1030)', async () => {
    const { createKeptCopies, WAITING_COPIES_KEY } = await import('./kept-copies');
    const now = Date.now();
    await hold(take('old-ok'));
    answer = kept;
    window.localStorage.setItem(
      WAITING_COPIES_KEY,
      JSON.stringify({ 'old-ok': { at: 0, since: now - 8 * 24 * 60 * MINUTE, rounds: 0 } })
    );
    createKeptCopies().resume();
    await pass(MINUTE);
    assert.equal(sent.length, 1);
    assert.deepEqual(waiting(), {});
    assert.equal((await notices()).length, 0);
  });

  it('week-old take whose copy fails gives one notice with the right count and leaves the list (#1030)', async () => {
    const { createKeptCopies, WAITING_COPIES_KEY } = await import('./kept-copies');
    const now = Date.now();
    await hold(take('old-fail'));
    answer = () => ({ status: 404, body: { error: 'nope' } });
    window.localStorage.setItem(
      WAITING_COPIES_KEY,
      JSON.stringify({ 'old-fail': { at: 0, since: now - 8 * 24 * 60 * MINUTE, rounds: 0 } })
    );
    createKeptCopies().resume();
    await pass(2 * MINUTE);
    assert.ok(sent.length >= 1);
    const shown = await notices();
    assert.equal(shown.length, 1);
    assert.match(shown[0]!.text, /1 take/);
    assert.deepEqual(waiting(), {});
  });

  it('two tabs open: a week-old take is tried once and said once (#1030)', async () => {
    const { createKeptCopies, WAITING_COPIES_KEY } = await import('./kept-copies');
    const now = Date.now();
    await hold(take('old-two'));
    answer = () => ({ status: 404, body: { error: 'nope' } });
    window.localStorage.setItem(
      WAITING_COPIES_KEY,
      JSON.stringify({ 'old-two': { at: 0, since: now - 8 * 24 * 60 * MINUTE, rounds: 0 } })
    );
    const tab1 = createKeptCopies();
    const tab2 = createKeptCopies();
    tab1.resume();
    tab2.resume();
    await pass(2 * MINUTE);
    const shown = await notices();
    assert.equal(shown.length, 1);
    assert.deepEqual(waiting(), {});
  });

  for (const [name, entry, reply, said] of [
    ['the server can’t be reached', 'old-off', () => { throw new TypeError('Failed to fetch'); }, [1, 0, 0]],
    ['the copy it has is of an older file', 'old-later', () => ({ status: 503, body: { error: 'no', copyRefused: 'later' } }), [1, 0, 0]],
    ['it isn’t in this Gallery', '', kept, [0, 0, 0]],
  ] as Array<[string, string, typeof answer, number[]]>) {
    it(`a week-old take, ${name}: looked at once over three starts, then off the list (#1030)`, async () => {
      const { createKeptCopies } = await import('./kept-copies');
      const { dismissSystemTrayMessage } = await import('../app/system-tray-messages');
      if (entry) await hold(take(entry));
      answer = reply;
      list({ [entry || 'gone']: { at: 0, since: Date.now() - 8 * 24 * 60 * MINUTE, rounds: 0 } });
      const shown: number[] = [];
      for (let start = 0; start < 3; start += 1) {
        createKeptCopies().resume();
        await pass(5 * MINUTE);
        const now = await notices();
        shown.push(now.length);
        for (const message of now) dismissSystemTrayMessage(message.id);
      }
      assert.deepEqual(shown, said);
      assert.deepEqual(waiting(), {});
    });
  }
});
