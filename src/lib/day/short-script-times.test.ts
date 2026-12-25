/**
 * A Short written into its script again as it was keeps the script's time (#716): with a new one,
 * a browser's old copy of the script replaced another browser's edit, or came back after it was
 * deleted there. The real saveDayAsShort and script store, with the server's own table.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, it, mock } from 'node:test';
import type { DayToolCache } from '../play/settings';
import { installSyncTestBrowser, settleSync } from '../storage/sync-test-browser';
import type { SavedScript } from './scene-scripts';
import type { SceneToolCache } from './scenes';

const kv = new Map<string, unknown>();
const none = { toArray: async () => [], count: async () => 0, get: async () => undefined };
mock.module('../app/db', {
  namedExports: {
    appDb: {
      gallery: none,
      meta: none,
      kv: {
        get: async (key: string) => (kv.has(key) ? { key, value: kv.get(key) } : undefined),
        put: async ({ key, value }: { key: string; value: unknown }) =>
          void kv.set(key, structuredClone(value)),
        delete: async (key: string) => void kv.delete(key),
        toArray: async () => [...kv].map(([key, value]) => ({ key, value })),
      },
    },
  },
});

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-short-times-'));
const previousDataDir = process.env.PROMPT_DATA_DIR;
process.env.PROMPT_DATA_DIR = dataDir;
const browser = installSyncTestBrowser();
const reply = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  if (init?.method !== 'POST' || String(input) !== '/api/scene-scripts') return reply(input, init);
  const { writeSceneScript } = await import('../sqlite/scene-scripts');
  return Response.json(writeSceneScript('global', JSON.parse(String(init.body)).script));
}) as typeof fetch;

/** The clock goes on by a millisecond at every look, so a new time is never the old one. */
const realNow = Date.now;
let clock = 0;
Date.now = () => (clock += 1);

