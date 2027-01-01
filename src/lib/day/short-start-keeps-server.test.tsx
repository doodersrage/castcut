/**
 * A start in a browser that has no Short yet, with Shorts on the server: what Short saves before the
 * server's settings are here must not replace them. The whole start (autoPullStorageIfEmpty), the
 * real Short hooks where the page is drawn, and the server's own save and read.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement } from 'react';
import type { Root } from 'react-dom/client';
import { dismissSystemTrayMessage, getSystemTrayMessages } from '@/lib/app/system-tray-messages';
import { createBlankCharacter, saveCharacters } from '@/lib/character/os';
import { dayMoodFlavor } from '@/lib/day/mood-flavor';
import { normalizeDayShortLink, saveDayAsShort } from '@/lib/day/scene-links';
import { removeScriptPatch, type SavedScript } from '@/lib/day/scene-scripts';
import { scriptsCacheOf } from '@/lib/day/scene-script-store';
import { applySceneScriptsPatch, bringSceneScript, loadSceneScriptStore } from '@/lib/day/scene-script-store-client';
import { normalizeSavedScenes } from '@/lib/day/scenes';
import { boardArrived } from '@/lib/day/short-start';
import { writeBoardIntoShort } from '@/lib/day/short-write-through';
import { DEFAULT_DAY_TOOL_CACHE, type DayToolCache, type SceneToolCache } from '@/lib/play/settings';
import { wholeDayBoard } from '@/lib/day/day-board-store';
import { savePromptHistoryStore } from '@/lib/prompt/history';
import {
  invalidateSettingsCache,
  loadSettingsCache,
  loadToolSettings,
  saveSettingsCache,
  saveSharedSettings,
  saveToolSettings,
} from '@/lib/settings/cache';
import { markSettingsNotSyncedWithServer } from '@/lib/settings/push-flush';
import { resetBrowserStorageCache } from '@/lib/storage/browser-storage';
import { clearAllLocalPromptData } from '@/lib/storage/local-data-reset';
import { joinLateSave, mergeStartupServerSettings } from '@/lib/storage/merge';
import { markLocalResetPullFirst } from '@/lib/storage/reset-pull-first';
import { getSyncStatus, resetSyncStatus, startPhase } from '@/lib/storage/sync-status';
import { useDayShortSync } from '@/components/day-planner/useDayShortSync';

const router = { push() {}, replace() {}, prefetch() {} };
mock.module('next/navigation', {
  namedExports: {
    useRouter: () => router,
    usePathname: () => '/day',
    useSearchParams: () => new URLSearchParams(),
  },
});

type ShortHook =
  typeof import('@/hooks/useDayPlannerToolOrchestration').useDayPlannerToolOrchestration;
let useShort: ShortHook;
let createRoot: typeof import('react-dom/client').createRoot;
let route: typeof import('@/app/api/storage/route');
let scriptRoute: typeof import('@/app/api/scene-scripts/route');
let sync: typeof import('@/lib/storage/auto-storage-sync');
let pulls: typeof import('@/lib/storage/sync');
let root: Root | null = null;
let short: ReturnType<ShortHook>;
/** The sentence Short shows about its script. */
let said: string | null = null;
let dataDir = '';
const previousDataDir = process.env.PROMPT_DATA_DIR;

let storageOn = true;
let settingsFail = false;
/** The Cast and stories can't be read: the start is only half done, and tried again. */
let extrasFail = false;
/** What a minute's wait takes here. */
let minute = 60_000;
/** How the server answers for its scripts. */
let scriptsAnswer: 'answers' | 'fails' | 'never' | 'late' | 'offline' | 401 | 403 | 500 = 'answers';
/** What half a minute between two questions takes here. */
let halfMinute = 30_000;
/** What the page asked the server's scripts for. */
let scriptsAsked: string[] = [];
/** A field on the page holds typed text that isn't saved yet. */
let fieldUnsaved = false;
/** The server takes this long over each save. */
let slowSaves = 0;
/** The settings answer waits for this. */
let held: Promise<void> | null = null;
let asked: () => void = () => {};

const show = (vm: ReturnType<ShortHook>) => void (short = vm);
const say = (sentence: string | null) => void (said = sentence);
function ShortPage() {
  const vm = useShort('day');
  show(vm);
  const sync = useDayShortSync({
    character: vm.character,
    toolSettings: vm.toolSettings,
    slots: vm.slots,
    stills: vm.stills,
    link: normalizeDayShortLink(vm.toolSettings.shortLink),
    updateDay: vm.updateToolSettings,
  });
  say(sync.autoError);
  return null;
}

/** Real time, in small steps: one long act would hold the page's renders back. */
async function pass(ms: number) {
  const until = Date.now() + ms;
  do {
    await act(async () => void (await new Promise(done => setTimeout(done, 20))));
  } while (Date.now() < until);
}

async function openShort() {
  const element = Object.assign(new EventTarget(), {
    nodeType: 1,
    nodeName: 'DIV',
    tagName: 'DIV',
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    ownerDocument: document,
  });
  root = createRoot(element as unknown as Element);
  await act(async () => root!.render(createElement(ShortPage)));
  await pass(60);
}

async function leave() {
  const open = root;
  root = null;
  if (open) await act(async () => open.unmount());
}

function newBrowser() {
  const kept = new Map<string, string>();
  const storage = {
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
    localStorage: storage,
    sessionStorage: { ...storage, getItem: () => null, setItem: () => undefined },
    location: { pathname: '/day', search: '', href: 'http://localhost/day' },
    navigator,
    HTMLIFrameElement: class {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout: (run: () => void, ms?: number) =>
      setTimeout(run, ms === 60_000 ? minute : ms).unref(),
    setInterval: (run: () => void, ms?: number) =>
      setInterval(run, ms === 30_000 ? halfMinute : ms).unref(),
    clearTimeout,
    clearInterval,
  });
  scriptsAnswer = 'answers';
  scriptsAsked = [];
  fieldUnsaved = false;
  const doc = Object.assign(new EventTarget(), {
    nodeType: 9,
    nodeName: '#document',
    defaultView: view,
    activeElement: null,
    querySelector: () => (fieldUnsaved ? {} : null),
    visibilityState: 'visible',
    documentElement: { style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {} } },
    createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
  });
  Object.assign(view, { window: view, document: doc });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: view });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });
  resetBrowserStorageCache();
  invalidateSettingsCache();
  newPage();
}

/** A page just loaded: nothing pulled yet. */
function newPage() {
  sync.cancelScheduledAutoPush();
  sync.resetStartupPullRetryForTests([3_600_000]);
  pulls.resetServerStorageFingerprints();
  markSettingsNotSyncedWithServer();
  resetSyncStatus();
}

before(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'castcut-short-start-'));
  process.env.PROMPT_DATA_DIR = dataDir;
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, BroadcastChannel: undefined });
  sync = await import('@/lib/storage/auto-storage-sync');
  pulls = await import('@/lib/storage/sync');
  newBrowser();
  route = await import('@/app/api/storage/route');
  scriptRoute = await import('@/app/api/scene-scripts/route');
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const method = init?.method?.toUpperCase() ?? 'GET';
    if (url.pathname === '/api/scene-scripts') {
      if (method === 'GET') scriptsAsked.push(url.search);
      if (scriptsAnswer === 'fails') return Response.json({ error: 'Busy' }, { status: 503 });
      if (scriptsAnswer === 'offline') throw new TypeError('Failed to fetch');
      if (typeof scriptsAnswer === 'number') return Response.json({}, { status: scriptsAnswer });
      if (scriptsAnswer === 'never')
        await new Promise((_, stop) => {
          init?.signal?.addEventListener('abort', () => stop(new Error('aborted')));
        });
      const server = process.env.PROMPT_DATA_DIR;
      if (scriptsAnswer === 'late') await new Promise(done => setTimeout(done, 1500));
      // Sent in the row before: not to this row's server.
      if (server !== process.env.PROMPT_DATA_DIR) return Response.json({}, { status: 503 });
      const { body, headers } = init ?? {};
      return scriptRoute[method as 'GET'](new Request(url, { method, body, headers }));
    }
    if (url.pathname === '/api/health') return Response.json({ storage: { enabled: storageOn } });
    if (url.pathname === '/api/storage' && (method === 'POST' || method === 'PUT')) {
      if (method === 'PUT' && url.searchParams.get('namespace') === 'studio-extras' && extrasFail)
        return Response.json({}, { status: 503 });
      if (method === 'PUT' && url.searchParams.get('namespace') === 'settings-cache') {
        if (settingsFail) return Response.json({}, { status: 503 });
        asked();
        await held;
      }
      if (method === 'POST' && slowSaves) await new Promise(done => setTimeout(done, slowSaves));
      const { body, headers } = init!;
      return route[method](new Request(url, { method, body, headers }));
    }
    return Response.json({ ok: true });
  }) as typeof fetch;
  await import('@/lib/play/features');
  await import('@/lib/day/day-board-store');
  ({ createRoot } = await import('react-dom/client'));
  useShort = (await import('@/hooks/useDayPlannerToolOrchestration')).useDayPlannerToolOrchestration;
});

