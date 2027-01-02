/**
 * Three Casts with a Short each, on the real Short page with the app's own watcher and the settings
 * and scripts they save to: for the tests of what happens when another Cast is picked.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach, mock } from 'node:test';
import { act, createElement, useEffect, type ReactElement } from 'react';
import type { Root } from 'react-dom/client';
import {
  applyCharacterRecord,
  applyCharacterRecordFresh,
  createBlankCharacter,
  getCharacter,
  saveCharacters,
} from '../../character/os';
import { followCastOutfitInSessions } from '../../cast/plate-switch';
import { setGalleryCache } from '../../gallery/db-store';
import { DEFAULT_DAY_TOOL_CACHE } from '../../play/settings';
import type { ParkedDay } from '../cast-park';
import { SCENE_SCRIPTS_CHANGED_EVENT } from '../scene-script-store';
import { loadSceneScriptStore } from '../scene-script-store-client';
import { normalizeDayShortLink, saveDayAsShort } from '../scene-links';
import {
  invalidateSettingsCache,
  loadSettingsCache,
  loadToolSettings,
  saveSharedSettings,
  saveToolSettings,
  SETTINGS_CACHE_UPDATED_EVENT,
} from '../../settings/cache';
import ShortScriptWatcher from '../../../components/play/ShortScriptWatcher';
import { useDayShortSync } from '../../../components/day-planner/useDayShortSync';
import { flushBrowserStorageNow, resetBrowserStorageCache } from '../../storage/browser-storage';
import { scriptsNotOnServer } from './scripts-not-on-server';

const router = { push() {}, replace() {}, prefetch() {} };
mock.module('next/navigation', {
  namedExports: {
    useRouter: () => router,
    usePathname: () => '/day',
    useSearchParams: () => new URLSearchParams(),
  },
});

type ShortHook =
  typeof import('../../../hooks/useDayPlannerToolOrchestration').useDayPlannerToolOrchestration;
export type Short = ReturnType<ShortHook>;
let useShort: ShortHook;
let createRoot: typeof import('react-dom/client').createRoot;
let server: typeof import('../../../app/api/storage/route');
let sync: typeof import('../../storage/auto-storage-sync');
let root: Root | null = null;
let app: Root | null = null;
export let short: Short | null = null;
let dataDir = '';
/** The pictures the page works with, each time it has been drawn, and for whom. */
export const pictured: { open: string; kept: string[] }[] = [];
const previousDataDir = process.env.PROMPT_DATA_DIR;

function ShortPage() {
  const vm = useShort('day');
  const day = vm.toolSettings;
  useDayShortSync({
    character: vm.character,
    toolSettings: day,
    slots: vm.slots,
    stills: vm.stills,
    link: normalizeDayShortLink(day.shortLink),
    updateDay: vm.updateToolSettings,
  } as never);
  useEffect(() => {
    short = vm;
    // After the page's own effects: what every one of them would write from now on.
    pictured.push({
      open: vm.shared.activeCharacterId ?? '',
      kept: picturesIn(vm.stillsRef.current),
    });
  });
  return null;
}

const waitOnce = (ms: number) =>
  act(async () => {
    await new Promise(done => setTimeout(done, ms));
  });
/** In short steps: the page draws what a timer set only at the end of each. */
export const wait = async (ms = 50) => {
  const until = Date.now() + ms;
  do await waitOnce(Math.min(200, Math.max(1, until - Date.now())));
  while (Date.now() < until);
};

