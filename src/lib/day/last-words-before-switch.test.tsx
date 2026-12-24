/**
 * The last words typed on a Short before another Cast is opened stay: in its script, on its Shots
 * and on its board once it is open again. With the app's own watcher and the real Short page, the
 * settings and scripts they save to, and only what a person sees afterwards looked at.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement, useEffect, type ReactElement } from 'react';
import type { Root } from 'react-dom/client';
import {
  applyCharacterRecord,
  applyCharacterRecordFresh,
  createBlankCharacter,
  getCharacter,
  saveCharacters,
} from '../character/os';
import {
  DEFAULT_DAY_TOOL_CACHE,
  DEFAULT_SCENE_TOOL_CACHE,
} from '../play/settings';
import type { ParkedDay } from './cast-park';
import { normalizeDayShortLink, saveDayAsShort } from './scene-links';
import { loadSceneScriptStore } from './scene-script-store-client';
import {
  invalidateSettingsCache,
  loadSettingsCache,
  loadToolSettings,
  saveSharedSettings,
  saveToolSettings,
} from '../settings/cache';
import ShortScriptWatcher from '../../components/play/ShortScriptWatcher';
import { useDayShortSync } from '../../components/day-planner/useDayShortSync';
import { flushBrowserStorageNow, resetBrowserStorageCache } from '../storage/browser-storage';

const router = { push() {}, replace() {}, prefetch() {} };
mock.module('next/navigation', {
  namedExports: {
    useRouter: () => router,
    usePathname: () => '/day',
    useSearchParams: () => new URLSearchParams(),
  },
});

type ShortHook = typeof import('../../hooks/useDayPlannerToolOrchestration').useDayPlannerToolOrchestration;
type Short = ReturnType<ShortHook>;
let useShort: ShortHook;
let createRoot: typeof import('react-dom/client').createRoot;
let server: typeof import('../../app/api/storage/route');
let sync: typeof import('../storage/auto-storage-sync');
let root: Root | null = null;
let app: Root | null = null;
let short: Short | null = null;
let dataDir = '';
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
  });
  return null;
}

const wait = (ms = 10) =>
  act(async () => {
    await new Promise(done => setTimeout(done, ms));
  });

async function leave() {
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

async function visit(page: ReactElement) {
  await leave();
  root = newRoot();
  await act(async () => root!.render(page));
  await wait();
}

/** Short's page, open already or opened now. */
async function onShort(): Promise<Short> {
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
    setTimeout: (run: () => void, ms?: number) => setTimeout(run, ms).unref(),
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
  });
  Object.assign(view, { window: view, document: doc });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: view });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });
  resetBrowserStorageCache();
  invalidateSettingsCache();
}

before(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'castcut-put-away-'));
  process.env.PROMPT_DATA_DIR = dataDir;
  installBrowser();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, BroadcastChannel: undefined });
  server = await import('../../app/api/storage/route');
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const method = init?.method?.toUpperCase() ?? 'GET';
    if (url.pathname === '/api/health') return Response.json({ storage: { enabled: true } });
    if (url.pathname === '/api/storage' && (method === 'POST' || method === 'PUT')) {
      const { body, headers } = init!;
      return server[method](new Request(url, { method, body, headers }));
    }
    return Response.json({ ok: true });
  }) as typeof fetch;
  await import('../play/features');
  ({ createRoot } = await import('react-dom/client'));
  useShort = (await import('../../hooks/useDayPlannerToolOrchestration')).useDayPlannerToolOrchestration;
  sync = await import('../storage/auto-storage-sync');
});

after(async () => {
  sync.cancelScheduledAutoPush();
  sync.resetStartupPullRetryForTests();
  if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
  else process.env.PROMPT_DATA_DIR = previousDataDir;
  rmSync(dataDir, { recursive: true, force: true });
});

const castId = (index: number) => `lead-${index}`;
const board = () => loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE);

const saveShared = (patch: object) =>
  act(async () => saveSharedSettings({ ...loadSettingsCache().shared, ...patch }));

async function pickOnShort(id: string) {
  const page = await onShort();
  await act(async () => page.updateShared(applyCharacterRecordFresh(getCharacter(id)!)));
  await wait();
}

async function openOnCastPage(id: string) {
  await leave();
  await saveShared(applyCharacterRecord(getCharacter(id)!));
}

