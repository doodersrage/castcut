/**
 * #722, #715: a save made before the saved work has loaded, or after it couldn't be read, was
 * built from nothing and replaced it. The real stores over a stand-in database whose reads wait or
 * fail on command, and a stand-in server.
 */
import assert from 'node:assert/strict';
import { after, beforeEach, describe, it, mock } from 'node:test';
import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery-entry';
import { installSyncTestBrowser, settleSync } from './sync-test-browser';

const kv = new Map<string, unknown>();
const table = new Map<string, ComfyGalleryEntry>();
let waits: Promise<void> | null = null;
let fails: (read: string) => boolean = () => false;
const read = async <T>(name: string, value: () => T): Promise<T> => {
  if (name !== 'gallery') await waits;
  if (fails(name)) throw new Error('UnknownError');
  return value();
};
const rows = () => ({
  toArray: () => read('gallery', () => [...table.values()]),
  first: () => read('gallery', () => [...table.values()][0]),
  limit: rows,
});
mock.module('../app/db', {
  namedExports: {
    appDb: {
      kv: {
        get: (key: string) =>
          read(key, () => (kv.has(key) ? { key, value: structuredClone(kv.get(key)) } : undefined)),
        put: async ({ key, value }: { key: string; value: unknown }) =>
          void kv.set(key, structuredClone(value)),
        delete: async (key: string) => void kv.delete(key),
        toArray: () =>
          read('all', () => [...kv].map(([key, value]) => ({ key, value: structuredClone(value) }))),
      },
      galleryEntries: {
        orderBy: () => ({ reverse: rows }),
        bulkPut: async (list: ComfyGalleryEntry[]) => {
          for (const entry of list) table.set(entry.id, entry);
        },
        bulkDelete: async (ids: string[]) => ids.forEach(id => table.delete(id)),
        clear: async () => table.clear(),
      },
      transaction: async (_mode: string, _table: unknown, run: () => Promise<void>) => run(),
    },
  },
});

type Row = { id: string };
const ids = (list: unknown) => ((list as Row[] | undefined) ?? []).map(item => item.id).sort();
const stored = <T>(key: string) => kv.get(key) as T;

