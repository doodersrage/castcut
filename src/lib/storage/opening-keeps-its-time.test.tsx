/**
 * An older browser that is only opened never replaces newer work made in another one (#716). The
 * real page hooks, settings and start, two browsers with storage of their own, and the server's own
 * save and read. Each row ends with what the server holds. All names are made up.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement, useEffect } from 'react';
import type { SettingsCache } from '../settings/cache';
import type { DayToolCache, SceneToolCache } from '../play/settings';
import { installSyncTestBrowser } from './sync-test-browser';

const address = { path: '/day', search: '' };
const router = { push() {}, replace() {}, prefetch() {} };
mock.module('next/navigation', {
  namedExports: {
    useRouter: () => router,
    usePathname: () => address.path,
    useSearchParams: () => new URLSearchParams(address.search),
    useParams: () => ({}),
  },
});
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** A browser: its database, its localStorage, and how far its clock is off. */
type Browser = { db: Map<string, unknown>; local: Map<string, string>; clock: number };
let browser: Browser = { db: new Map(), local: new Map(), clock: 0 };
const copyOf = (from: Browser, clock = 0): Browser => ({
  db: structuredClone(from.db),
  local: new Map(from.local),
  clock,
});
const none = {
  toArray: async () => [],
  count: async () => 0,
  get: async () => undefined,
  bulkPut: async () => undefined,
  bulkDelete: async () => undefined,
  put: async () => undefined,
};
mock.module('../app/db', {
  namedExports: {
    initAppDb: async () => undefined,
    appDb: {
      gallery: none,
      meta: none,
      kv: {
        get: async (key: string) =>
          browser.db.has(key) ? { key, value: structuredClone(browser.db.get(key)) } : undefined,
        put: async ({ key, value }: { key: string; value: unknown }) =>
          void browser.db.set(key, structuredClone(value)),
        delete: async (key: string) => void browser.db.delete(key),
        toArray: async () =>
          [...browser.db].map(([key, value]) => ({ key, value: structuredClone(value) })),
      },
    },
  },
});

const realNow = Date.now;
/** The time everywhere; each browser's clock is off by its own. */
let time = 0;
Date.now = () => realNow() + time + browser.clock;
const standIn = installSyncTestBrowser();
const previousDataDir = process.env.PROMPT_DATA_DIR;
const dataDir = mkdtempSync(join(tmpdir(), 'castcut-opening-'));
let reachable = true;
let answerOnly = false;
/** What was sent, by name. */
let sent: string[] = [];
let storageOn = true;

async function load() {
  return {
    cache: await import('../settings/cache'),
    cast: await import('../character/os'),
    gallery: await import('../gallery/comfyui-gallery'),
    galleryStore: await import('../gallery/db-store'),
    history: await import('../prompt/history'),
    memory: await import('../app/tool-context-memory'),
    links: await import('../day/scene-links'),
    linked: await import('./linked-cast'),
    play: await import('../play/settings'),
    pulls: await import('./sync'),
    pushes: await import('../settings/push-flush'),
    route: await import('../../app/api/storage/route'),
    status: await import('./sync-status'),
    storage: await import('./browser-storage'),
    sync: await import('./auto-storage-sync'),
    whole: await import('../day/day-board-whole'),
  };
}
let app: Awaited<ReturnType<typeof load>>;
let createRoot: typeof import('react-dom/client').createRoot;
let roots: Array<ReturnType<typeof createRoot>> = [];
type Short = ReturnType<
  typeof import('../../hooks/useDayPlannerToolOrchestration').useDayPlannerToolOrchestration
>;
let short: Short | null = null;
const PAGES: Record<string, { path: string; page: () => null }> = {};
/** The app's own watcher, on every page. */
let Watcher: () => unknown;