after(async () => {
  newPage();
  sync.resetStartupPullRetryForTests();
  if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
  else process.env.PROMPT_DATA_DIR = previousDataDir;
  rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(() => {
  process.env.PROMPT_DATA_DIR = mkdtempSync(join(dataDir, 'server-'));
  storageOn = true;
  settingsFail = false;
  extrasFail = false;
  minute = 60_000;
  halfMinute = 30_000;
  slowSaves = 0;
  held = null;
  asked = () => {};
  for (const { id } of getSystemTrayMessages()) dismissSystemTrayMessage(id);
  newBrowser();
});
afterEach(async () => {
  await leave();
  newPage();
});

const DAY_AGO = 86_400_000;
const slot = (id: string, words: string) => ({
  id,
  label: id === 'morning' ? 'Morning' : 'Night',
  location: 'kitchen',
  sceneHints: words,
});
const still = (cast: string) => ({
  slotId: 'morning',
  promptId: `${cast}-still`,
  restoredFor: `${cast}-still`,
  status: 'completed',
  imageUrl: `/view/${cast}.png`,
});
const shortOf = (cast: string) => ({
  slots: [slot('morning', `${cast} reads`), slot('night', `${cast} sleeps`)],
  dayLength: 2,
  dayMood: 'sport',
  stills: [still(cast)],
});
const away = (cast: string) => ({ ...shortOf(cast), at: 5 });
/** Ada's Short on the board, Bea's and Cy's put away, and Short's own settings. */
const SERVER_DAY = {
  ...shortOf('ada'),
  schemaVersion: 1,
  stillsCharacterId: 'ada',
  shortLink: { castId: 'ada', scriptId: 'ada-script', fingerprint: 'f', syncedAt: 1 },
  dayThread: { premise: 'a week by the sea' },
  parkedDays: { bea: away('bea'), cy: away('cy') },
  shortLinkedFor: ['ada', 'bea', 'cy'],
  notes: 'saved notes',
  dayClipExtraSeconds: 4,
  widescreenFilm: true,
  faceFinish: false,
};

type Saved = { shared: Record<string, unknown>; tools: { day: Record<string, never> & DayToolCache } };

/** The server's settings, as it keeps them. */
async function onServer(): Promise<Saved> {
  const url = 'http://localhost/api/storage?namespace=settings-cache';
  return (await (await route.PUT(new Request(url, { method: 'PUT' }))).json()).data;
}

async function store(namespace: string, data: unknown) {
  const response = await route.POST(
    new Request('http://localhost/api/storage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ namespace, data }),
    })
  );
  assert.equal(response.status, 200);
}

async function serverHas(day: object | null, shared: object = { activeCharacterId: 'ada' }) {
  await store('settings-cache', {
    ...loadSettingsCache(),
    shared: { ...loadSettingsCache().shared, ...shared },
    tools: day ? { day } : {},
    updatedAt: Date.now() - DAY_AGO,
  });
}

const casts = () =>
  saveCharacters(
    ['ada', 'bea', 'cy', 'dee'].map(id => ({ ...createBlankCharacter(id), id, name: id }))
  );
const pick = (cast: string) =>
  saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId: cast });
/** What Short saves for one changed field: its whole day, the defaults included. */
const pageSaves = (patch: object) =>
  saveToolSettings('day', {
    ...loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE),
    slots: [],
    stills: [],
    ...patch,
  } as DayToolCache);
const NOTE = { shortLinkedFor: ['ada'] };
const TYPED = { slots: [slot('morning', 'typed here')], dayLength: 3, ...NOTE };

/** A start whose settings answer waits while `during` runs, then a save to the server. */
async function startWhile(during: () => unknown) {
  let answer = () => {};
  held = new Promise(done => (answer = done));
  const waiting = new Promise<void>(done => (asked = done));
  const start = sync.autoPullStorageIfEmpty();
  await waiting;
  try {
    await during();
  } finally {
    // Also when a row fails in there: the next one's start would share this answer.
    answer();
    await start;
  }
  await sync.autoPushStorageDebounced();
}

const words = (day: Partial<DayToolCache> | undefined) =>
  (day?.slots ?? []).map(entry => entry.sceneHints).filter(Boolean);
const pictures = (day: Partial<DayToolCache> | undefined) =>
  (day?.stills ?? []).map(entry => entry.imageUrl).filter(Boolean);
const board = () => loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE);
const json = (value: unknown) => JSON.parse(JSON.stringify(value ?? null));
const sorted = (day: DayToolCache) => ({
  ...json(day),
  shortLinkedFor: [...(day.shortLinkedFor ?? [])].sort(),
});

describe('Short opened before the server’s settings are here keeps the Shorts on the server', () => {
  it('only its own note saved: every Short, link and setting is as it was', async () => {
    await serverHas(SERVER_DAY);
    await startWhile(() => {
      pick('ada');
      pageSaves(NOTE);
    });
    assert.deepEqual(sorted((await onServer()).tools.day), sorted(SERVER_DAY as never));
    assert.deepEqual(words(board()), ['ada reads', 'ada sleeps']);
  });

  it('a mood picked on the empty board doesn’t mix into the Short', async () => {
    await serverHas(SERVER_DAY);
    await startWhile(() => {
      pick('ada');
      pageSaves({ ...NOTE, dayMood: 'vacation', dayLength: 6 });
    });
    assert.deepEqual(sorted((await onServer()).tools.day), sorted(SERVER_DAY as never));
  });

  for (const onlyWords of [false, true])
    for (const next of ['bea', 'dee'])
      it(`${next} opened during the wait${onlyWords ? ', the open Short has only words' : ''}: each Short is under its own Cast`, async () => {
        const open = onlyWords ? { stills: [], shortLink: undefined } : {};
        await serverHas({ ...SERVER_DAY, ...open });
        await startWhile(() => {
          pick(next);
          pageSaves({ shortLinkedFor: [next] });
        });
        const { shared, tools } = await onServer();
        const parked = tools.day.parkedDays ?? {};
        assert.equal(shared.activeCharacterId, next);
        assert.deepEqual(words(tools.day), next === 'bea' ? ['bea reads', 'bea sleeps'] : []);
        assert.deepEqual(pictures(tools.day), next === 'bea' ? ['/view/bea.png'] : []);
        assert.deepEqual(words(parked.ada), ['ada reads', 'ada sleeps']);
        assert.deepEqual(pictures(parked.ada), onlyWords ? [] : ['/view/ada.png']);
        assert.equal(parked.ada?.shortLink?.scriptId, onlyWords ? undefined : 'ada-script');
        assert.deepEqual(parked.ada?.dayThread, SERVER_DAY.dayThread);
        assert.deepEqual(json(parked.cy), json(SERVER_DAY.parkedDays.cy));
        assert.deepEqual(Object.keys(parked).sort(), next === 'bea' ? ['ada', 'cy'] : ['ada', 'bea', 'cy']);
        assert.equal(tools.day.notes, 'saved notes');
      });

  it('the first try fails and a later one succeeds', async () => {
    await serverHas(SERVER_DAY);
    settingsFail = true;
    await sync.autoPullStorageIfEmpty();
    pick('ada');
    pageSaves(NOTE);
    settingsFail = false;
    await startWhile(() => {});
    assert.deepEqual(sorted((await onServer()).tools.day), sorted(SERVER_DAY as never));
  });

  it('notes typed during the wait stay, and so do the Shorts', async () => {
    await serverHas(SERVER_DAY);
    await startWhile(() => {
      pick('ada');
      pageSaves({ ...NOTE, notes: 'typed notes', dayClipExtraSeconds: 2 });
    });
    assert.deepEqual(
      sorted((await onServer()).tools.day),
      sorted({ ...SERVER_DAY, notes: 'typed notes', dayClipExtraSeconds: 2 } as never)
    );
  });

  it('after Reset local data', async () => {
    await serverHas(SERVER_DAY);
    await startWhile(() => {});
    clearAllLocalPromptData();
    assert.deepEqual(words(board()), []);
    newPage();
    await startWhile(() => {
      pick('ada');
      pageSaves(NOTE);
    });
    assert.deepEqual(sorted((await onServer()).tools.day), sorted(SERVER_DAY as never));
  });
});

