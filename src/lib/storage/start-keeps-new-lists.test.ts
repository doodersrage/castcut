import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';
import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery';
import type { PromptHistoryEntry } from '../prompt/history';
import type { StorageNamespace } from './namespaces';
import { installSyncTestBrowser, settleSync } from './sync-test-browser';

/**
 * A browser with no history and no pictures takes the server's lists as it starts. What is made
 * while it waits, after a try that failed, or before the page is opened again, stays: here, on the
 * server, and at the next start.
 *
 * The real sync, Gallery and history modules in a stand-in browser. Its server stores a Gallery
 * push row by row and drops what is listed as deleted, as the real one does.
 */
const server = installSyncTestBrowser();
type Row = { id: string; favorite?: boolean; status?: string };
const list = (name: string) => (server.store.get(name) ?? []) as Row[];
let unreachable = false;
/** The request held back until the test lets it go. */
let held: {
  name: string;
  asked: () => void;
  answer: Promise<void>;
  /** The server says that this browser has its copy already. */
  unchanged?: boolean;
} | null = null;
const reply = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  if (unreachable) throw new TypeError('Failed to fetch');
  if (held && init?.method === 'PUT' && String(input).includes(`namespace=${held.name}`)) {
    const { asked, answer, unchanged } = held;
    held = null;
    asked();
    await answer;
    if (unchanged) return new Response(JSON.stringify({ unchanged: true }));
  }
  const rows = new Map(list('comfy-gallery').map(row => [row.id, row]));
  const answered = reply(input, init);
  if (init?.method === 'POST' && String(input).startsWith('/api/storage')) {
    // The stand-in has replaced the whole list by now, in the same step.
    const { namespace, data } = JSON.parse(String(init.body)) as { namespace: string; data: Row[] };
    if (namespace === 'comfy-gallery') for (const row of data) rows.set(row.id, row);
    for (const id of (server.store.get('gallery-deleted-ids') ?? []) as string[]) rows.delete(id);
    server.store.set('comfy-gallery', [...rows.values()]);
  }
  return answered;
}) as typeof fetch;

const T = Date.now() - 3_600_000;
const picture = (id: string, over: Partial<ComfyGalleryEntry> = {}): ComfyGalleryEntry => ({
  id,
  promptId: `p-${id}`,
  prompt: id,
  comfyUrl: 'http://127.0.0.1:1',
  status: 'completed',
  queuedAt: T,
  completedAt: T + 1,
  images: [],
  ...over,
});
const line = (id: string, over: Partial<PromptHistoryEntry> = {}) =>
  ({ id, tool: 'flux', prompt: id, model: 'flux', timestamp: T, ...over }) as PromptHistoryEntry;

async function modules() {
  return {
    sync: await import('./auto-storage-sync'),
    fingerprints: await import('./sync'),
    status: await import('./sync-status'),
    settings: await import('../settings/cache'),
    gallery: await import('../gallery/comfyui-gallery'),
    cache: await import('../gallery/db-store'),
    history: await import('../prompt/history'),
    deleted: await import('../gallery/deleted-ids'),
    push: await import('../settings/push-flush'),
    mark: await import('./reset-pull-first'),
  };
}
type Modules = Awaited<ReturnType<typeof modules>>;

after(async () => {
  const { sync } = await modules();
  await settleSync();
  sync.cancelScheduledAutoPush();
  sync.resetStartupPullRetryForTests();
  server.restore();
});

/** As a list says it: `id`, a star, and its state while it isn't finished. */
const names = (entries: readonly Row[]) =>
  entries
    .map(({ id, favorite, status }) =>
      [id, favorite ? '*' : '', status && status !== 'completed' ? ` ${status}` : ''].join('')
    )
    .sort();
const here = ({ gallery, history }: Modules) => ({
  pictures: names(gallery.loadComfyGallery()),
  history: names(history.loadPromptHistoryStore()),
});
const onServer = () => ({
  pictures: names(list('comfy-gallery')),
  history: names(list('prompt-history')),
});