before(async () => {
  process.env.PROMPT_DATA_DIR = dataDir;
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const view = window as unknown as Record<string, unknown>;
  Object.assign(view, {
    window: view,
    document,
    navigator,
    HTMLIFrameElement: class {},
    setInterval: (run: () => void, ms?: number) => setInterval(run, ms).unref(),
    clearInterval,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => undefined,
    localStorage: {
      get length() {
        return browser.local.size;
      },
      key: (index: number) => [...browser.local.keys()][index] ?? null,
      getItem: (key: string) => browser.local.get(key) ?? null,
      setItem: (key: string, value: string) => void browser.local.set(key, String(value)),
      removeItem: (key: string) => void browser.local.delete(key),
      clear: () => browser.local.clear(),
    },
  });
  Object.assign(document, {
    nodeType: 9,
    nodeName: '#document',
    defaultView: view,
    activeElement: null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => ({
      style: {},
      setAttribute() {},
      appendChild() {},
      getContext: () => null,
    }),
  });
  app = await load();
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const method = init?.method?.toUpperCase() ?? 'GET';
    if (!reachable) throw new TypeError('Failed to fetch');
    if (url.pathname === '/api/health') return Response.json({ storage: { enabled: storageOn } });
    if (url.pathname !== '/api/storage' || (method !== 'POST' && method !== 'PUT'))
      return Response.json({ ok: true });
    if (answerOnly) return Response.json({ ok: true });
    assert.ok(storageOn, 'nothing is asked of a server that keeps nothing');
    if (method === 'POST') sent.push(JSON.parse(String(init?.body)).namespace);
    return app.route[method](new Request(url, { method, body: init?.body, headers: init?.headers }));
  }) as typeof fetch;
  await import('../play/features');
  ({ createRoot } = await import('react-dom/client'));
  const { useDayPlannerToolOrchestration: useShort } =
    await import('../../hooks/useDayPlannerToolOrchestration');
  const { useScenePage } = await import('../../hooks/day-planner/useScenePage');
  const { useDayShortSync } = await import('../../components/day-planner/useDayShortSync');
  const { useCutRoom } = await import('../../hooks/useCutRoom');
  const { useRoleplayToolOrchestration } = await import('../../hooks/useRoleplayToolOrchestration');
  const { useMobilePlayToolOrchestration } =
    await import('../../hooks/useMobilePlayToolOrchestration');
  const { useCharacterHomeOrchestration } =
    await import('../../hooks/useCharacterHomeOrchestration');
  const { useFittingRoomToolOrchestrationCore } =
    await import('../../hooks/fitting-room/useFittingRoomToolOrchestrationCore');
  Watcher = (await import('../../components/play/ShortScriptWatcher')).default;
  const ShortPage = () => {
    const vm = useShort('day');
    const link = app.links.normalizeDayShortLink(vm.toolSettings.shortLink);
    const { character, toolSettings, slots, stills, updateToolSettings: updateDay } = vm;
    useDayShortSync({ character, toolSettings, slots, stills, link, updateDay } as never);
    useEffect(() => void (short = vm));
    return null;
  };
  const shotPage = (from?: 'script') =>
    function ShotPage() {
      useScenePage(useShort('scene'), from ? { from } : undefined);
      return null;
    };
  const { useProductionOverview, useProductionNext } =
    await import('../../hooks/useProductionNext');
  const HomePage = () => {
    useProductionNext(useProductionOverview(), { clipJobs: [], reviewNotes: [] });
    return null;
  };
  const CutPage = () => (useCutRoom(), null);
  const StoryPage = () => (useRoleplayToolOrchestration(), null);
  const PhoneStoryPage = () => (useMobilePlayToolOrchestration(), null);
  const CastPage = () => (useCharacterHomeOrchestration('mia'), null);
  const OutfitPage = () => (useFittingRoomToolOrchestrationCore(), null);
  Object.assign(PAGES, {
    Home: { path: '/play', page: HomePage },
    Short: { path: '/day', page: ShortPage },
    'Short on a phone': { path: '/m/day', page: ShortPage },
    Shot: { path: '/scene', page: shotPage() },
    'Shot on a phone': { path: '/m/scene', page: shotPage() },
    Script: { path: '/script', page: shotPage('script') },
    Cut: { path: '/cut', page: CutPage },
    Story: { path: '/story', page: StoryPage },
    'Story on a phone': { path: '/m/play', page: PhoneStoryPage },
    'the Cast’s page': { path: '/character/mia', page: CastPage },
    Outfit: { path: '/fitting', page: OutfitPage },
  });
});
after(async () => {
  await leave();
  app.sync.cancelScheduledAutoPush();
  app.sync.resetStartupPullRetryForTests();
  Date.now = realNow;
  Object.defineProperty(navigator, 'userActivation', { configurable: true, value: undefined });
  standIn.restore();
  if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
  else process.env.PROMPT_DATA_DIR = previousDataDir;
  rmSync(dataDir, { recursive: true, force: true });
});

async function settleSync() {
  for (let i = 0; i < 5; i += 1) await new Promise(done => setTimeout(done, 8));
}
const settle = () => act(async () => void (await settleSync()));
const wait = (ms: number) =>
  act(async () => void (await new Promise(done => setTimeout(done, ms))));
async function leave() {
  for (const root of roots) await act(async () => root.unmount());
  roots = [];
  short = null;
}
/** Somebody has clicked or typed on this page, or nobody has. */
const touched = (is: boolean) =>
  Object.defineProperty(navigator, 'userActivation', {
    configurable: true,
    value: { hasBeenActive: is },
  });