describe('What this page didn’t touch', () => {
  it('a put-away Short stays exactly as stored, with its script’s Shots and with only a mood', async () => {
    casts();
    pick('bea');
    saveToolSettings('day', { ...shortOf('bea'), stillsCharacterId: 'bea' } as never);
    const made = saveDayAsShort({ day: board(), castId: 'bea', leadName: 'bea' });
    assert.ok('link' in made);
    saveToolSettings('day', { shortLink: made.link });
    const slim = json(loadSettingsCache().tools.day) as DayToolCache;
    assert.equal(slim.slots?.[0]?.sceneHints, undefined);
    const { slots, stills, dayLength, dayMood, shortLink } = slim;
    const bea = { slots, stills, dayLength, dayMood, shortLink, at: 5 };
    const { tools } = loadSettingsCache();
    await store('settings-cache', {
      ...loadSettingsCache(),
      shared: { ...loadSettingsCache().shared, activeCharacterId: 'ada' },
      tools: { ...tools, day: { ...SERVER_DAY, parkedDays: { bea, cy: { dayMood: 'sport', at: 6 } } } },
      updatedAt: Date.now() - DAY_AGO,
    });
    const saved = JSON.stringify((await onServer()).tools.day.parkedDays);
    newBrowser();
    await startWhile(() => {
      pick('ada');
      pageSaves(NOTE);
    });
    assert.equal(JSON.stringify((await onServer()).tools.day.parkedDays), saved);
  });

  it('a stored switch turned off during the wait stays off', async () => {
    await serverHas({ ...SERVER_DAY, animateAllDraft: true, allowCompanions: true, isolateSubject: false });
    await startWhile(() => {});
    newPage();
    await startWhile(() => saveToolSettings('day', { ...board(), isolateSubject: true }));
    const { day } = (await onServer()).tools;
    assert.deepEqual([day.isolateSubject, day.animateAllDraft], [true, true]);
  });
});

describe('A moment typed in Short before the server’s settings are here', () => {
  const type = (cast: string) => () => {
    pick(cast);
    pageSaves({ ...TYPED, shortLinkedFor: [cast] });
  };

  for (const onlyWords of [false, true])
    it(`for a Cast without a Short on the server: it stays open${onlyWords ? ', the other has only words' : ''}, the other is put away`, async () => {
      const open = onlyWords ? { stills: [], shortLink: undefined } : {};
      await serverHas({ ...SERVER_DAY, ...open });
      await startWhile(type('dee'));
      const { day } = (await onServer()).tools;
      assert.deepEqual(words(day), ['typed here']);
      assert.deepEqual(pictures(day), []);
      assert.equal(day.shortLink, undefined);
      assert.deepEqual(words(day.parkedDays?.ada), ['ada reads', 'ada sleeps']);
      assert.deepEqual(pictures(day.parkedDays?.ada), onlyWords ? [] : ['/view/ada.png']);
      assert.deepEqual(json(day.parkedDays?.bea), json(SERVER_DAY.parkedDays.bea));
      assert.equal(day.setAsideDay, undefined);
    });

  it('for the Cast open there: it stays, and the saved Short is kept aside whole', async () => {
    await serverHas(SERVER_DAY);
    await startWhile(type('ada'));
    const { day } = (await onServer()).tools;
    assert.deepEqual([words(day), pictures(day), day.dayMood], [['typed here'], [], 'everyday']);
    assert.equal(day.shortLink, undefined);
    assert.equal(day.setAsideDay?.castId, 'ada');
    assert.equal(day.setAsideDay?.ownLink, true);
    for (const field of ['slots', 'stills', 'shortLink', 'dayThread', 'dayMood', 'dayLength'] as const)
      assert.deepEqual(json(day.setAsideDay?.[field]), json(SERVER_DAY[field]), field);
    assert.deepEqual(json(day.parkedDays), json(SERVER_DAY.parkedDays));
    assert.equal(day.notes, 'saved notes');
  });

  it('for a Cast put away there: the same, and the open Short is put away', async () => {
    await serverHas(SERVER_DAY);
    await startWhile(type('bea'));
    const { day } = (await onServer()).tools;
    assert.deepEqual([words(day), pictures(day)], [['typed here'], []]);
    assert.equal(day.setAsideDay?.castId, 'bea');
    assert.deepEqual(words(day.setAsideDay), ['bea reads', 'bea sleeps']);
    assert.deepEqual(pictures(day.setAsideDay), ['/view/bea.png']);
    assert.deepEqual(Object.keys(day.parkedDays ?? {}).sort(), ['ada', 'cy']);
    assert.deepEqual(words(day.parkedDays?.ada), ['ada reads', 'ada sleeps']);
  });

  it('for two Casts with a Short there: the open one gets the place, the other one’s words a notice', async () => {
    casts();
    await serverHas(SERVER_DAY);
    await startWhile(() => {
      type('ada')();
      const { slots, stills } = away('cy');
      const cy = { slots: [{ ...slots[0]!, sceneHints: 'cy typed', partnerLine: 'Hello' }], stills, at: 7 };
      saveToolSettings('day', { ...board(), parkedDays: { cy } } as never);
    });
    const { day } = (await onServer()).tools;
    assert.deepEqual([words(day), day.setAsideDay?.castId], [['typed here'], 'ada']);
    assert.deepEqual(json(day.parkedDays), json(SERVER_DAY.parkedDays));
    const [notice, ...more] = getSystemTrayMessages();
    assert.equal(more.length, 0);
    assert.match(notice!.text, /for cy\. [\s\S]*cy typed\nHello”$/);
  });

  it('with a Short already kept aside: the saved ones stay, and the words are in a notice that stays', async () => {
    const setAsideDay = { ...away('cy'), castId: 'cy', reason: 'an episode', ownLink: true };
    await serverHas({ ...SERVER_DAY, setAsideDay });
    await startWhile(type('ada'));
    const { day } = (await onServer()).tools;
    assert.deepEqual(sorted(day), sorted({ ...SERVER_DAY, setAsideDay } as never));
    const [notice, ...more] = getSystemTrayMessages();
    assert.equal(more.length, 0);
    assert.equal(notice?.sticky, true);
    // Copied; and where the browser can't copy, the words are shown.
    const copied: string[] = [];
    const clipboard = { writeText: async (text: string) => void copied.push(text) };
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard });
    notice!.buttons!.find(button => button.label === 'Copy')!.onClick();
    assert.match(copied[0] ?? '', /typed here/);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    notice!.buttons![0]!.onClick();
    await new Promise(done => setTimeout(done, 5));
    assert.ok(getSystemTrayMessages().some(message => message.text.includes('typed here')));
  });
});

