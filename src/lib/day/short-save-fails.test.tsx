/**
 * A Short that can't be saved into its script: nothing half done, nothing tried or sent again and
 * again, another browser's change left alone, the words kept on the card, and it is said. With the
 * app's own watcher, the real Short page and the app's own route for scripts; only saving fails.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement, useEffect, type ReactElement } from 'react';
import type { Root } from 'react-dom/client';
import type { DayToolCache } from '../play/settings';
import type { DaySlot } from './planner';

const router = { push() {}, replace() {}, prefetch() {} };
mock.module('next/navigation', {
  namedExports: {
    useRouter: () => router,
    usePathname: () => '/day',
    useSearchParams: () => new URLSearchParams(),
  },
});

/** The app's own timers, the clock and the waits for them run this much faster. */
const FASTER = Number(process.env.FASTER ?? 10);
const realNow = Date.now;
const started = realNow();
Date.now = () => Math.round(started + (realNow() - started) * FASTER);
const waitOnce = (ms: number) =>
  act(async () => {
    await new Promise(done => setTimeout(done, ms / FASTER));
  });
/** In short steps: the page draws what a timer set only at the end of each. */
const wait = async (ms = 50) => {
  const until = Date.now() + ms;
  do await waitOnce(Math.min(200, Math.max(1, until - Date.now())));
  while (Date.now() < until);
};
/** Longer than the app waits before it writes a board into its script. */
const SETTLED = 2500;

/** Which saves throw now, and how often each was tried and got through. */
type Store = 'Shots' | 'Short' | 'script';
/** Its settings can't be read now. */
let unreadable = false;
let readingBoard = false;
let fails: (store: Store, patch: Record<string, unknown>) => boolean = () => false;
const tries = { Shots: 0, Short: 0, script: 0 };
const count = { writes: 0, sent: 0 };
/** What the app's requests about scripts get instead of the route's answer; null: the route's. */
type Answer = Response | Promise<Response> | null;
let answers: (method: string, id: string | null, signal?: AbortSignal | null) => Answer = () => null;
let storageEnabled = true;
const save = (store: Store, patch: unknown, run: () => void) => {
  if (fails(store, patch as Record<string, unknown>)) {
    tries[store] += 1;
    throw new Error(`The ${store} can’t be written.`);
  }
  run();
};

/** Short's board is put together from the Shots as well: that still works. */
const onBoard = <T,>(tool: string, run: () => T): T => {
  const outer = readingBoard;
  readingBoard = tool === 'day' || outer;
  try {
    return run();
  } finally {
    readingBoard = outer;
  }
};

let play: typeof import('../play/settings');
let cache: typeof import('../settings/cache');
let scripts: typeof import('./scene-script-store-client');
let links: typeof import('./scene-links');
let os: typeof import('../character/os');
let storage: typeof import('../storage/browser-storage');
let tray: typeof import('../app/system-tray-messages');
let sync: typeof import('../storage/auto-storage-sync');
let Watcher: typeof import('../../components/play/ShortScriptWatcher').default;
let useSync: typeof import('../../components/day-planner/useDayShortSync').useDayShortSync;
type ShortHook = typeof import('../../hooks/useDayPlannerToolOrchestration').useDayPlannerToolOrchestration;
let useShort: ShortHook;
let createRoot: typeof import('react-dom/client').createRoot;
let short: ReturnType<ShortHook> | null = null;
let root: Root | null = null;
let app: Root | null = null;
let scriptsRoute: typeof import('../../app/api/scene-scripts/route');
let dataDir = '';
const previousDataDir = process.env.PROMPT_DATA_DIR;