async function draw(name: string) {
  await leave();
  const { path, page } = PAGES[name]!;
  Object.assign(address, { path });
  Object.assign(window.location, { pathname: path, search: address.search });
  for (const part of [Watcher, page]) {
    const element = Object.assign(new EventTarget(), {
      nodeType: 1,
      nodeName: 'DIV',
      tagName: 'DIV',
      namespaceURI: 'http://www.w3.org/1999/xhtml',
      ownerDocument: document,
    });
    const root = createRoot(element as never);
    roots.push(root);
    await act(async () => root.render(createElement(part as () => null)));
  }
  await settle();
}
/** Castcut is loaded in `which`: nothing of the last page is left in memory. */
async function loadIn(which: Browser) {
  await leave();
  await settleSync();
  app.sync.cancelScheduledAutoPush();
  await app.storage.flushBrowserStorageNow();
  browser = which;
  app.sync.resetStartupPullRetryForTests([HOUR]);
  app.pushes.markSettingsNotSyncedWithServer();
  app.pulls.resetServerStorageFingerprints();
  app.status.resetSyncStatus({ asNewPage: true });
  app.linked.forgetCastFromLink();
  app.storage.resetBrowserStorageCache();
  app.cache.invalidateSettingsCache();
  await app.storage.initBrowserStorage();
  touched(false);
}
const begin = () => act(async () => void (await app.sync.autoPullStorageIfEmpty()));
/** What waits to be sent is sent, and the page is left as it is. */
async function send() {
  await settle();
  await act(async () => void (await app.sync.autoPushStorageDebounced()));
  app.sync.cancelScheduledAutoPush();
  await settle();
}
async function open(which: Browser, ...pages: string[]) {
  await loadIn(which);
  if (pages[0]) await draw(pages[0]);
  await begin();
  await settle();
  for (const name of pages.slice(1)) {
    touched(true);
    await draw(name);
  }
  await wait(200);
  await send();
}

type Words = { morning?: string; night?: string; credits?: string; shot?: string };
/** The words in a copy of the settings: the Short's two cards, the cut's credits, a Shot. */
function wordsIn(settings: SettingsCache | null): Words {
  const { day, cut, scene } = (settings?.tools ?? {}) as {
    day?: DayToolCache;
    cut?: { options?: { credits?: string } };
    scene?: SceneToolCache;
  };
  const scenes = scene?.scenes ?? [];
  const slots = day ? app.whole.wholeDayBoard(day, scenes).slots : [];
  const card = (id: string) => slots?.find(slot => slot.id === id)?.sceneHints;
  return {
    morning: card('morning'),
    night: card('night'),
    credits: cut?.options?.credits,
    shot: scenes.find(entry => entry.id === 'own')?.slot.sceneHints,
  };
}
async function onServer<T = SettingsCache>(namespace = 'settings-cache'): Promise<T | null> {
  const url = `http://localhost/api/storage?namespace=${namespace}`;
  const answer = await app.route.PUT(new Request(url, { method: 'PUT' }));
  return ((await answer.json()) as { data: T | null }).data;
}
const here = () => app.cache.loadSettingsCache();

const day = () => app.cache.loadToolSettings('day', app.play.DEFAULT_DAY_TOOL_CACHE);
/** Work done in the browser that is open now: on the Short's cards, in Cut and on a Shot. */
function work({ morning, night, credits, shot }: Words) {
  const { cache, play } = app;
  const slots = day().slots!.map(slot => {
    const words = { morning, night }[slot.id as 'morning' | 'night'];
    return words ? { ...slot, sceneHints: words } : slot;
  });
  if (morning || night) cache.saveToolSettings('day', { ...day(), slots });
  if (credits) cache.saveToolSettings('cut', { ...here().tools.cut, options: { credits } } as never);
  if (!shot) return;
  const scene = cache.loadToolSettings('scene', play.DEFAULT_SCENE_TOOL_CACHE);
  const scenes = scene.scenes!.map(entry =>
    entry.id === 'own'
      ? { ...entry, slot: { ...entry.slot, sceneHints: shot }, updatedAt: Date.now() }
      : entry
  );
  cache.saveToolSettings('scene', { ...scene, scenes });
}
const OLD: Words = { morning: 'old tea', night: 'old stars', credits: 'old end', shot: 'old walk' };
const NEW: Words = { morning: 'new tea', night: 'new stars', credits: 'new end', shot: 'new walk' };

/** A Cast with a Short of two cards, a Shot and a cut, made in `first` and sent. */
async function seed(first: Browser, { script = false, lora = false } = {}) {
  const { cache, cast, links, play } = app;
  await loadIn(first);
  await begin();
  touched(true);
  // A browser in use: with no prompt and no picture a start takes it for an empty one.
  app.history.savePromptHistoryStore([
    { id: 'prompt', prompt: 'tea', tool: 'day', timestamp: Date.now() },
  ] as never);
  cast.saveCharacters(
    ['mia', 'nora'].map(id => ({ ...cast.createBlankCharacter(id), id })) as never
  );
  cache.saveSharedSettings({
    ...here().shared,
    ...(lora ? { sessionActiveLoraIdsByModel: { [here().shared.model]: ['ink'] } } : {}),
    ...cast.applyCharacterRecord(cast.getCharacter('mia')!),
  });
  const slots = ['morning', 'night'].map(id => ({ id, label: id, location: 'kitchen' }));
  cache.saveToolSettings('day', {
    ...play.DEFAULT_DAY_TOOL_CACHE,
    slots: slots.map(slot => ({ ...slot, sceneHints: OLD[slot.id as 'morning'] })),
    dayLength: 2,
    stillsCharacterId: 'mia',
    stills: [{ slotId: 'night', promptId: 'p', status: 'completed', imageUrl: '/p.png' }],
  } as never);
  if (script) {
    const made = links.saveDayAsShort({ day: day(), castId: 'mia', leadName: 'mia' });
    assert.ok('link' in made);
    cache.saveToolSettings('day', { ...day(), shortLink: made.link });
  }
  const scene = cache.loadToolSettings('scene', play.DEFAULT_SCENE_TOOL_CACHE);
  const own = {
    id: 'own',
    castId: 'mia',
    name: 'own',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    takes: [],
    slot: { ...slots[0]!, sceneHints: OLD.shot },
  };
  cache.saveToolSettings('scene', { ...scene, scenes: [...(scene.scenes ?? []), own] } as never);
  work({ credits: OLD.credits });
  await send();
}