describe('A browser with its own work, but no Short yet', () => {
  const ownWork = () =>
    savePromptHistoryStore([
      { id: 'p', tool: 'flux', prompt: 'x', model: 'flux', timestamp: 1 },
    ] as never);

  it('keeps the Shorts on the server', async () => {
    ownWork();
    await serverHas(SERVER_DAY);
    await startWhile(() => {
      pick('ada');
      pageSaves(NOTE);
    });
    assert.deepEqual(sorted((await onServer()).tools.day), sorted(SERVER_DAY as never));
  });

  it('keeps them with an earlier note of its own and nothing made', async () => {
    ownWork();
    pick('ada');
    pageSaves(NOTE);
    await serverHas(SERVER_DAY);
    await startWhile(() => pageSaves(NOTE));
    assert.deepEqual(sorted((await onServer()).tools.day), sorted(SERVER_DAY as never));
  });

  it('keeps what was typed too', async () => {
    ownWork();
    await serverHas(SERVER_DAY);
    await startWhile(() => {
      pick('ada');
      pageSaves(TYPED);
    });
    const { day } = (await onServer()).tools;
    assert.deepEqual(words(day), ['typed here']);
    assert.deepEqual(words(day.setAsideDay), ['ada reads', 'ada sleeps']);
    assert.deepEqual(json(day.parkedDays), json(SERVER_DAY.parkedDays));
  });
});

describe('What a start does as before', () => {
  /** Ada's Short is here as on the server; then, as the next start waits, its board is emptied. */
  const emptiedWithItsLink = async (own: boolean) => {
    await serverHas(SERVER_DAY);
    await startWhile(() => {});
    assert.deepEqual(words(board()), ['ada reads', 'ada sleeps']);
    if (own)
      savePromptHistoryStore([
        { id: 'p', tool: 'flux', prompt: 'x', model: 'flux', timestamp: 1 },
      ] as never);
    await serverHas(SERVER_DAY);
    newPage();
    await startWhile(() =>
      saveToolSettings('day', { ...board(), slots: [], stills: [], shortLink: undefined, dayThread: undefined })
    );
    const { day } = (await onServer()).tools;
    assert.deepEqual([words(day), pictures(day), day.shortLink], [[], [], undefined]);
    return day;
  };

  it('a board emptied on purpose stays empty, in a browser with its own work', async () => {
    const day = await emptiedWithItsLink(true);
    assert.deepEqual(json(day.parkedDays), json(SERVER_DAY.parkedDays));
  });

  it('a board emptied with its link gone: the old Short is put away, and is back at the next start', async () => {
    // To the server it looks as in a browser that never had her Short: kept rather than lost.
    const { ada, ...others } = (await emptiedWithItsLink(false)).parkedDays ?? {};
    assert.deepEqual(json(others), json(SERVER_DAY.parkedDays));
    assert.equal(ada?.at, 0);
    assert.deepEqual([words(ada), pictures(ada)], [['ada reads', 'ada sleeps'], ['/view/ada.png']]);
    assert.deepEqual(json(ada?.shortLink), SERVER_DAY.shortLink);
    newPage();
    await startWhile(() => {});
    for (const day of [board(), (await onServer()).tools.day]) {
      assert.deepEqual([words(day), pictures(day)], [['ada reads', 'ada sleeps'], ['/view/ada.png']]);
      assert.deepEqual(Object.keys(day.parkedDays ?? {}).sort(), ['bea', 'cy']);
    }
  });

  it('a Short changed during the wait: the change counts, nothing is kept aside', async () => {
    await serverHas(SERVER_DAY);
    await startWhile(() => {});
    newPage();
    await startWhile(() =>
      saveToolSettings('day', { ...board(), slots: [slot('morning', 'changed')] as never })
    );
    const { day } = (await onServer()).tools;
    assert.deepEqual(words(day), ['changed']);
    assert.equal(day.setAsideDay, undefined);
  });

  it('a server with nothing saved gets what is here', async () => {
    casts();
    pick('ada');
    pageSaves(TYPED);
    await sync.autoPullStorageIfEmpty();
    await sync.autoPushStorageDebounced();
    assert.deepEqual(words((await onServer()).tools.day), ['typed here']);
  });
});