export async function leave() {
  const open = root;
  root = null;
  short = null;
  if (open) await act(async () => open.unmount());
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

export async function visit(page: ReactElement) {
  await leave();
  root = newRoot();
  await act(async () => root!.render(page));
  await wait();
}

/** Short's page, open already or opened now. */
export async function onShort(): Promise<Short> {
  if (!short) await visit(createElement(ShortPage));
  return short!;
}

function installBrowser() {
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
    setTimeout: (run: () => void, ms = 0) => setTimeout(run, ms).unref(),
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
  resetBrowserStorageCache();
  invalidateSettingsCache();
}

/** The app, its server and a browser of its own for every row. */
export function withTheApp() {
  before(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'castcut-cast-pick-'));
    process.env.PROMPT_DATA_DIR = dataDir;
    installBrowser();
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, BroadcastChannel: undefined });
    server = await import('../../../app/api/storage/route');
    globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost');
      const method = init?.method?.toUpperCase() ?? 'GET';
      if (url.pathname === '/api/health') return Response.json({ storage: { enabled: true } });
      if (url.pathname === '/api/storage' && (method === 'POST' || method === 'PUT')) {
        const { body, headers } = init!;
        return server[method](new Request(url, { method, body, headers }));
      }
      return scriptsNotOnServer(url, init) ?? Response.json({ ok: true });
    }) as typeof fetch;
    await import('../../play/features');
    ({ createRoot } = await import('react-dom/client'));
    useShort = (await import('../../../hooks/useDayPlannerToolOrchestration'))
      .useDayPlannerToolOrchestration;
    sync = await import('../../storage/auto-storage-sync');
    // The app's start is over: only then does a Short get its first script.
    (await import('../../storage/sync-status')).noteStartupPull(true);
  });

  after(async () => {
    sync.cancelScheduledAutoPush();
    sync.resetStartupPullRetryForTests();
    if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = previousDataDir;
    rmSync(dataDir, { recursive: true, force: true });
  });
  beforeEach(async () => {
    process.env.PROMPT_DATA_DIR = mkdtempSync(join(dataDir, 'server-'));
    installBrowser();
    made.clear();
    saveCharacters(
      Array.from({ length: 4 }, (_, index) => ({
        ...createBlankCharacter(`Lead ${index}`),
        id: castId(index),
      }))
    );
    app = newRoot();
    await act(async () => app!.render(createElement(ShortScriptWatcher)));
  });
  afterEach(async () => {
    await leave();
    await act(async () => app?.unmount());
    app = null;
    setGalleryCache([]);
    sync.cancelScheduledAutoPush();
  });
}

export const castId = (index: number) => `lead-${index}`;
export const board = () => loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE);

export const saveShared = (patch: object) =>
  act(async () => saveSharedSettings({ ...loadSettingsCache().shared, ...patch }));

/** What every page's Cast picker does, in its order (CharacterOsPicker). */
export function picked(id: string, updateShared: Short['updateShared']) {
  const open = loadSettingsCache().shared.activeCharacterId;
  if (open !== id) followCastOutfitInSessions(getCharacter(open), getCharacter(id));
  updateShared(applyCharacterRecordFresh(getCharacter(id)!));
}

export async function pickOnShort(id: string) {
  const page = await onShort();
  await act(async () => picked(id, page.updateShared));
  await wait();
}

export const [ada, bea, cid] = [castId(1), castId(2), castId(3)] as const;

/** Each Cast's Short as it was made: what must still be there whenever it's open. */
export const made = new Map<string, { words: string[]; pictures: string[]; script: string }>();
export const picture = (promptId: string, slotId = 'night') =>
  ({ slotId, promptId, status: 'completed', imageUrl: `/view/${promptId}.png` }) as never;

/** A Short with a script of its own, open in the saved settings; the last one is put away. */
export async function writtenShort(id: string, withPicture = true) {
  await saveShared(applyCharacterRecord(getCharacter(id)!));
  const words = [`${id} in the morning`, `${id} in the night`];
  const slots = ['morning', 'night'].map((slot, index) => ({
    id: slot,
    label: slot,
    location: 'harbour',
    sceneHints: words[index],
    narration: `The ${slot} of ${id}.`,
  })) as never;
  saveToolSettings('day', {
    ...board(),
    slots,
    dayLength: 2,
    stills: withPicture ? [picture(`${id}-night`)] : [],
    stillsCharacterId: id,
    shortLink: undefined,
  });
  const saved = saveDayAsShort({ day: board(), castId: id, leadName: id });
  assert.ok('link' in saved);
  saveToolSettings('day', { ...board(), shortLink: saved.link });
  const pictures = withPicture ? [`${id}-night`] : [];
  made.set(id, { words, pictures, script: saved.link.scriptId });
}

type Held = Pick<ParkedDay, 'slots' | 'stills' | 'shortLink'>;
/** (A moment with no picture is on the page as an empty one.) */
export const picturesIn = (stills: ParkedDay['stills']) =>
  (stills ?? []).flatMap(still => still.promptId || []).sort();
export const held = (day: Held | undefined) => ({
  words: ['morning', 'night'].map(
    id => day?.slots?.find(slot => slot.id === id)?.sceneHints ?? '(none)'
  ),
  pictures: picturesIn(day?.stills),
  script: day?.shortLink?.scriptId,
});
type Change = Partial<ReturnType<typeof held>>;