/**
 * Two browsers with the same copy, in step with the server, each of its `pages` opened before; then
 * new work in the second, `later` ms after the first one's last save. Returns both.
 */
async function twoBrowsers({
  script = false,
  lora = false,
  clocks = [0, 0] as readonly [number, number],
  later = 47 * HOUR,
  pages = [] as string[],
} = {}): Promise<[Browser, Browser]> {
  const first: Browser = { db: new Map(), local: new Map(), clock: 0 };
  await seed(first, { script, lora });
  // Used before: the pages have stored what they store.
  for (const page of pages) await open(first, page);
  await loadIn(first);
  const second = copyOf(first, clocks[1]);
  first.clock = clocks[0];
  time += later;
  await open(second);
  touched(true);
  work(NEW);
  await send();
  assert.deepEqual(wordsIn(await onServer()), NEW, 'the new work is on the server');
  return [first, second];
}
/** These words are on the server, and in the browser that is open. */
async function holds(words: Words) {
  assert.deepEqual(wordsIn(await onServer()), words, 'on the server');
  assert.deepEqual(wordsIn(here()), words, 'in the browser that is open');
}
/**
 * A tab of `which` that has been open since its copy was the server's: it started then, and has
 * nothing to send.
 */
async function goBackTo(which: Browser) {
  await loadIn(which);
  // What it has is what the server had then: a send that is answered, and changes nothing.
  answerOnly = true;
  await app.pulls.syncNamespaceToServer('settings-cache', here());
  answerOnly = false;
  app.pushes.markSettingsSyncedWithServer();
  app.status.noteStartupPull(true);
  touched(true);
}
/** The Short written over in the browser that is open, as somebody does; `script`: with one made. */
function ownShort(said: string, script: boolean) {
  touched(true);
  const slots = day().slots!.map(slot => ({ ...slot, sceneHints: `${said} ${slot.id}` }));
  app.cache.saveToolSettings('day', { ...day(), slots, shortLink: undefined } as never);
  if (!script) return;
  const made = app.links.saveDayAsShort({ day: day(), castId: 'mia', leadName: 'mia' });
  assert.ok('link' in made);
  app.cache.saveToolSettings('day', { ...day(), shortLink: made.link });
}
/** Which of the two Shorts the server has, by their words. */
async function shortsKept() {
  const kept = JSON.stringify(await onServer());
  return ['first', 'second'].filter(said => kept.includes(`${said} night`));
}
/** The morning's words changed on the Short that is open, from what it shows. */
async function change(word: string) {
  // For half a second after its own save a page doesn't take in what the start brought.
  await wait(600);
  touched(true);
  const slots = short!.slots.map(slot =>
    slot.id === 'morning' ? { ...slot, sceneHints: word } : slot
  );
  await act(async () => short!.updateToolSettings({ slots } as never));
  await wait(700);
}

beforeEach(async () => {
  await leave();
  process.env.PROMPT_DATA_DIR = mkdtempSync(join(dataDir, 'server-'));
  reachable = true;
  storageOn = true;
  address.search = '';
});


