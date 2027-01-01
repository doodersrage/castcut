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
import type { DaySlot } from './planner';
import { keepSceneTake, type SavedScene } from './scenes';
import { normalizeDayShortLink, saveDayAsShort } from './scene-links';
import type { PlannedShot } from './script-shots';
import { SCENE_SCRIPTS_CHANGED_EVENT } from './scene-script-store';
import { loadSceneScriptStore } from './scene-script-store-client';
import {
  invalidateSettingsCache,
  loadSettingsCache,
  loadToolSettings,
  saveSharedSettings,
  saveToolSettings,
  SETTINGS_CACHE_UPDATED_EVENT,
} from '../settings/cache';
import ShortScriptWatcher from '../../components/play/ShortScriptWatcher';
import { useDayShortSync } from '../../components/day-planner/useDayShortSync';
import { flushBrowserStorageNow, resetBrowserStorageCache } from '../storage/browser-storage';
import { scriptsNotOnServer } from './__tests__/scripts-not-on-server';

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

/** The app's own timers, and the waits for them, run this much faster. */
const FASTER = 5;
const waitOnce = (ms: number) =>
  act(async () => {
    await new Promise(done => setTimeout(done, ms / FASTER));
  });
/** In short steps: the page draws what a timer set only at the end of each. */
const wait = async (ms = 50) => {
  const until = Date.now() + ms / FASTER;
  do await waitOnce(Math.min(200, Math.max(1, (until - Date.now()) * FASTER)));
  while (Date.now() < until);
};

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
    setTimeout: (run: () => void, ms = 0) => setTimeout(run, ms / FASTER).unref(),
    setInterval: (run: () => void, ms?: number) => setInterval(run, ms).unref(),
    clearTimeout,
    clearInterval,
  });
  const doc = Object.assign(new EventTarget(), {
    nodeType: 9,
    nodeName: '#document',
    defaultView: view,
    activeElement: null,
    querySelector: () => null,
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
    return scriptsNotOnServer(url, init) ?? Response.json({ ok: true });
  }) as typeof fetch;
  await import('../play/features');
  ({ createRoot } = await import('react-dom/client'));
  useShort = (await import('../../hooks/useDayPlannerToolOrchestration')).useDayPlannerToolOrchestration;
  sync = await import('../storage/auto-storage-sync');
  // The app's start is over: only then does a Short get its first script.
  (await import('../storage/sync-status')).noteStartupPull(true);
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
  changeShot(id, slotId, { sceneHints: words });