describe('saved work that isn’t loaded, or couldn’t be read', async () => {
  const server = installSyncTestBrowser();
  const sent: unknown[] = [];
  Object.defineProperty(globalThis, 'BroadcastChannel', {
    configurable: true,
    value: class {
      postMessage(message: unknown) {
        sent.push(message);
      }
      addEventListener() {}
      removeEventListener() {}
      close() {}
    },
  });
  const storage = await import('./browser-storage');
  const settings = await import('../settings/cache');
  const os = await import('../character/os');
  const scripts = await import('../day/scene-script-store-client');
  const history = await import('../prompt/history');
  const comfy = await import('../comfyui/settings');
  const polls = await import('../gallery/pending-polls');
  const { autoPullStorageIfEmpty, applyStorageMerge } = await import('./auto-storage-sync');
  const push = await import('../settings/push-flush');
  after(() => server.restore());

  const CAST = 'comfy-prompt-characters-v1';
  const SCRIPTS = 'castcut-scene-scripts-v1';
  const HISTORY = 'comfy-prompt-tool-history-v1';
  const COMFY = 'comfyui-settings-v4';
  const POLLS = 'comfy-gallery-pending-polls-v1';

  const cast = (id: string, extra = {}) =>
    ({ id, name: id, version: 1, updatedAt: Date.now(), ...extra }) as never;
  const script = (id: string) =>
    ({ id, castId: 'a', name: id, source: 'INT. A - DAY\n\nX.', updatedAt: Date.now() }) as never;
  const said = (id: string) => ({ id, tool: 'topics', prompt: id, createdAt: 1 }) as never;
  /** The next page of this browser. */
  const page = (mirrors: 'kept' | 'gone') => {
    storage.resetBrowserStorageCache();
    settings.invalidateSettingsCache();
    push.markSettingsNotSyncedWithServer();
    if (mirrors === 'gone') window.localStorage.clear();
  };
  const everything = () => ({
    cast: ids(stored<{ characters: Row[] }>(CAST)?.characters),
    scripts: ids(stored<{ scripts: Row[] }>(SCRIPTS)?.scripts),
    history: ids(stored(HISTORY)),
    comfyUrl: stored<{ apiUrl?: string }>(COMFY)?.apiUrl,
    shots: ids(
      stored<{ tools: { scene?: { scenes?: Row[] } } }>(settings.SETTINGS_TOOLS_SIDECAR_KEY)?.tools
        ?.scene?.scenes
    ),
    jobs: (stored<Array<{ promptId: string }>>(POLLS) ?? []).map(item => item.promptId),
  });
  const SEEDED = {
    cast: ['a', 'b'],
    scripts: ['s1', 's2'],
    history: ['h1', 'h2'],
    comfyUrl: 'http://10.0.0.9:8188',
    shots: ['one', 'two'],
    jobs: ['running'],
  };
  /** An edit of every kind, as the screens make them. */
  const edits: Record<string, () => void> = {
    cast: () => os.upsertCharacter(cast('new')),
    scripts: () =>
      void scripts.applySceneScriptsPatch({
        scripts: [
          ...((scripts.loadSceneScriptStore() as unknown as { scripts?: never[] }).scripts ?? []),
          script('s3'),
        ],
      } as never),
    history: () =>
      history.savePromptHistoryStore([said('h3'), ...history.loadPromptHistoryStore()]),
    comfy: () => comfy.saveComfyUiSettings({ ...comfy.loadComfyUiSettings() }),
    settings: () => settings.saveToolSettings('topics', { note: 'edited' } as never),
    jobs: () => polls.forgetPendingGalleryPoll('running'),
  };
  const editAll = () => Object.values(edits).forEach(edit => edit());

  beforeEach(async () => {
    waits = null;
    fails = () => false;
    kv.clear();
    table.clear();
    server.store.clear();
    page('gone');
    await storage.initBrowserStorage();
    os.saveCharacters([cast('a'), cast('b')]);
    scripts.applySceneScriptsPatch({ scripts: [script('s1'), script('s2')] } as never);
    history.savePromptHistoryStore([said('h1'), said('h2')]);
    comfy.saveComfyUiSettings({ ...comfy.loadComfyUiSettings(), apiUrl: SEEDED.comfyUrl });
    settings.saveToolSettings('scene', { scenes: [{ id: 'one' }, { id: 'two' }] } as never);
    polls.rememberPendingGalleryPoll('running');
    await storage.flushBrowserStorageNow();
    await settleSync();
    assert.deepEqual(everything(), SEEDED);
    server.posts.length = 0;
    sent.length = 0;
  });

  for (const mirrors of ['kept', 'gone'] as const) {
    describe(`a save before the saved work has loaded (localStorage copies ${mirrors})`, () => {
      const early = async (edit: () => void) => {
        page(mirrors);
        let answer = () => {};
        waits = new Promise(resolve => (answer = resolve));
        const loading = storage.initBrowserStorage();
        edit();
        // Longer than a save waits before it is written.
        await new Promise(resolve => setTimeout(resolve, 450));
        assert.deepEqual(everything(), SEEDED, 'nothing written while it loads');
        answer();
        await loading;
        await settleSync();
        await storage.flushBrowserStorageNow();
      };
      it('Cast: the others stay, the new one is added', async () => {
        await early(edits.cast!);
        assert.deepEqual(everything(), { ...SEEDED, cast: ['a', 'b', 'new'] });
      });
      it('scripts', async () => {
        await early(edits.scripts!);
        assert.deepEqual(everything(), { ...SEEDED, scripts: ['s1', 's2', 's3'] });
      });
      it('prompt history', async () => {
        await early(edits.history!);
        assert.deepEqual(everything(), { ...SEEDED, history: ['h1', 'h2', 'h3'] });
      });
      it('ComfyUI settings: the address stays, the changed field is taken', async () => {
        await early(() =>
          comfy.saveComfyUiSettings({ ...comfy.loadComfyUiSettings(), useServerDefaults: false })
        );
        assert.equal(everything().comfyUrl, SEEDED.comfyUrl);
        assert.equal(stored<{ useServerDefaults: boolean }>(COMFY).useServerDefaults, false);
      });
      it('settings (Shots, Story)', async () => {
        await early(edits.settings!);
        assert.deepEqual(everything(), SEEDED);
      });
      it('jobs in progress', async () => {
        await early(() => polls.rememberPendingGalleryPoll('second'));
        assert.deepEqual(everything().jobs.sort(), ['running', 'second']);
      });
      it('the page closes first: the next one puts the edit onto what is stored', async () => {
        page(mirrors);
        waits = new Promise(() => {});
        void storage.initBrowserStorage();
        edits.scripts!();
        server.dispatch('pagehide');
        waits = null;
        page('kept');
        await storage.initBrowserStorage();
        await storage.flushBrowserStorageNow();
        assert.deepEqual(everything(), { ...SEEDED, scripts: ['s1', 's2', 's3'] });
      });
    });
  }

  it('one quick read fails and the full one works: all is read', async () => {
    page('gone');
    fails = name => name === settings.SETTINGS_TOOLS_SIDECAR_KEY;
    await storage.initBrowserStorage();
    assert.equal(storage.isSavedWorkUnread(), false);
    editAll();
    await storage.flushBrowserStorageNow();
    assert.deepEqual(everything().shots, SEEDED.shots);
    assert.deepEqual(everything().scripts, ['s1', 's2', 's3']);
  });

  it('a stored value that isn’t the list it should be is not replaced by an unsaved copy, and it is said', async () => {
    // A tab that closed before its write landed.
    history.savePromptHistoryStore([said('h3'), ...history.loadPromptHistoryStore()]);
    server.dispatch('pagehide');
    kv.set(HISTORY, 'broken');
    page('kept');
    await storage.initBrowserStorage();
    await storage.flushBrowserStorageNow();
    assert.equal(kv.get(HISTORY), 'broken');
    assert.equal(storage.getBrowserStorageHealth().editsLeftOut, 1);
    // Whole again later, with an entry of its own: the unsaved one joins it.
    kv.set(HISTORY, [said('h4')]);
    page('kept');
    await storage.initBrowserStorage();
    await storage.flushBrowserStorageNow();
    assert.deepEqual(ids(stored(HISTORY)), ['h1', 'h2', 'h3', 'h4']);
    assert.equal(storage.getBrowserStorageHealth().editsLeftOut, 0);

    // The same for a save made while the page loads.
    kv.set(HISTORY, 'broken');
    page('gone');
    const loading = storage.initBrowserStorage();
    history.savePromptHistoryStore([said('h5')]);
    await loading;
    await storage.flushBrowserStorageNow();
    assert.equal(kv.get(HISTORY), 'broken');
    assert.equal(storage.getBrowserStorageHealth().editsLeftOut, 1);
  });

  describe('the saved work couldn’t be read', () => {
    const unread = async (before?: () => void) => {
      page('kept');
      fails = () => true;
      const loading = storage.initBrowserStorage();
      before?.();
      await loading;
      fails = () => false;
      assert.equal(storage.isSavedWorkUnread(), true);
      assert.equal(storage.isSavedWorkLoaded(), false);
    };
    /** Everything is there on the next page too: nothing waited in localStorage. */
    const nextPageHas = async (what: Partial<typeof SEEDED>) => {
      page('kept');
      await storage.initBrowserStorage();
      await storage.flushBrowserStorageNow();
      assert.deepEqual(everything(), { ...SEEDED, ...what });
    };

    for (const kind of Object.keys(edits)) {
      it(`no save of ${kind}, before or after the read failed; and it is counted`, async () => {
        await unread(edits[kind]);
        edits[kind]!();
        await storage.flushBrowserStorageNow();
        assert.deepEqual(everything(), SEEDED);
        assert.ok(storage.getBrowserStorageHealth().refusedSaves > 0);
        await nextPageHas({});
      });
    }

    const journals = () =>
      Array.from({ length: window.localStorage.length }, (_, i) => window.localStorage.key(i)!).filter(
        key => key.startsWith(storage.UNSAVED_JOURNAL_PREFIX)
      );
    it('what a tab closed too early left unsaved is still there, and goes in once it can be read', async () => {
      // That tab: a script added, the tab closed before the write.
      edits.scripts!();
      server.dispatch('pagehide');
      kv.set(SCRIPTS, { ...stored<object>(SCRIPTS), scripts: [script('s1'), script('s2')] });
      assert.equal(journals().length, 1);
      await unread(edits.cast);
      editAll();
      await storage.flushBrowserStorageNow();
      server.dispatch('pagehide');
      assert.equal(journals().length, 1);
      await nextPageHas({ scripts: ['s1', 's2', 's3'] });
    });

    it('an edit journaled while the page loaded is kept when the read then fails', async () => {
      await unread(() => {
        edits.scripts!();
        server.dispatch('pagehide');
      });
      await storage.flushBrowserStorageNow();
      server.dispatch('pagehide');
      assert.equal(journals().length, 1);
      await nextPageHas({ scripts: ['s1', 's2', 's3'] });
    });

    it('leaving the page writes nothing here, and sends nothing', async () => {
      await unread();
      editAll();
      push.markSettingsSyncedWithServer();
      server.dispatch('pagehide');
      await settleSync();
      assert.deepEqual(server.posts, []);
      assert.deepEqual(everything(), SEEDED);
      await nextPageHas({});
    });

    it('the startup sync neither sends nor takes anything', async () => {
      server.store.set('prompt-history', [said('server')]);
      await unread();
      assert.equal((await autoPullStorageIfEmpty()).skipped, true);
      editAll();
      await settleSync();
      assert.deepEqual(server.posts, []);
      assert.equal(push.isSettingsSyncedWithServer(), false);
      assert.deepEqual(everything(), SEEDED);
    });

    it('other tabs hear nothing from it, and their messages don’t end the state halfway', async () => {
      await unread();
      sent.length = 0;
      editAll();
      await settleSync();
      assert.deepEqual(sent, []);
      await storage.reloadBrowserStorageKeys([CAST, settings.SETTINGS_TOOLS_SIDECAR_KEY]);
      assert.equal(storage.isSavedWorkUnread(), true);
      edits.cast!();
      await storage.flushBrowserStorageNow();
      assert.deepEqual(everything(), SEEDED);
    });

    it('no new render starts, and the jobs of before are found after the reload', async () => {
      await unread();
      const { postComfyUiPrompt } = await import('../comfyui/queue-request');
      const { startClipExtend } = await import('../clip/extend');
      const { runClipJob } = await import('../clip/clip-jobs-tracker');
      const { askServerRun } = await import('../day/run-patches-client');
      const { assembleFilmBlob } = await import('../video/assemble');
      const { diffusersEngineAdapter } = await import('../engine/diffusers-adapter');
      const why = /Reload the page first/;
      await assert.rejects(postComfyUiPrompt({}), why);
      await assert.rejects(startClipExtend({} as never), why);
      await assert.rejects(runClipJob({} as never), why);
      await assert.rejects(assembleFilmBlob([{} as never]), why);
      await assert.rejects(diffusersEngineAdapter.postPrompt({}), why);
      assert.match((await askServerRun('run', 'start')) ?? '', why);
      // A job that ends now is let go of on this page only.
      polls.forgetPendingGalleryPoll('running');
      await nextPageHas({});
      assert.deepEqual(
        polls.listPendingGalleryPollMeta().map(item => item.promptId),
        ['running']
      );
    });

    it('a backup can’t be made from it', async () => {
      await unread();
      const { downloadStudioBackup } = await import('./studio-backup');
      assert.throws(() => downloadStudioBackup(), /Reload the page first/);
    });

    it('“Reset local data” still clears this browser', async () => {
      await unread();
      const { clearAllLocalPromptData, registerLocalDataReset } = await import('./local-data-reset');
      // As Play does (play/features.ts).
      registerLocalDataReset('scene-scripts', {
        keys: [SCRIPTS],
        clear: scripts.clearLocalSceneScripts,
      });
      clearAllLocalPromptData();
      await storage.flushBrowserStorageNow();
      await settleSync();
      const now = everything();
      assert.deepEqual([now.history, now.shots, now.scripts], [[], [], []]);
      assert.notEqual(now.comfyUrl, SEEDED.comfyUrl);
      assert.deepEqual(server.posts, []);
    });

    it('restoring a backup still works', async () => {
      const { exportStudioBackup, importStudioBackup, registerBackupSettingsContributor } =
        await import('./studio-backup');
      registerBackupSettingsContributor('scene-scripts', scripts.settingsWithSceneScripts);
      const backup = structuredClone(exportStudioBackup());
      kv.clear();
      await unread();
      importStudioBackup(backup);
      await storage.flushBrowserStorageNow();
      // Jobs in progress aren't in a backup; scripts are in its settings until a page takes them.
      assert.deepEqual(everything(), { ...SEEDED, scripts: [], jobs: [] });
      const kept = () => settings.loadSettingsCache().tools?.scene as never;
      assert.equal(scripts.adoptLegacySceneScripts(kept()), false);
      page('gone');
      await storage.initBrowserStorage();
      assert.equal(scripts.adoptLegacySceneScripts(kept()), true);
      await storage.flushBrowserStorageNow();
      assert.deepEqual(everything().scripts, SEEDED.scripts);
    });

    it('taking the server’s copy still works', async () => {
      server.store.set('prompt-history', [said('server')]);
      server.store.set('settings-cache', {
        shared: {},
        tools: { scene: { scenes: [{ id: 'theirs' }] } },
        updatedAt: Date.now() + 1000,
      });
      await unread();
      await applyStorageMerge({ 'prompt-history': 'server', 'settings-cache': 'server' });
      await storage.flushBrowserStorageNow();
      assert.deepEqual(everything().history, ['server']);
      assert.deepEqual(everything().shots, ['theirs']);
      assert.deepEqual(everything().cast, SEEDED.cast);
    });
  });
});