function ShortPage() {
  const vm = useShort('day');
  const day = vm.toolSettings;
  useSync({
    character: vm.character,
    toolSettings: day,
    slots: vm.slots,
    stills: vm.stills,
    link: links.normalizeDayShortLink(day.shortLink),
    updateDay: vm.updateToolSettings,
  } as never);
  useEffect(() => {
    short = vm;
  });
  return null;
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
    // (As in a browser: what a timer throws is said on the console, and the page goes on.)
    setTimeout: (run: () => void, ms = 0) =>
      setTimeout(() => {
        try {
          run();
        } catch (error) {
          console.error('In a timer:', error);
        }
      }, ms / FASTER).unref(),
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
    querySelector: () => null,
    querySelectorAll: () => [],
    documentElement: { style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {} } },
    createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
  });
  Object.assign(view, { window: view, document: doc });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: view });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });
}

function newRoot() {
  const element = Object.assign(new EventTarget(), {
    nodeType: 1,
    nodeName: 'DIV',
    tagName: 'DIV',
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    ownerDocument: document,
  });
  return createRoot(element as unknown as Element);
}

before(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'castcut-save-fails-'));
  process.env.PROMPT_DATA_DIR = dataDir;
  installBrowser();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, BroadcastChannel: undefined });
  const real = { ...(await import('../settings/cache')) };
  mock.module('../settings/cache', {
    namedExports: {
      ...real,
      loadToolSettings: ((tool, fallback) => {
        if (unreadable && tool === 'scene' && !readingBoard)
          throw new Error('The Shots can’t be read.');
        return onBoard(tool, () => real.loadToolSettings(tool, fallback));
      }) as typeof real.loadToolSettings,
      saveToolSettings: ((tool, patch, options) =>
        save(tool === 'scene' ? 'Shots' : 'Short', patch, () =>
          onBoard(tool, () => real.saveToolSettings(tool, patch, options))
        )) as typeof real.saveToolSettings,
    },
  });
  const realScripts = { ...(await import('./scene-script-store-client')) };
  mock.module('./scene-script-store-client', {
    namedExports: {
      ...realScripts,
      applySceneScriptsPatch: (patch: Parameters<typeof realScripts.applySceneScriptsPatch>[0]) =>
        save('script', patch, () => {
          count.writes += 1;
          realScripts.applySceneScriptsPatch(patch);
        }),
    },
  });
  const storageRoute = await import('../../app/api/storage/route');
  scriptsRoute = await import('../../app/api/scene-scripts/route');
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const method = init?.method?.toUpperCase() ?? 'GET';
    if (url.pathname === '/api/health') return Response.json({ storage: { enabled: storageEnabled } });
    const request = () => new Request(url, { method, body: init?.body, headers: init?.headers });
    if (url.pathname === '/api/scene-scripts') {
      if (method === 'POST') count.sent += 1;
      const other = answers(method, url.searchParams.get('id'), init?.signal);
      if (other) return other;
      return method === 'POST' ? scriptsRoute.POST(request()) : scriptsRoute.GET(request());
    }
    if (url.pathname === '/api/storage' && method === 'POST') return storageRoute.POST(request());
    if (url.pathname === '/api/storage' && method === 'PUT') return storageRoute.PUT(request());
    return Response.json({ ok: true });
  }) as typeof fetch;
  // This page's start is over: a Short without a script gets one.
  (await import('../storage/sync-status')).noteStartupPull(true);
  await import('../play/features');
  await import('./day-board-store');
  play = await import('../play/settings');
  cache = await import('../settings/cache');
  scripts = await import('./scene-script-store-client');
  links = await import('./scene-links');
  os = await import('../character/os');
  storage = await import('../storage/browser-storage');
  tray = await import('../app/system-tray-messages');
  sync = await import('../storage/auto-storage-sync');
  Watcher = (await import('../../components/play/ShortScriptWatcher')).default;
  useSync = (await import('../../components/day-planner/useDayShortSync')).useDayShortSync;
  useShort = (await import('../../hooks/useDayPlannerToolOrchestration')).useDayPlannerToolOrchestration;
  ({ createRoot } = await import('react-dom/client'));
});

after(() => {
  sync.cancelScheduledAutoPush();
  sync.resetStartupPullRetryForTests();
  if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
  else process.env.PROMPT_DATA_DIR = previousDataDir;
  rmSync(dataDir, { recursive: true, force: true });
});

