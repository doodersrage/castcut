import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';
import type { StudioExtrasPayload } from '../app/studio-extras';
import { RECORD_LISTS, type RecordListSpec } from './record-list-sync';
import { installSyncTestBrowser, settleSync } from './sync-test-browser';

/**
 * A browser with no Cast, recipes, workflows or templates takes the server's copy whole at start.
 * One that holds an entry in any list that syncs record by record, or a deletion the server
 * hasn't had, merges instead and sends the result — with renders in the browser and without.
 *
 * The real modules in a stand-in browser, with made-up entries.
 */

const server = installSyncTestBrowser();
after(async () => {
  (await import('./auto-storage-sync')).cancelScheduledAutoPush();
  server.restore();
});

type Entry = Record<string, unknown>;
const NOW = Date.now();
const FAVORITES = ['/scene'];
const cast = (id: string) => ({ id, name: id, version: 1, updatedAt: NOW - 5000 });

/** One valid entry for each list; the first test checks that every list has one. */
async function entryFor(field: string, id: string): Promise<Entry> {
  const { starterFigure } = await import('../director/poses');
  const entries: Record<string, Entry> = {
    fittingSavedGarments: { id, imageFilename: `${id}.png` },
    savedFootwear: { id, imageFilename: `${id}.png` },
    myPoses: { id, name: id, pose: { aspect: 0.75, people: [[{ x: 0.5, y: 0.5 }]] } },
    myPosePacks: { id, name: id, entries: [{ layout: 'standing' }] },
    dressPlates: { key: id, filename: `${id}.png` },
    comfyWorkflowFiles: { id, name: id, content: '{}' },
    continuityDecisions: { id, decision: 'dismissed' },
    locations: { id, name: id, createdAt: NOW - 5000 },
    trash: { id, kind: 'scene-take', sceneId: 'scene-1', take: { id: `take-${id}` } },
    dayTemplates: { id, name: id, slots: [{ id: 'morning', label: 'Morning' }] },
    directorDirections: {
      id,
      castId: 'cast-wren',
      name: id,
      direction: { beats: [{ kind: 'pose', figure: starterFigure('stand', 'female') }] },
    },
    // Merged outside the table.
    roleplayLibrary: { id, updatedAt: NOW - 5000 },
    comfyWorkflowTrash: { file: { id, name: id }, deletedAt: NOW - 5000 },
  };
  assert.ok(entries[field], `${field} has an entry here`);
  return { savedAt: NOW - 5000, at: NOW - 5000, ...entries[field] };
}

const FIELDS = [...RECORD_LISTS.map(spec => spec.field), 'roleplayLibrary', 'comfyWorkflowTrash'];

const ids = (payload: unknown, field: string): string[] =>
  (((payload as Entry | undefined)?.[field] ?? []) as Entry[])
    .map(entry => String((entry.file as Entry | undefined)?.id ?? entry.id ?? entry.key))
    .sort();

async function modules() {
  const extras = await import('../app/studio-extras');
  const { PLAY_STUDIO_EXTRAS_SECTION } = await import('../play/studio-extras');
  extras.registerStudioExtrasSection('play', PLAY_STUDIO_EXTRAS_SECTION);
  return { extras, sync: await import('./auto-storage-sync') };
}

/** The next page in this browser: what the last one kept in memory is gone. */
async function nextPage() {
  const { sync } = await modules();
  sync.cancelScheduledAutoPush();
  (await import('./browser-storage')).resetBrowserStorageCache();
  (await import('./sync')).resetServerStorageFingerprints();
  (await import('./sync-status')).resetSyncStatus();
  (await import('../settings/push-flush')).markSettingsNotSyncedWithServer();
  server.posts.length = 0;
}

/** Start Castcut, let its pushes go out, and return the last studio-extras it sent. */
async function start(): Promise<Entry | undefined> {
  const { sync } = await modules();
  await sync.autoPullStorageIfEmpty();
  sync.flushAutoPushStorage();
  await settleSync();
  return server.posts.filter(post => post.namespace === 'studio-extras').at(-1)?.data as
    | Entry
    | undefined;
}