describe('A second start on what the first one joined', () => {
  const KEPT = { ...away('cy'), castId: 'cy', reason: 'x', ownLink: true };
  const notices = () => getSystemTrayMessages().map(({ text }) => text);
  const lines = (day: Partial<DayToolCache> | undefined) =>
    (day?.slots ?? []).map(entry => entry.line).filter(Boolean);
  /** The settings arrive, the Cast and stories don't. */
  async function halfStart(during: () => unknown) {
    extrasFail = true;
    await startWhile(during);
    extrasFail = false;
    assert.equal(getSyncStatus().pullFailedAt !== undefined, true);
  }
  const typed = () => {
    pick('ada');
    pageSaves(TYPED);
  };
  const editSaved = () =>
    saveToolSettings('day', { ...board(), slots: [slot('morning', 'edited here'), slot('night', 'ada sleeps')] } as never);

  for (const then of ['tried again', 'reloaded after half a start', 'reloaded before the push arrived', 'a second tab'])
    it(`a typed Short, ${then}: it stays open, the saved one is kept aside once`, async () => {
      casts();
      await serverHas(SERVER_DAY);
      const empty = loadSettingsCache();
      if (then === 'tried again' || then === 'reloaded after half a start') await halfStart(typed);
      else {
        // Its push never arrives.
        slowSaves = 300;
        let answer = () => {};
        held = new Promise(done => (answer = done));
        const waiting = new Promise<void>(done => (asked = done));
        const start = sync.autoPullStorageIfEmpty();
        await waiting;
        typed();
        answer();
        await start;
        slowSaves = 0;
      }
      assert.deepEqual([words(board()), words(board().setAsideDay)], [['typed here'], ['ada reads', 'ada sleeps']]);
      if (then !== 'tried again') newPage();
      if (then === 'a second tab') {
        const server = (await onServer()) as never;
        saveSettingsCache(mergeStartupServerSettings(empty as never, loadSettingsCache() as never, server, empty as never));
      } else await startWhile(() => {});
      for (const day of then === 'a second tab' ? [board()] : [board(), (await onServer()).tools.day]) {
        assert.deepEqual(words(day), ['typed here']);
        assert.deepEqual([words(day.setAsideDay), pictures(day.setAsideDay)], [['ada reads', 'ada sleeps'], ['/view/ada.png']]);
        assert.equal(day.setAsideDay?.castId, 'ada');
        assert.deepEqual(Object.keys(day.parkedDays ?? {}).sort(), ['bea', 'cy']);
      }
      assert.deepEqual(notices(), []);
    });

  for (const taken of [false, true])
    it(`the saved Short edited between two tries${taken ? ', a Short already kept aside' : ''}: the edit stays, nothing more is kept aside`, async () => {
      casts();
      await serverHas(taken ? { ...SERVER_DAY, setAsideDay: KEPT } : SERVER_DAY);
      await halfStart(() => {
        pick('ada');
        pageSaves(NOTE);
      });
      assert.deepEqual(words(board()), ['ada reads', 'ada sleeps']);
      editSaved();
      await startWhile(() => {});
      for (const day of [board(), (await onServer()).tools.day]) {
        assert.deepEqual([words(day), pictures(day)], [['edited here', 'ada sleeps'], ['/view/ada.png']]);
        assert.equal(day.setAsideDay?.castId, taken ? 'cy' : undefined);
        assert.deepEqual(Object.keys(day.parkedDays ?? {}).sort(), ['bea', 'cy']);
      }
      assert.deepEqual(notices(), []);
    });

  it('the place aside is taken on the server between two tries: the saved Short stays, the typed words are in a notice', async () => {
    casts();
    await serverHas(SERVER_DAY);
    await halfStart(typed);
    const saved = await onServer();
    await store('settings-cache', { ...saved, tools: { ...saved.tools, day: { ...saved.tools.day, setAsideDay: KEPT } } });
    await startWhile(() => {});
    for (const day of [board(), (await onServer()).tools.day]) {
      assert.deepEqual([words(day), pictures(day)], [['ada reads', 'ada sleeps'], ['/view/ada.png']]);
      assert.equal(day.setAsideDay?.castId, 'cy');
    }
    assert.deepEqual(notices().map(text => /typed here/.test(text)), [true]);
  });

  it('changed in another browser between two tries, not here: the newer one is taken, nothing is kept aside', async () => {
    casts();
    await serverHas(SERVER_DAY);
    await halfStart(() => {
      pick('ada');
      pageSaves(NOTE);
    });
    const saved = await onServer();
    const { day } = saved.tools;
    const newer = { slots: [slot('morning', 'changed elsewhere')], parkedDays: { ...day.parkedDays, bea: { ...away('bea'), slots: [slot('morning', 'bea elsewhere')] } } };
    await store('settings-cache', { ...saved, tools: { ...saved.tools, day: { ...day, ...newer } } });
    await startWhile(() => {});
    for (const now of [board(), (await onServer()).tools.day]) {
      assert.deepEqual([words(now), words(now.parkedDays?.bea)], [['changed elsewhere'], ['bea elsewhere']]);
      assert.equal(now.setAsideDay, undefined);
    }
    assert.deepEqual(notices(), []);
  });

  for (const cleared of ['Reset local data', 'cleared in another tab'])
    it(`${cleared} on a page that has had its start, then another one: every Short and setting is as saved`, async () => {
      casts();
      await serverHas(SERVER_DAY);
      await startWhile(() => pick('ada'));
      const saved = (await onServer()).tools.day;
      if (cleared === 'Reset local data') clearAllLocalPromptData();
      else {
        saveSettingsCache({ shared: {}, tools: {} } as never);
        markLocalResetPullFirst({ reset: true });
        markSettingsNotSyncedWithServer();
      }
      await startWhile(() => {
        pick('ada');
        // Short saves its defaults with the note, unless the clearing was elsewhere.
        if (cleared === 'Reset local data') pageSaves(NOTE);
      });
      const { day } = (await onServer()).tools;
      assert.deepEqual(sorted(day), sorted(saved));
      assert.deepEqual([words(board()), board().notes], [['ada reads', 'ada sleeps'], 'saved notes']);
    });

  for (const when of ['after a failed start', 'while a start runs'])
    for (const then of ['nothing touched', 'Short saved its defaults', 'a new Short typed'])
      it(`Reset local data ${when}, ${then}: the saved Shorts stay`, async () => {
        casts();
        await serverHas(SERVER_DAY);
        await startWhile(() => pick('ada'));
        const saved = (await onServer()).tools.day;
        // The next page in the same browser, with the saved Shorts in it.
        newPage();
        assert.deepEqual(words(board()), ['ada reads', 'ada sleeps']);
        const reset = () => {
          clearAllLocalPromptData();
          assert.deepEqual(words(board()), []);
          // The reset closes the Cast as well: she is opened again.
          pick('ada');
          if (then !== 'nothing touched') pageSaves(then === 'a new Short typed' ? TYPED : NOTE);
        };
        if (when === 'while a start runs') await startWhile(reset);
        else {
          settingsFail = true;
          await sync.autoPullStorageIfEmpty();
          settingsFail = false;
          reset();
          await startWhile(() => {});
        }
        const { day } = (await onServer()).tools;
        const shorts = { ada: day, ...day.parkedDays };
        if (then === 'a new Short typed') {
          assert.deepEqual([words(day), day.setAsideDay?.castId], [['typed here'], 'ada']);
          shorts.ada = day.setAsideDay as never;
        } else assert.equal(day.setAsideDay, undefined);
        assert.deepEqual(
          Object.entries(shorts).map(([cast, short]) => [cast, words(short), pictures(short)]).sort(),
          ['ada', 'bea', 'cy'].map(cast => [cast, [`${cast} reads`, `${cast} sleeps`], [`/view/${cast}.png`]])
        );
        assert.deepEqual([day.notes, json(day.parkedDays)], ['saved notes', json(saved.parkedDays)]);
        assert.deepEqual(notices(), []);
      });

  it('a Short with only an outfit and no room for it: the notice says so and has no empty Copy', async () => {
    casts();
    await serverHas({ ...SERVER_DAY, setAsideDay: KEPT });
    await startWhile(() => {
      pick('ada');
      pageSaves({ slots: [{ id: 'morning', label: 'Morning', wardrobeId: 'red-dress' }], dayLength: 3, ...NOTE });
    });
    assert.deepEqual(words(board()), ['ada reads', 'ada sleeps']);
    assert.deepEqual(lines(board()), []);
    const [notice, ...more] = getSystemTrayMessages();
    assert.equal(more.length, 0);
    assert.match(notice!.text, /without words.*couldn't be kept/);
    assert.doesNotMatch(notice!.text, /Copy|“”/);
    assert.equal(notice!.buttons?.length ?? 0, 0);
  });
});

describe('The Short page, open before the server’s settings are here', () => {
  const type = (text: string) =>
    act(async () => short.updateSlot(short.slots[0]!.id, { location: 'kitchen', sceneHints: text }));
  const scripts = () => loadSceneScriptStore().scripts.filter(script => script.castId === 'ada');

  /** Made in another browser, with its script, and saved on the server. */
  async function madeElsewhere(own: object = {}) {
    casts();
    pick('ada');
    saveToolSettings('day', { ...SERVER_DAY, shortLink: undefined, ...own } as never);
    const made = saveDayAsShort({ day: { ...board(), dayMood: dayMoodFlavor(board()) }, castId: 'ada', leadName: 'ada' });
    assert.ok('link' in made);
    saveToolSettings('day', { shortLink: made.link });
    await sync.autoPullStorageIfEmpty();
    await sync.autoPushStorageDebounced();
    assert.equal(scripts().length, 1);
    await store('settings-cache', { ...(await onServer()), updatedAt: Date.now() - DAY_AGO });
    newBrowser();
    casts();
    assert.equal(scripts().length, 0);
    return onServerScripts();
  }

  /** What the server keeps of Ada's scripts and Shots, and which script the Short is linked to. */
  async function onServerScripts() {
    const answer = await scriptRoute.GET(new Request('http://localhost/api/scene-scripts'));
    const kept = ((await answer.json()) as { scripts: SavedScript[] }).scripts;
    const { tools } = await onServer();
    const shots = (tools as { scene?: { scenes?: unknown[] } }).scene?.scenes ?? [];
    return {
      scripts: kept.map(script => [script.id, script.shots?.length]),
      shots: shots.length,
      link: tools.day.shortLink?.scriptId,
    };
  }

  it('shows the server’s board once it is here, and nothing puts the empty one back', async () => {
    const made = await madeElsewhere();
    const saved = (await onServer()).tools.day;
    await startWhile(async () => {
      pick('ada');
      await openShort();
      await pass(2000);
      assert.deepEqual(words(board()), []);
    });
    await pass(2500);
    assert.deepEqual(short.slots.map(entry => entry.sceneHints), ['ada reads', 'ada sleeps']);
    assert.deepEqual(pictures({ stills: short.stills }), ['/view/ada.png']);
    await act(async () => short.updateToolSettings({ notes: 'typed later' }));
    await pass(100);
    await sync.autoPushStorageDebounced();
    const { day } = (await onServer()).tools;
    assert.deepEqual([words(board()), pictures(board())], [['ada reads', 'ada sleeps'], ['/view/ada.png']]);
    assert.deepEqual(json(day.parkedDays), json(saved.parkedDays));
    assert.equal(day.shortLink?.scriptId, saved.shortLink?.scriptId);
    assert.deepEqual([...(day.shortLinkedFor ?? [])].sort(), ['ada', 'bea', 'cy']);
    assert.deepEqual([day.notes, day.dayClipExtraSeconds], ['typed later', 4]);
    assert.equal(made.shots, 2);
    assert.deepEqual(await onServerScripts(), made);
  });

  for (const [what, own] of [
    ['a mood it reads as another', { dayMood: 'intimate', intimatePlayful: true }],
    ['moments in its own order', { slotOrder: ['night', 'morning'] }],
  ] as const)
    it(`the page draws the saved Short with ${what}: same script, link and Shots`, async () => {
      const made = await madeElsewhere(own);
      await startWhile(async () => {
        pick('ada');
        await openShort();
        await pass(700);
      });
      await pass(3000);
      await sync.autoPushStorageDebounced();
      assert.deepEqual(await onServerScripts(), made);
      assert.equal(made.scripts.length, 1);
      assert.equal(scripts().length, 0);
      // Nothing was changed here: the server isn't asked, and nothing is said.
      assert.deepEqual([scriptsAsked, said], [[], null]);
    });

  for (const way of ['late', 'fails', 'never', 'answers'] as const)
    it(`the saved Short is changed here, its script ${way === 'answers' ? 'is gone on the server: it gets one new one' : `isn’t here and the answer for it ${way === 'late' ? 'is late: the change goes into it' : `${way === 'fails' ? 'fails' : 'never comes'}: no new one is made`}`}`, async () => {
      minute = 300;
      const made = await madeElsewhere();
      if (way === 'answers') {
        const gone = new URLSearchParams({ id: made.link!, at: String(Date.now() + 1000) });
        await scriptRoute.DELETE(
          new Request(`http://localhost/api/scene-scripts?${gone}`, { method: 'DELETE' })
        );
      }
      scriptsAnswer = way;
      await startWhile(async () => {
        pick('ada');
        await openShort();
        await pass(700);
      });
      await pass(1000);
      await type('changed here');
      // (Late: each of the two answers takes its time.)
      await pass(way === 'late' ? 9000 : way === 'answers' ? 6000 : 3500);
      await sync.autoPushStorageDebounced();
      const after = await onServerScripts();
      assert.deepEqual(words(board()), ['changed here', 'ada sleeps']);
      // One change: asked once, and for this script only. Here at last, it is asked for once more
      // right before the change goes into it (#729).
      assert.deepEqual(scriptsAsked, Array(way === 'late' ? 2 : 1).fill(`?id=${made.link}`));
      if (way === 'answers') {
        assert.equal(after.scripts.length, 1);
        assert.notEqual(after.link, made.link);
        assert.equal(after.link, after.scripts[0]![0]);
        return;
      }
      assert.deepEqual(after, made);
      assert.equal(scripts().length, way === 'late' ? 1 : 0);
      if (way === 'late') assert.match(JSON.stringify(scripts()[0]), /changed here/);
    });

  const NOT_LOADED =
    "This Short's script couldn't be loaded. What you change here stays on its cards for now. It will be tried again by itself.";

  /** The saved Short is here, its script isn't, and one card was changed. */
  async function changedWithoutScript(answer: typeof scriptsAnswer) {
    const made = await madeElsewhere();
    await startWhile(() => pick('ada'));
    scriptsAnswer = answer;
    await openShort();
    await pass(300);
    assert.deepEqual([said, scriptsAsked], [null, []]);
    await type('changed here');
    return made;
  }

  for (const answer of ['offline', 401, 403, 500, 'never'] as const)
    it(`no answer about its script (${answer}): Short says so and makes none`, async t => {
      const limits: number[] = [];
      if (answer === 'never') t.mock.method(AbortSignal, 'timeout', (ms: number) => {
        limits.push(ms);
        const stop = new AbortController();
        setTimeout(() => stop.abort(), 500);
        return stop.signal;
      });
      const made = await changedWithoutScript(answer);
      await pass(2500);
      assert.equal(said, NOT_LOADED);
      if (answer === 'never') assert.deepEqual([...new Set(limits)], [10_000]);
      assert.equal(scripts().length, 0);
      await sync.autoPushStorageDebounced();
      assert.deepEqual(await onServerScripts(), made);
      assert.deepEqual(words(board()), ['changed here', 'ada sleeps']);
    });

  for (const how of ['after half a minute', 'back online', 'back at the window'])
    it(`the server answers again, ${how}: the change goes into the script once, with no other key`, async () => {
      if (how === 'after half a minute') halfMinute = 2500;
      const made = await changedWithoutScript('offline');
      await pass(2000);
      assert.equal(said, NOT_LOADED);
      scriptsAnswer = 'answers';
      if (how === 'back online') window.dispatchEvent(new Event('online'));
      if (how === 'back at the window') window.dispatchEvent(new Event('focus'));
      await pass(5000);
      assert.equal(said, null);
      await sync.autoPushStorageDebounced();
      assert.deepEqual(await onServerScripts(), made);
      assert.match(JSON.stringify(scripts()), /changed here/);
      const asked = scriptsAsked.length;
      // No answer, the script, and once more right before the change goes into it (#729).
      assert.equal(asked, 3);
      await pass(3000);
      assert.equal(scriptsAsked.length, asked);
    });

  it('Intimate and Playful, last written into its script with Short closed, no answer about it: what is said is true', async () => {
    casts();
    pick('ada');
    saveToolSettings('day', { ...SERVER_DAY, shortLink: undefined, dayMood: 'intimate', intimatePlayful: true } as never);
    const made = saveDayAsShort({ day: { ...board(), dayMood: dayMoodFlavor(board()) }, castId: 'ada', leadName: 'ada' });
    assert.ok('link' in made);
    saveToolSettings('day', { shortLink: made.link });
    // A line sent to the card from another page, and the app-wide writer.
    saveToolSettings('day', {
      slots: board().slots!.map((card, index) => (index ? card : { ...card, line: 'sent from Shot' })),
    });
    assert.equal(writeBoardIntoShort().wrote, true);
    await sync.autoPullStorageIfEmpty();
    await sync.autoPushStorageDebounced();
    await store('settings-cache', { ...(await onServer()), updatedAt: Date.now() - DAY_AGO });
    newBrowser();
    casts();
    const before = await onServerScripts();
    await startWhile(() => pick('ada'));
    scriptsAnswer = 'offline';
    await openShort();
    await pass(2500);
    // Nothing was changed here: it may say that the script isn't here, not that a change waits.
    assert.equal(said, NOT_LOADED);
    assert.doesNotMatch(String(said), /your change/i);
    assert.equal(scripts().length, 0);
    await sync.autoPushStorageDebounced();
    assert.deepEqual(await onServerScripts(), before);
  });

  it('Short left and opened again with the change still waiting: asked again by itself', async () => {
    const made = await changedWithoutScript('offline');
    await pass(2000);
    await leave();
    scriptsAnswer = 'answers';
    await openShort();
    await pass(4500);
    await sync.autoPushStorageDebounced();
    assert.deepEqual(await onServerScripts(), made);
    assert.match(JSON.stringify(scripts()), /changed here/);
  });

  it('its script was deleted in this browser: a new one without asking, also offline', async () => {
    casts();
    pick('ada');
    saveToolSettings('day', { ...SERVER_DAY, shortLink: undefined } as never);
    const made = saveDayAsShort({ day: board(), castId: 'ada', leadName: 'ada' });
    assert.ok('link' in made);
    saveToolSettings('day', { shortLink: made.link });
    await sync.autoPullStorageIfEmpty();
    applySceneScriptsPatch(removeScriptPatch(scriptsCacheOf(loadSceneScriptStore()), made.link.scriptId));
    scriptsAnswer = 'offline';
    await openShort();
    await pass(500);
    scriptsAsked = [];
    await type('changed here');
    await pass(4500);
    assert.deepEqual([scriptsAsked, said], [[], null]);
    assert.equal(scripts().length, 1);
    assert.notEqual(scripts()[0]!.id, made.link.scriptId);
    assert.equal(board().shortLink?.scriptId, scripts()[0]!.id);
  });

  it('typed on while there is no room for it: one notice for the Cast, with all its words', async () => {
    casts();
    const kept = { ...away('cy'), castId: 'cy', reason: 'x', ownLink: true };
    await serverHas({ ...SERVER_DAY, setAsideDay: kept });
    await startWhile(async () => {
      await openShort();
      await pass(700);
      await act(async () => short.updateShared({ activeCharacterId: 'ada' }));
      fieldUnsaved = true;
    });
    await pass(1500);
    // The page still shows its own empty cards: what is typed now is a late save.
    assert.deepEqual(short.slots.map(entry => entry.sceneHints).filter(Boolean), []);
    const line = async (slot: number, text: string) => {
      await act(async () => short.updateSlot(short.slots[slot]!.id, { line: text }));
      await pass(60);
    };
    await line(0, 'first');
    await line(0, 'first line');
    await line(1, 'second line');
    const notices = () => getSystemTrayMessages().map(({ text }) => text.match(/“([^”]*)”/)?.[1]);
    assert.deepEqual(notices(), ['first line\nsecond line']);
    // Taken out again: the notice with more in it stays, and it is still one.
    await line(1, '');
    assert.deepEqual(notices(), ['first line\nsecond line']);
    // Other words: both are kept.
    await line(0, 'something else');
    assert.deepEqual(notices(), ['something else', 'first line\nsecond line']);
  });

  it('a script the server is asked for: gone, or no answer', async () => {
    const real = globalThis.fetch;
    const answers: Array<[() => Response, boolean | null]> = [
      [() => Response.json({ error: 'No such script.' }, { status: 404 }), false],
      [() => Response.json({ error: 'Server storage disabled. Set PROMPT_DATA_DIR.' }, { status: 503 }), false],
      [() => Response.json({ error: 'Busy' }, { status: 503 }), null],
      [() => Response.json({ error: 'Sign in required.' }, { status: 401 }), null],
      [() => Response.json({ error: 'Blocked' }, { status: 403 }), null],
      [() => Response.json({ error: 'Failed' }, { status: 500 }), null],
      [() => new Response('<html>', { status: 404 }), null],
      [() => Response.json({}), null],
      [() => { throw new TypeError('Failed to fetch'); }, null],
    ];
    try {
      for (const [answer, expected] of answers) {
        globalThis.fetch = (async () => answer()) as typeof fetch;
        assert.equal(await bringSceneScript('ada-script'), expected, String(answer));
      }
    } finally {
      globalThis.fetch = real;
    }
  });

  it('makes no script during the wait', async () => {
    await madeElsewhere();
    await startWhile(async () => {
      pick('ada');
      await openShort();
      await type('typed here');
      await pass(2500);
      assert.deepEqual(words(board()), ['typed here']);
      assert.equal(scripts().length, 0);
    });
    await pass(2500);
    assert.deepEqual(words(board()), ['typed here']);
    assert.deepEqual(words(board().setAsideDay), ['ada reads', 'ada sleeps']);
    // Typed is an edit: it has its script without another key. So it is put away when Bea is
    // opened elsewhere (Short closed). Picking Bea on the open Short page isn't covered here:
    // a Short with only words isn't put away there, as before.
    assert.equal(scripts().length, 1);
    assert.equal(board().shortLink?.scriptId, scripts()[0]!.id);
    await leave();
    for (const cast of ['bea', 'ada']) pick(cast);
    await openShort();
    assert.deepEqual(words(board()), ['typed here']);
    assert.equal(scripts().length, 1);
  });

  for (const how of ['a line typed but not left', 'the first key right after picking the Cast'])
    for (const taken of [false, true])
      it(`${how} when the answer comes${taken ? ', a Short already kept aside' : ''}: the saved Short and the line are both there`, async () => {
        casts();
        const kept = { ...away('cy'), castId: 'cy', reason: 'x', ownLink: true };
        await serverHas(taken ? { ...SERVER_DAY, setAsideDay: kept } : SERVER_DAY);
        const inField = how.startsWith('a line');
        await startWhile(async () => {
          await openShort();
          await pass(700);
          await act(async () => short.updateShared({ activeCharacterId: 'ada' }));
          fieldUnsaved = inField;
        });
        if (inField) await pass(1500);
        assert.deepEqual(short.slots.map(entry => entry.sceneHints).filter(Boolean), []);
        await act(async () => short.updateSlot(short.slots[0]!.id, { line: 'typed line' }));
        fieldUnsaved = false;
        await pass(3000);
        await sync.autoPushStorageDebounced();
        const { tools } = await onServer();
        const { scene } = tools as { scene?: SceneToolCache };
        // A Short with its script is stored slim: its words are in its Shots.
        const day = wholeDayBoard(tools.day, normalizeSavedScenes(scene?.scenes));
        for (const side of [day, board()]) {
          const lines = (side.slots ?? []).map(entry => entry.line).filter(Boolean);
          assert.deepEqual(lines, taken ? [] : ['typed line']);
          const saved = taken ? side : side.setAsideDay;
          assert.deepEqual([words(saved), pictures(saved)], [['ada reads', 'ada sleeps'], ['/view/ada.png']]);
          assert.equal(side.setAsideDay?.castId, taken ? 'cy' : 'ada');
          assert.deepEqual(Object.keys(side.parkedDays ?? {}).sort(), ['bea', 'cy']);
        }
        assert.deepEqual(getSystemTrayMessages().map(({ text }) => /typed line/.test(text)), taken ? [true] : []);
        assert.deepEqual(short.slots.map(entry => entry.sceneHints).filter(Boolean), words(board()));
      });

  it('another Cast picked while the answer waits for a typed line, then a card typed on: her pictures and link stay', async () => {
    casts();
    const shortLink = { castId: 'bea', scriptId: 'bea-script', fingerprint: 'f', syncedAt: 1 };
    const { bea, cy } = SERVER_DAY.parkedDays;
    await serverHas({ ...SERVER_DAY, parkedDays: { bea: { ...bea, shortLink }, cy } });
    await startWhile(async () => {
      await openShort();
      await pass(700);
      await act(async () => short.updateShared({ activeCharacterId: 'ada' }));
      fieldUnsaved = true;
    });
    assert.deepEqual(short.slots.map(entry => entry.sceneHints).filter(Boolean), [], 'not drawn yet');
    await act(async () => short.updateShared({ activeCharacterId: 'bea' }));
    await pass(100);
    await act(async () => short.updateSlot('morning' as never, { sceneHints: 'bea typed' }));
    await pass(300);
    for (const day of [board(), { ...short.toolSettings, slots: short.slots, stills: short.stills }]) {
      assert.deepEqual([words(day), pictures(day)], [['bea typed', 'bea sleeps'], ['/view/bea.png']]);
      assert.equal(day.shortLink?.scriptId, 'bea-script');
    }
    assert.deepEqual([words(board().parkedDays?.ada), pictures(board().parkedDays?.ada)], [['ada reads', 'ada sleeps'], ['/view/ada.png']]);
    assert.equal(board().parkedDays?.ada?.shortLink?.scriptId, 'ada-script');
    assert.deepEqual(json(board().parkedDays?.cy), json(cy));
    assert.equal(board().setAsideDay, undefined);
    assert.deepEqual(getSystemTrayMessages(), []);
  });

  for (const hasOne of [false, true])
    it(`the first words of a Cast ${hasOne ? 'with a saved Short' : 'without a Short'}, another Cast picked while the answer is on its way: they stay hers`, async () => {
      casts();
      await serverHas(SERVER_DAY);
      const cast = hasOne ? 'bea' : 'dee';
      // This browser has a put-away Short already: the one that would take the place of the words.
      saveToolSettings('day', { ...board(), parkedDays: { cy: away('cy') } } as never);
      await startWhile(async () => {
        pick(cast);
        await openShort();
        await type('her first words');
        await pass(1800);
        assert.equal(scripts().length, 0, 'no script yet');
        await act(async () => short.updateShared({ activeCharacterId: 'cy' }));
        await pass(300);
        assert.deepEqual(words(board()), ['cy reads', 'cy sleeps']);
        assert.deepEqual(words(board().parkedDays?.[cast]), ['her first words']);
      });
      await pass(2500);
      for (const side of [board(), (await onServer()).tools.day]) {
        assert.deepEqual(words(side.parkedDays?.[cast]), ['her first words']);
        assert.deepEqual(words(side), ['cy reads', 'cy sleeps']);
        assert.deepEqual(words(side.parkedDays?.ada), ['ada reads', 'ada sleeps']);
        assert.deepEqual(words(side.setAsideDay), hasOne ? ['bea reads', 'bea sleeps'] : []);
      }
      await act(async () => short.updateShared({ activeCharacterId: cast }));
      await pass(300);
      assert.deepEqual(short.slots.map(entry => entry.sceneHints).filter(Boolean), ['her first words']);
    });

  it('typing goes on while the answer comes: all of it stays, the saved Short is kept aside once', async () => {
    casts();
    await serverHas(SERVER_DAY);
    await startWhile(async () => {
      pick('ada');
      await openShort();
      await type('typed');
    });
    for (const text of ['typed h', 'typed he', 'typed her', 'typed here']) await type(text);
    await pass(2500);
    assert.deepEqual(words(board()), ['typed here']);
    assert.deepEqual(words(board().setAsideDay), ['ada reads', 'ada sleeps']);
    assert.deepEqual(getSystemTrayMessages(), []);
    assert.equal(scripts().length, 1);
  });

  it('a setting changed on a page that hasn’t drawn the answer yet: only that one changes', async () => {
    casts();
    await serverHas({ ...SERVER_DAY, isolateSubject: false });
    await startWhile(async () => {
      pick('ada');
      await openShort();
      fieldUnsaved = true;
    });
    await act(async () => short.updateToolSettings({ notes: 'typed', slots: short.slots }));
    await pass(700);
    const { day } = (await onServer()).tools;
    assert.deepEqual([words(board()), pictures(board())], [words(day), pictures(day)]);
    assert.deepEqual([board().notes, board().isolateSubject, board().dayClipExtraSeconds], ['typed', false, 4]);
    fieldUnsaved = false;
    await pass(1500);
    assert.deepEqual(short.slots.map(entry => entry.sceneHints), ['ada reads', 'ada sleeps']);
    assert.equal(board().setAsideDay, undefined);
  });

  it('a start that only adds the Short of the Cast open here: a line typed before it is drawn stays, and so does the Short', async () => {
    casts();
    savePromptHistoryStore([
      { id: 'p', tool: 'flux', prompt: 'x', model: 'flux', timestamp: 1 },
    ] as never);
    pick('bea');
    // Bea was opened here without a Short: Ada's cards are still on the board.
    const ada = away('ada');
    saveToolSettings('day', { ...board(), slots: ada.slots, parkedDays: { ada } } as never);
    // Both copies have the same time: nothing is merged.
    const here = loadSettingsCache();
    const day = { ...here.tools.day, parkedDays: { ada, bea: away('bea') } };
    await store('settings-cache', { ...here, tools: { ...here.tools, day } });
    await startWhile(async () => {
      await openShort();
      fieldUnsaved = true;
    });
    assert.deepEqual(words(board()), ['bea reads', 'bea sleeps']);
    assert.deepEqual(short.slots.map(entry => entry.sceneHints).filter(Boolean), ['ada reads', 'ada sleeps'], 'not drawn yet');
    await act(async () => short.updateSlot('morning' as never, { line: 'typed line' }));
    fieldUnsaved = false;
    await pass(300);
    assert.deepEqual((board().slots ?? []).map(entry => entry.line).filter(Boolean), ['typed line']);
    assert.deepEqual([words(board().setAsideDay), pictures(board().setAsideDay)], [['bea reads', 'bea sleeps'], ['/view/bea.png']]);
    assert.deepEqual(words(board().parkedDays?.ada), ['ada reads', 'ada sleeps']);
  });

  it('Shot’s settings saved from the same page don’t take back that a Short arrived', async () => {
    casts();
    await serverHas(SERVER_DAY);
    await startWhile(() => pick('ada'));
    assert.equal(boardArrived(), true);
    const server = loadSettingsCache();
    const page = { ...server, tools: { ...server.tools, scene: { notes: 'typed' } as SceneToolCache } };
    assert.deepEqual(joinLateSave(page, { before: server, page, server }), page.tools);
    assert.equal(boardArrived(), true);
  });

  it('an answer that never comes: a first Short gets its script after a minute', async () => {
    casts();
    minute = 300;
    pick('ada');
    await openShort();
    await type('typed here');
    const status = getSyncStatus();
    await pass(2500);
    assert.equal(scripts().length, 1);
    // The rest of the app isn't told that the load failed.
    assert.deepEqual([startPhase(), getSyncStatus().pullFailedAt], ['waiting', status.pullFailedAt]);
    assert.equal(status.pullFailedAt, undefined);
  });

  it('an answer after that minute: the script made meanwhile stays the only one, the saved Short is kept aside', async () => {
    casts();
    await serverHas(SERVER_DAY);
    minute = 300;
    pick('ada');
    await startWhile(async () => {
      await openShort();
      await type('typed here');
      await pass(2500);
      assert.equal(scripts().length, 1);
      assert.deepEqual([startPhase(), getSyncStatus().pullFailedAt], ['waiting', undefined]);
    });
    await pass(2500);
    assert.equal(scripts().length, 1);
    const { day } = (await onServer()).tools;
    for (const side of [day, board()]) {
      assert.equal(side.shortLink?.scriptId, scripts()[0]!.id);
      assert.deepEqual(words(side.setAsideDay), ['ada reads', 'ada sleeps']);
      assert.deepEqual(sorted(side.parkedDays as never), sorted(SERVER_DAY.parkedDays as never));
    }
    assert.deepEqual(words(board()), ['typed here']);
  });

  it('a Short that arrives before the start is over gets no new script, with own work here', async () => {
    casts();
    savePromptHistoryStore([
      { id: 'p', tool: 'flux', prompt: 'x', model: 'flux', timestamp: 1 },
    ] as never);
    await serverHas(SERVER_DAY);
    pick('ada');
    await openShort();
    slowSaves = 700;
    await startWhile(() => pass(100));
    await pass(2500);
    assert.deepEqual(words(board()), ['ada reads', 'ada sleeps']);
    assert.equal(scripts().length, 0);
  });

  for (const failsFirst of [false, true])
    it(`a Short whose script was deleted gets no new one by arriving${failsFirst ? ', after a try that failed' : ''}`, async () => {
      casts();
      await serverHas(SERVER_DAY);
      settingsFail = failsFirst;
      pick('ada');
      await openShort();
      if (failsFirst) {
        await act(async () => void (await sync.autoPullStorageIfEmpty()));
        await pass(100);
        settingsFail = false;
      }
      await startWhile(() => pass(100));
      await pass(2500);
      assert.deepEqual(words(board()), ['ada reads', 'ada sleeps']);
      assert.equal(scripts().length, 0);
    });

  it('a first Short typed during the wait gets its script after it', async () => {
    casts();
    await serverHas(null);
    await startWhile(async () => {
      pick('ada');
      await openShort();
      await type('typed here');
    });
    await pass(2500);
    assert.equal(scripts().length, 1);
    assert.equal(board().shortLink?.scriptId, scripts()[0]!.id);
  });

  for (const way of ['storage on the server is off', 'the server’s settings can’t be read'])
    it(`${way}: a first Short still gets its script`, async () => {
      casts();
      pick('ada');
      await openShort();
      storageOn = !way.startsWith('storage');
      settingsFail = storageOn;
      await act(async () => void (await sync.autoPullStorageIfEmpty()));
      await type('typed here');
      await pass(2500);
      assert.equal(scripts().length, 1);
      assert.deepEqual(words(board()), ['typed here']);
    });
});
