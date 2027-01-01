/**
 * A Short that is put away (another Cast is open), changed in two tabs of one browser: both see
 * its card changed, and both write it into its script about 1.5 seconds later. The second asks
 * the server first and may get the first one's script before the first one's message: held with
 * its own old Shots, a scene the first had made for a card was made once more.
 *
 * As in shortInTwoTabs.test.tsx the two tabs are one page opened twice, one after the other: the
 * first one's saves, requests and messages are given to the second in the order each row names.
 * The database is a map, a read after the saves begun before it; the server keeps the newest.
 *
 * Not here: a request that reaches the server before the save it goes with has begun. The app
 * begins the save first, in the same step.
 */
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement, useEffect } from 'react';
import type { Root } from 'react-dom/client';
import type { DaySlot } from '@/lib/day/planner';
import type { DayToolCache } from '@/lib/play/settings';
import type { SavedScript } from '@/lib/day/scene-scripts';
import { COMFYUI_GALLERY_KEY } from '@/lib/gallery/comfyui-gallery-storage-meta';
import type { TabSyncMessage } from '@/lib/storage/tab-sync';

const router = { push() {}, replace() {}, prefetch() {} };
mock.module('next/navigation', {
  namedExports: {
    useRouter: () => router,
    usePathname: () => '/day',
    useSearchParams: () => new URLSearchParams(),
  },
});

/** The browser's database, one for both tabs: saves one after another, a read after those before it. */
let kv = new Map<string, unknown>();
let saving: Promise<unknown> = Promise.resolve();
const answers = () => new Promise(done => setTimeout(done, 1));
const saveInTurn = (run: () => void) => (saving = saving.then(answers).then(run));
const read = <T,>(run: () => T) => saving.then(answers).then(run);
/** The next read of the Shots ends this late: `Infinity`, never. */
let late = 0;
/** What the database refuses to save. */
let refused = '';
/** The server: its scripts, how late it answers, and what is done as it is asked for one. */
let server = new Map<string, SavedScript>();
let answersAfter = 1;
let asAsked = () => {};
let asked = 0;
const keepThere = (given: SavedScript) => {
  if ((server.get(given.id)?.updatedAt ?? 0) <= given.updatedAt)
    server.set(given.id, structuredClone(given));
};
/** What a minute takes here. */
let minute = 60_000;
/** And half of one: how soon a Short that waits is asked for again. */
let halfMinute = 30_000;
type Row = { key: string; value: unknown };
/** What the tab that is open does that the other can see, in order: saves and messages. */
type Seen = { at: number; row?: Row; said?: TabSyncMessage; posted?: SavedScript };
let seen: Seen[] = [];
const store = (row: Row) => saveInTurn(() => void kv.set(row.key, row.value));
mock.module('@/lib/app/db', {
  namedExports: {
    appDb: {
      kv: {
        get: (key: string) => {
          if (late && key === TOOLS) {
            const [ms, was] = [late, structuredClone(kv.get(key))];
            late = 0;
            if (ms === Infinity) return new Promise(() => {});
            return new Promise(done => setTimeout(() => done({ key, value: was }), ms));
          }
          return read(() =>
            kv.has(key) ? { key, value: structuredClone(kv.get(key)) } : undefined
          );
        },
        put: (row: Row) => {
          if (row.key === refused) return Promise.reject(new Error('QuotaExceededError'));
          const copy = structuredClone(row);
          seen.push({ at: Date.now(), row: copy });
          return store(copy);
        },
        delete: (key: string) => saveInTurn(() => void kv.delete(key)),
        toArray: () =>
          read(() => [...kv].map(([key, value]) => ({ key, value: structuredClone(value) }))),
        clear: () => saveInTurn(() => kv.clear()),
      },
    },
  },
});