const queue = ({ gallery }: Modules) =>
  gallery.addComfyGalleryEntry(
    picture('new', { status: 'pending', queuedAt: Date.now(), completedAt: undefined })
  );
const finish = ({ gallery }: Modules) =>
  gallery.updateComfyGalleryEntryById('new', { status: 'completed', completedAt: Date.now() });
const addLine = ({ history }: Modules) =>
  history.savePromptHistoryStore([
    line('new', { timestamp: Date.now() }),
    ...history.loadPromptHistoryStore(),
  ]);
const starLine = ({ history }: Modules, id: string, favorite: boolean) =>
  history.updatePromptHistoryStore(entries =>
    entries.map(entry => (entry.id === id ? { ...entry, favorite } : entry))
  );
const queueAndFinish = (m: Modules) => {
  queue(m);
  finish(m);
};

type Change = {
  act: (m: Modules) => unknown;
  /** After the start is done. */
  later?: (m: Modules) => unknown;
  /** The lists wanted; the server's own where none is given. */
  pictures?: string[];
  history?: string[];
};
const NOTHING: Change = { act: () => {} };
const added: Record<string, Change> = {
  'a picture queued and finished': { act: queueAndFinish, pictures: ['new', 'starred*', 'theirs'] },
  'a picture queued, which finishes later': {
    act: queue,
    later: m => assert.ok(finish(m), 'the finished picture found its entry'),
    pictures: ['new', 'starred*', 'theirs'],
  },
  'a history entry': { act: addLine, history: ['line', 'new', 'starred-line*'] },
};
const changed: Record<string, Change> = {
  'a star set on a picture': {
    act: ({ gallery }) => gallery.toggleComfyGalleryFavorite('theirs'),
    pictures: ['starred*', 'theirs*'],
  },
  'a star removed from a picture': {
    act: ({ gallery }) => gallery.toggleComfyGalleryFavorite('starred'),
    pictures: ['starred', 'theirs'],
  },
  'a picture removed': {
    act: ({ gallery }) => gallery.removeComfyGalleryEntry('theirs'),
    pictures: ['starred*'],
  },
  'a star set on a history entry': {
    act: m => starLine(m, 'line', true),
    history: ['line*', 'starred-line*'],
  },
  'a star removed from a history entry': {
    act: m => starLine(m, 'starred-line', false),
    history: ['line', 'starred-line'],
  },
};

/** The page left and opened again: what only it knew is gone. */
const nextPage = async (m: Modules) => {
  await settleSync();
  m.sync.cancelScheduledAutoPush();
  m.sync.resetStartupPullRetryForTests([3_600_000]);
  m.fingerprints.resetServerStorageFingerprints();
  m.push.markSettingsNotSyncedWithServer();
};
/** The push that waits is sent, as when the page is hidden. Nothing is sent if none waits. */
const sendWhatWaits = async (m: Modules) => {
  await settleSync();
  m.sync.flushAutoPushStorage();
  await settleSync();
};
const check = async (m: Modules, change: Change) => {
  const want = {
    pictures: change.pictures ?? ['starred*', 'theirs'],
    history: change.history ?? ['line', 'starred-line*'],
  };
  change.later?.(m);
  assert.deepEqual(here(m), want, 'here');
  await sendWhatWaits(m);
  assert.deepEqual(onServer(), want, 'on the server');
  await nextPage(m);
  await m.sync.autoPullStorageIfEmpty();
  assert.deepEqual(here(m), want, 'here at the next start');
  await sendWhatWaits(m);
  assert.deepEqual(onServer(), want, 'on the server after the next start');
};

