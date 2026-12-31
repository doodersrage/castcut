/**
 * #642: the first save the browser refuses shows one notice, with Retry and Export backup; it goes
 * once saving works again. The stores here fail on command: nothing fills a real one.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

const stored = new Map<string, unknown>();
let idbFails = false;
let localFails = false;
let hasDb = true;
let puts = 0;
const db = {
  kv: {
    get: async (key: string) => (stored.has(key) ? { key, value: stored.get(key) } : undefined),
    put: async ({ key, value }: { key: string; value: unknown }) => {
      puts += 1;
      if (idbFails) throw new Error('quota exceeded');
      stored.set(key, value);
    },
    delete: async (key: string) => void stored.delete(key),
    toArray: async () => [...stored].map(([key, value]) => ({ key, value })),
    clear: async () => stored.clear(),
  },
};
mock.module('./db', {
  namedExports: {
    get appDb() {
      return hasDb ? db : null;
    },
  },
});
const download = mock.fn();
mock.module('../storage/studio-backup', { namedExports: { downloadStudioBackup: download } });

const local = new Map<string, string>();
const realWindow = globalThis.window;
let storage: typeof import('../storage/browser-storage');
let tray: typeof import('./system-tray-messages');
let stop = () => {};

async function start() {
  storage = await import('../storage/browser-storage');
  tray = await import('./system-tray-messages');
  const { startSaveFailedNotice } = await import('./save-failed-notice');
  storage.resetBrowserStorageCache();
  await storage.initBrowserStorage();
  stop = startSaveFailedNotice();
}
beforeEach(() => {
  stored.clear();
  local.clear();
  idbFails = localFails = false;
  hasDb = true;
  puts = 0;
  download.mock.resetCalls();
  const target = new EventTarget();
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: Object.assign(target, {
      localStorage: {
        getItem: (key: string) => local.get(key) ?? null,
        setItem: (key: string, value: string) => {
          if (localFails) throw new Error('quota exceeded');
          local.set(key, value);
        },
        removeItem: (key: string) => local.delete(key),
        key: (index: number) => [...local.keys()][index] ?? null,
        get length() {
          return local.size;
        },
      },
      setTimeout,
      clearTimeout,
    }),
  });
});
afterEach(() => {
  stop();
  tray.clearSystemTrayMessages();
  Object.defineProperty(globalThis, 'window', { configurable: true, value: realWindow });
});

const save = async (key: string, value: unknown) => {
  storage.writeBrowserValue(key, value);
  await storage.flushBrowserStorageNow();
};
const notices = () => tray.getSystemTrayMessages();
const press = async (label: string) => {
  notices()[0]!
    .buttons!.find(button => button.label === label)!
    .onClick();
  for (let i = 0; i < 20; i += 1) await new Promise(resolve => setImmediate(resolve));
};

describe('the notice for a save the browser refused', () => {
  it('shows once for a failed IndexedDB write, however many follow, and goes when saving works', async () => {
    await start();
    await save('a', 1);
    assert.deepEqual(notices(), []);
    idbFails = true;
    await save('a', 2);
    await save('b', 1);
    await save('a', 3);
    assert.equal(notices().length, 1);
    const { id, tone, sticky, buttons } = notices()[0]!;
    assert.deepEqual([tone, sticky], ['danger', true]);
    assert.deepEqual(buttons?.map(button => button.label), ['Retry', 'Export backup']);
    assert.equal(storage.getBrowserStorageHealth().lastError, 'quota exceeded');

    // Dismissed: the next failure of the same spell doesn't bring it back.
    tray.dismissSystemTrayMessage(id);
    await save('b', 2);
    assert.equal(notices().length, 0);

    idbFails = false;
    await save('c', 1);
    assert.deepEqual([stored.get('a'), stored.get('b')], [3, 2]);
    assert.equal(storage.getBrowserStorageHealth().lastError, null);

    // A new spell has its own notice, and it clears by itself.
    idbFails = true;
    await save('a', 4);
    assert.equal(notices().length, 1);
    idbFails = false;
    await save('a', 5);
    assert.equal(notices().length, 0);
  });

  it('stays while one of several keys is still not saved', async () => {
    await start();
    const put = db.kv.put;
    db.kv.put = async record => {
      if (record.key === 'big') throw new Error('quota exceeded');
      return put(record);
    };
    try {
      await save('big', 1);
      await save('small', 1);
      assert.equal(notices().length, 1);
      assert.equal(storage.getBrowserStorageHealth().lastError, 'quota exceeded');
    } finally {
      db.kv.put = put;
    }
  });

  it('Retry saves what was refused; refused again, it says so and stays one notice', async () => {
    await start();
    idbFails = true;
    await save('a', 1);
    const first = notices()[0]!.text;
    const before = puts;
    await press('Retry');
    assert.ok(puts > before);
    assert.equal(notices().length, 1);
    assert.notEqual(notices()[0]!.text, first);
    idbFails = false;
    await press('Retry');
    assert.equal(stored.get('a'), 1);
    assert.equal(notices().length, 0);
  });

  it('Export backup downloads one and leaves the notice', async () => {
    await start();
    idbFails = true;
    await save('a', 1);
    await press('Export backup');
    assert.equal(download.mock.callCount(), 1);
    assert.equal(notices().length, 1);
  });

  it('shows for a failure from before it was listening', async () => {
    await start();
    stop();
    idbFails = true;
    await save('a', 1);
    const { startSaveFailedNotice } = await import('./save-failed-notice');
    stop = startSaveFailedNotice();
    assert.equal(notices().length, 1);
  });

  it('covers a failed localStorage copy: the only one, without IndexedDB', async () => {
    hasDb = false;
    await start();
    localFails = true;
    await save('a', 1);
    await save('a', 2);
    assert.equal(notices().length, 1);
    localFails = false;
    await save('b', 1);
    assert.equal(local.get('a'), '2');
    assert.equal(notices().length, 0);
  });

  it('covers a failed localStorage copy the next load prefers over IndexedDB’s', async () => {
    await start();
    const key = 'comfy-session-lora-prefs-v1';
    await save(key, { sessionActiveLoraIdsByModel: { zit: ['old'] } });
    localFails = true;
    await save(key, { sessionActiveLoraIdsByModel: { zit: ['new'] } });
    assert.equal(notices().length, 1);
    localFails = false;
    await save('other', 1);
    assert.match(local.get(key) ?? '', /new/);
    assert.equal(notices().length, 0);
  });

  it('says nothing on load when localStorage is full and holds no older copy', async () => {
    const key = 'comfy-session-lora-prefs-v1';
    stored.set(key, { sessionActiveLoraIdsByModel: { zit: ['kept'] } });
    localFails = true;
    await start();
    assert.equal(notices().length, 0);
    assert.deepEqual(stored.get(key), { sessionActiveLoraIdsByModel: { zit: ['kept'] } });
  });

  it('shows with Activity notifications off, and four newer notices don’t push it out', async () => {
    await start();
    tray.rememberToastPreference(false);
    await storage.flushBrowserStorageNow();
    idbFails = true;
    await save('a', 1);
    assert.equal(notices().length, 1);
    tray.rememberToastPreference(true);
    for (const text of ['one', 'two', 'three', 'four']) tray.pushSystemTrayMessage({ text });
    assert.ok(notices().some(notice => notice.buttons));
  });

  it('says nothing when only the spare localStorage copy fails: IndexedDB has the save', async () => {
    await start();
    localFails = true;
    await save('a', 1);
    assert.equal(stored.get('a'), 1);
    assert.equal(notices().length, 0);
  });

  describe('an edit the last page lost (#693)', () => {
    const TOOLS = 'comfy-prompt-tool-settings-tools-v1';
    const load = async (storedAt: number, journal: object) => {
      stored.set(TOOLS, { updatedAt: storedAt, tools: { scene: { a: 1 } } });
      local.set('castcut-unsaved-writes-v1:x', JSON.stringify({ at: 2, writes: [], ...journal }));
      await start();
      return notices().map(({ text, sticky, buttons }) => ({ text, sticky, buttons }));
    };
    const tooLarge = { tooLarge: [{ key: TOOLS, updatedAt: 2, tools: ['scene', 'filmGuide'] }] };
    const edited = (a: number) => ({
      writes: [
        { key: TOOLS, toolsEdit: { updatedAt: 2, base: 1, tools: { scene: { set: { a } } } } },
      ],
    });

    it('is said once, by its page, and stays when a save works', async () => {
      const [notice, ...more] = await load(1, tooLarge);
      assert.deepEqual(more, []);
      assert.equal(
        notice!.text,
        'Your last change in Shot wasn’t saved before the page closed. It was too large to keep a copy of.'
      );
      assert.equal(notice!.sticky, true);
      assert.equal(notice!.buttons, undefined);
      await save('a', 1);
      assert.equal(notices().length, 1);
      // A save that fails now matters more.
      idbFails = true;
      await save('a', 2);
      assert.equal(notices().length, 1);
      assert.ok(notices()[0]!.buttons);
    });

    it('says when another tab saved newer settings', async () => {
      const [notice] = await load(9, edited(5));
      assert.equal(
        notice!.text,
        'Your last change in Shot wasn’t saved before the page closed. Another tab or window saved newer settings.'
      );
    });

    it('says nothing when the stored settings have it, or it was put back', async () => {
      assert.deepEqual(await load(9, edited(1)), []);
      stop();
      assert.deepEqual(await load(2, tooLarge), []);
      stop();
      assert.deepEqual(await load(1, edited(5)), []);
    });
  });
});