/** What an earlier page left in this browser. */
async function earlierPage(held: Entry, renders: boolean) {
  const { extras } = await modules();
  extras.applyStudioExtras({ updatedAt: NOW - 5000, ...held } as StudioExtrasPayload);
  await nextPage();
  const { loadPromptHistoryStore, savePromptHistoryStore } = await import('../prompt/history');
  if (renders) {
    // Here and not on the earlier page: without IndexedDB the history doesn't outlive a page.
    savePromptHistoryStore([
      { id: 'h1', tool: 'day', prompt: 'a still', model: 'm', timestamp: NOW - 5000 },
    ]);
    await settleSync();
  }
  assert.equal(loadPromptHistoryStore().length, renders ? 1 : 0, 'which start-up path it takes');
}

function serverHolds(fields: Entry) {
  server.store.set('studio-extras', {
    updatedAt: NOW - 3_600_000,
    navFavorites: FAVORITES,
    ...fields,
  });
}

beforeEach(async () => {
  window.localStorage.clear();
  server.store.clear();
  for (const list of ['prompt-history', 'comfy-gallery', 'gallery-deleted-ids'])
    server.store.set(list, []);
  server.store.set('settings-cache', { shared: {}, tools: {}, updatedAt: NOW - 3_600_000 });
  await nextPage();
});

const PATHS = [
  { name: 'without renders', renders: false, others: {} },
  { name: 'with renders', renders: true, others: { characters: [cast('cast-wren')] } },
  { name: 'with renders, no Cast on the server either', renders: true, others: {} },
];