const setUp = async (lists: { pictures?: ComfyGalleryEntry[]; history?: PromptHistoryEntry[] }) => {
  const m = await modules();
  await nextPage(m);
  held = null;
  unreachable = false;
  server.cutOff.clear();
  m.cache.setGalleryCache(lists.pictures ?? []);
  await m.cache.persistGalleryCache();
  m.history.savePromptHistoryStore(lists.history ?? []);
  m.deleted.saveGalleryDeletedIds([]);
  m.mark.clearLocalResetPullFirst();
  await nextPage(m);
  server.store.clear();
  server.store.set('prompt-history', [line('line'), line('starred-line', { favorite: true })]);
  server.store.set('comfy-gallery', [picture('theirs'), picture('starred', { favorite: true })]);
  server.store.set('gallery-deleted-ids', []);
  server.store.set('studio-extras', { updatedAt: T });
  server.store.set('settings-cache', { shared: {}, tools: {}, updatedAt: T });
  server.posts.length = 0;
};

describe('a browser with no history and no pictures starts', () => {
  beforeEach(() => setUp({}));

  const waits: Array<[string, StorageNamespace, Record<string, Change>]> = [
    ['before the history arrives', 'prompt-history', added],
    ['before the pictures arrive', 'comfy-gallery', added],
    [
      'once both are here, before the start is done',
      'settings-cache',
      {
        ...added,
        ...changed,
        'a history entry removed': {
          act: ({ history }) =>
            history.updatePromptHistoryStore(entries => entries.filter(({ id }) => id !== 'line')),
          history: ['starred-line*'],
        },
      },
    ],
  ];
  for (const [when, name, changes] of waits) {
    for (const [what, change] of Object.entries(changes)) {
      it(`${when}: ${what}`, async () => {
        const m = await modules();
        let answer = () => {};
        let start: Promise<unknown> = Promise.resolve();
        await new Promise<void>(asked => {
          held = { name, asked, answer: new Promise(resolve => (answer = resolve)) };
          start = m.sync.autoPullStorageIfEmpty();
        });
        change.act(m);
        // The push it scheduled comes due while the start still waits: nothing is sent yet.
        await sendWhatWaits(m);
        assert.equal(server.posts.length, 0);
        answer();
        await start;
        await check(m, change);
      });
    }
  }

  for (const [what, change] of Object.entries({ ...added, ...changed })) {
    for (const again of ['a retry', 'the next page']) {
      it(`after two tries that failed, then ${again}: ${what}`, async () => {
        const m = await modules();
        server.cutOff.add('settings-cache');
        await m.sync.autoPullStorageIfEmpty();
        change.act(m);
        await sendWhatWaits(m);
        await m.sync.autoPullStorageIfEmpty();
        await sendWhatWaits(m);
        assert.equal(server.posts.length, 0);
        server.cutOff.clear();
        if (again === 'the next page') await nextPage(m);
        await m.sync.autoPullStorageIfEmpty();
        await check(m, change);
      });
    }
  }

  for (const [what, change] of Object.entries(added)) {
    it(`after a try with no server at all: ${what}`, async () => {
      const m = await modules();
      unreachable = true;
      await m.sync.autoPullStorageIfEmpty();
      change.act(m);
      await settleSync();
      unreachable = false;
      await m.sync.autoPullStorageIfEmpty();
      await check(m, change);
    });
  }

  for (const failed of [false, true]) {
    it(`nothing made${failed ? ' after a try that failed' : ''}: the server’s lists, not sent back`, async () => {
      const m = await modules();
      if (failed) {
        server.cutOff.add('settings-cache');
        await m.sync.autoPullStorageIfEmpty();
        server.cutOff.clear();
      }
      await m.sync.autoPullStorageIfEmpty();
      await check(m, NOTHING);
      const sent = server.posts.map(post => post.namespace);
      assert.deepEqual(
        sent.filter(name => name !== 'settings-cache' && name !== 'studio-extras'),
        []
      );
    });
  }

  for (const empty of [[], null]) {
    it(`a server with ${empty ? 'empty lists' : 'no lists yet'} gets what was made`, async () => {
      const m = await modules();
      server.store.set('prompt-history', empty);
      server.store.set('comfy-gallery', empty);
      server.cutOff.add('settings-cache');
      await m.sync.autoPullStorageIfEmpty();
      queueAndFinish(m);
      addLine(m);
      await settleSync();
      server.cutOff.clear();
      await m.sync.autoPullStorageIfEmpty();
      await check(m, { act: () => {}, pictures: ['new'], history: ['new'] });
    });
  }

  it('a server with lists but no settings yet gets what was made', async () => {
    const m = await modules();
    server.store.delete('settings-cache');
    server.cutOff.add('studio-extras');
    await m.sync.autoPullStorageIfEmpty();
    queueAndFinish(m);
    addLine(m);
    // That page's pushes come due, and nothing is sent.
    await sendWhatWaits(m);
    server.cutOff.clear();
    await m.sync.autoPullStorageIfEmpty();
    await check(m, {
      act: () => {},
      pictures: ['new', 'starred*', 'theirs'],
      history: ['line', 'new', 'starred-line*'],
    });
  });

  it('of an entry on both sides the newer counts; with one time, this browser’s', async () => {
    const m = await modules();
    server.cutOff.add('settings-cache');
    await m.sync.autoPullStorageIfEmpty();
    server.store.set('comfy-gallery', [
      picture('theirs', { prompt: 'same time' }),
      picture('starred', { completedAt: T + 9, prompt: 'newer' }),
    ]);
    server.store.set('prompt-history', [
      line('line', { prompt: 'same time' }),
      line('starred-line', { timestamp: T + 9, prompt: 'newer' }),
    ]);
    server.cutOff.clear();
    await m.sync.autoPullStorageIfEmpty();
    const prompts = (entries: ReadonlyArray<{ id: string; prompt: string }>) =>
      entries.map(entry => `${entry.id}: ${entry.prompt}`).sort();
    assert.deepEqual(prompts(m.gallery.loadComfyGallery()), ['starred: newer', 'theirs: theirs']);
    assert.deepEqual(prompts(m.history.loadPromptHistoryStore()), [
      'line: line',
      'starred-line: newer',
    ]);
  });

  it('a picture deleted on another device meanwhile goes here too', async () => {
    const m = await modules();
    server.cutOff.add('settings-cache');
    await m.sync.autoPullStorageIfEmpty();
    server.store.set('gallery-deleted-ids', ['theirs']);
    server.store.set('comfy-gallery', [picture('starred', { favorite: true })]);
    server.cutOff.clear();
    await m.sync.autoPullStorageIfEmpty();
    await check(m, { act: () => {}, pictures: ['starred*'] });
  });

  it('“Reset local data” still brings the server’s lists, and only those', async () => {
    const m = await modules();
    const { clearAllLocalPromptData } = await import('./local-data-reset');
    m.cache.setGalleryCache([picture('before')]);
    m.history.savePromptHistoryStore([line('before')]);
    clearAllLocalPromptData();
    await settleSync();
    await m.sync.autoPullStorageIfEmpty();
    await check(m, NOTHING);
  });
});