/** A written Short whose page is left: linked to its saved short, no picture, nobody named on it. */
async function writtenShort(id: string) {
  await openOnCastPage(id);
  const slots = ['morning', 'night'].map(slot => ({
    id: slot,
    label: slot,
    location: 'harbour',
    sceneHints: `${id} in the ${slot}`,
    narration: `The ${slot} of ${id}.`,
  })) as never;
  saveToolSettings('day', { ...board(), slots, dayLength: 2, stills: [], shortLink: undefined });
  const made = saveDayAsShort({ day: board(), castId: id, leadName: id });
  assert.ok('link' in made);
  saveToolSettings('day', { ...board(), shortLink: made.link });
}


const [ada, bea] = [castId(1), castId(2)] as const;
/** Longer than the app waits before it writes a board into its script. */
const SETTLED = 1800;

async function typeOnShort(index: number, words: string) {
  const page = await onShort();
  await act(async () => page.updateSlot(page.slots[index]!.id, { sceneHints: words }));
}

const shotsOf = (id: string) =>
  (loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).scenes ?? []).filter(
    scene => scene.castId === id && scene.fromDaySlot
  );

/** What a person sees of a Cast's Short with it open: board, Shots, script text. */
function seen(id: string) {
  const source = loadSceneScriptStore()
    .scripts.filter(entry => entry.castId === id)
    .map(entry => entry.source)
    .join('\n');
  const slots = board().slots ?? [];
  return ['morning', 'night'].map(slotId => {
    const words = slots.find(slot => slot.id === slotId)?.sceneHints ?? '';
    return {
      board: words,
      shot: shotsOf(id).find(scene => scene.fromDaySlot === slotId)?.slot.sceneHints,
      script: source.includes(words) ? words : `without: ${words}`,
    };
  });
}
const everywhere = (words: string) => ({ board: words, shot: words, script: words });

/** Changed on Shot, as saving it there leaves it. */
const editShot = (id: string, slotId: string, words: string) =>
  act(async () => {
    const tool = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
    saveToolSettings('scene', {
      ...tool,
      scenes: (tool.scenes ?? []).map(scene =>
        scene.castId === id && scene.fromDaySlot === slotId
          ? { ...scene, slot: { ...scene.slot, sceneHints: words }, updatedAt: Date.now() }
          : scene
      ),
    });
  });

/** Lands on a Short that is put away. */
const LANDS: Record<string, (entry: ParkedDay) => ParkedDay> = {
  'a take': entry => ({
    ...entry,
    stills: [
      { slotId: 'morning', promptId: 'late', status: 'completed', imageUrl: '/view/late.png' },
    ] as never,
  }),
  'a mood': entry => ({ ...entry, dayMood: 'romantic' as never }),
};
const land = (id: string, change: (entry: ParkedDay) => ParkedDay) =>
  act(async () => {
    const { parkedDays } = board();
    assert.ok(parkedDays?.[id]);
    saveToolSettings('day', { ...board(), parkedDays: { ...parkedDays, [id]: change(parkedDays[id]) } });
  });

const NEXT = ['a Cast with a Short', 'a Cast without a Short', 'no Cast'] as const;
const openNext = async (next: (typeof NEXT)[number], on: 'Short' | 'the Cast page') => {
  if (next !== 'no Cast') return on === 'Short' ? pickOnShort(ada) : openOnCastPage(ada);
  const none = { activeCharacterId: undefined, activeLookId: undefined };
  if (on === 'Short') {
    const page = await onShort();
    await act(async () => page.updateShared(none));
  } else {
    await leave();
    await saveShared(none);
  }
};