for (const { name, renders, others } of PATHS) {
  describe(`a start ${name}`, () => {
    for (const field of FIELDS) {
      it(`keeps and sends an unsent entry in ${field}`, async () => {
        const { extras } = await modules();
        await earlierPage({ [field]: [await entryFor(field, 'kept-here')] }, renders);
        assert.deepEqual(ids(extras.collectStudioExtras(), field), ['kept-here'], 'saved here');
        serverHolds({ ...others, [field]: [await entryFor(field, 'on-server')] });

        const sent = await start();
        const now = extras.collectStudioExtras();
        assert.deepEqual(ids(now, field), ['kept-here', 'on-server'], 'in this browser');
        assert.deepEqual(ids(sent, field), ['kept-here', 'on-server'], 'sent');
        // workflows made this browser "not empty" before: it keeps its own plain settings.
        if (field !== 'comfyWorkflowFiles' || !renders) {
          assert.deepEqual(now.navFavorites, FAVORITES, "the server's other settings");
          assert.deepEqual(sent?.navFavorites, FAVORITES);
        }
      });
    }

    it('an unsent deletion from a list stays deleted, and is sent', async () => {
      const { extras } = await modules();
      await earlierPage({ recordTombstones: { myPoses: { gone: NOW - 1000 } } }, renders);
      serverHolds({
        ...others,
        myPoses: [await entryFor('myPoses', 'gone'), await entryFor('myPoses', 'on-server')],
      });
      const sent = await start();
      const now = extras.collectStudioExtras();
      assert.deepEqual(ids(now, 'myPoses'), ['on-server']);
      assert.deepEqual(ids(sent, 'myPoses'), ['on-server']);
      assert.deepEqual(sent?.recordTombstones, { myPoses: { gone: NOW - 1000 } });
      assert.deepEqual(now.navFavorites, FAVORITES);
    });

    it("an unsent removal of the server's only Cast stays removed, and is sent", async () => {
      const { extras } = await modules();
      await earlierPage(
        {
          characters: [],
          characterRemovedIds: ['cast-wren'],
          characterRemovedAt: { 'cast-wren': NOW - 1000 },
        },
        renders
      );
      serverHolds({ characters: [cast('cast-wren')] });
      const sent = await start();
      const now = extras.collectStudioExtras();
      assert.deepEqual(ids(now, 'characters'), []);
      assert.deepEqual(ids(sent, 'characters'), []);
      assert.deepEqual(sent?.characterRemovedIds, ['cast-wren']);
      assert.deepEqual(now.navFavorites, FAVORITES);
    });

    it('a Cast removal without a time does not remove a Cast the server has', async () => {
      const { extras } = await modules();
      // With an unsent pose, so that it merges; and without, as nothing else is held.
      for (const held of [{}, { myPoses: [await entryFor('myPoses', 'kept-here')] }]) {
        await earlierPage({ characters: [], characterRemovedIds: ['cast-wren'], ...held }, renders);
        assert.deepEqual(extras.collectStudioExtras().characterRemovedIds, ['cast-wren'], 'held');
        serverHolds({ characters: [cast('cast-wren')] });
        const sent = await start();
        const now = extras.collectStudioExtras();
        assert.deepEqual(ids(now, 'characters'), ['cast-wren']);
        if (sent) {
          assert.deepEqual(ids(sent, 'characters'), ['cast-wren']);
          assert.deepEqual(sent.characterRemovedIds ?? [], []);
        }
        assert.deepEqual(ids(now, 'myPoses'), ids(held, 'myPoses'));
        window.localStorage.clear();
        await nextPage();
      }
    });

    it("an empty browser takes the server's copy, and a second start changes nothing", async () => {
      const { extras } = await modules();
      await earlierPage({}, renders);
      assert.equal(extras.holdsUnsyncedRecords(extras.collectStudioExtras()), false);
      const lists: Entry = {};
      for (const field of FIELDS) lists[field] = [await entryFor(field, `server-${field}`)];
      serverHolds({
        ...others,
        ...lists,
        recordTombstones: { myPoses: { gone: NOW - 1000 } },
        characterRemovedIds: ['cast-old'],
        characterRemovedAt: { 'cast-old': NOW - 1000 },
        characters: [cast('cast-wren')],
      });
      const check = (payload: unknown, when: string) => {
        for (const field of FIELDS)
          assert.deepEqual(ids(payload, field), [`server-${field}`], `${field}, ${when}`);
        const data = payload as StudioExtrasPayload;
        assert.deepEqual(ids(data, 'characters'), ['cast-wren'], when);
        assert.deepEqual(data.characterRemovedIds, ['cast-old'], when);
        assert.deepEqual(data.recordTombstones, { myPoses: { gone: NOW - 1000 } }, when);
        assert.deepEqual(data.navFavorites, FAVORITES, when);
      };
      await start();
      check(extras.collectStudioExtras(), 'first start');
      await nextPage();
      const sent = await start();
      check(extras.collectStudioExtras(), 'second start');
      if (sent) check(sent, 'sent by the second start');
    });
  });
}

describe('what counts as held here', () => {
  it('nothing, empty lists and marks without a time do not', async () => {
    const { extras } = await modules();
    const empty = Object.fromEntries(FIELDS.map(field => [field, []]));
    for (const payload of [
      null,
      { updatedAt: 1 },
      { updatedAt: 1, navFavorites: FAVORITES },
      { updatedAt: 1, ...empty, recordTombstones: { myPoses: {} }, characterRemovedIds: [] },
    ])
      assert.equal(extras.holdsUnsyncedRecords(payload as StudioExtrasPayload | null), false);
  });

  it('a list added to the table counts without more code', async () => {
    const { extras } = await modules();
    const local = { updatedAt: 1, madeUpList: [{ id: 'kept-here' }] } as StudioExtrasPayload;
    const copy = { updatedAt: 2, madeUpList: [{ id: 'on-server' }] } as StudioExtrasPayload;
    assert.equal(extras.holdsUnsyncedRecords(local), false);
    const table = RECORD_LISTS as RecordListSpec[];
    table.push({ field: 'madeUpList', idOf: entry => String(entry.id) });
    try {
      const { apply, ownRecords } = extras.extrasForEmptyStartup(local, copy);
      assert.equal(ownRecords, true);
      assert.deepEqual(ids(apply, 'madeUpList'), ['kept-here', 'on-server']);
    } finally {
      table.pop();
    }
  });
});