/** Only the history waits while the server's can't be read; the rest is sent. */
const historyUnread = async (after: { pictures: string[]; history: string[] }) => {
  const m = await modules();
  const theirs = onServer();
  server.cutOff.add('prompt-history');
  await m.sync.autoPullStorageIfEmpty();
  queueAndFinish(m);
  addLine(m);
  m.settings.saveToolSettings('day', { dayMood: 'typed here' } as never);
  // For good: with every push it is tried again.
  for (let i = 0; i < 3; i += 1) {
    await sendWhatWaits(m);
    m.sync.scheduleAutoPushStorage();
  }
  await sendWhatWaits(m);
  assert.deepEqual(onServer().history, theirs.history, 'the server’s history as it was');
  assert.ok(onServer().pictures.includes('new'), 'the picture is on the server');
  const { tools } = server.store.get('settings-cache') as { tools: Record<string, unknown> };
  assert.equal((tools.day as { dayMood?: string }).dayMood, 'typed here');
  assert.deepEqual(m.status.getSyncStatus().failed?.namespaces, ['prompt-history']);

  server.cutOff.clear();
  m.sync.scheduleAutoPushStorage();
  await sendWhatWaits(m);
  assert.deepEqual(here(m).history, after.history, 'here once it can be read');
  assert.equal(m.status.getSyncStatus().failed, undefined);
  await check(m, { act: () => {}, ...after });
};