after(async () => {
  Date.now = realNow;
  browser.restore();
  (await import('../sqlite/studio-db')).closeStudioDb();
  if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
  else process.env.PROMPT_DATA_DIR = previousDataDir;
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const HOUR = 3_600_000;
const day = {
  stillsCharacterId: 'mara',
  dayLength: 2,
  slots: [
    { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee' },
    { id: 'night', label: 'Night', location: 'bedroom', sceneHints: 'reads in bed' },
  ],
  stills: [],
} as unknown as DayToolCache;
/** Changed in a way the script doesn't show: a new still of the morning. */
const newStill = {
  ...day,
  stills: [{ slotId: 'morning', promptId: 'm1', imageUrl: '/m1.png', status: 'completed' }],
} as unknown as DayToolCache;
/** Changed in a way it does: other words for the morning. */
const newWords = {
  ...day,
  slots: day.slots!.map(slot => (slot.id === 'morning' ? { ...slot, sceneHints: 'makes tea' } : slot)),
} as DayToolCache;

async function modules() {
  return {
    links: await import('./scene-links'),
    store: await import('./scene-script-store'),
    client: await import('./scene-script-store-client'),
    cache: await import('../settings/cache'),
    table: await import('../sqlite/scene-scripts'),
    merge: await import('../storage/tool-record-merge'),
  };
}
type Modules = Awaited<ReturnType<typeof modules>>;
type Link = NonNullable<Parameters<Modules['links']['saveDayAsShort']>[0]['link']>;

/** This browser writes its board into its Short, and what there is to send is sent. */
async function write({ links }: Modules, board: DayToolCache, link?: Link): Promise<Link> {
  const out = links.saveDayAsShort({ day: board, castId: 'mara', leadName: 'Mara', link });
  assert.ok('link' in out, JSON.stringify(out));
  await settleSync();
  return out.link;
}
const here = ({ client }: Modules, id: string) =>
  client.loadSceneScriptStore().scripts.find(entry => entry.id === id);
/** The script once this browser's copy and the server's are merged, in either order. */
function merged({ client, store, table }: Modules, id: string): SavedScript | undefined {
  const mine = client.loadSceneScriptStore();
  const theirs = store.normalizeSceneScriptStore(table.readSceneScripts('global'));
  const [one, other] = [store.mergeSceneScriptStores(mine, theirs), store.mergeSceneScriptStores(theirs, mine)].map(
    all => all.scripts.find(entry => entry.id === id)
  );
  assert.equal(one?.source, other?.source);
  return one;
}

describe('a Short written into its script again: the script’s time (#716)', () => {
  let app: Modules;
  let link: Link;
  let made: SavedScript;
  beforeEach(async () => {
    app = await modules();
    clock += 24 * HOUR;
    link = await write(app, day);
    made = structuredClone(here(app, link.scriptId)!);
    assert.equal(app.table.readSceneScript('global', made.id)?.updatedAt, made.updatedAt);
    clock += HOUR;
  });

  it('as it was, with a board changed in a way the script doesn’t show: it keeps its time', async () => {
    const next = await write(app, newStill, link);
    assert.equal(next.scriptId, made.id);
    assert.notEqual(next.fingerprint, link.fingerprint, 'the board was written');
    assert.deepEqual(structuredClone(here(app, made.id)), made);
  });

  it('with other words: it gets a new time', async () => {
    await write(app, newWords, link);
    const now = here(app, made.id)!;
    assert.match(now.source, /makes tea/);
    assert.ok(now.updatedAt >= made.updatedAt + HOUR);
    assert.equal(app.table.readSceneScript('global', made.id)?.updatedAt, now.updatedAt);
  });

  for (const first of ['the other browser', 'this one'] as const) {
    it(`an edit of it in another browser stays, sent first: ${first}`, async () => {
      const edited = {
        ...made,
        source: made.source.replace('reads in bed', 'writes a letter'),
        updatedAt: Date.now(),
      };
      assert.notEqual(edited.source, made.source);
      clock += HOUR;
      if (first === 'the other browser') app.table.writeSceneScript('global', edited);
      await write(app, newStill, link);
      if (first === 'this one') app.table.writeSceneScript('global', edited);
      assert.match(app.table.readSceneScript('global', made.id)!.source, /writes a letter/);
      assert.match(merged(app, made.id)!.source, /writes a letter/);
    });
  }

  it('the link has the script’s time: Short doesn’t say it was edited since', async () => {
    for (const board of [newStill, newWords]) {
      const next = await write(app, board, link);
      const script = here(app, made.id)!;
      assert.equal(next.syncedAt, script.updatedAt);
      // As useDayShortSync has it.
      assert.equal(script.updatedAt > next.syncedAt, false);
      link = next;
      clock += HOUR;
    }
  });

  for (const [change, board, back] of [
    ['as they were: they stay deleted', newStill, false],
    ['changed: they come back, as before', { ...newWords, slots: newWords.slots!.map(s => ({ ...s, sceneHints: `${s.sceneHints}, slowly` })) }, true],
  ] as const) {
    it(`its script and a Scene deleted in another browser, written again ${change}`, async () => {
      const at = Date.now();
      clock += HOUR;
      assert.equal(app.table.removeSceneScript('global', made.id, at), true);
      await write(app, board as DayToolCache, link);
      assert.equal(app.table.readSceneScript('global', made.id) !== null, back, 'the server’s script');
      assert.equal(merged(app, made.id) !== undefined, back, 'the script');

      const scene = app.cache.loadSettingsCache().tools.scene as SceneToolCache;
      const night = scene.scenes!.find(
        entry => entry.fromDaySlot === 'night' && entry.fromScript?.scriptId === made.id
      )!;
      const both = app.merge.withMergedToolRecords(
        { scene: structuredClone(scene) },
        { scene: { scenes: [], removedSceneAt: { [night.id]: at } } }
      ) as unknown as { scene: SceneToolCache };
      assert.equal(both.scene.scenes!.some(entry => entry.id === night.id), back, 'the Scene');
    });
  }
});