describe('an older browser is only opened: the newer work of another one stays', () => {
  for (const page of ['no page', 'Home', 'Short', 'Short on a phone', 'Shot', 'Shot on a phone',
    'Script', 'Cut', 'Story', 'Story on a phone', 'the Cast’s page', 'Outfit']) {
    const pages = page === 'no page' ? [] : [page];
    for (const before of page === 'no page' ? [false] : [true, false])
      it(`${page}${before ? '' : ', for the first time in it'}`, async () => {
        const [older, newer] = await twoBrowsers({ pages: before ? pages : [] });
        time += HOUR;
        await open(older, ...pages);
        await holds(NEW);
        if (!before) return;
        time += HOUR;
        await open(newer);
        await holds(NEW);
      });
  }
  for (const pages of [['Short', 'Shot'], ['Short on a phone', 'Shot on a phone']])
    it(`${pages.join(', then ')}; her Short has a script and a LoRA is picked`, async () => {
      const [older] = await twoBrowsers({ script: true, lora: true, pages });
      time += HOUR;
      await open(older, ...pages);
      await holds(NEW);
    });
  // Near the minute within which two times count as equal.
  for (const clocks of [[0, 40_000], [40_000, 0], [-40_000, 0]] as const)
    for (const page of ['Short', 'Shot on a phone'])
      it(`${page}; the new work came 90 s later, clocks off by ${clocks.map(ms => ms / 1000)} s`, async () => {
        const [older] = await twoBrowsers({ clocks, later: 90_000 });
        time += HOUR;
        await open(older, page);
        await holds(NEW);
      });
  for (const page of ['Short', 'Shot', 'Short on a phone', 'Shot on a phone'])
    it(`${page}; the start fails first, then works`, async () => {
      const [older] = await twoBrowsers();
      time += HOUR;
      await loadIn(older);
      await draw(page);
      reachable = false;
      await begin();
      await settle();
      assert.equal(app.status.startPhase(), 'failed');
      reachable = true;
      await begin();
      await wait(200);
      await send();
      await holds(NEW);
    });
  for (const [page, tool] of [
    ['Home', 'scene'],
    ['Cut', 'cut'],
    ['Outfit', 'fitting'],
  ] as const)
    it(`${page}, which remembers a workflow of its own`, async () => {
      const [older] = await twoBrowsers();
      time += HOUR;
      await loadIn(older);
      app.memory.saveToolContext(tool, { selectedWorkflowFileId: 'own' });
      await open(older, page);
      await holds(NEW);
    });
  for (const page of ['Short', 'Shot', 'Story', 'Cut'])
    it(`${page}, by a link to the Cast that is open there already`, async () => {
      const [older] = await twoBrowsers();
      time += HOUR;
      address.search = '?character=mia';
      await open(older, page);
      await holds(NEW);
    });
  it('a page that saves before the browser’s storage is read', async () => {
    const [older] = await twoBrowsers();
    time += HOUR;
    await loadIn(older);
    app.storage.resetBrowserStorageCache();
    app.cache.invalidateSettingsCache();
    app.cache.saveToolSettings('cut', { ratio: '16:9' } as never);
    await app.storage.initBrowserStorage();
    await settle();
    await begin();
    await send();
    await holds(NEW);
  });
  for (const page of ['Short', 'Shot', 'Shot on a phone', 'Story']) {
    it(`${page}, clicked on before the start is over`, async () => {
      const [older] = await twoBrowsers({ pages: [page] });
      time += HOUR;
      await loadIn(older);
      touched(true);
      await draw(page);
      await begin();
      await send();
      await holds(NEW);
    });
  }
  it('a browser that only ever looks, opened twice with work elsewhere between', async () => {
    const [older, newer] = await twoBrowsers();
    time += HOUR;
    await open(older, 'Short');
    time += HOUR;
    await open(newer);
    touched(true);
    work({ morning: 'third tea' });
    await send();
    time += HOUR;
    await open(older, 'Short');
    await holds({ ...NEW, morning: 'third tea' });
  });
});

describe('what somebody does is an edit as before', () => {
  for (const page of ['Short', 'Short on a phone'])
    for (const script of [false, true])
      it(`${page}${script ? ' with a script' : ''}: a word changed in the older browser once it has started; the newer other cards stay`, async () => {
        const [older, newer] = await twoBrowsers({ script });
        time += HOUR;
        await open(older, page);
        const was = here().updatedAt!;
        await change('my tea');
        assert.ok(here().updatedAt! > was);
        await send();
        await holds({ ...NEW, morning: 'my tea' });
        time += HOUR;
        await open(newer, page);
        await holds({ ...NEW, morning: 'my tea' });
      });
  it('a link to another Cast opens that Cast', async () => {
    const [older] = await twoBrowsers();
    time += HOUR;
    address.search = '?character=nora';
    await open(older, 'Short');
    assert.equal(here().shared.activeCharacterId, 'nora');
  });
  it('a word changed while the start has failed is kept', async () => {
    const [older] = await twoBrowsers();
    time += HOUR;
    await loadIn(older);
    await draw('Short');
    reachable = false;
    await begin();
    await change('my tea');
    reachable = true;
    await begin();
    await send();
    assert.equal(wordsIn(await onServer()).morning, 'my tea');
  });
  it('so is a picture that arrives by itself then', async () => {
    const [older] = await twoBrowsers();
    time += HOUR;
    await loadIn(older);
    await draw('Short');
    reachable = false;
    await begin();
    await settle();
    const late = { slotId: 'morning', promptId: 'late', status: 'completed', imageUrl: '/late.png' };
    await act(async () => short!.updateToolSettings({ stills: [late] } as never));
    await wait(200);
    reachable = true;
    await begin();
    await send();
    assert.ok(JSON.stringify(await onServer()).includes('/late.png'));
  });
  for (const page of ['Short', 'Shot'])
    it(`${page}: an edit that was never sent isn't replaced by newer work elsewhere`, async () => {
      const [older, newer] = await twoBrowsers();
      time += HOUR;
      await open(older);
      touched(true);
      work({ morning: 'unsent tea' });
      await leave();
      time += HOUR;
      await open(newer);
      touched(true);
      work({ credits: 'newest end' });
      await send();
      time += HOUR;
      await open(older, page);
      assert.equal(wordsIn(await onServer()).morning, 'unsent tea');
    });
  for (const [page, first] of [
    ['Short', 'not sent'],
    ['Shot', 'not sent'],
    ['Short', 'sent'],
    ['Shot', 'sent'],
  ] as const)
    it(`${page}: two browsers, each with its own Short of one Cast, the first ${first}: with a script both are kept`, async () => {
      const [older, newer] = await twoBrowsers();
      time += HOUR;
      await open(older);
      ownShort('first', true);
      if (first === 'sent') await send();
      await leave();
      time += HOUR;
      await open(newer);
      ownShort('second', true);
      await send();
      time += HOUR;
      await open(older, page);
      const kept = JSON.stringify(await onServer());
      for (const words of ['first morning', 'first night', 'second morning', 'second night'])
        assert.ok(kept.includes(words), words);
    });
});