const [ada, bea, cat] = ['lead-1', 'lead-2', 'lead-3'] as const;
const board = () => cache.loadToolSettings('day', play.DEFAULT_DAY_TOOL_CACHE);
const shots = (id: string) =>
  (cache.loadToolSettings('scene', play.DEFAULT_SCENE_TOOL_CACHE).scenes ?? []).filter(
    scene => scene?.castId === id
  );
const shotOf = (id: string) => shots(id).find(scene => scene.fromDaySlot === 'morning')!;
const scriptsOf = (id: string) =>
  scripts.loadSceneScriptStore().scripts.filter(entry => entry.castId === id);
const notices = () => tray.getSystemTrayMessages().map(({ text }) => text);

const openCast = (id: string) =>
  act(async () =>
    cache.saveSharedSettings({
      ...cache.loadSettingsCache().shared,
      ...os.applyCharacterRecord(os.getCharacter(id)!),
    })
  );
const slotsOf = (id: string) =>
  ['morning', 'night'].map(slot => ({
    id: slot,
    label: slot,
    location: 'harbour',
    sceneHints: `${id} in the ${slot}`,
    narration: `The ${slot} of ${id}.`,
  })) as never as DaySlot[];
async function newBoard(id: string) {
  await openCast(id);
  cache.saveToolSettings('day', {
    ...board(),
    slots: slotsOf(id),
    dayLength: 2,
    stills: [],
    stillsCharacterId: id,
    shortLink: undefined,
    shortLinkedFor: [],
  });
}
async function writtenShort(id: string) {
  await newBoard(id);
  const made = links.saveDayAsShort({ day: board(), castId: id, leadName: id });
  assert.ok('link' in made);
  cache.saveToolSettings('day', { ...board(), shortLink: made.link });
}
async function leave() {
  const open = root;
  root = null;
  short = null;
  if (open) await act(async () => open.unmount());
}
async function visit(page: ReactElement) {
  await leave();
  root = newRoot();
  await act(async () => root!.render(page));
  await wait();
}
const openShort = () => visit(createElement(ShortPage));
const openApp = async () => {
  app = newRoot();
  await act(async () => app!.render(createElement(Watcher)));
};
const closeApp = async () => {
  await leave();
  await act(async () => app?.unmount());
  app = null;
};
const fail = (which: typeof fails) => {
  Object.assign(tries, { Shots: 0, Short: 0, script: 0 });
  Object.assign(count, { writes: 0, sent: 0 });
  fails = which;
};
const works = () => {
  answers = () => null;
  storageEnabled = true;
  fails = () => false;
  unreadable = false;
};
const everything = () => ({ ...tries, ...count });

/** The words set on a Cast's morning card, wherever its Short is now. */
const write = async (id: string, sceneHints: string) => {
  if (short) return act(async () => short!.updateSlot(short!.slots[0]!.id, { sceneHints }));
  const change = <T extends Partial<DayToolCache>>(day: T): T => ({
    ...day,
    slots: day.slots!.map(slot => (slot.id === 'morning' ? { ...slot, sceneHints } : slot)),
  });
  const now = board();
  await act(async () =>
    cache.saveToolSettings(
      'day',
      now.shortLink?.castId === id
        ? change(now)
        : { ...now, parkedDays: { ...now.parkedDays, [id]: change(now.parkedDays![id]!) } }
    )
  );
};
const cardOf = (id: string) => {
  const now = board();
  const on = now.shortLink?.castId === id ? now : now.parkedDays?.[id];
  return on?.slots?.find(slot => slot.id === 'morning')?.sceneHints;
};
const savedWith = (id: string, words: string) => {
  assert.equal(cardOf(id), words);
  assert.equal(shotOf(id).slot.sceneHints, words);
  assert.equal(shotOf(id).pendingEdit, undefined, 'nothing to choose');
  assert.equal(scriptsOf(id).length, 1);
  assert.ok(scriptsOf(id)[0]!.source.includes(words), 'in the script');
};
const someShot = (patch: Record<string, unknown>, is: (slot: DaySlot) => boolean) =>
  ((patch.scenes ?? []) as Array<{ slot: DaySlot }>).some(scene => is(scene.slot));