/** Its board, pictures and link are whole: as saved, and on the page. */
export function openAndWhole(id: string, when: string, change: Change = {}) {
  const expected = { ...made.get(id)!, ...change };
  assert.deepEqual(held(board()), expected, `${id} as saved, ${when}`);
  assert.equal(board().shortLink?.castId, id);
  const page = short!;
  const shown = { ...page.toolSettings, slots: page.slots, stills: page.stills };
  assert.deepEqual(held(shown), expected, `${id} on the page, ${when}`);
}
export const putAwayWhole = (id: string, when: string, change: Change = {}) =>
  assert.deepEqual(
    held(board().parkedDays?.[id]),
    { ...made.get(id)!, ...change },
    `${id} put away, ${when}`
  );

/** Saved in the settings without this page: a take that lands, another tab. */
export const savedElsewhere = (
  change: (parked: Record<string, ParkedDay>) => Record<string, ParkedDay>,
  notify = false
) =>
  act(async () => {
    const parkedDays = change({ ...board().parkedDays });
    saveToolSettings('day', { ...board(), parkedDays }, { notify });
  });
export const takeLands = (id: string, notify = false) =>
  savedElsewhere(parked => {
    assert.ok(parked[id], 'put away');
    const stills = [...(parked[id].stills ?? []), picture('late', 'morning')];
    return { ...parked, [id]: { ...parked[id], stills } };
  }, notify);
export const withLate = (id: string) => ({ pictures: [...made.get(id)!.pictures, 'late'].sort() });

/** Short closed and the browser loaded again. */
export async function reload() {
  await leave();
  await flushBrowserStorageNow();
  resetBrowserStorageCache();
  invalidateSettingsCache();
  await onShort();
  await wait(300);
}

/** Nothing saved and nothing announced for longer than the app-wide writer waits. */
export async function goneQuiet() {
  let [last, since] = ['', Date.now()];
  const announced = () => void (since = Date.now());
  window.addEventListener(SETTINGS_CACHE_UPDATED_EVENT, announced);
  const until = Date.now() + 15_000;
  while (Date.now() - since < 2200) {
    assert.ok(Date.now() < until, 'still being saved');
    const saved = JSON.stringify([loadSettingsCache(), loadSceneScriptStore()]);
    if (saved !== last) [last, since] = [saved, Date.now()];
    await wait(100);
  }
  window.removeEventListener(SETTINGS_CACHE_UPDATED_EVENT, announced);
}

/** Longer than the page waits before it writes a board into its script. */
export const SETTLED = 1800;

/** The sync's own "still to send" note: written once more some seconds after the last save. */
const SYNC_NOTE = 'comfy-prompt-sync-status-v1';
/** From now on: every write to the browser's storage, every save announced or sent; the note apart. */
export function countSaves() {
  const count = { saves: 0, notes: 0 };
  const saved = () => void (count.saves += 1);
  const names = [SETTINGS_CACHE_UPDATED_EVENT, SCENE_SCRIPTS_CHANGED_EVENT];
  for (const name of names) window.addEventListener(name, saved);
  const { localStorage } = window;
  const { setItem } = localStorage;
  localStorage.setItem = (key, value) => {
    if (key === SYNC_NOTE) count.notes += 1;
    else saved();
    setItem.call(localStorage, key, value);
  };
  const { fetch } = globalThis;
  globalThis.fetch = (input, init) => {
    if (init?.method && init.method.toUpperCase() !== 'GET') saved();
    return fetch(input, init);
  };
  return {
    now: () => ({ ...count }),
    stop: () => {
      for (const name of names) window.removeEventListener(name, saved);
      localStorage.setItem = setItem;
      globalThis.fetch = fetch;
    },
  };
}

/** Three Shorts, Bea's open on the page. */
export const openOnBea = async (pictures: Record<string, boolean> = {}) => {
  for (const id of [cid, ada, bea]) await writtenShort(id, pictures[id] ?? true);
  await onShort();
  await goneQuiet();
  openAndWhole(bea, 'at the start');
};

export const typed = (id: string) => ({ words: ['typed last', made.get(id)!.words[1]!] });
export const type = () => short!.updateSlot(short!.slots[0]!.id, { sceneHints: 'typed last' });