describe('a Short with a script, changed in the newer browser', () => {
  const PHONE = ['Short', 'Short on a phone'];
  const scenes = () =>
    app.cache.loadToolSettings('scene', app.play.DEFAULT_SCENE_TOOL_CACHE).scenes ?? [];
  /** The Short that is open with `fields` and, on the night's card, `card`; its script in step. */
  const write = (fields: Partial<DayToolCache>, card: object = {}, morning?: string) => {
    touched(true);
    const { slots } = app.whole.wholeDayBoard(day(), scenes());
    const cards = (fields.slots ?? slots)!.map(slot => ({
      ...slot,
      ...(slot.id === 'night' ? card : {}),
      ...(slot.id === 'morning' && morning ? { sceneHints: morning } : {}),
    }));
    app.cache.saveToolSettings('day', { ...day(), ...fields, slots: cards } as never);
    const link = app.links.normalizeDayShortLink(day().shortLink);
    const whole = app.whole.wholeDayBoard(day(), scenes());
    const made = app.links.saveDayAsShort({ day: whole, castId: 'mia', leadName: 'mia', link });
    assert.ok('link' in made);
    app.cache.saveToolSettings('day', { ...day(), shortLink: made.link });
  };
  /** What the server has of the Short itself. */
  const board = async () => {
    const tools = (await onServer())!.tools;
    const whole = app.whole.wholeDayBoard(tools.day!, tools.scene?.scenes ?? []);
    const night = whole.slots?.find(slot => slot.id === 'night');
    return {
      cards: whole.slots?.map(slot => slot.id).join(),
      morning: whole.slots?.find(slot => slot.id === 'morning')?.sceneHints,
      mood: whole.dayMood,
      playful: whole.intimatePlayful,
      weather: whole.dayWeather,
      people: whole.intimateMix,
      companions: whole.allowCompanions,
      idea: whole.dayThread?.premise,
      event: whole.dayEvent?.text,
      eventMove: night?.eventMove,
      dayWords: night?.sceneHintsDay,
      voice: whole.stills?.[0]?.narrationUrl,
      endPose: whole.stills?.[0]?.endPose?.imageUrl,
    };
  };
  const fields = (age: string, is: boolean) => {
    const still = { slotId: 'night', promptId: 'p', status: 'completed', imageUrl: '/p.png' };
    const endPose = { imageUrl: `/${age}.png`, source: 'photo' };
    return {
      dayMood: is ? 'vacation' : 'sport',
      intimatePlayful: is,
      dayWeather: is ? 'snow' : 'rain',
      intimateMix: is ? 'duo' : 'solo',
      allowCompanions: is,
      dayThread: { premise: `${age} idea` },
      stills: [{ ...still, narrationUrl: `/${age}.wav`, endPose }],
    } as Partial<DayToolCache>;
  };
  const own = (age: string) => ({ eventMove: `${age} move`, sceneHintsDay: `${age} day` });
  const event = (text: string) =>
    ({ dayEvent: { text, place: 'kitchen', time: 'Night' } }) as Partial<DayToolCache>;
  /** An older browser with the old Short, and `change` made and sent in a newer one since. */
  const after = async (
    change: () => void,
    { first = () => write(fields('old', false), own('old')) } = {}
  ) => {
    const older: Browser = { db: new Map(), local: new Map(), clock: 0 };
    await seed(older, { script: true });
    first();
    await send();
    await open(older, 'Home', 'Short');
    await loadIn(older);
    const newer = copyOf(older);
    time += 47 * HOUR;
    await open(newer, 'Home');
    touched(true);
    change();
    await send();
    time += HOUR;
    return older;
  };
  const changeAll = () => write(fields('new', true), own('new'), 'third tea');

  for (const page of ['Home', 'Shot', 'Script', 'Cut', ...PHONE])
    it(`${page} opened in the older one: all of the Short stays as changed`, async () => {
      const older = await after(changeAll);
      const changed = await board();
      assert.deepEqual(
        [changed.mood, changed.weather, changed.people, changed.eventMove, changed.endPose],
        ['vacation', 'snow', 'duo', 'new move', '/new.png'],
        'the change is saved'
      );
      await open(older, page);
      assert.deepEqual(await board(), changed);
    });
  for (const page of PHONE) {
    it(`${page}: its event, and a moment added`, async () => {
      const older = await after(
        () => {
          const [morning, night] = app.whole.wholeDayBoard(day(), scenes()).slots!;
          const added = { ...morning!, id: 'afternoon', label: 'afternoon', sceneHints: 'cake' };
          const slots = [morning, added, night] as DayToolCache['slots'];
          write({ ...event('new dinner'), slots, dayLength: 3 }, {}, 'third tea');
        },
        { first: () => write(event('old dinner')) }
      );
      await open(older, page);
      const { cards, event: text, morning } = await board();
      assert.deepEqual([cards, text, morning], ['morning,afternoon,night', 'new dinner', 'third tea']);
    });
    it(`${page}: its weather and people, and the words changed on Shot`, async () => {
      const older = await after(() => {
        const { dayWeather, intimateMix } = fields('new', true);
        app.cache.saveToolSettings('day', { ...day(), dayWeather, intimateMix });
        const scene = app.cache.loadToolSettings('scene', app.play.DEFAULT_SCENE_TOOL_CACHE);
        const said = { sceneHints: 'shot tea', sceneHintsTyped: 'shot tea' };
        const shots = scene.scenes!.map(shot =>
          shot.fromDaySlot === 'morning'
            ? { ...shot, slot: { ...shot.slot, ...said }, updatedAt: Date.now() }
            : shot
        );
        app.cache.saveToolSettings('scene', { ...scene, scenes: shots });
      });
      await open(older, page);
      const { morning, weather, people } = await board();
      assert.deepEqual([morning, weather, people], ['shot tea', 'snow', 'duo']);
    });

    const pick = () =>
      act(async () => short!.updateToolSettings({ dayMood: 'suggestive' } as never));
    for (const when of ['before the answer', 'before the answer is drawn', 'later'])
      it(`${page}: a mood picked in the older one, ${when}, wins, and the newer words stay`, async () => {
        const older = await after(changeAll);
        await loadIn(older);
        await draw(page);
        touched(true);
        if (when === 'before the answer') await pick();
        await begin();
        if (when === 'before the answer is drawn') await pick();
        await settle();
        await wait(700);
        if (when === 'later') await pick();
        await wait(1_700);
        await send();
        const { mood, morning } = await board();
        assert.deepEqual([mood, morning], ['suggestive', 'third tea']);
      });
    it(`${page}: weather picked and a card typed on before the answer is drawn: both stay`, async () => {
      const both: unknown[] = [];
      for (const edit of ['weather', 'card']) {
        const older = await after(changeAll);
        await loadIn(older);
        await draw(page);
        touched(true);
        await begin();
        const slots = short!.slots.map(slot =>
          slot.id === 'night' ? { ...slot, sceneHints: 'typed stars' } : slot
        );
        const patch = edit === 'card' ? { slots } : { dayWeather: 'autumn' };
        await act(async () => short!.updateToolSettings(patch as never));
        await settle();
        await wait(2_400);
        await send();
        const { weather, morning } = await board();
        both.push(edit === 'card' ? wordsIn(await onServer()).night : weather, morning);
      }
      assert.deepEqual(both, ['autumn', 'third tea', 'typed stars', 'third tea']);
    });
    it(`${page}: a mood picked in the older one and never sent wins`, async () => {
      const older: Browser = { db: new Map(), local: new Map(), clock: 0 };
      await seed(older, { script: true });
      write(fields('old', false), own('old'));
      await send();
      await loadIn(older);
      const newer = copyOf(older);
      time += HOUR;
      reachable = false;
      await open(older, 'Home', page);
      await wait(600);
      touched(true);
      await pick();
      await wait(1_700);
      await loadIn(older);
      reachable = true;
      time += 47 * HOUR;
      await open(newer, 'Home');
      changeAll();
      await send();
      assert.equal((await board()).mood, 'vacation', 'the newer mood is saved');
      time += HOUR;
      await open(older, page);
      assert.equal((await board()).mood, 'suggestive');
    });
  }
});