describe('the server’s history can’t be read as the page starts', () => {
  it('a browser with no history and no pictures', async () => {
    await setUp({});
    await historyUnread({
      pictures: ['new', 'starred*', 'theirs'],
      history: ['line', 'new', 'starred-line*'],
    });
  });

  it('a first start with nothing edited: Settings names the history, and it is tried again', async () => {
    await setUp({});
    const m = await modules();
    m.status.resetSyncStatus();
    server.cutOff.add('prompt-history');
    m.sync.cancelScheduledAutoPush();
    const realTimeout = globalThis.setTimeout;
    const inAMinute: Array<() => void> = [];
    globalThis.setTimeout = ((run: () => void, ms?: number, ...rest: unknown[]) => {
      if (ms === 60_000) inAMinute.push(run);
      return realTimeout(run, ms, ...(rest as []));
    }) as typeof setTimeout;
    try {
      await m.sync.autoPullStorageIfEmpty();
    } finally {
      globalThis.setTimeout = realTimeout;
    }
    // No push has been due yet: both are the start's own.
    assert.deepEqual(m.status.getSyncStatus().failed?.namespaces, ['prompt-history']);
    assert.equal(inAMinute.length, 1, 'a retry waits');

    server.cutOff.clear();
    m.sync.cancelScheduledAutoPush();
    inAMinute[0]();
    await sendWhatWaits(m);
    assert.deepEqual(here(m).history, ['line', 'starred-line*']);
    assert.deepEqual(onServer().history, ['line', 'starred-line*']);
    assert.equal(m.status.getSyncStatus().failed, undefined);
  });

  it('a used browser: a push due while the history is still read waits for it', async () => {
    await setUp({ pictures: [picture('theirs')], history: [line('line')] });
    const m = await modules();
    addLine(m);
    let answer = () => {};
    let start: Promise<unknown> = Promise.resolve();
    await new Promise<void>(asked => {
      held = { name: 'prompt-history', asked, answer: new Promise(resolve => (answer = resolve)) };
      start = m.sync.autoPullStorageIfEmpty();
    });
    assert.equal(m.push.isSettingsSyncedWithServer(), true, 'pushes are sent already');
    m.sync.scheduleAutoPushStorage();
    await sendWhatWaits(m);
    assert.deepEqual(onServer().history, ['line', 'starred-line*']);
    answer();
    await start;
    await check(m, { act: () => {}, history: ['line', 'new', 'starred-line*'] });
  });

  it('a page’s first push without a start reads the history first', async () => {
    await setUp({ pictures: [picture('theirs')], history: [line('line')] });
    const m = await modules();
    m.push.markSettingsSyncedWithServer();
    addLine(m);
    await sendWhatWaits(m);
    assert.deepEqual(onServer().history, ['line', 'new', 'starred-line*']);
    // Read once: what is removed from now on stays removed.
    m.history.updatePromptHistoryStore(entries => entries.filter(({ id }) => id !== 'line'));
    await sendWhatWaits(m);
    assert.deepEqual(onServer().history, ['new', 'starred-line*']);
  });

  for (const pushed of [false, true]) {
    const due = pushed ? ', a push due meanwhile' : '';
    it(`an entry removed while an unchanged history is read stays removed${due}`, async () => {
      const both = [line('line'), line('starred-line', { favorite: true })];
      await setUp({ pictures: [picture('theirs')], history: both });
      const m = await modules();
      let answer = () => {};
      let start: Promise<unknown> = Promise.resolve();
      await new Promise<void>(asked => {
        const waits = new Promise<void>(resolve => (answer = resolve));
        held = { name: 'prompt-history', asked, answer: waits, unchanged: true };
        start = m.sync.autoPullStorageIfEmpty();
      });
      m.history.updatePromptHistoryStore(entries => entries.filter(({ id }) => id !== 'line'));
      if (pushed) await sendWhatWaits(m);
      answer();
      await start;
      await check(m, { act: () => {}, history: ['starred-line*'] });
    });
  }

  for (const unchanged of [true, false]) {
    const what = unchanged ? 'unchanged ' : '';
    it(`“Reset local data” while a push reads the ${what}history: the server keeps its own`, async () => {
      const both = [line('line'), line('starred-line', { favorite: true })];
      await setUp({ pictures: [picture('theirs')], history: unchanged ? both : [line('line')] });
      const m = await modules();
      const { clearAllLocalPromptData } = await import('./local-data-reset');
      m.push.markSettingsSyncedWithServer();
      let answer = () => {};
      await new Promise<void>(asked => {
        const waits = new Promise<void>(resolve => (answer = resolve));
        held = { name: 'prompt-history', asked, answer: waits, unchanged };
        m.sync.scheduleAutoPushStorage();
        m.sync.flushAutoPushStorage();
      });
      clearAllLocalPromptData();
      answer();
      await settleSync();
      assert.deepEqual(onServer().history, ['line', 'starred-line*']);
      await nextPage(m);
      await m.sync.autoPullStorageIfEmpty();
      await check(m, NOTHING);
    });
  }

  it('a used browser whose settings differ: each side gets the other’s entries, and the page is told', async () => {
    await setUp({ pictures: [picture('theirs')], history: [line('line'), line('mine')] });
    const m = await modules();
    m.settings.saveToolSettings('day', { dayMood: 'before' } as never);
    await settleSync();
    m.sync.cancelScheduledAutoPush();
    let told = 0;
    const tell = () => void (told += 1);
    window.addEventListener('prompt-history-updated', tell);
    await m.sync.autoPullStorageIfEmpty();
    window.removeEventListener('prompt-history-updated', tell);
    assert.ok(told > 0);
    await check(m, { act: () => {}, history: ['line', 'mine', 'starred-line*'] });

    // Only this browser has more: sent by the start itself, with nothing changed here since.
    await nextPage(m);
    server.store.set('prompt-history', [line('line')]);
    m.settings.saveToolSettings('day', { dayMood: 'after' } as never);
    await settleSync();
    m.sync.cancelScheduledAutoPush();
    await m.sync.autoPullStorageIfEmpty();
    m.sync.cancelScheduledAutoPush();
    assert.deepEqual(onServer().history, ['line', 'mine', 'starred-line*']);
  });

  for (const other of [false, true]) {
    it(`a used browser${other ? ' whose settings differ too' : ''}: another device’s entries stay`, async () => {
      await setUp({ pictures: [picture('theirs')], history: [line('line')] });
      const { settings, sync } = await modules();
      if (other) {
        settings.saveToolSettings('day', { dayMood: 'before' } as never);
        await settleSync();
        sync.cancelScheduledAutoPush();
      } else {
        server.store.set('settings-cache', settings.loadSettingsCache());
      }
      await historyUnread({
        pictures: ['new', 'starred*', 'theirs'],
        history: ['line', 'new', 'starred-line*'],
      });
    });
  }

  it('nothing made: the history is here once it can be read', async () => {
    await setUp({});
    const m = await modules();
    server.cutOff.add('prompt-history');
    await m.sync.autoPullStorageIfEmpty();
    server.cutOff.clear();
    await sendWhatWaits(m);
    await check(m, NOTHING);
  });
});

it('only the server’s Gallery can’t be read: none of its pictures is lost', async () => {
  await setUp({});
  const m = await modules();
  server.cutOff.add('comfy-gallery');
  await m.sync.autoPullStorageIfEmpty();
  queueAndFinish(m);
  await sendWhatWaits(m);
  assert.deepEqual(onServer().pictures, ['new', 'starred*', 'theirs']);
  server.cutOff.clear();
  await nextPage(m);
  await m.sync.autoPullStorageIfEmpty();
  await check(m, { act: () => {}, pictures: ['new', 'starred*', 'theirs'] });
});