const changeShot = (id: string, slotId: string, fields: Partial<DaySlot>) =>
  act(async () => {
    const tool = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
    saveToolSettings('scene', {
      ...tool,
      scenes: (tool.scenes ?? []).map(scene =>
        scene.castId === id && scene.fromDaySlot === slotId
          ? { ...scene, slot: { ...scene.slot, ...fields }, updatedAt: Date.now() }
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

/** The sync's own "still to send" note: written once more some seconds after the last save. */
const SYNC_NOTE = 'comfy-prompt-sync-status-v1';
/** From now on: every write to the browser's storage, every save announced or sent; the note apart. */
function countSaves() {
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

  it('after the last change with Short open, saving comes to an end', async () => {
    await writtenShort(ada);
    await writtenShort(bea);
    await onShort();
    await wait(SETTLED);
    const saves = countSaves();
    try {
      await typeOnShort(0, 'bea walks');
      await wait(2 * SETTLED);
      const settled = saves.now();
      assert.ok(settled.saves > 0, 'the change was saved');
      await wait(3 * SETTLED);
      const end = saves.now();
      assert.equal(end.saves, settled.saves, 'no more saves');
      assert.ok(end.notes <= 3, `the sync’s note written ${end.notes} times`);
    } finally {
      saves.stop();
    }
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

  const shotOf = (id: string) => shotsOf(id).find(scene => scene.fromDaySlot === 'morning')!;
  const fieldsIn = (slot: DaySlot | undefined, fields: Partial<DaySlot>) =>
    Object.fromEntries(Object.keys(fields).map(key => [key, slot?.[key as keyof DaySlot]]));
  const setCard = async (fields: Partial<DaySlot>) => {
    const page = await onShort();
    await act(async () => page.updateSlot(page.slots[0]!.id, fields));
  };
  const openAgain = { 'the Cast page': openOnCastPage, Short: pickOnShort };
  /** Changed here, another Cast opened, changed on its Shot, the script written meanwhile. */
  const changeBoth = async (here: Partial<DaySlot>, there: Partial<DaySlot>) => {
    await writtenShort(ada);
    await writtenShort(bea);
    saveToolSettings('day', { ...board(), stillsCharacterId: bea });
    await setCard(here);
    await openOnCastPage(ada);
    await changeShot(bea, 'morning', there);
    await wait(SETTLED);
  };

  const BOTH: Record<string, [Partial<DaySlot>, Partial<DaySlot>]> = {
    'the words': [{ sceneHints: 'bea walks' }, { sceneHints: 'bea sleeps' }],
    'the place': [{ location: 'pier' }, { location: 'attic' }],
    'the pose': [{ poseLayout: 'cook' }, { poseLayout: 'selfie' }],
    'the clothes': [{ wardrobeId: 'coat' }, { wardrobeId: 'dress' }],
    'how a line is said': [
      { line: 'Come here.', lineTone: 'whisper' },
      { line: 'Come here.', lineTone: 'excited' },
    ],
    'the light': [{ lighting: 'window' }, { lighting: 'golden' }],
  };
  for (const [what, [here, there]] of Object.entries(BOTH)) {
    for (const [on, open] of Object.entries(openAgain)) {
      it(`${what} changed on its Shot too, opened again on ${on}: the Shot’s stays, the other waits`, async () => {
        await changeBoth(here, there);
        const both = (when: string) => {
          assert.deepEqual(fieldsIn(shotOf(bea).slot, there), there, `the Shot, ${when}`);
          assert.deepEqual(fieldsIn(shotOf(bea).pendingEdit?.slot, here), here, `waits, ${when}`);
          assert.equal(shotOf(bea).pendingEdit?.from, 'short');
          assert.equal(shotsOf(bea).length, 2, `no other Shot, ${when}`);
        };
        both('put away');
        const { writeParkedBoardsIntoShorts } = await import('./short-write-through');
        assert.ok(writeParkedBoardsIntoShorts().every(result => !result.wrote), 'nothing more');
        both('written again');
        await open(bea);
        await wait(SETTLED);
        both('opened');
        assert.deepEqual(fieldsIn(board().slots?.[0], there), there);
        await leave();
        await flushBrowserStorageNow();
        resetBrowserStorageCache();
        invalidateSettingsCache();
        await wait(SETTLED);
        both('after a reload');
      });
    }
  }

  it('each choice gives the version it names', async () => {
    const { chooseSceneVersion } = await import('./scenes');
    await changeBoth({ poseLayout: 'cook' }, { poseLayout: 'selfie' });
    const cache = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
    const poses = (choice: 'page' | 'saved' | 'both') =>
      chooseSceneVersion(cache, shotOf(bea).id, choice)!
        .patch.scenes.filter(scene => scene.castId === bea && scene.fromDaySlot !== 'night')
        .map(scene => scene.slot.poseLayout);
    assert.deepEqual(poses('page'), ['cook']);
    assert.deepEqual(poses('saved'), ['selfie']);
    assert.deepEqual(poses('both').sort(), ['cook', 'selfie']);
  });

  const waitsOnShot = (id: string, poseLayout: DaySlot['poseLayout'], from: 'shot' | 'short') =>
    act(async () => {
      const tool = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
      const { id: shotId, slot } = shotOf(id);
      const pendingEdit = { slot: { ...slot, poseLayout }, baseRev: 0, at: Date.now(), from };
      saveToolSettings('scene', {
        ...tool,
        scenes: tool.scenes!.map(scene =>
          scene.id === shotId
            ? { ...scene, slot: { ...slot, poseLayout: 'selfie' as const }, pendingEdit }
            : scene
        ),
      });
    });
  const posesOf = (id: string) =>
    (loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).scenes ?? [])
      .filter(scene => scene.castId === id && scene.fromDaySlot !== 'night')
      .map(scene => scene.slot.poseLayout);

  for (const from of ['shot', 'short'] as const) {
    it(`an edit from ${from} waiting there already: it stays, the board’s is a Shot beside it, once`, async () => {
      await writtenShort(ada);
      await writtenShort(bea);
      await setCard({ poseLayout: 'cook' });
      await openOnCastPage(ada);
      const putAway = board().parkedDays![bea]!;
      await waitsOnShot(bea, 'sit', from);
      await wait(SETTLED);
      const kept = () => {
        assert.equal(shotOf(bea).pendingEdit?.slot.poseLayout, 'sit');
        assert.deepEqual(posesOf(bea), ['selfie', 'cook']);
      };
      kept();
      // Its link never saved: the next pass writes it again.
      await land(bea, () => putAway);
      await wait(SETTLED);
      kept();
    });

    it(`the same edit from ${from} waiting there already: nothing is added`, async () => {
      await writtenShort(ada);
      await writtenShort(bea);
      await setCard({ poseLayout: 'cook' });
      await openOnCastPage(ada);
      await waitsOnShot(bea, 'cook', from);
      await wait(SETTLED);
      assert.equal(shotOf(bea).pendingEdit?.slot.poseLayout, 'cook');
      assert.deepEqual(posesOf(bea), ['selfie']);
    });
  }

  for (const where of ['another script', 'another moment'] as const) {
    it(`an edit waiting there already, the board’s equal to a Shot of ${where}: still kept beside this one`, async () => {
      await writtenShort(ada);
      await writtenShort(bea);
      await setCard({ poseLayout: 'cook' });
      await openOnCastPage(ada);
      const tool = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
      const night = shotsOf(bea).find(scene => scene.fromDaySlot === 'night')!;
      // (A further Shot of a moment has no card of its own.)
      const from =
        where === 'another script'
          ? { fromScript: { ...night.fromScript!, scriptId: 'other' } }
          : { fromScript: night.fromScript, fromDaySlot: undefined };
      const slot = { ...shotOf(bea).slot, poseLayout: 'cook' as const };
      saveToolSettings('scene', {
        ...tool,
        scenes: [...tool.scenes!, { ...shotOf(bea), id: 'other', ...from, slot }],
      });
      await waitsOnShot(bea, 'sit', 'short');
      await wait(SETTLED);
      assert.equal(shotOf(bea).pendingEdit?.slot.poseLayout, 'sit');
      const loose = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).scenes!.filter(
        scene => scene.castId === bea && !scene.fromScript
      );
      assert.deepEqual(loose.map(scene => scene.slot.poseLayout), ['cook']);
    });
  }

  /** On its page, which hasn't written it on the Shot yet. */
  const changeOpenShot = async (id: string, fields: Partial<DaySlot>) => {
    const { openScenePatch } = await import('./scenes');
    await act(async () => {
      const tool = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
      const opened = { ...tool, ...openScenePatch(tool, shotOf(id).id) };
      const slots = opened.slots!.map((slot, at) => (at ? slot : { ...slot, ...fields }));
      saveToolSettings('scene', { ...opened, slots });
    });
    assert.notDeepEqual(fieldsIn(shotOf(id).slot, fields), fields, 'not on the Shot yet');
  };
  const ON_PAGE: Record<string, Partial<DaySlot>> = {
    words: { sceneHints: 'bea sleeps' },
    'a pose': { poseLayout: 'selfie' },
  };
  for (const [what, there] of Object.entries(ON_PAGE)) {
    it(`${what} on the open Shot not written there yet, words typed: neither is lost`, async () => {
      await writtenShort(ada);
      await writtenShort(bea);
      await typeOnShort(0, 'bea walks');
      await openOnCastPage(ada);
      await changeOpenShot(bea, there);
      await wait(SETTLED);
      await openOnCastPage(bea);
      await wait(SETTLED);
      assert.deepEqual(fieldsIn(shotOf(bea).slot, there), there);
      const typed = there.sceneHints ? shotOf(bea).pendingEdit?.slot : shotOf(bea).slot;
      assert.equal(typed?.sceneHints, 'bea walks');
    });

    for (const [lands, change] of Object.entries(LANDS)) {
      it(`${what} on the open Shot not written there yet, nothing typed, ${lands} lands: kept`, async () => {
        await writtenShort(ada);
        await writtenShort(bea);
        await openOnCastPage(ada);
        await changeOpenShot(bea, there);
        await land(bea, change);
        await wait(SETTLED);
        assert.deepEqual(fieldsIn(shotOf(bea).slot, there), there);
        assert.equal(shotOf(bea).pendingEdit, undefined);
      });
    }
  }

  const APART: Record<string, [Partial<DaySlot>, Partial<DaySlot>]> = {
    'words here, the place and the light there': [
      { sceneHints: 'bea walks' },
      { location: 'attic', lighting: 'golden' },
    ],
    'words here, the pose there': [{ sceneHints: 'bea walks' }, { poseLayout: 'selfie' }],
    'words here, the clothes there': [{ sceneHints: 'bea walks' }, { wardrobeId: 'dress' }],
    'a line, how it is said and its answer here, the words there': [
      { line: 'Come here.', lineTone: 'whisper', replyLine: 'No.' },
      { sceneHints: 'bea sleeps' },
    ],
  };
  for (const [what, [here, there]] of Object.entries(APART)) {
    for (const [on, open] of Object.entries(openAgain)) {
      it(`${what}, opened again on ${on}: both are kept, nothing to choose`, async () => {
        await changeBoth(here, there);
        await open(bea);
        await wait(SETTLED);
        const all = { ...here, ...there };
        assert.deepEqual(fieldsIn(board().slots?.[0], all), all);
        assert.deepEqual(fieldsIn(shotOf(bea).slot, all), all);
        assert.equal(shotOf(bea).pendingEdit, undefined);
      });
    }
  }

  /** The link as older data has it, the board put away whole. */
  const matchedAs = (rows: unknown[]) => (entry: ParkedDay) => ({
    ...entry,
    shortLink: { ...entry.shortLink!, fingerprint: `${JSON.stringify(rows)}everyday` },
  });
  // Before 2026-11-08 the words were kept as text.
  const OLD_WORDS = ['morning', 'night'].map(id => [id, 'harbour', `${bea} in the ${id}`, '', '']);

  for (const [what, change] of Object.entries(LANDS)) {
    it(`older data, nothing typed, its Shot changed, ${what} lands: the Shot’s, nothing to choose`, async () => {
      await writtenShort(ada);
      await writtenShort(bea);
      await openOnCastPage(ada);
      await editShot(bea, 'morning', 'bea sleeps');
      await land(bea, entry => matchedAs(OLD_WORDS)(change(entry)));
      await wait(SETTLED);
      await openOnCastPage(bea);
      await wait(SETTLED);
      assert.deepEqual([seen(bea)[0]!.board, seen(bea)[0]!.shot], ['bea sleeps', 'bea sleeps']);
      assert.equal(shotOf(bea).pendingEdit, undefined);
    });
  }

  for (const [kind, rows] of Object.entries({ 'only the words': OLD_WORDS, 'not known': [] })) {
    it(`older data (what last matched: ${kind}), words typed: they wait on the Shot`, async () => {
      await writtenShort(ada);
      await writtenShort(bea);
      await typeOnShort(0, 'bea walks');
      await openOnCastPage(ada);
      await land(bea, matchedAs(rows));
      await wait(SETTLED);
      await openOnCastPage(bea);
      await wait(SETTLED);
      assert.equal(shotOf(bea).slot.sceneHints, `${bea} in the morning`);
      assert.equal(shotOf(bea).pendingEdit?.slot.sceneHints, 'bea walks');
    });
  }

  it('last matched with fewer fields, in another order, than now: no edit is seen', async () => {
    await writtenShort(ada);
    await writtenShort(bea);
    await openOnCastPage(ada);
    await editShot(bea, 'morning', 'bea sleeps');
    const rows = ['morning', 'night'].map(id => [
      {
        narration: `The ${id} of ${bea}.`,
        sceneHints: `${bea} in the ${id}`,
        location: 'harbour',
        label: id,
        id,
      },
      '',
    ]);
    await land(bea, entry => matchedAs(rows)(LANDS['a take']!(entry)));
    await wait(SETTLED);
    assert.equal(shotOf(bea).slot.sceneHints, 'bea sleeps');
    assert.equal(shotOf(bea).pendingEdit, undefined);
  });

  const typedTwice = async (open: (id: string) => Promise<unknown>) => {
    await writtenShort(ada);
    await writtenShort(bea);
    saveToolSettings('day', { ...board(), stillsCharacterId: bea });
    await typeOnShort(0, 'bea walks');
    await wait(400);
    assert.equal(shotOf(bea).slot.sceneHints, 'bea walks');
    await typeOnShort(0, 'bea walks off');
    await open(ada);
  };
  for (const [on, open] of Object.entries(openAgain)) {
    it(`typed twice, the first already on the Shot, then ${on}: the last words, nothing to choose`, async () => {
      await typedTwice(open);
      const { at } = board().parkedDays![bea]!;
      await wait(400);
      assert.ok(shotOf(bea).updatedAt <= at, 'the app itself leaves the Shot alone once put away');
      await wait(SETTLED);
      await openOnCastPage(bea);
      assert.deepEqual(seen(bea)[0], everywhere('bea walks off'));
      assert.equal(shotOf(bea).pendingEdit, undefined);
    });
  }

  const BY_HAND: Record<string, Partial<DaySlot>> = {
    'the words': { sceneHints: 'bea sleeps' },
    // Asks about the words too: the Shot was changed, and which of it isn't known.
    'the pose': { poseLayout: 'selfie' },
  };
  for (const [what, there] of Object.entries(BY_HAND)) {
    it(`typed twice, ${what} changed on the Shot since: the Shot’s stays, the last words wait`, async () => {
      await typedTwice(openOnCastPage);
      await wait(20);
      await changeShot(bea, 'morning', there);
      await wait(SETTLED);
      await openOnCastPage(bea);
      await wait(SETTLED);
      assert.deepEqual(fieldsIn(shotOf(bea).slot, there), there);
      assert.equal(shotOf(bea).pendingEdit?.slot.sceneHints, 'bea walks off');
    });
  }

  const TAKES = ['one', 'two'].map(id => ({
    id,
    imageUrl: `/view/${id}.png`,
    createdAt: 1,
    status: 'completed',
  })) as never;
  /** The Shots of its morning, saved as Shot saves them; `quiet`: nothing in the app hears of it. */
  const saveShots = async (change: (scene: SavedScene) => SavedScene, quiet = false) => {
    const tool = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
    const scenes = tool.scenes!.map(scene =>
      scene.castId === bea && scene.fromScript?.sceneId === shotOf(bea).fromScript!.sceneId
        ? change(scene)
        : scene
    );
    const save = () => saveToolSettings('scene', { ...tool, scenes }, { notify: !quiet });
    await act(async () => save());
  };
  const keepByHand = (which: (scene: SavedScene) => boolean, quiet?: boolean) =>
    saveShots(
      scene => (which(scene) ? keepSceneTake(scene, 'one', Date.now(), 'hand') : scene),
      quiet
    );
  const isCard = (scene: SavedScene) => Boolean(scene.fromDaySlot);
  const keptOn = (card: boolean) =>
    loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE)
      .scenes!.filter(
        scene =>
          scene.castId === bea &&
          scene.fromScript?.sceneId === shotOf(bea).fromScript!.sceneId &&
          isCard(scene) === card
      )
      .map(scene => [scene.keptTakeId, scene.keptBy?.by]);
  /** Two Shorts, the open one's morning with two takes and none kept. */
  const withTakes = async () => {
    await writtenShort(ada);
    await writtenShort(bea);
    saveToolSettings('day', { ...board(), stillsCharacterId: bea });
    await saveShots(scene => ({ ...scene, takes: TAKES, keptTakeId: undefined }));
  };
  /** A second Shot of its morning, planned in the script. */
  const secondShot = () =>
    act(async () => {
      const tool = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
      const { fromDaySlot: _card, ...card } = shotOf(bea);
      const other = { ...card, id: 'other-shot', fromScript: { ...card.fromScript!, shotId: 'other' } };
      saveToolSettings('scene', { ...tool, scenes: [...tool.scenes!, other as SavedScene] });
      const { applySceneScriptsPatch } = await import('./scene-script-store-client');
      const planned = (shots: PlannedShot[] = []) => [
        ...shots,
        { ...shots[0]!, id: 'other', madeSceneId: other.id },
      ];
      applySceneScriptsPatch({
        scripts: loadSceneScriptStore().scripts.map(entry =>
          entry.castId === bea ? { ...entry, shots: planned(entry.shots) } : entry
        ),
      });
    });
  const ANEW = 'cooking dinner on a roof';
  const waitsWithTakeKept = (words: string, card: boolean, when: string) => {
    assert.deepEqual(keptOn(card), [['one', 'hand']], `still kept, ${when}`);
    assert.equal(shotOf(bea).slot.sceneHints, words, `the Shot’s words, ${when}`);
    assert.equal(shotOf(bea).pendingEdit?.slot.sceneHints, ANEW, `waits, ${when}`);
    assert.equal(shotsOf(bea).length, 2, `no other Shot, ${when}`);
  };
  const again = async () => {
    const { writeParkedBoardsIntoShorts } = await import('./short-write-through');
    assert.ok(
      writeParkedBoardsIntoShorts().every(result => !result.wrote),
      'a second pass writes nothing'
    );
  };

  for (const quiet of [false, true])
    for (const card of [true, false])
      for (const [on, open] of Object.entries(openAgain))
        it(`words written anew, then a take kept by hand on ${card ? 'its Shot' : 'another Shot of the moment'}${quiet ? ', unannounced' : ''}, opened again on ${on}: the take stays kept, the words wait`, async () => {
          await withTakes();
          if (!card) await secondShot();
          await typeOnShort(0, ANEW);
          await openOnCastPage(ada);
          await wait(20);
          const words = shotOf(bea).slot.sceneHints!;
          await keepByHand(scene => isCard(scene) === card, quiet);
          await wait(SETTLED);
          if (quiet) await saveShared({});
          await wait(SETTLED);
          waitsWithTakeKept(words, card, 'put away');
          await again();
          waitsWithTakeKept(words, card, 'written again');
          await open(bea);
          await wait(SETTLED);
          waitsWithTakeKept(words, card, 'opened');
        });

  it('the first new words on the Shot already, a take kept there, the last ones not: it stays kept', async () => {
    await withTakes();
    await typeOnShort(0, 'dancing alone in heavy rain');
    await wait(400);
    await typeOnShort(0, ANEW);
    await openOnCastPage(ada);
    await wait(20);
    const words = shotOf(bea).slot.sceneHints!;
    await keepByHand(isCard);
    await wait(SETTLED);
    if (words === ANEW) {
      assert.deepEqual(keptOn(true), [['one', 'hand']]);
      assert.equal(shotOf(bea).pendingEdit, undefined);
    } else waitsWithTakeKept(words, true, 'put away');
  });

  it('the new words on the Shot already, a take kept there: it stays kept, nothing to choose', async () => {
    await withTakes();
    await typeOnShort(0, ANEW);
    await wait(400);
    assert.equal(shotOf(bea).slot.sceneHints, ANEW);
    await openOnCastPage(ada);
    await wait(20);
    await keepByHand(isCard);
    await wait(SETTLED);
    assert.deepEqual(keptOn(true), [['one', 'hand']]);
    assert.equal(shotOf(bea).pendingEdit, undefined);
    assert.ok(loadSceneScriptStore().scripts.find(e => e.castId === bea)!.source.includes(ANEW));
  });

  it('an older put-away Short ahead of its script, a take kept since: at the start of the app it waits', async () => {
    await withTakes();
    await typeOnShort(0, ANEW);
    await openOnCastPage(ada);
    await act(async () => app!.unmount());
    const words = shotOf(bea).slot.sceneHints!;
    await land(bea, ({ at: _at, ...entry }) => entry as ParkedDay);
    await keepByHand(isCard);
    app = newRoot();
    await act(async () => app!.render(createElement(ShortScriptWatcher)));
    await wait(SETTLED);
    waitsWithTakeKept(words, true, 'at the start');
  });

  it('a take kept before the words were written anew is let go, as with its Short open', async () => {
    await withTakes();
    await keepByHand(isCard);
    await wait(20);
    await typeOnShort(0, ANEW);
    await openOnCastPage(ada);
    await wait(SETTLED);
    assert.deepEqual(keptOn(true), [[undefined, undefined]]);
    assert.equal(shotOf(bea).slot.sceneHints, ANEW);
    assert.equal(shotOf(bea).takes.length, 2);
    assert.equal(shotOf(bea).pendingEdit, undefined);
  });

  for (const byHand of [true, false])
    it(`a picture lands on the put-away card${byHand ? ' after a take was kept by hand on its Shot: that one' : ', no take kept on its Shot: the picture'} is the kept one`, async () => {
      await withTakes();
      await openOnCastPage(ada);
      await wait(20);
      if (byHand) await keepByHand(isCard);
      await land(bea, LANDS['a take']!);
      await wait(SETTLED);
      const kept = (when: string) => {
        const { takes, keptTakeId } = shotOf(bea);
        assert.equal(takes.length, 3, `the picture is a take of the Shot, ${when}`);
        const url = takes.find(take => take.id === keptTakeId)?.imageUrl;
        assert.equal(url, byHand ? '/view/one.png' : '/view/late.png', when);
      };
      kept('put away');
      await pickOnShort(bea);
      await wait(SETTLED);
      kept('opened');
    });

  it('a small change of wording, then a take kept: both, nothing to choose', async () => {
    await withTakes();
    await typeOnShort(0, `${bea} in the morning light`);
    await openOnCastPage(ada);
    await wait(20);
    await keepByHand(isCard);
    await wait(SETTLED);
    assert.deepEqual(keptOn(true), [['one', 'hand']]);
    assert.equal(shotOf(bea).slot.sceneHints, `${bea} in the morning light`);
    assert.equal(shotOf(bea).pendingEdit, undefined);
  });

  it('a moment removed on Script isn’t written back because another one was edited', async () => {
    const { applySceneScriptsPatch } = await import('./scene-script-store-client');
    await writtenShort(ada);
    await writtenShort(bea);
    await typeOnShort(0, 'bea walks');
    await openOnCastPage(ada);
    const scripts = loadSceneScriptStore().scripts.map(entry =>
      entry.castId === bea
        ? {
            ...entry,
            source: entry.source.slice(0, entry.source.indexOf('EXT. HARBOUR - NIGHT')),
            shots: entry.shots?.filter(shot => !shot.sceneId.includes('night')),
            updatedAt: Date.now() + 1,
          }
        : entry
    );
    await act(async () => applySceneScriptsPatch({ scripts }));
    await wait(SETTLED);
    const source = () => loadSceneScriptStore().scripts.find(entry => entry.castId === bea)!.source;
    assert.ok(source().includes('bea walks'));
    assert.ok(!source().includes('NIGHT'));
    await openOnCastPage(bea);
    await wait(SETTLED);
    assert.ok(!source().includes('NIGHT'), 'nor when opened');
  });

  for (const known of [true, false]) {
    it(`typed in a moment removed on Script, what it was ${known ? 'known' : 'not known'}: the words wait on its Shot`, async () => {
      const { applySceneScriptsPatch } = await import('./scene-script-store-client');
      await writtenShort(ada);
      await writtenShort(bea);
      await typeOnShort(1, 'bea dances');
      await openOnCastPage(ada);
      const nightShot = shotsOf(bea).find(scene => scene.fromDaySlot === 'night')!.id;
      if (!known) await land(bea, matchedAs([]));
      const scripts = loadSceneScriptStore().scripts.map(entry =>
        entry.castId === bea
          ? {
              ...entry,
              source: entry.source.slice(0, entry.source.indexOf('EXT. HARBOUR - NIGHT')),
              shots: entry.shots?.filter(shot => !shot.sceneId.includes('night')),
              updatedAt: Date.now() + 1,
            }
          : entry
      );
      await act(async () => applySceneScriptsPatch({ scripts }));
      await wait(SETTLED);
      const all = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).scenes!;
      const shot = all.find(scene => scene.id === nightShot)!;
      assert.equal(shot.slot.sceneHints, `${bea} in the night`);
      assert.equal(shot.pendingEdit?.slot.sceneHints, 'bea dances');
    });
  }

  it('a slim put-away Short: a take or a mood landing goes in, its Shots’ words stay', async () => {
    for (const change of Object.values(LANDS)) {
      await writtenShort(ada);
      await writtenShort(bea);
      await openOnCastPage(ada);
      await editShot(bea, 'night', 'bea sleeps');
      await land(bea, entry => ({
        ...change(entry),
        slots: [{ id: 'morning' }, { id: 'night' }] as never,
      }));
      await wait(SETTLED);
      await openOnCastPage(bea);
      assert.equal(seen(bea)[0]!.board, `${bea} in the morning`);
      assert.deepEqual([seen(bea)[1]!.board, seen(bea)[1]!.shot], ['bea sleeps', 'bea sleeps']);
    }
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

describe('a moment emptied on Short, and a button pressed before it is saved', () => {
  type Buttons = {
    short: ReturnType<typeof import('../../components/day-planner/DayShort').useDayShort>;
    open: ReturnType<typeof import('../../hooks/day-planner/useDayOpenAsScene').useDayOpenAsScene>;
    dialogue: ReturnType<
      typeof import('../../components/day-planner/useShortDialogue').useShortDialogue
    >;
  };
  let buttons: Buttons;
  let page: () => null;
  before(async () => {
    const { useDayShort } = await import('../../components/day-planner/DayShort');
    const { useDayOpenAsScene } = await import('../../hooks/day-planner/useDayOpenAsScene');
    const { useShortDialogue } = await import('../../components/day-planner/useShortDialogue');
    page = function Page() {
      const vm = useShort('day');
      const { character, toolSettings, slots, stills, updateToolSettings: updateDay } = vm;
      const held = { character, toolSettings, slots, stills, updateDay } as never as Parameters<
        typeof useDayShort
      >[0];
      const own = useDayShort(held);
      const open = useDayOpenAsScene({ ...held, setError: () => {} });
      const dialogue = useShortDialogue(held);
      useEffect(() => {
        short = vm;
        buttons = { short: own, open, dialogue };
      });
      return null;
    };
  });
  beforeEach(() => {
    installBrowser();
    Object.assign(window, { history: { state: null, replaceState() {} } });
    Object.assign(document, { querySelector: () => null });
    saveCharacters([{ ...createBlankCharacter('Ada'), id: ada }]);
  });
  afterEach(leave);

  const PRESSED: Record<string, () => unknown> = {
    'nothing (it is saved by itself)': () => {},
    'Make the short': () => buttons.short.go(true),
    'the short saved as a script': () => buttons.short.go(false),
    'the other moment opened on Shot': () => buttons.open!('morning'),
    'its dialogue written': () => buttons.dialogue.write('Two at the harbour.'),
  };
  for (const [name, press] of Object.entries(PRESSED))
    it(`${name}: its picture leaves the board, the other one’s stays`, async () => {
      await writtenShort(ada);
      const still = (slotId: string) => ({
        slotId,
        promptId: `${slotId}-1`,
        imageUrl: `/view/${slotId}.png`,
        status: 'completed',
      });
      saveToolSettings('day', {
        ...board(),
        stills: [still('morning'), still('night')],
        stillsCharacterId: ada,
      } as never);
      await visit(createElement(page));
      const pictures = () =>
        board().stills?.flatMap(({ slotId, promptId }) => (promptId ? [slotId] : []));
      assert.deepEqual(pictures(), ['morning', 'night']);
      const night = short!.slots.find(slot => slot.id === 'night')!;
      assert.ok(night.location);
      await act(async () =>
        short!.updateSlot('night', {
          location: '',
          sceneHints: '',
          line: undefined,
          narration: undefined,
          label: undefined,
        } as never)
      );
      await act(async () => void (await press()));
      await wait(2 * SETTLED);
      assert.deepEqual(pictures(), ['morning']);
      await leave();
      await wait(2 * SETTLED);
      assert.deepEqual(pictures(), ['morning']);
      const { scenes = [] } = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
      assert.deepEqual(scenes.flatMap(scene => scene.fromDaySlot ?? []), ['morning']);
    });
});