describe('two Shorts of one Cast, neither with a script', () => {
  for (const page of ['Short', 'Shot', 'Cut'])
    it(`${page}: one Short changed again elsewhere: the older browser's copy of it doesn't come back`, async () => {
      const [older, newer] = await twoBrowsers();
      time += HOUR;
      await open(older);
      ownShort('first', false);
      await send();
      time += HOUR;
      await open(newer);
      ownShort('second', false);
      await send();
      time += HOUR;
      await open(older, page);
      assert.deepEqual(await shortsKept(), ['second']);
    });
  for (const script of [true, false])
    for (const page of ['Short', 'Shot', 'Cut'])
      it(
        `${page}: both browsers open before either changed it${script ? '; each made a script' : ''}: both are kept`,
        // One is lost, as before; which one differs. Keeping both is a change of its own.
        { todo: !script },
        async () => {
          const [first, second] = await twoBrowsers();
          time += HOUR;
          await open(first);
          await open(second);
          const left = copyOf(second);
          await loadIn(second);
          time += HOUR;
          await goBackTo(first);
          ownShort('first', script);
          await send();
          time += HOUR;
          await goBackTo(left);
          ownShort('second', script);
          await send();
          time += HOUR;
          await open(first, page);
          assert.deepEqual(await shortsKept(), ['first', 'second']);
        }
      );
});