/** Where Bea's Short is while it can't be saved. */
const CLOSED = {
  'the open board': async () => undefined,
  'a put-away Short': async () => openCast(ada),
};
const WHERE = { ...CLOSED, 'Short itself open': openShort };
/** Typed, and from then on it can't be saved. */
const typeWhileFailing = async (words: string, store: Store = 'Shots') => {
  await wait(SETTLED);
  if (!short) fail(is => is === store);
  await write(bea, words);
  if (!short) return;
  // The Shots have the words by now; the script comes later.
  await wait(700);
  fail(is => is === store);
};

const setUp = async () => {
  works();
  process.env.PROMPT_DATA_DIR = mkdtempSync(join(dataDir, 'server-'));
  installBrowser();
  storage.resetBrowserStorageCache();
  cache.invalidateSettingsCache();
  tray.clearSystemTrayMessages();
  os.saveCharacters(
    [ada, bea, cat].map((id, index) => ({
      ...os.createBlankCharacter(['Ada', 'Bea', 'Cat'][index]!),
      id,
    }))
  );
  await openApp();
  await writtenShort(ada);
  await writtenShort(bea);
  // The set-up's own saves, and what they start, are over well before the row begins.
  await wait(6000);
};
const tearDown = async () => {
  works();
  await closeApp();
  sync.cancelScheduledAutoPush();
};