let play: typeof import('@/lib/play/settings');
let cache: typeof import('@/lib/settings/cache');
let scripts: typeof import('@/lib/day/scene-script-store-client');
let links: typeof import('@/lib/day/scene-links');
let os: typeof import('@/lib/character/os');
let tray: typeof import('@/lib/app/system-tray-messages');
let storage: typeof import('@/lib/storage/browser-storage');
let sync: typeof import('@/lib/storage/auto-storage-sync');
let useSync: typeof import('../useDayShortSync').useDayShortSync;
let Watcher: typeof import('@/components/play/ShortScriptWatcher').default;
let TabSync: typeof import('@/components/TabSyncInit').default;
type ShortHook =
  typeof import('@/hooks/useDayPlannerToolOrchestration').useDayPlannerToolOrchestration;
let useShort: ShortHook;
let createRoot: typeof import('react-dom/client').createRoot;
let roots: Root[] = [];
let short: ReturnType<ShortHook>;
let channel: BroadcastChannel;
/** The app's own too: an open one keeps this process going. */
const channels: BroadcastChannel[] = [];

function ShortPage() {
  const vm = useShort('day');
  const link = links.normalizeDayShortLink(vm.toolSettings.shortLink);
  useSync({
    character: vm.character,
    toolSettings: vm.toolSettings,
    slots: vm.slots,
    stills: vm.stills,
    link,
    updateDay: vm.updateToolSettings,
  } as never);
  useEffect(() => {
    short = vm;
  });
  return null;
}

const MARA = 'mara';
const TOOLS = 'comfy-prompt-tool-settings-tools-v1';
const settingsOf = (tool: 'scene' | 'day') =>
  tool === 'scene'
    ? cache.loadToolSettings('scene', play.DEFAULT_SCENE_TOOL_CACHE)
    : cache.loadToolSettings('day', play.DEFAULT_DAY_TOOL_CACHE);

/** Real time, in small steps: one long act would hold the page's renders back. */
async function pass(ms: number, look: () => void = () => {}) {
  const until = performance.now() + ms;
  do {
    await act(async () => {
      await new Promise(done =>
        setTimeout(done, Math.min(5, Math.max(1, until - performance.now())))
      );
    });
    look();
  } while (performance.now() < until);
}

function installBrowser() {
  const kept = new Map<string, string>();
  const local = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, String(value)),
    removeItem: (key: string) => void kept.delete(key),
    clear: () => kept.clear(),
    key: (index: number) => [...kept.keys()][index] ?? null,
    get length() {
      return kept.size;
    },
  };
  const view = Object.assign(new EventTarget(), {
    localStorage: local,
    sessionStorage: { ...local, getItem: () => null, setItem: () => undefined },
    location: { pathname: '/day', search: '', href: 'http://localhost/day' },
    navigator,
    HTMLIFrameElement: class {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout: (run: () => void, ms = 0) =>
      setTimeout(run, ms === 60_000 ? minute : ms === 30_000 ? halfMinute : ms).unref(),
    setInterval: (run: () => void, ms?: number) => setInterval(run, ms).unref(),
    clearTimeout,
    clearInterval,
  });
  const doc = Object.assign(new EventTarget(), {
    nodeType: 9,
    nodeName: '#document',
    defaultView: view,
    activeElement: null,
    visibilityState: 'visible',
    documentElement: { style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {} } },
    createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
    querySelector: () => null,
  });
  Object.assign(view, { window: view, document: doc });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: view });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });
}

/** A tab opened on Short: nothing in memory but what the database holds. */
async function openTab(parts = [TabSync, Watcher]) {
  installBrowser();
  storage.resetBrowserStorageCache();
  cache.invalidateSettingsCache();
  await storage.initBrowserStorage();
  for (const part of parts) {
    const root = createRoot(
      Object.assign(new EventTarget(), {
        nodeType: 1,
        nodeName: 'DIV',
        tagName: 'DIV',
        namespaceURI: 'http://www.w3.org/1999/xhtml',
        ownerDocument: document,
      }) as unknown as Element
    );
    roots.push(root);
    await act(async () => root.render(createElement(part)));
  }
  await pass(1800);
}

async function closeTab() {
  for (const root of roots) await act(async () => root.unmount());
  roots = [];
  await storage.flushBrowserStorageNow();
  await saving;
  sync.cancelScheduledAutoPush();
}

