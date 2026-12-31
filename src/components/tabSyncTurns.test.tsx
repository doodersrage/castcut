/**
 * What an open tab tells the others, and takes in from them, one after another: a save or a read
 * that never ends holds up nothing for good, a page that closes tells what waited, and a field not
 * saved yet keeps its words. The app's own code; the database (which can be held) and the channel
 * between the tabs are stand-ins.
 */
import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement, useEffect } from 'react';
import type { Root } from 'react-dom/client';
import type { TabSyncMessage } from '@/lib/storage/tab-sync';

const kv = new Map<string, unknown>();
/** What is asked of the database while this is set never ends. */
let stuck = false;
/** How what was read comes back: at once, unless a row says otherwise. */
const atOnce = <T,>(value: T): Promise<T> => Promise.resolve(value);
let reading = atOnce;
const noRead = () => Promise.reject(new Error('no read'));
/** Nothing can be saved while this is set. */
let refused = false;
const answer = async <T,>(run: () => T) => (stuck ? new Promise<T>(() => {}) : run());
mock.module('@/lib/app/db', {
  namedExports: {
    appDb: {
      kv: {
        get: (key: string) =>
          answer(() =>
            reading(kv.has(key) ? { key, value: structuredClone(kv.get(key)) } : undefined)
          ),
        put: ({ key, value }: { key: string; value: unknown }) =>
          answer(() => {
            if (refused) throw new Error('QuotaExceededError');
            kv.set(key, structuredClone(value));
          }),
        delete: (key: string) => answer(() => void kv.delete(key)),
        toArray: () => answer(() => [...kv].map(([key, value]) => ({ key, value }))),
      },
    },
  },
});
mock.module('@/lib/storage/auto-storage-sync', {
  namedExports: { scheduleAutoPushStorage() {}, cancelScheduledAutoPush() {} },
});

let told: TabSyncMessage[] = [];
let hear: (event: { data: TabSyncMessage }) => void = () => {};
class Channel {
  postMessage(message: TabSyncMessage) {
    told.push(message);
  }
  addEventListener(_: string, listener: typeof hear) {
    hear = listener;
  }
  removeEventListener() {}
}

let settings: typeof import('@/lib/settings/cache');
let scripts: typeof import('@/lib/day/scene-script-store-client');
let storage: typeof import('@/lib/storage/browser-storage');
let tabs: typeof import('@/lib/storage/tab-sync');
let useCachedSettings: typeof import('@/hooks/useCachedSettings').useCachedSettings;
let hold: typeof import('@/lib/app/page-hold');
let tray: typeof import('@/lib/app/system-tray-messages');
let TabSyncInit: typeof import('./TabSyncInit').default;
let root: Root;
let story: { toolSettings: Record<string, unknown>; updateToolSettings: (patch: object) => void };

/** Story's page, as far as its settings go. */
function Page() {
  const vm = useCachedSettings('roleplay', {} as never);
  useEffect(() => {
    story = vm as unknown as typeof story;
  });
  return createElement(TabSyncInit);
}

const wait = (ms: number) =>
  act(async () => void (await new Promise(done => setTimeout(done, ms))));
/** Longer than anything is waited for. */
const TOO_LONG = 4300;
const TOOLS = 'comfy-prompt-tool-settings-tools-v1';
let clock = Date.now();
const script = (name: string) => ({
  id: 'coffee',
  castId: 'mara',
  name,
  source: 'INT. KITCHEN - DAY\n\nMara pours coffee.\n',
  createdAt: 1,
  updatedAt: (clock += 10),
});
const names = () => scripts.loadSceneScriptStore().scripts.map(entry => entry.name);
const kinds = () => told.map(message => message.type);
const saveScript = (name: string) => scripts.applySceneScriptsPatch({ scripts: [script(name)] });
const saveNote = (note: string) => settings.saveToolSettings('topics', { note } as never);
const scriptComes = (name: string) =>
  hear({ data: { type: 'scripts-updated', changes: { scripts: [script(name)], removedAt: {} } } });
/** The other tab saves a note of its own, and says so. */
async function otherTabNotes(note: string) {
  const row = kv.get(TOOLS) as { tools: object };
  kv.set(TOOLS, { ...row, tools: { ...row.tools, topics: { note } }, updatedAt: Date.now() + 1 });
  await act(async () => hear({ data: { type: 'settings-updated' } }));
}
const notices = () => tray.getSystemTrayMessages().map(message => message.text);
const UNREAD =
  'A change from another tab couldn’t be read here. Copy any text you haven’t saved, then reload this tab before you edit.';