describe('the last words typed before another Cast is opened', () => {
  beforeEach(async () => {
    process.env.PROMPT_DATA_DIR = mkdtempSync(join(dataDir, 'server-'));
    installBrowser();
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
    sync.cancelScheduledAutoPush();
  });

  for (const on of ['Short', 'the Cast page'] as const)
    for (const next of NEXT)
      for (const after of [0, 500, 2000])
        it(`a) ${next}, opened on ${on} ${after} ms later: the words are kept`, async () => {
          if (next === 'a Cast with a Short') await writtenShort(ada);
          await writtenShort(bea);
          if (on === 'Short') saveToolSettings('day', { ...board(), stillsCharacterId: bea });
          await typeOnShort(0, 'bea walks');
          if (on === 'the Cast page') await leave();
          if (after) await wait(after);
          await openNext(next, on);
          await wait(SETTLED);
          await openOnCastPage(bea);
          const kept = [everywhere('bea walks'), everywhere(`${bea} in the night`)];
          assert.deepEqual(seen(bea), kept, 'opened again');
          await onShort();
          await wait(SETTLED);
          assert.deepEqual(seen(bea), kept, 'and with Short open');
        });

  for (const [what, change] of Object.entries(LANDS))
    for (const typed of [false, true])
      for (const settled of [true, false])
        it(`${typed ? 'c) words typed before, ' : 'b) '}another moment’s Shot changed ${settled ? 'later' : 'at once'}, then ${what} lands`, async () => {
          await writtenShort(ada);
          await writtenShort(bea);
          if (typed) await typeOnShort(0, 'bea walks');
          await openOnCastPage(ada);
          if (settled) await wait(SETTLED);
          await editShot(bea, 'night', 'bea sleeps');
          await land(bea, change);
          await wait(SETTLED);
          await openOnCastPage(bea);
          const [first, second] = seen(bea);
          const words = typed ? 'bea walks' : `${bea} in the morning`;
          assert.deepEqual([first!.board, first!.shot], [words, words], 'the moment typed in');
          assert.equal(first!.script, words);
          assert.deepEqual([second!.board, second!.shot], ['bea sleeps', 'bea sleeps'], 'the Shot');
          if (what === 'a take')
            assert.equal(board().stills?.find(still => still.slotId === 'morning')?.imageUrl, '/view/late.png');
          else assert.equal(board().dayMood, 'romantic');
        });

  it('b) a Short put away whole and written, its Shot changed after, then a take lands', async () => {
    await writtenShort(ada);
    await writtenShort(bea);
    await openOnCastPage(ada);
    await land(bea, LANDS['a mood']!);
    await wait(SETTLED);
    await editShot(bea, 'morning', 'bea sleeps');
    await land(bea, LANDS['a take']!);
    await wait(SETTLED);
    await openOnCastPage(bea);
    const [first] = seen(bea);
    assert.deepEqual([first!.board, first!.shot], ['bea sleeps', 'bea sleeps']);
    assert.equal(board().stills?.find(still => still.slotId === 'morning')?.imageUrl, '/view/late.png');
  });
  it('typed, another Cast opened and the browser closed before the script has it', async () => {
    await writtenShort(ada);
    await writtenShort(bea);
    await typeOnShort(0, 'bea walks');
    await openOnCastPage(ada);
    await flushBrowserStorageNow();
    await act(async () => app?.unmount());
    resetBrowserStorageCache();
    invalidateSettingsCache();
    app = newRoot();
    await act(async () => app!.render(createElement(ShortScriptWatcher)));
    await wait(SETTLED);
    await openOnCastPage(bea);
    assert.deepEqual(seen(bea)[0], everywhere('bea walks'));
  });

  it('the same moment changed on its Shot too: the Shot’s words stay, the typed ones wait there', async () => {
    await writtenShort(ada);
    await writtenShort(bea);
    await typeOnShort(0, 'bea walks');
    await openOnCastPage(ada);
    await editShot(bea, 'morning', 'bea sleeps');
    await wait(SETTLED);
    await openOnCastPage(bea);
    const [first] = seen(bea);
    assert.deepEqual([first!.board, first!.shot], ['bea sleeps', 'bea sleeps']);
    const shot = shotsOf(bea).find(scene => scene.fromDaySlot === 'morning');
    assert.equal(shot?.pendingEdit?.slot.sceneHints, 'bea walks');
  });

  it('what matched last isn’t known (older data): nothing is written, the words come back', async () => {
    await writtenShort(ada);
    await writtenShort(bea);
    await typeOnShort(0, 'bea walks');
    await openOnCastPage(ada);
    await land(bea, entry => ({
      ...entry,
      shortLink: { ...entry.shortLink!, fingerprint: 'older' },
    }));
    const before = JSON.stringify(loadSceneScriptStore().scripts);
    await wait(SETTLED);
    const { writeParkedBoardsIntoShorts } = await import('./short-write-through');
    assert.deepEqual(writeParkedBoardsIntoShorts(), [{ wrote: false, why: 'edit not told apart' }]);
    assert.equal(JSON.stringify(loadSceneScriptStore().scripts), before);
    await openOnCastPage(bea);
    await wait(SETTLED);
    assert.deepEqual(seen(bea)[0], everywhere('bea walks'));
  });

  it('nothing typed: nothing is written', async () => {
    await writtenShort(ada);
    await writtenShort(bea);
    const before = JSON.stringify(loadSceneScriptStore().scripts);
    await openOnCastPage(ada);
    await wait(SETTLED);
    assert.equal(JSON.stringify(loadSceneScriptStore().scripts), before);
    assert.equal(board().parkedDays?.[bea]?.slots?.length, 2);
  });
});