const script = () => scripts.loadSceneScriptStore().scripts.find(entry => entry.castId === MARA)!;
type Shot = import('@/lib/day/scenes').SavedScene;
const shots = () =>
  ((settingsOf('scene') as { scenes?: Shot[] }).scenes ?? []).filter(shot => shot.castId === MARA);

const day = () => settingsOf('day') as DayToolCache;
const parked = (cast = MARA) => day().parkedDays?.[cast];
const card = (id: string) => (slot: { id: string }) => slot.id === id;
/** A change to a put-away Short's board, as Shot's "Send to Short slot" makes it. */
const board = (change: (slots: DaySlot[]) => unknown[], dayLength = 3, cast = MARA) =>
  act(async () => {
    const own = parked(cast)!;
    const next = { ...own, dayLength, slots: change(own.slots!) } as typeof own;
    cache.saveToolSettings('day', {
      ...day(),
      parkedDays: { ...day().parkedDays, [cast]: next },
    });
  });
const WORDS = 'She counts the lanterns.';
const words = (slots: DaySlot[]) =>
  slots.map(slot => (card('morning')(slot) ? { ...slot, sceneHints: WORDS } : slot));
const NEW = { location: 'lighthouse', sceneHints: 'She climbs the stairs.', line: 'At last.' };
const saveSource = (source: string) =>
  act(async () =>
    scripts.applySceneScriptsPatch({ scripts: [{ ...script(), source, updatedAt: Date.now() }] })
  );
const openCast = (id: string) =>
  cache.saveSharedSettings({
    ...cache.loadSettingsCache().shared,
    ...os.applyCharacterRecord(os.getCharacter(id)!),
  });

const CHANGES: Record<string, () => Promise<unknown>> = {
  'a card changed': () => board(words),
  'a card added': () =>
    board(slots => [...slots.filter(slot => slot.id !== 'evening'), { id: 'evening', ...NEW }], 4),
  'a scene added on Script, a card changed': async () => {
    await saveSource(`${script().source}\nINT. LIGHTHOUSE - NIGHT\n\nShe climbs the stairs.\n`);
    await board(words);
  },
  'a scene removed on Script, a card changed': async () => {
    await saveSource(script().source.replace(/^EXT\. HARBOUR AFTERNOON[^]*?(?=^EXT\.)/m, ''));
    await board(words);
  },
};
/**
 * The most ordinary way there: Short is open, and a Cast with a Short of her own is picked right
 * after. (Picked one without: the board stays the first Cast's too, and is written as that.)
 */
const PICKED = 'a moment added on Short, then a Cast with a Short picked';
CHANGES[PICKED] = async () => {
  // At the end of the night: its scene is the script's last.
  await act(async () => short.setDayLength(6));
  await pass(30);
  await act(async () => short.updateSlot(short.slots.at(-1)!.id, NEW as never));
  await pass(300);
  await act(async () => openCast('bea'));
};

