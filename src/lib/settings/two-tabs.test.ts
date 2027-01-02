/**
 * #719: another tab's save tells this one to read the settings again. The real settings code over
 * a stand-in database whose reads can be held or refused.
 */
import assert from 'node:assert/strict';
import { after, beforeEach, describe, it, mock } from 'node:test';
import { COMFYUI_GALLERY_KEY } from '../gallery/comfyui-gallery-storage-meta';
import { installSyncTestBrowser } from '../storage/sync-test-browser';

const kv = new Map<string, unknown>();
let held: Promise<void> | null = null;
let readsFail = false;
/** One row that can't be read. */
let unreadable = '';
/** One row that can't be saved. */
let unsavable = '';
mock.module('../app/db', {
  namedExports: {
    appDb: {
      kv: {
        get: async (key: string) => {
          const row = kv.has(key) ? { key, value: structuredClone(kv.get(key)) } : undefined;
          await held;
          if (readsFail || key === unreadable) throw new Error('UnknownError');
          return row;
        },
        put: async ({ key, value }: { key: string; value: unknown }) => {
          if (key === unsavable) throw new Error('QuotaExceededError');
          kv.set(key, structuredClone(value));
        },
        delete: async (key: string) => void kv.delete(key),
        toArray: async () => [...kv].map(([key, value]) => ({ key, value })),
      },
    },
  },
});
mock.module('../storage/auto-storage-sync', {
  namedExports: {
    scheduleAutoPushStorage: () => undefined,
    cancelScheduledAutoPush: () => undefined,
  },
});

type Tools = Record<string, Record<string, unknown>>;