describe('a Short that can’t be saved into its script', () => {
  beforeEach(setUp);
  afterEach(tearDown);

  for (const [where, go] of Object.entries(WHERE)) {
    it(`${where}, the Shots can’t be saved: tried once a change, no script written or sent`, async () => {
      await go();
      const { updatedAt } = scriptsOf(bea)[0]!;
      await typeWhileFailing('bea walks');
      await wait(4000);
      const first = tries.Shots;
      assert.ok(first > 0, 'tried');
      await wait(24_000);
      assert.equal(tries.Shots, first, 'after 28 s');
      await wait(32_000);
      assert.equal(tries.Shots, first, 'after a minute');
      assert.deepEqual(count, { writes: 0, sent: 0 });
      assert.equal(scriptsOf(bea)[0]!.updatedAt, updatedAt);
      assert.equal(cardOf(bea), 'bea walks');
      if (short) return;
      await write(bea, 'bea walks on');
      await wait(12_000);
      assert.equal(tries.Shots, first + 1, 'a change: one more');
      assert.deepEqual(count, { writes: 0, sent: 0 });
    });

    it(`${where}, saved again with the next change: the last words everywhere, nothing to choose`, async () => {
      await go();
      await typeWhileFailing('bea walks');
      await wait(6000);
      works();
      await write(bea, 'bea walks off');
      await wait(SETTLED);
      savedWith(bea, 'bea walks off');
    });

    it(`${where}, saved again, the page opened anew: the words go in without a change`, async () => {
      await go();
      await typeWhileFailing('bea walks');
      await wait(6000);
      works();
      await closeApp();
      if (go === openShort) {
        await openApp();
        await openShort();
        await wait(SETTLED);
      } else {
        // A page loaded anew knows of no failed try: what its watcher calls, as loaded then.
        const anew = `./short-write-through?${encodeURIComponent(where)}`;
        const loaded: typeof import('./short-write-through') = await import(anew);
        loaded.writeBoardIntoShort();
        loaded.writeParkedBoardsIntoShorts();
      }
      savedWith(bea, 'bea walks');
    });
  }

  for (const [where, go] of Object.entries(CLOSED)) {
    it(`${where}, the Shots can’t be saved: another browser’s change to the script stays`, async () => {
      await go();
      await typeWhileFailing('bea walks');
      await wait(4000);
      assert.ok(tries.Shots > 0, 'tried');
      const ask = async () =>
        (await (await fetch('/api/scene-scripts')).json()).scripts.find(
          (entry: { castId: string }) => entry.castId === bea
        );
      const now = await ask();
      const source = now.source.replace(`${bea} in the night`, 'bea dances');
      assert.notEqual(source, now.source);
      const script = { ...now, source, updatedAt: Date.now() + 1 };
      const headers = { 'content-type': 'application/json' };
      await fetch('/api/scene-scripts', { method: 'POST', headers, body: JSON.stringify({ script }) });
      await wait(12_000);
      assert.ok((await ask()).source.includes('bea dances'), 'on the server');
    });

    it(`${where}: said once, by name, and gone when saved after a change`, async () => {
      await go();
      await typeWhileFailing('bea walks');
      await wait(12_000);
      assert.deepEqual(notices(), [
        "Bea's Short could not be saved into its script. Your changes are still on its cards. Open Bea's Short to try again. (The Shots can’t be written.)",
      ]);
      // No link: followed while Short is open with another Cast, it stayed on that one.
      assert.equal(tray.getSystemTrayMessages()[0]!.href, undefined);
      await write(bea, 'bea walks on');
      await wait(4000);
      assert.equal(notices().length, 1, 'still once');
      works();
      await write(bea, 'bea walks off');
      await wait(SETTLED);
      assert.deepEqual(notices(), []);
    });

    it(`${where}: the failure passes by itself, Short is opened: tried again, saved, the notice gone`, async () => {
      await go();
      await typeWhileFailing('bea walks');
      await wait(4000);
      assert.equal(notices().length, 1);
      works();
      await wait(12_000);
      assert.equal(notices().length, 1, 'not saved yet, and still said');
      await openCast(bea);
      await openShort();
      await wait(6000);
      savedWith(bea, 'bea walks');
      assert.deepEqual(notices(), []);
    });

    for (const path of ['/day', '/m/day'])
      it(`${where}: ${path} open with another Cast, the Cast picked there: tried again, saved, the notice gone`, async () => {
        await go();
        await typeWhileFailing('bea walks');
        await wait(4000);
        works();
        await openCast(ada);
        window.location.pathname = path;
        await openShort();
        await wait(4000);
        assert.equal(board().shortLink?.castId, ada);
        assert.equal(notices().length, 1);
        // What the page's own Cast list does (CharacterOsPicker).
        await act(async () =>
          short!.updateShared(os.applyCharacterRecordFresh(os.getCharacter(bea)!))
        );
        await wait(6000);
        assert.equal(board().shortLink?.castId, bea);
        savedWith(bea, 'bea walks');
        assert.deepEqual(notices(), []);
      });

    for (const damage of ['a damaged Shot', 'Shots that can’t be read'])
      it(`${where}, ${damage}: said once without "try again", the words kept, saved when it is over`, async () => {
        await go();
        await wait(SETTLED);
        const tool = () => cache.loadToolSettings('scene', play.DEFAULT_SCENE_TOOL_CACHE);
        const { scenes } = tool();
        const put = (list: typeof scenes) =>
          act(async () => cache.saveToolSettings('scene', { ...tool(), scenes: list }));
        if (damage === 'a damaged Shot') await put([null as never, ...scenes!]);
        else unreadable = true;
        fail(() => false);
        await write(bea, 'bea walks');
        await wait(4000);
        const why =
          damage === 'a damaged Shot'
            ? "Cannot read properties of null (reading 'id')"
            : 'The Shots can’t be read.';
        const text = `Bea's Short could not be saved into its script: something saved can't be read. Your changes are still on its cards. (${why})`;
        assert.deepEqual(notices(), [text]);
        const first = everything();
        await wait(12_000);
        assert.deepEqual(everything(), first);
        assert.deepEqual(notices(), [text]);
        // The page loaded anew.
        await closeApp();
        await openApp();
        await wait(SETTLED);
        assert.equal(cardOf(bea), 'bea walks');
        works();
        if (damage === 'a damaged Shot') await put(scenes);
        else await write(bea, 'bea walks');
        await wait(SETTLED);
        savedWith(bea, 'bea walks');
        assert.deepEqual(notices(), []);
      });

    for (const [store, what] of [
      ['script', 'script'],
      ['Short', 'link'],
    ] as const)
      it(`${where}, the ${what} can’t be saved: no endless tries, then saved once`, async () => {
        await go();
        await wait(SETTLED);
        const before = JSON.stringify(shots(bea));
        await write(bea, 'bea walks');
        fail(is => is === store);
        await wait(4000);
        const first = everything();
        assert.ok(tries[store] > 0, 'tried');
        await wait(24_000);
        assert.deepEqual(everything(), first);
        if (store === 'script') assert.equal(JSON.stringify(shots(bea)), before, 'as before');
        works();
        await write(bea, 'bea walks off');
        await wait(SETTLED);
        assert.equal(shots(bea).length, 2, 'no copies');
        if (store === 'Short' && where === 'a put-away Short') {
          // What it does today, not what it should: without the link, the words saved before it
          // read as changed on the Shot too, so the last ones wait there. Kept, but asked.
          assert.equal(shotOf(bea).slot.sceneHints, 'bea walks');
          assert.equal(shotOf(bea).pendingEdit?.slot.sceneHints, 'bea walks off');
        } else savedWith(bea, 'bea walks off');
      });
  }

  it('an edit that waits on a Shot can’t be saved: no endless tries, one version waits once it can', async () => {
    await openCast(ada);
    await wait(SETTLED);
    // Changed on her Shot by hand as well: the card's words wait there.
    await act(async () => {
      const tool = cache.loadToolSettings('scene', play.DEFAULT_SCENE_TOOL_CACHE);
      const { id } = shotOf(bea);
      const scenes = tool.scenes!.map(scene =>
        scene.id === id
          ? { ...scene, slot: { ...scene.slot, sceneHints: 'bea sits' }, updatedAt: Date.now() }
          : scene
      );
      cache.saveToolSettings('scene', { ...tool, scenes });
    });
    await write(bea, 'bea walks');
    fail(
      (store, patch) =>
        store === 'Shots' &&
        (patch.scenes as Array<{ pendingEdit?: unknown }>).some(scene => scene.pendingEdit)
    );
    await wait(4000);
    const first = everything();
    assert.ok(tries.Shots > 0, 'tried');
    await wait(24_000);
    assert.deepEqual(everything(), first);
    assert.equal(cardOf(bea), 'bea walks');
    works();
    await write(bea, 'bea walks off');
    await wait(SETTLED);
    assert.equal(shots(bea).length, 2, 'no copies');
    assert.equal(shotOf(bea).slot.sceneHints, 'bea sits');
    assert.equal(shotOf(bea).pendingEdit?.slot.sceneHints, 'bea walks off');
  });

  for (const store of ['Shots', 'script'] as const)
    it(`the first saves of a new Short fail, the ${store} can’t be written: one script in the end`, async () => {
      await newBoard(cat);
      fail(is => is === store);
      await openShort();
      await wait(6000);
      assert.ok(tries[store] > 0, 'tried');
      await write(cat, 'cat walks');
      await wait(6000);
      assert.equal(scriptsOf(cat).length, 0);
      assert.equal(shots(cat).length, 0);
      works();
      await write(cat, 'cat walks off');
      await wait(6000);
      savedWith(cat, 'cat walks off');
    });

  it('two put-away Shorts, one can’t be saved: the other is, and the one isn’t tried on and on', async () => {
    await openCast(cat);
    await wait(SETTLED);
    fail((store, patch) => store === 'Shots' && someShot(patch, slot => slot.sceneHints === 'ada walks'));
    await write(ada, 'ada walks');
    await write(bea, 'bea walks');
    await wait(4000);
    savedWith(bea, 'bea walks');
    const first = everything();
    assert.ok(tries.Shots > 0, 'tried');
    await wait(24_000);
    assert.deepEqual(everything(), first);
    assert.equal(cardOf(ada), 'ada walks');
    assert.deepEqual(
      notices().map(text => text.slice(0, 5)),
      ["Ada's"]
    );
  });

  it('emptied after a failure: the notice goes', async () => {
    await typeWhileFailing('bea walks');
    await wait(4000);
    assert.equal(notices().length, 1);
    const slots = board().slots!.map(({ id, label }) => ({ id, label }));
    await act(async () => cache.saveToolSettings('day', { ...board(), slots }));
    await wait(4000);
    assert.deepEqual(notices(), []);
  });

  it('the open board fails and how it stands can’t be read: a put-away Short is still looked at', async () => {
    fail(() => false);
    unreadable = true;
    await write(bea, 'bea walks');
    await write(ada, 'ada walks');
    await wait(4000);
    assert.deepEqual(
      notices()
        .map(text => text.slice(0, 5))
        .sort(),
      ["Ada's", "Bea's"]
    );
    works();
    // Any change to the settings: they can be read again, so both are tried again.
    await act(async () => cache.saveToolSettings('day', { ...board() }));
    await wait(4000);
    savedWith(bea, 'bea walks');
    savedWith(ada, 'ada walks');
  });

  it('the open board can’t be saved: a put-away Short is, all the same', async () => {
    fail((store, patch) => store === 'Shots' && someShot(patch, slot => slot.sceneHints === 'bea walks'));
    await write(bea, 'bea walks');
    await write(ada, 'ada walks');
    await wait(4000);
    savedWith(ada, 'ada walks');
    assert.equal(cardOf(bea), 'bea walks');
  });

  const render = { makeCast: false, redo: 1, animate: 'none', cutWhenDone: true } as const;
  const run = () => cache.loadToolSettings('scene', play.DEFAULT_SCENE_TOOL_CACHE).run;
  /** Its board changed a moment ago, and Make the short pressed. */
  const makeShort = () => {
    const day = board();
    const slots = day.slots!.map(slot => ({ ...slot, sceneHints: `${slot.sceneHints}, late` }));
    return links.saveDayAsShort({
      day: { ...day, slots },
      castId: bea,
      leadName: 'Bea',
      link: day.shortLink,
      render,
    });
  };
  it('Make the short: its run, its Shots and its script, the script written and sent once', async () => {
    fail(() => false);
    const made = makeShort();
    assert.ok('link' in made && made.runId);
    assert.equal(run()?.id, made.runId);
    assert.deepEqual(count, { writes: 1, sent: 1 });
    assert.equal(scriptsOf(bea).length, 1);
    assert.ok(scriptsOf(bea)[0]!.source.includes(`${bea} in the night, late`));
    assert.equal(made.link.syncedAt, scriptsOf(bea)[0]!.updatedAt);
  });
  it('saved again with nothing new for the script: its time stays, the link has it, nothing is sent', async () => {
    const { updatedAt } = scriptsOf(bea)[0]!;
    fail(() => false);
    const link = { ...board().shortLink!, fingerprint: 'another' };
    const made = links.saveDayAsShort({ day: board(), castId: bea, leadName: bea, link });
    assert.ok('link' in made);
    await wait(500);
    assert.equal(scriptsOf(bea)[0]!.updatedAt, updatedAt);
    assert.equal(made.link.syncedAt, updatedAt);
    assert.equal(count.sent, 0);
  });
  for (const store of ['Shots', 'script'] as const)
    it(`Make the short, the ${store} can’t be saved: no run, all as before, and why`, async () => {
      const before = JSON.stringify([shots(bea), scriptsOf(bea)]);
      fail(is => is === store);
      let made: ReturnType<typeof makeShort> | null = null;
      try {
        made = makeShort();
      } catch {
        // Not said to who pressed it: below.
      }
      works();
      assert.equal(run(), undefined);
      assert.equal(JSON.stringify([shots(bea), scriptsOf(bea)]), before);
      assert.equal(count.sent, 0);
      assert.ok(made && 'error' in made && made.error.includes(`The ${store} can’t be written.`));
    });
});