const note = () =>
  (settings.loadSettingsCache().tools as unknown as { topics?: { note?: string } }).topics?.note;

describe('open tabs tell and take in one after another', () => {
  before(async () => {
    const local = { getItem: () => null, setItem() {}, removeItem() {}, key: () => null, length: 0 };
    const view = Object.assign(new EventTarget(), {
      localStorage: local,
      HTMLIFrameElement: class {},
    });
    const page = Object.assign(new EventTarget(), {
      nodeType: 9,
      nodeName: '#document',
      defaultView: view,
      activeElement: null,
      visibilityState: 'visible',
      querySelector: () => null,
    });
    Object.assign(view, { window: view, document: page });
    Object.assign(globalThis, {
      window: view,
      document: page,
      BroadcastChannel: Channel,
      IS_REACT_ACT_ENVIRONMENT: true,
      fetch: async () => Response.json({ ok: true }),
    });
    settings = await import('@/lib/settings/cache');
    scripts = await import('@/lib/day/scene-script-store-client');
    storage = await import('@/lib/storage/browser-storage');
    tabs = await import('@/lib/storage/tab-sync');
    tray = await import('@/lib/app/system-tray-messages');
    hold = await import('@/lib/app/page-hold');
    ({ useCachedSettings } = await import('@/hooks/useCachedSettings'));
    TabSyncInit = (await import('./TabSyncInit')).default;
    const { createRoot } = await import('react-dom/client');
    root = createRoot(
      Object.assign(new EventTarget(), {
        nodeType: 1,
        nodeName: 'DIV',
        tagName: 'DIV',
        ownerDocument: page,
        namespaceURI: 'http://www.w3.org/1999/xhtml',
      }) as unknown as Element
    );
  });
  beforeEach(async () => {
    stuck = false;
    reading = atOnce;
    refused = false;
    await storage.initBrowserStorage();
    settings.saveToolSettings('roleplay', { userLine: 'Hello.' } as never);
    saveScript('Coffee');
    await act(async () => root.render(createElement(Page)));
    await wait(700);
    told = [];
  });
  afterEach(() => act(async () => root.render(null)));

  it('a read that never ends: the next changes are still taken in', async () => {
    stuck = true;
    await otherTabNotes('first');
    await wait(50);
    stuck = false;
    await otherTabNotes('second');
    await act(async () => scriptComes('Breakfast'));
    await wait(TOO_LONG);
    assert.equal(note(), 'second');
    assert.deepEqual(names(), ['Breakfast']);
    assert.deepEqual(notices(), [], 'made up for');
  });

  it('a script whose settings can’t be read waits for the next message, with one notice', async () => {
    reading = noRead;
    await act(async () => scriptComes('Breakfast'));
    await otherTabNotes('unread');
    await wait(50);
    assert.deepEqual(names(), ['Coffee'], 'not without its settings');
    assert.deepEqual(notices(), [UNREAD]);
    reading = atOnce;
    await otherTabNotes('read');
    await wait(50);
    assert.deepEqual(names(), ['Breakfast']);
    assert.equal(note(), 'read');
    assert.deepEqual(notices(), []);
  });

  it('a read that never ends, and no message after it: the notice says so', async () => {
    stuck = true;
    await act(async () => scriptComes('Breakfast'));
    await wait(TOO_LONG);
    assert.deepEqual(names(), ['Coffee']);
    assert.deepEqual(notices(), [UNREAD]);
    stuck = false;
    await otherTabNotes('after');
    await wait(50);
    assert.deepEqual(names(), ['Breakfast']);
    assert.deepEqual(notices(), []);
  });

  it('settings this tab couldn’t save: a script that comes waits, and the notice says so', async () => {
    refused = true;
    saveNote('mine');
    await wait(700);
    await act(async () => scriptComes('Breakfast'));
    await wait(50);
    assert.deepEqual(names(), ['Coffee'], 'not beside this tab’s old settings');
    assert.equal(note(), 'mine');
    assert.deepEqual(notices(), [UNREAD]);
    refused = false;
    await storage.flushBrowserStorageNow();
    await otherTabNotes('after');
    await wait(50);
    assert.deepEqual(names(), ['Breakfast']);
    assert.deepEqual(notices(), []);
  });

  it('while a run renders here, the notice asks for no reload before it is done', async () => {
    const letGo = hold.holdPage();
    reading = noRead;
    await act(async () => scriptComes('Breakfast'));
    await wait(50);
    letGo();
    assert.deepEqual(notices(), [
      'A change from another tab couldn’t be read here. Don’t edit here until the run is done. Then copy any text you haven’t saved and reload this tab.',
    ]);
    reading = atOnce;
    await otherTabNotes('after');
    await wait(50);
    assert.deepEqual(notices(), []);
  });

  it('a read that fails after a later one took everything in: no notice', async () => {
    const failLate: Array<(error: Error) => void> = [];
    reading = () => new Promise((_, fail) => void failLate.push(fail));
    await act(async () => scriptComes('Breakfast'));
    await wait(50);
    reading = atOnce;
    await otherTabNotes('second');
    await wait(TOO_LONG);
    assert.deepEqual(names(), ['Breakfast']);
    assert.deepEqual(notices(), []);
    assert.ok(failLate.length);
    for (const fail of failLate) fail(new Error('no read'));
    await wait(50);
    assert.deepEqual(notices(), []);
  });

  it('a script that comes during a read goes in with the settings saved with it', async () => {
    let goOn = () => {};
    const gate = new Promise<void>(done => (goOn = done));
    reading = async value => gate.then(() => value);
    await otherTabNotes('first');
    await wait(50);
    reading = atOnce;
    const notesThen: unknown[] = [];
    const seen = () => void notesThen.push(note());
    window.addEventListener('castcut-scene-scripts-changed', seen);
    await otherTabNotes('with the script');
    await act(async () => scriptComes('Breakfast'));
    goOn();
    await wait(50);
    window.removeEventListener('castcut-scene-scripts-changed', seen);
    assert.deepEqual(names(), ['Breakfast']);
    assert.deepEqual(notesThen, ['with the script']);
  });

  it('a script’s save that never ends: both are told in the end, the script first', async () => {
    stuck = true;
    saveScript('Tea');
    await wait(50);
    stuck = false;
    saveNote('mine');
    await wait(100);
    assert.deepEqual(kinds(), [], 'it waits for the script first');
    await wait(TOO_LONG);
    assert.deepEqual(kinds(), ['scripts-updated', 'settings-updated']);
  });

  it('nothing can be saved: both are told all the same, the script first', async () => {
    refused = true;
    saveScript('Tea');
    saveNote('mine');
    await wait(100);
    assert.deepEqual(kinds(), ['scripts-updated', 'settings-updated']);
  });

  it('the page closes while the settings wait: told at once, and once', async () => {
    let saved = () => {};
    tabs.broadcastScripts(new Promise<void>(done => (saved = done)), {});
    tabs.broadcastSettings();
    assert.deepEqual(kinds(), []);
    window.dispatchEvent(new Event('pagehide'));
    assert.deepEqual(kinds(), ['scripts-updated', 'settings-updated']);
    saved();
    await wait(10);
    assert.equal(told.length, 2);
  });

  it('no script waiting: the settings are told in the same turn', () => {
    tabs.broadcastSettings();
    assert.deepEqual(kinds(), ['settings-updated']);
  });

  for (const first of ['settings', 'script'] as const)
    it(`saved together, the ${first} first: the script is told first`, async () => {
      const save = [() => saveNote('both'), () => saveScript('Late tea')];
      for (const run of first === 'settings' ? save : save.reverse()) run();
      await wait(100);
      assert.deepEqual(kinds(), ['scripts-updated', 'settings-updated']);
    });

  it('words typed on Story, not saved yet, stay when a script comes', async () => {
    const words = 'Hello, are you there?';
    await act(async () => {
      story.updateToolSettings({ userLine: words });
      const stored = settings.loadSettingsCache().tools as { roleplay?: { userLine?: string } };
      assert.equal(stored.roleplay?.userLine, 'Hello.', 'not saved yet');
      scriptComes('Supper');
    });
    await wait(1200);
    assert.deepEqual(names(), ['Supper']);
    assert.equal(story.toolSettings.userLine, words);
    const row = kv.get(TOOLS) as { tools: { roleplay: { userLine: string } } };
    assert.equal(row.tools.roleplay.userLine, words);
  });
});