describe('two tabs open (#719)', async () => {
const browser = installSyncTestBrowser();
  const storage = await import('../storage/browser-storage');
const settings = await import('./cache');

const KEYS = [
  settings.SETTINGS_CACHE_KEY,
  settings.SETTINGS_TOOLS_SIDECAR_KEY,
  settings.SETTINGS_PLUGINS_SIDECAR_KEY,
  settings.SETTINGS_MAPS_SIDECAR_KEY,
  settings.SYSTEM_WORKFLOWS_PREF_KEY,
  settings.SESSION_LORA_PREFS_KEY,
];
const save = (tool: string, value: Record<string, unknown>) =>
  settings.saveToolSettings(tool as 'scene', value as never);
/** What TabSyncInit does with another tab's message. */
const messageFromOtherTab = async () => {
  await storage.reloadBrowserStorageKeys(KEYS);
  settings.invalidateSettingsCache();
};
const storedTools = async () => {
  await storage.flushBrowserStorageNow();
  return (kv.get(settings.SETTINGS_TOOLS_SIDECAR_KEY) as { tools: Tools }).tools;
};
const shots = [{ id: 'one' }, { id: 'two' }];
const story = { story: [{ id: 'b1', text: 'She opens the door.' }] };
/** Everything there before is there after; and the edit. */
const assertAllKept = async () => {
  const tools = await storedTools();
  assert.deepEqual(tools.scene?.scenes, shots);
  assert.deepEqual(tools.roleplay?.story, story.story);
  assert.equal(tools.topics?.note, 'edited');
  const shared = (kv.get(settings.SETTINGS_CACHE_KEY) as { shared: { activeCharacterId?: string } })
    .shared;
  assert.equal(shared.activeCharacterId, 'wren');
};

  after(() => browser.restore());
  beforeEach(async () => {
    held = null;
    readsFail = false;
    unreadable = '';
    unsavable = '';
    kv.clear();
    storage.resetBrowserStorageCache();
    settings.invalidateSettingsCache();
    await storage.initBrowserStorage();
    settings.saveSharedSettings({
      ...settings.loadSettingsCache().shared,
      activeCharacterId: 'wren',
    });
    save('scene', { scenes: shots });
    save('roleplay', story);
    await storage.flushBrowserStorageNow();
  });

  it('an edit made while the settings are read again keeps the Shots and the Story', async () => {
    let answer = () => {};
    held = new Promise(resolve => (answer = resolve));
    const reading = messageFromOtherTab();
    save('topics', { note: 'edited' });
    answer();
    await reading;
    await assertAllKept();
    assert.equal(
      (settings.loadSettingsCache().tools as unknown as Tools).topics?.note,
      'edited'
    );
  });

  it('one already saved before the read ends isn’t undone by it', async () => {
    let answer = () => {};
    held = new Promise(resolve => (answer = resolve));
    const reading = messageFromOtherTab();
    save('topics', { note: 'edited' });
    await storage.flushBrowserStorageNow();
    answer();
    await reading;
    // The next save is built from this tab's copy.
    save('generate', { note: 'later' });
    await assertAllKept();
  });

  it('a read that fails, then an edit: everything is still there', async () => {
    readsFail = true;
    await messageFromOtherTab();
    readsFail = false;
    save('topics', { note: 'edited' });
    await assertAllKept();
  });

  it('the database emptied meanwhile: the settings stay, and the next save stores them all', async () => {
    kv.clear();
    await messageFromOtherTab();
    save('topics', { note: 'edited' });
    await assertAllKept();
  });

  for (const row of KEYS.slice(0, 4)) {
    it(`one settings row unread (${row}): none of the four is taken`, async () => {
      const mine = structuredClone(settings.loadSettingsCache());
      for (const key of KEYS.slice(0, 4)) {
        kv.set(key, { tools: {}, shared: { activeCharacterId: 'ivo' }, installedPlugins: [] });
      }
      unreadable = row;
      await messageFromOtherTab();
      assert.deepEqual(settings.loadSettingsCache(), mine);
      save('topics', { note: 'edited' });
      await assertAllKept();
    });
  }

  it('“Reset local data” in the other tab arrives here: its defaults are stored, not missing', async () => {
    const mine = new Map(kv);
    // What it writes (storage/local-data-reset.ts), kept aside as the other tab's save.
    settings.saveSettingsCache({ shared: settings.DEFAULT_SHARED_SETTINGS, tools: {} } as never);
    await storage.flushBrowserStorageNow();
    const reset = new Map(kv);
    kv.clear();
    for (const [key, value] of mine) kv.set(key, value);
    storage.resetBrowserStorageCache();
    await storage.initBrowserStorage();
    settings.invalidateSettingsCache();
    assert.equal(settings.loadSettingsCache().shared.activeCharacterId, 'wren');

    for (const [key, value] of reset) kv.set(key, value);
    await messageFromOtherTab();
    assert.notEqual(settings.loadSettingsCache().shared.activeCharacterId, 'wren');
    assert.deepEqual(settings.loadSettingsCache().tools, {});
  });

  it('a change a closed tab left, put back as the page starts, isn’t undone by an older read', async () => {
    const row = kv.get(settings.SETTINGS_TOOLS_SIDECAR_KEY) as { tools: Tools };
    const value = {
      tools: { ...row.tools, topics: { note: 'left' } },
      updatedAt: Date.now() + 1,
    };
    const writes = [{ key: settings.SETTINGS_TOOLS_SIDECAR_KEY, value }];
    window.localStorage.setItem(
      `${storage.UNSAVED_JOURNAL_PREFIX}closed`,
      JSON.stringify({ at: value.updatedAt, writes })
    );
    storage.resetBrowserStorageCache();
    let answer = () => {};
    held = new Promise(resolve => (answer = resolve));
    const reading = messageFromOtherTab();
    held = null;
    // The start puts the change back and stores it; only then does the older read end.
    await storage.initBrowserStorage();
    assert.equal((await storedTools()).topics?.note, 'left');
    answer();
    await reading;
    assert.equal((settings.loadSettingsCache().tools as unknown as Tools).topics?.note, 'left');
    save('generate', { note: 'later' });
    assert.equal((await storedTools()).topics?.note, 'left');
  });

  it('still takes what the other tab saved', async () => {
    const row = kv.get(settings.SETTINGS_TOOLS_SIDECAR_KEY) as { tools: Tools };
    kv.set(settings.SETTINGS_TOOLS_SIDECAR_KEY, {
      ...row,
      tools: { ...row.tools, scene: { scenes: [...shots, { id: 'theirs' }] } },
      updatedAt: Date.now() + 1,
    });
    await messageFromOtherTab();
    save('topics', { note: 'edited' });
    assert.deepEqual((await storedTools()).scene?.scenes, [...shots, { id: 'theirs' }]);
  });

  for (const order of ['in order', 'the other way round']) {
    it(`two messages at once, the reads ending ${order}: the second save counts`, async () => {
      const row = kv.get(settings.SETTINGS_TOOLS_SIDECAR_KEY) as { tools: Tools };
      const theirs = ['first', 'second'].map(id => [...shots, { id }]);
      const answers: Array<() => void> = [];
      const reads: Array<Promise<void>> = [];
      for (const [index, scenes] of theirs.entries()) {
        kv.set(settings.SETTINGS_TOOLS_SIDECAR_KEY, {
          ...row,
          tools: { ...row.tools, scene: { scenes } },
          updatedAt: Date.now() + 1 + index,
        });
        held = new Promise(resolve => answers.push(resolve));
        reads.push(messageFromOtherTab());
      }
      for (const index of order === 'in order' ? [0, 1] : [1, 0]) {
        answers[index]!();
        await reads[index];
      }
      held = null;
      const now = settings.loadSettingsCache().tools as unknown as Tools;
      assert.deepEqual(now.scene?.scenes, theirs[1]);
      // The next edit doesn't write the first save back.
      save('topics', { note: 'edited' });
      assert.deepEqual((await storedTools()).scene?.scenes, theirs[1]);
    });
  }

  // How it went is said: a Short that waits for another tab's Shots goes by it.
  const readAgain = () => storage.reloadBrowserStorageKeys(KEYS);

  it('says the settings were read', async () => {
    assert.equal(await readAgain(), 'read');
  });

  it('says one was changed here and isn’t stored yet, before the read or while it goes on', async () => {
    save('topics', { note: 'edited' });
    assert.equal(await readAgain(), 'kept here');
    await storage.flushBrowserStorageNow();
    assert.equal(await readAgain(), 'read');

    let answer = () => {};
    held = new Promise(resolve => (answer = resolve));
    const reading = readAgain();
    save('topics', { note: 'edited again' });
    // Stored by the time the read ends: what was read is from before it all the same.
    await storage.flushBrowserStorageNow();
    answer();
    assert.equal(await reading, 'kept here');
  });

  for (const row of KEYS.slice(0, 4)) {
    it(`says a settings row couldn’t be read (${row})`, async () => {
      unreadable = row;
      assert.equal(await readAgain(), 'unread');
    });
  }

  it('says a settings row couldn’t be saved from here, not that it couldn’t be read', async () => {
    unsavable = settings.SETTINGS_TOOLS_SIDECAR_KEY;
    save('topics', { note: 'edited' });
    await storage.flushBrowserStorageNow();
    assert.equal(await readAgain(), 'not saved');
    unreadable = settings.SETTINGS_CACHE_KEY;
    assert.equal(await readAgain(), 'not saved');
  });

  it('another thing that can’t be saved doesn’t count: the settings were read', async () => {
    unsavable = COMFYUI_GALLERY_KEY;
    storage.writeBrowserValue(COMFYUI_GALLERY_KEY, []);
    await storage.flushBrowserStorageNow();
    assert.ok(storage.getBrowserStorageHealth().lastError);
    assert.equal(await readAgain(), 'read');
  });
});