describe('a tab left open since before the newer work, a page opened in it', () => {
  for (const page of ['Short', 'Shot', 'Shot on a phone', 'Script', 'Story', 'Story on a phone', 'Cut', 'Outfit'])
    for (const before of [true, false])
      it(
`${page}${before ? ', opened there before' : ', for the first time'}`,
{ todo: !before && /Shot|Script|Story/.test(page) ? '#1152' : false },
async () => {
        const [older, newer] = await twoBrowsers();
        time += HOUR;
        await open(older, 'Home', ...(before ? [page] : []));
        await loadIn(older);
        const left = copyOf(older);
        time += HOUR;
        await open(newer);
        touched(true);
        work({ morning: 'third tea' });
        await send();
        await goBackTo(left);
        await draw(page);
        await send();
        assert.deepEqual(wordsIn(await onServer()), { ...NEW, morning: 'third tea' });
      }
);
});

it('a picture that arrives by itself before the start is over stays in the Gallery', async () => {
  const { gallery, galleryStore } = app;
  const [older, newer] = await twoBrowsers();
  time += HOUR;
  await loadIn(older);
  galleryStore.setGalleryCache([]);
  gallery.addComfyGalleryEntry({ promptId: 'late', prompt: 'tea', tool: 'day', model: 'qwen' } as never);
  app.cache.saveToolSettings('day', {
    ...day(),
    stills: [{ slotId: 'morning', promptId: 'late', status: 'pending' }],
  } as never);
  await draw('Short');
  // As the job's own follow-up does when its render is done.
  await act(async () => {
    gallery.updateComfyGalleryByPromptId('late', {
      status: 'completed',
      completedAt: Date.now(),
      images: [{ filename: 'late.png', subfolder: '', type: 'output' }],
    } as never);
  });
  await wait(300);
  assert.equal(app.status.startPhase(), 'waiting');
  assert.ok(JSON.stringify(here().tools.day).includes('late'), 'it is on the Short');
  await begin();
  // The page takes in what the start brought after half a second. Until the picture has been read
  // it isn't sent, as always.
  await wait(600);
  gallery.releaseGalleryPictureHold(
    gallery.loadComfyGallery().find(entry => entry.promptId === 'late')!.id
  );
  await send();
  await holds(NEW);
  const late = (entries: ReturnType<typeof gallery.loadComfyGallery> | null) =>
    entries?.find(entry => entry.promptId === 'late' && entry.images[0]?.filename === 'late.png')?.status;
  assert.equal(late(gallery.loadComfyGallery()), 'completed', 'in this browser');
  assert.equal(late(await onServer('comfy-gallery')), 'completed', 'on the server');
  galleryStore.setGalleryCache([]);
  time += HOUR;
  await open(newer);
  assert.equal(late(gallery.loadComfyGallery()), 'completed', 'in the other browser');
  galleryStore.setGalleryCache([]);
});

describe('one browser alone', () => {
  for (const page of ['Short', 'Short on a phone', 'Shot', 'Shot on a phone'])
    for (const on of [true, false])
      it(`${page}, server storage ${on ? 'on' : 'off'}: opened three times nothing changes; an edit is kept`, async () => {
        storageOn = on;
        const alone: Browser = { db: new Map(), local: new Map(), clock: 0 };
        await seed(alone);
        await open(alone, page);
        const was = here().updatedAt;
        sent = [];
        for (const _again of [1, 2]) {
          time += HOUR;
          await open(alone, page);
        }
        // With no server to send to, every change counts as not sent: the time moves as before.
        if (on) assert.equal(here().updatedAt, was);
        assert.ok(!sent.includes('settings-cache'), 'no settings are sent');
        assert.deepEqual(wordsIn(here()), OLD);
        touched(true);
        work({ night: 'my stars' });
        assert.ok(Date.now() - here().updatedAt! < MINUTE, 'an edit gets the time of now');
        await send();
        await open(alone, page);
        assert.equal(wordsIn(here()).night, 'my stars');
        assert.equal(wordsIn(await onServer()).night, on ? 'my stars' : undefined);
      });
});