/** The rows, over three test files: these changes, and with `reads` those about one read. */
export const parkedRows = (names: readonly string[], reads: boolean) =>
  describe('a put-away Short changed in two tabs', () => {
    const realNow = Date.now;
    before(async () => {
      installBrowser();
      const Channel = globalThis.BroadcastChannel;
      globalThis.BroadcastChannel = class extends Channel {
        constructor(name: string) {
          super(name);
          channels.push(this);
        }
      };
      Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
      globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
        const { pathname } = new URL(String(input), 'http://localhost');
        if (pathname !== '/api/scene-scripts') return Response.json({ ok: true });
        if (init?.method === 'POST') {
          const { script: posted } = JSON.parse(String(init.body)) as { script: SavedScript };
          seen.push({ at: Date.now(), posted });
          keepThere(posted);
          return Response.json({ script: server.get(posted.id) });
        }
        const id = new URL(String(input), 'http://localhost').searchParams.get('id');
        if (!id) return Response.json({ scripts: [...server.values()], removedAt: {} });
        asked += 1;
        const held = structuredClone(server.get(id));
        asAsked();
        await new Promise(done => setTimeout(done, answersAfter));
        return Response.json({ script: held });
      }) as typeof fetch;
      await import('@/lib/play/features');
      play = await import('@/lib/play/settings');
      cache = await import('@/lib/settings/cache');
      scripts = await import('@/lib/day/scene-script-store-client');
      links = await import('@/lib/day/scene-links');
      os = await import('@/lib/character/os');
      tray = await import('@/lib/app/system-tray-messages');
      storage = await import('@/lib/storage/browser-storage');
      sync = await import('@/lib/storage/auto-storage-sync');
      useSync = (await import('../useDayShortSync')).useDayShortSync;
      Watcher = (await import('@/components/play/ShortScriptWatcher')).default;
      TabSync = (await import('@/components/TabSyncInit')).default;
      ({ createRoot } = await import('react-dom/client'));
      useShort = (await import('@/hooks/useDayPlannerToolOrchestration'))
        .useDayPlannerToolOrchestration;
      channel = new BroadcastChannel('comfy-prompt-studio-sync-v1');
      channel.onmessage = event => void seen.push({ at: Date.now(), said: event.data });
    });
    after(() => {
      for (const open of channels) open.close();
    });
    /** Mara's Short is written; then, unless it stays open, Ada is opened. */
    async function setUp(open = false) {
      installBrowser();
      kv = new Map();
      storage.resetBrowserStorageCache();
      cache.invalidateSettingsCache();
      await storage.initBrowserStorage();
      os.saveCharacters(
        ['Mara', 'Ada', 'Bea'].map(name => ({
          ...os.createBlankCharacter(name),
          id: name.toLowerCase(),
        }))
      );
      server = new Map();
      for (const cast of ['bea', MARA]) {
        openCast(cast);
        const slots = ['morning', 'afternoon', 'night'].map(id => ({
          id,
          label: id,
          location: `harbour ${id}`,
          sceneHints: `Waits in the ${id}.`,
          line: `It is ${id}.`,
        })) as never;
        const own = {
          slots,
          dayLength: 3,
          stills: [],
          stillsCharacterId: cast,
          shortLink: undefined,
        };
        cache.saveToolSettings('day', { ...day(), ...own } as never);
        const made = links.saveDayAsShort({ day: day(), castId: cast, leadName: cast });
        assert.ok('link' in made);
        cache.saveToolSettings('day', { ...day(), shortLink: made.link });
      }
      // The night's Shot has a kept take.
      const tool = settingsOf('scene') as { scenes: Shot[] };
      const take = { id: 'take-1', promptId: 'take-1', imageUrl: '/view/1.png', createdAt: 1 };
      const kept = { takes: [take], keptTakeId: take.id } as never as Partial<Shot>;
      cache.saveToolSettings('scene', {
        ...tool,
        scenes: tool.scenes.map(shot =>
          shot.castId === MARA && shot.fromDaySlot === 'night' ? { ...shot, ...kept } : shot
        ),
      } as never);
      if (!open) openCast('ada');
      await storage.flushBrowserStorageNow();
      await saving;
      for (const entry of scripts.loadSceneScriptStore().scripts) keepThere(entry);
    }
    beforeEach(() => {
      late = 0;
      refused = '';
      answersAfter = 1;
      asAsked = () => {};
      minute = 60_000;
      halfMinute = 30_000;
      asked = 0;
    });
    afterEach(async () => {
      await closeTab();
      tray?.clearSystemTrayMessages();
      Date.now = realNow;
    });

    /** Scenes, Shots and cards, without the times. */
    const all = () => ({
      source: script().source,
      shots: shots()
        .map(shot => [
          shot.id,
          shot.fromDaySlot,
          shot.slot.location,
          shot.slot.sceneHints,
          shot.keptTakeId,
          Boolean(shot.pendingEdit),
        ])
        .sort((one, other) => String(one[0]).localeCompare(String(other[0]))),
      tied: shots()
        .map(shot => shot.fromDaySlot)
        .filter(Boolean)
        .sort(),
    });
    const notices = () => tray.getSystemTrayMessages().map(({ text }) => text);

    type First = {
      start: Map<string, unknown>;
      there: typeof server;
      from: number;
      did: Seen[];
      after: ReturnType<typeof all>;
    };
    /** What the first tab does for a change, once for all its rows. */
    const firsts = new Map<string, First>();
    async function firstTab(name: string): Promise<First> {
      const had = firsts.get(name);
      if (had) return had;
      const onShort = name === PICKED;
      await setUp(onShort);
      await openTab(onShort ? [TabSync, Watcher, ShortPage] : undefined);
      const start = structuredClone(kv);
      const there = structuredClone(server);
      seen = [];
      const from = Date.now();
      await CHANGES[name]!();
      await pass(2300);
      const first = { start, there, from, did: seen, after: all() };
      await closeTab();
      firsts.set(name, first);
      return first;
    }

    /** The first tab's write into the script: later by this, its save this slow, its message later. */
    type Order = {
      later?: number;
      slow?: number;
      saidLater?: number;
      answersAfter?: number;
      onceAsked?: boolean;
      /** A setting changed here, whose save is slow. */
      before?: () => void;
    };
    const ORDERS: Record<string, Order> = {
      'both at once': {},
      'the first one’s message comes first': { answersAfter: 150 },
      // Asked for when it is there already: with the first one's own timer 0.1 seconds ahead.
      'the server has the first one’s script before its message is here': {
        later: -100,
        saidLater: 400,
      },
      'the same, and the first one’s save is slow': { later: -100, slow: 300, answersAfter: 60 },
      'the second one writes first': { later: 300 },
    };
    const LATE: Order = { onceAsked: true, saidLater: 400, answersAfter: 100 };

    async function secondTab({ start, there, from, did }: First, order: Order, longer = 0) {
      kv = structuredClone(start);
      server = structuredClone(there);
      await openTab();
      seen = [];
      asked = 0;
      answersAfter = order.answersAfter ?? 1;
      const back = Date.now() - from;
      Date.now = () => realNow() - back;
      const edited = did.find(({ at }) => at - from > 1000)!.at;
      const write = ({ row, said, posted }: Seen, first: boolean) => {
        // Begun together, it ends later: what is read from here on waits for it.
        if (first && order.slow)
          void (saving = saving.then(() => new Promise(done => setTimeout(done, order.slow))));
        if (posted) return keepThere(posted);
        if (row) return void store(structuredClone(row));
        setTimeout(() => channel.postMessage(said), (order.slow ?? 0) + (order.saidLater ?? 0));
      };
      const its = did.filter(({ at }) => at >= edited);
      if (order.onceAsked)
        asAsked = () => {
          asAsked = () => {};
          setTimeout(() => its.forEach((entry, index) => write(entry, !index)), 5);
        };
      for (const entry of did) {
        const index = its.indexOf(entry);
        if (index < 0) {
          const { row, said, posted, at } = entry;
          setTimeout(() => {
            if (posted) keepThere(posted);
            else if (row) void store(structuredClone(row));
            else channel.postMessage(said);
          }, at - Date.now());
        } else if (!order.onceAsked)
          setTimeout(() => write(entry, !index), entry.at + (order.later ?? 0) - Date.now());
      }
      if (order.before)
        setTimeout(() => {
          void (saving = saving.then(() => new Promise(done => setTimeout(done, 1800))));
          order.before!();
        }, 60);
      await pass(edited - from + 1400 + longer);
      const here = all();
      const said = notices();
      const scriptThere = server.get(script().id)!.source;
      await closeTab();
      // Opened anew: what is stored.
      await openTab([]);
      return { here, said, scriptThere, stored: all() };
    }

    function sameEverywhere(
      first: First,
      second: Awaited<ReturnType<typeof secondTab>>,
      name: string
    ) {
      const scenes = name.includes('added') ? 4 : name.includes('removed') ? 2 : 3;
      assert.equal(first.after.source.match(/^(INT|EXT)\b/gm)!.length, scenes);
      assert.deepEqual(second.here, first.after);
      assert.deepEqual(second.stored, first.after);
      assert.equal(second.scriptThere, first.after.source);
      assert.deepEqual(second.said, []);
    }

    for (const name of names)
      for (const [order, how] of Object.entries(ORDERS))
        it(`${name}, ${order}: once, and the same in both`, async () => {
          const first = await firstTab(name);
          sameEverywhere(first, await secondTab(first, how), name);
        });

    if (names.includes('a card added'))
      it('a card added, the server’s answer is from before the first one’s save: it waits for that', async () => {
        const first = await firstTab('a card added');
        sameEverywhere(first, await secondTab(first, LATE), 'a card added');
      });

    // (Changed here only after the other tab stored its Shots, the settings go over those as a whole:
    // the scene is then still made twice. That isn't cured here.)
    if (names.includes('a card added'))
      it('a card added, a setting changed here before is still being saved: it waits for that', async () => {
        const first = await firstTab('a card added');
        halfMinute = 1000;
        const before = () =>
          cache.saveToolSettings('day', { ...day(), notes: 'Ask the harbour master.' } as never);
        const order = { later: -100, saidLater: 700, answersAfter: 60, before };
        sameEverywhere(first, await secondTab(first, order, 3000), 'a card added');
      });

    if (!reads) return;

    it('what the other tab saved can’t be read: said by its own reason, and another Cast’s Short is written', async () => {
      await setUp();
      minute = 300;
      await openTab();
      late = Infinity;
      await board(words);
      await pass(1700);
      assert.equal(late, 0, 'the read has begun');
      assert.ok(!script().source.includes(WORDS));
      await pass(4300);
      assert.deepEqual(notices(), [
        "Mara's Short isn't in its script yet: what another tab saved can't be read right now. Your changes are on its cards.",
      ]);
      await board(words, 3, 'bea');
      await pass(2000);
      const beas = scripts.loadSceneScriptStore().scripts.find(entry => entry.castId === 'bea')!;
      assert.ok(beas.source.includes(WORDS));
      assert.ok(script().source.includes(WORDS));
      assert.deepEqual(notices(), []);
    });

    it('the Gallery can’t be saved, and the settings are slow to read: it waits for them', async () => {
      await setUp();
      await openTab();
      refused = COMFYUI_GALLERY_KEY;
      storage.writeBrowserValue(COMFYUI_GALLERY_KEY, []);
      await storage.flushBrowserStorageNow();
      assert.ok(storage.getBrowserStorageHealth().lastError);
      late = Infinity;
      await board(words);
      await pass(6500);
      assert.equal(late, 0, 'the read has begun');
      assert.ok(!script().source.includes(WORDS));
    });

    it('its settings can’t be saved here: the words go into the script and to the server', async () => {
      await setUp();
      await openTab();
      refused = TOOLS;
      await board(words);
      await pass(2500);
      assert.ok(script().source.includes(WORDS));
      assert.ok(server.get(script().id)!.source.includes(WORDS));
      assert.deepEqual(notices(), []);
    });

    it('its cards went into a script newer than any that can be had: asked every half minute only', async () => {
      await setUp();
      await openTab();
      await board(words);
      asked = 0;
      asAsked = () => {
        asAsked = () => {};
        // Stored by the other tab, which hasn't said so.
        const row = structuredClone(kv.get(TOOLS)) as {
          tools: { day: DayToolCache };
          updatedAt: number;
        };
        row.tools.day.parkedDays![MARA]!.shortLink!.syncedAt = script().updatedAt + 5;
        kv.set(TOOLS, { ...row, updatedAt: Date.now() + 1 });
      };
      await pass(6500);
      // Once more as the page is told, and not again.
      assert.equal(asked, 2);
      assert.ok(!script().source.includes(WORDS));
    });

    for (const [where, off] of Object.entries({ on: false, off: true }))
      it(`its cards went into a script newer than any that can be had, server storage ${where}: written after a minute, after a reload too`, async () => {
        await setUp();
        const answers = globalThis.fetch;
        if (off)
          globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
            if (!String(input).includes('/api/scene-scripts')) return answers(input, init);
            if (init?.method !== 'POST') asked += 1;
            return Response.json(
              { error: 'Server storage disabled. Set PROMPT_DATA_DIR.' },
              { status: 503 }
            );
          }) as typeof fetch;
        /** The other tab wrote a script that never comes. */
        const newerThere = async () => {
          const own = parked()!;
          const shortLink = { ...own.shortLink!, syncedAt: script().updatedAt + 5 };
          cache.saveToolSettings('day', {
            ...day(),
            parkedDays: { ...day().parkedDays, [MARA]: { ...own, shortLink } },
          });
          await storage.flushBrowserStorageNow();
          await saving;
        };
        try {
          minute = 6000;
          halfMinute = 1500;
          await newerThere();
          await openTab();
          await board(words);
          await pass(4500);
          assert.ok(asked > 1, 'asked again');
          assert.ok(!script().source.includes(WORDS), 'not before the minute is over');
          const said: string[] = [];
          for (let i = 0; i < 24; i += 1) {
            await pass(250);
            said.push(...notices());
          }
          assert.ok(script().source.includes(WORDS));
          assert.deepEqual(said, [], 'it ends by itself: nothing to say');

          await newerThere();
          const more = 'She counts them once more.';
          await board(slots =>
            slots.map(slot => (card('morning')(slot) ? { ...slot, sceneHints: more } : slot))
          );
          await storage.flushBrowserStorageNow();
          await saving;
          await closeTab();
          await openTab();
          await pass(10_500);
          assert.ok(script().source.includes(more), 'after a reload');
          assert.equal(parked()!.slots!.find(card('morning'))!.sceneHints, more);
          assert.equal(script().source.match(/^(INT|EXT)\b/gm)!.length, 3);
          const own = scripts.loadSceneScriptStore().scripts.filter(one => one.castId === MARA);
          assert.equal(own.length, 1);
        } finally {
          globalThis.fetch = answers;
        }
      });

    for (const [what, status] of [
      ['isn’t sent yet: it waits on', 500],
      ['was refused by the server: written after a minute', 400],
    ] as const)
      it(`the same, but a change to the script here ${what}`, async () => {
        await setUp();
        minute = 3000;
        halfMinute = 1600;
        await openTab();
        const answers = globalThis.fetch;
        globalThis.fetch = (async (input: string | URL, init?: RequestInit) =>
          init?.method === 'POST' && String(input).includes('/api/scene-scripts')
            ? Response.json({}, { status })
            : answers(input, init)) as typeof fetch;
        try {
          await act(async () =>
            scripts.applySceneScriptsPatch({
              scripts: [{ ...script(), name: 'Our name', updatedAt: Date.now() }],
            })
          );
          await pass(100);
          const own = parked()!;
          const shortLink = { ...own.shortLink!, syncedAt: script().updatedAt + 5 };
          cache.saveToolSettings('day', {
            ...day(),
            parkedDays: { ...day().parkedDays, [MARA]: { ...own, shortLink } },
          });
          await board(words);
          await pass(10_000);
          assert.ok(asked > 1);
          assert.equal(script().source.includes(WORDS), status === 400);
        } finally {
          globalThis.fetch = answers;
        }
      });

    it('the read ends half a second after its time: what was typed meanwhile stays, in the one script', async () => {
      await setUp();
      await openTab();
      late = 4500;
      await board(words);
      await pass(2500);
      assert.equal(late, 0, 'the read has begun');
      const typed = 'She counts them once more.';
      await board(slots =>
        slots.map(slot => (card('morning')(slot) ? { ...slot, sceneHints: typed } : slot))
      );
      await pass(7000);
      assert.equal(parked()!.slots!.find(card('morning'))!.sceneHints, typed);
      const own = scripts.loadSceneScriptStore().scripts.filter(entry => entry.castId === MARA);
      assert.equal(own.length, 1);
      assert.ok(own[0]!.source.includes(typed));
      assert.equal(own[0]!.source.match(/^(INT|EXT)\b/gm)!.length, 3);
      assert.equal(shots().length, 3);
    });
  });
