/**
 * Another Cast picked while Short stays open: every other Cast's put-away Short stays as it is
 * saved now (a take that landed in it, another tab's change), and the one opened comes back whole.
 * With the real Short page, the app's own watcher and real waits.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement, useEffect, type ReactElement } from 'react';
import type { Root } from 'react-dom/client';
import { flushSync } from 'react-dom';
import {
  activeLook,
  applyCharacterRecord,
  applyCharacterRecordFresh,
  createBlankCharacter,
  getCharacter,
  saveCharacters,
  setLookKeptOutfit,
} from '../character/os';
import { followCastOutfitInSessions } from '../cast/plate-switch';
import { setGalleryCache } from '../gallery/db-store';
import {
  DEFAULT_DAY_TOOL_CACHE,
  DEFAULT_FITTING_TOOL_CACHE,
  DEFAULT_ROLEPLAY_TOOL_CACHE,
  DEFAULT_SCENE_TOOL_CACHE,
} from '../play/settings';
import type { ParkedDay } from './cast-park';
import type { DaySlot } from './planner';
import { SCENE_SCRIPTS_CHANGED_EVENT } from './scene-script-store';
import { applySceneScriptsPatch, loadSceneScriptStore } from './scene-script-store-client';
import { normalizeDayShortLink, saveDayAsShort } from './scene-links';
import {
  invalidateSettingsCache,
  loadSettingsCache,
  loadToolSettings,
  saveSettingsCache,
  saveSharedSettings,
  saveToolSettings,
  SETTINGS_CACHE_UPDATED_EVENT,
} from '../settings/cache';
import { useCachedSettings } from '../../hooks/useCachedSettings';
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
/** The pictures the page works with, each time it has been drawn, and for whom. */
let pictured: { open: string; kept: string[] }[] = [];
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
const wait = async (ms = 50) => {
  const until = Date.now() + ms;
  do await waitOnce(Math.min(200, Math.max(1, until - Date.now())));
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

before(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'castcut-cast-pick-'));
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

/** What every page's Cast picker does, in its order (CharacterOsPicker). */
function picked(id: string, updateShared: Short['updateShared']) {
  const open = loadSettingsCache().shared.activeCharacterId;
  if (open !== id) followCastOutfitInSessions(getCharacter(open), getCharacter(id));
  updateShared(applyCharacterRecordFresh(getCharacter(id)!));
}

async function pickOnShort(id: string) {
  const page = await onShort();
  await act(async () => picked(id, page.updateShared));
  await wait();
}

const [ada, bea, cid] = [castId(1), castId(2), castId(3)] as const;

/** Each Cast's Short as it was made: what must still be there whenever it's open. */
const made = new Map<string, { words: string[]; pictures: string[]; script: string }>();
const picture = (promptId: string, slotId = 'night') =>
  ({ slotId, promptId, status: 'completed', imageUrl: `/view/${promptId}.png` }) as never;

/** A Short with a script of its own, open in the saved settings; the last one is put away. */
async function writtenShort(id: string, withPicture = true) {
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
const picturesIn = (stills: ParkedDay['stills']) =>
  (stills ?? []).flatMap(still => still.promptId || []).sort();
const held = (day: Held | undefined) => ({
  words: ['morning', 'night'].map(
    id => day?.slots?.find(slot => slot.id === id)?.sceneHints ?? '(none)'
  ),
  pictures: picturesIn(day?.stills),
  script: day?.shortLink?.scriptId,
});
type Change = Partial<ReturnType<typeof held>>;

/** Its board, pictures and link are whole: as saved, and on the page. */
function openAndWhole(id: string, when: string, change: Change = {}) {
  const expected = { ...made.get(id)!, ...change };
  assert.deepEqual(held(board()), expected, `${id} as saved, ${when}`);
  assert.equal(board().shortLink?.castId, id);
  const page = short!;
  const shown = { ...page.toolSettings, slots: page.slots, stills: page.stills };
  assert.deepEqual(held(shown), expected, `${id} on the page, ${when}`);
}
const putAwayWhole = (id: string, when: string, change: Change = {}) =>
  assert.deepEqual(
    held(board().parkedDays?.[id]),
    { ...made.get(id)!, ...change },
    `${id} put away, ${when}`
  );

/** Saved in the settings without this page: a take that lands, another tab. */
const savedElsewhere = (
  change: (parked: Record<string, ParkedDay>) => Record<string, ParkedDay>,
  notify = false
) =>
  act(async () => {
    const parkedDays = change({ ...board().parkedDays });
    saveToolSettings('day', { ...board(), parkedDays }, { notify });
  });
const takeLands = (id: string, notify = false) =>
  savedElsewhere(parked => {
    assert.ok(parked[id], 'put away');
    const stills = [...(parked[id].stills ?? []), picture('late', 'morning')];
    return { ...parked, [id]: { ...parked[id], stills } };
  }, notify);
const withLate = (id: string) => ({ pictures: [...made.get(id)!.pictures, 'late'].sort() });

/** Short closed and the browser loaded again. */
async function reload() {
  await leave();
  await flushBrowserStorageNow();
  resetBrowserStorageCache();
  invalidateSettingsCache();
  await onShort();
  await wait(300);
}

/** Nothing saved and nothing announced for longer than the app-wide writer waits. */
async function goneQuiet() {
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
const SETTLED = 1800;

/** Every wait these rows were made for; a normal run takes one of each kind. */
const EVERY_WAIT = process.env.CAST_PICK_EVERY_WAIT === '1';

/** Every save of the settings and scripts from now on, announced or not. */
function countSaves() {
  let saves = 0;
  const saved = () => void (saves += 1);
  const names = [SETTINGS_CACHE_UPDATED_EVENT, SCENE_SCRIPTS_CHANGED_EVENT];
  for (const name of names) window.addEventListener(name, saved);
  const { localStorage } = window;
  const { setItem } = localStorage;
  localStorage.setItem = (key, value) => {
    if (/tool-settings|scene-scripts/.test(key)) saved();
    setItem.call(localStorage, key, value);
  };
  return {
    now: () => saves,
    stop: () => {
      for (const name of names) window.removeEventListener(name, saved);
      localStorage.setItem = setItem;
    },
  };
}

describe('a Cast picked on Short', () => {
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

  /** Three Shorts, Bea's open on the page. */
  const openOnBea = async (pictures: Record<string, boolean> = {}) => {
    for (const id of [cid, ada, bea]) await writtenShort(id, pictures[id] ?? true);
    await onShort();
    await goneQuiet();
    openAndWhole(bea, 'at the start');
  };

  for (const notify of [true, false])
    for (const at of [300, 2500])
      for (const then of EVERY_WAIT ? [1000, 4000] : [1000])
        for (const next of ['hers', 'a third'] as const)
          it(`a take saved in Bea’s ${at} ms after Ada is picked, ${notify ? 'announced as the app-wide writer’s saves are' : 'quietly'}, ${next} picked ${then} ms later`, async () => {
            await openOnBea();
            await pickOnShort(ada);
            openAndWhole(ada, 'picked');
            await wait(at);
            await takeLands(bea, notify);
            await wait(then);
            openAndWhole(ada, 'after the take');
            await pickOnShort(next === 'hers' ? bea : cid);
            const check = (when: string) => {
              if (next === 'hers') openAndWhole(bea, when, withLate(bea));
              else {
                openAndWhole(cid, when);
                putAwayWhole(bea, when, withLate(bea));
              }
              putAwayWhole(ada, when);
            };
            check('at once');
            await wait(SETTLED);
            check('later');
            await reload();
            check('after a reload');
          });

  for (const left of [true, false])
    for (const opened of [true, false])
      it(`a take for a Cast nobody touched; the one left has ${left ? 'a' : 'no'} picture, the one opened has ${opened ? 'one' : 'none'}`, async () => {
        await openOnBea({ [bea]: left, [ada]: opened, [cid]: false });
        await takeLands(cid);
        await wait(300);
        await pickOnShort(ada);
        const check = (when: string) => {
          openAndWhole(ada, when);
          putAwayWhole(bea, when);
          putAwayWhole(cid, when, withLate(cid));
        };
        check('at once');
        await wait(SETTLED);
        check('later');
        await pickOnShort(bea);
        openAndWhole(bea, 'opened again');
        putAwayWhole(ada, 'Bea opened again');
        putAwayWhole(cid, 'Bea opened again', withLate(cid));
        await reload();
        openAndWhole(bea, 'after a reload');
        await pickOnShort(cid);
        openAndWhole(cid, 'opened at last', withLate(cid));
      });

  it('saved by another tab for the Cast being opened: that opens, not the page’s older copy', async () => {
    await openOnBea();
    await savedElsewhere(parked => {
      const stills = [...parked[ada]!.stills!, picture('late', 'morning')];
      return { ...parked, [ada]: { ...parked[ada]!, dayMood: 'romantic' as never, stills } };
    });
    await wait(300);
    await pickOnShort(ada);
    for (const when of ['at once', 'later']) {
      openAndWhole(ada, when, withLate(ada));
      assert.deepEqual([board().dayMood, short!.toolSettings.dayMood], ['romantic', 'romantic']);
      await wait(SETTLED);
    }
    putAwayWhole(bea, 'later');
    putAwayWhole(cid, 'later');
  });

  it('a Short that was removed stays removed', async () => {
    await openOnBea();
    await pickOnShort(ada);
    await wait(300);
    await savedElsewhere(parked => {
      delete parked[bea];
      return parked;
    });
    await wait(300);
    await pickOnShort(cid);
    const check = (when: string) => {
      openAndWhole(cid, when);
      putAwayWhole(ada, when);
      assert.equal(board().parkedDays?.[bea], undefined, when);
    };
    check('at once');
    await wait(SETTLED);
    check('later');
    await reload();
    check('after a reload');
  });

  for (const hasOne of [true, false])
    it(`older data, ${hasOne ? 'Ada’s Short put away' : 'no Short of Ada’s'}: Short opens for her with Bea’s board still open`, async () => {
      for (const id of [cid, bea]) await writtenShort(id);
      if (hasOne) await writtenShort(ada);
      else await saveShared(applyCharacterRecord(getCharacter(ada)!));
      const { parkedDays, ...open } = board();
      const { [bea]: hers, ...rest } = parkedDays!;
      saveToolSettings('day', {
        ...open,
        ...hers,
        stillsCharacterId: bea,
        parkedDays: hasOne ? { ...rest, [ada]: { ...open, at: 1 } as ParkedDay } : rest,
      });
      await onShort();
      const check = (when: string) => {
        if (hasOne) openAndWhole(ada, when);
        else assert.deepEqual([board().stills, short!.stills].map(picturesIn), [[], []], when);
        putAwayWhole(bea, when);
        putAwayWhole(cid, when);
      };
      check('at once');
      await wait(SETTLED);
      check('later');
      await reload();
      check('after a reload');
    });

  it('only the plate is another Cast’s as Short opens: it goes, the board and its pictures stay', async () => {
    for (const id of [cid, ada, bea]) await writtenShort(id);
    const plate = { plateImageUrl: '/view/plate.png', plateImageFilename: 'plate.png' };
    saveToolSettings('day', { ...board(), ...plate, plateCharacterId: ada });
    await onShort();
    await wait(SETTLED);
    openAndWhole(bea, 'later');
    putAwayWhole(ada, 'later');
    putAwayWhole(cid, 'later');
    for (const day of [board(), short!.toolSettings])
      assert.deepEqual([day.plateImageUrl, day.plateImageFilename], [undefined, undefined]);
  });

  for (const stored of ['before', 'after'] as const)
    for (const hasPicture of [true, false])
      it(`the pick is saved ${stored} the page is drawn, ${hasPicture ? 'the opened Short has a picture' : 'the opened one has none'}: never Bea’s pictures as Ada’s`, async () => {
        await openOnBea({ [ada]: hasPicture });
        pictured = [];
        const record = getCharacter(ada)!;
        if (stored === 'before') await saveShared(applyCharacterRecord(record));
        else {
          await act(async () => {
            flushSync(() => short!.updateShared(applyCharacterRecordFresh(record)));
            assert.equal(loadSettingsCache().shared.activeCharacterId, bea, 'not saved yet');
            assert.ok(pictured.some(({ open }) => open === ada), 'drawn already');
          });
        }
        await wait();
        openAndWhole(ada, 'at once');
        await wait(SETTLED);
        openAndWhole(ada, 'later');
        putAwayWhole(bea, 'later');
        const under = pictured.filter(({ open }) => open === ada).flatMap(({ kept }) => kept);
        assert.deepEqual([...new Set(under)], made.get(ada)!.pictures);
      });

  for (const gap of [200, 0])
    it(`two picked ${gap} ms apart: the last one opens, nobody’s Short is emptied`, async () => {
      await openOnBea();
      const pick = (id: string) =>
        short!.updateShared(applyCharacterRecordFresh(getCharacter(id)!));
      if (gap) {
        await act(async () => pick(ada));
        await wait(gap);
        await act(async () => pick(cid));
      } else
        await act(async () => {
          flushSync(() => pick(ada));
          flushSync(() => pick(cid));
        });
      await wait();
      const check = (when: string) => {
        openAndWhole(cid, when);
        putAwayWhole(ada, when);
        putAwayWhole(bea, when);
      };
      check('at once');
      await wait(SETTLED);
      check('later');
      await reload();
      check('after a reload');
    });

  const typed = (id: string) => ({ words: ['typed last', made.get(id)!.words[1]!] });
  const type = () => short!.updateSlot(short!.slots[0]!.id, { sceneHints: 'typed last' });
  for (const how of ['at once', 'in the same moment', 'in the same moment, a Cast with a LoRA'])
    for (const hasPicture of [true, false])
      it(`words typed on a Short with ${hasPicture ? 'a' : 'no'} picture, another Cast picked ${how}: they stay with their Cast`, async () => {
        await openOnBea({ [bea]: hasPicture });
        const loras = how.endsWith('LoRA') ? { loraLibraryIds: ['made-up-lora'] } : {};
        const record = { ...getCharacter(ada)!, ...loras };
        const pick = () => short!.updateShared(applyCharacterRecordFresh(record));
        if (how === 'at once') {
          await act(async () => type());
          await act(async () => pick());
        } else
          await act(async () => {
            type();
            pick();
          });
        await wait();
        const check = (when: string) => {
          openAndWhole(ada, when);
          putAwayWhole(bea, when, typed(bea));
        };
        check('at once');
        await wait(SETTLED);
        check('later');
        await pickOnShort(bea);
        openAndWhole(bea, 'opened again', typed(bea));
        putAwayWhole(ada, 'Bea opened again');
      });

  it('after the last change with Short open, saving comes to an end', async () => {
    await openOnBea();
    await wait(SETTLED);
    const saves = countSaves();
    try {
      await act(async () => type());
      await wait(2 * SETTLED);
      const settled = saves.now();
      assert.ok(settled > 0, 'the change was saved');
      await wait(3 * SETTLED);
      assert.equal(saves.now(), settled, 'no more saves');
    } finally {
      saves.stop();
    }
  });

  it('words typed right after the pick are the opened Cast’s', async () => {
    await openOnBea();
    await pickOnShort(ada);
    await act(async () => type());
    await wait(SETTLED);
    openAndWhole(ada, 'typed', typed(ada));
    putAwayWhole(bea, 'typed');
    await pickOnShort(bea);
    openAndWhole(bea, 'opened again');
    putAwayWhole(ada, 'Bea opened again', typed(ada));
  });

  // Below, some rows save the pick themselves, without the picker's first call: no look of theirs
  // has an outfit of its own, so it does nothing there.
  const shotOf = (id: string) => {
    const { scenes = [] } = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
    const shots = scenes.filter(scene => scene.castId === id && scene.fromDaySlot === 'morning');
    assert.equal(shots.length, 1, 'no other Shot of it');
    return shots[0]!;
  };
  /**
   * Changed on its Shot, and announced to the app. The Shot page and a pick on Short save quietly;
   * announced are the open Short's own writing of a card into its Shot, a late take, and what the
   * writers and imports save (saveToolSettings without `notify: false`).
   */
  const shotChanged = (id: string, fields: Partial<DaySlot>) =>
    act(async () => {
      const tool = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
      const shot = shotOf(id);
      const next = { ...shot, slot: { ...shot.slot, ...fields }, updatedAt: Date.now() };
      const scenes = tool.scenes!.map(scene => (scene.id === shot.id ? next : scene));
      saveToolSettings('scene', { ...tool, scenes });
    });
  const only = (slot: DaySlot | undefined, fields: Partial<DaySlot>) =>
    Object.fromEntries(Object.keys(fields).map(key => [key, slot?.[key as keyof DaySlot]]));

  /** On the card, on its Shot, and whether both are kept to choose from. */
  const CHANGED: Record<string, [Partial<DaySlot>, Partial<DaySlot>, 'choose' | 'both']> = {
    'the words': [{ sceneHints: 'bea walks' }, { sceneHints: 'bea sleeps' }, 'choose'],
    'the place': [{ location: 'pier' }, { location: 'attic' }, 'choose'],
    'the pose': [{ poseLayout: 'cook' }, { poseLayout: 'selfie' }, 'choose'],
    'the clothes': [{ wardrobeId: 'coat' }, { wardrobeId: 'dress' }, 'choose'],
    'how a line is said': [
      { line: 'Come here.', lineTone: 'whisper' },
      { line: 'Come here.', lineTone: 'excited' },
      'choose',
    ],
    'the light': [{ lighting: 'window' }, { lighting: 'golden' }, 'choose'],
    'the words here, the place and the light there': [
      { sceneHints: 'bea walks' },
      { location: 'attic', lighting: 'golden' },
      'both',
    ],
    'the words here, the pose there': [
      { sceneHints: 'bea walks' },
      { poseLayout: 'selfie' },
      'both',
    ],
    'the words here, the clothes there': [
      { sceneHints: 'bea walks' },
      { wardrobeId: 'dress' },
      'both',
    ],
    'a line, how it is said and its answer here, the words there': [
      { line: 'Come here.', lineTone: 'whisper', replyLine: 'No.' },
      { sceneHints: 'bea sleeps' },
      'both',
    ],
  };
  const WAITS: [number, boolean][] = [[1800, false]];
  if (EVERY_WAIT) WAITS.push([2500, false], [2500, true]);
  for (const [what, [here, there, kept]] of Object.entries(CHANGED))
    for (const [away, third] of WAITS)
      it(`${what} changed on the card and, put away, on its Shot (announced), ${third ? 'a third Cast picked, ' : ''}opened again after ${away} ms: neither is lost`, async () => {
        await openOnBea();
        await act(async () => short!.updateSlot(short!.slots[0]!.id, here));
        await pickOnShort(ada);
        await shotChanged(bea, there);
        await wait(away);
        const check = (when: string) => {
          const { slot, pendingEdit } = shotOf(bea);
          const onShot = kept === 'both' ? { ...here, ...there } : there;
          assert.deepEqual(only(slot, onShot), onShot, `on the Shot, ${when}`);
          if (kept === 'both') assert.equal(pendingEdit, undefined, `nothing to choose, ${when}`);
          else assert.deepEqual(only(pendingEdit?.slot, here), here, `waits, ${when}`);
          return onShot;
        };
        check('put away');
        if (third) {
          await pickOnShort(cid);
          await wait(4000);
          check('a third Cast open');
        }
        await pickOnShort(bea);
        await wait(4000);
        const onShot = check('opened again');
        const card = short!.slots.find(slot => slot.id === 'morning');
        assert.deepEqual(only(card, onShot), onShot, 'on the card');
        putAwayWhole(ada, 'opened again');
        putAwayWhole(cid, 'opened again');
      });

  for (const hasOne of [true, false])
    it(`Bea has no picture yet, Ada ${hasOne ? 'picked' : 'has no Short'}: there is nothing to undo`, async () => {
      for (const id of hasOne ? [cid, ada, bea] : [cid, bea]) await writtenShort(id, id !== bea);
      saveToolSettings('day', { ...board(), stillsCharacterId: undefined });
      await onShort();
      await goneQuiet();
      await act(async () => short!.updateSlot(short!.slots[0]!.id, { sceneHints: 'typed last' }));
      await wait(1500);
      assert.ok(short!.canUndoPlan, 'her own edit can be undone');
      await pickOnShort(ada);
      await wait(1500);
      assert.equal(short!.canUndoPlan, false);
      const before = held({ ...short!.toolSettings, slots: short!.slots, stills: short!.stills });
      await act(async () => short!.undoPlan());
      await wait(300);
      const after = held({ ...short!.toolSettings, slots: short!.slots, stills: short!.stills });
      assert.deepEqual(after, before);
      if (hasOne) openAndWhole(ada, 'after Undo');
      putAwayWhole(bea, 'after Undo', typed(bea));
    });

  it('a picture of Bea’s finishes just as Ada is picked: Ada’s pictures are her own', async () => {
    await openOnBea();
    const running = { slotId: 'morning', promptId: 'bea-late', status: 'running' };
    const stills = [...short!.toolSettings.stills!, running] as never;
    await act(async () => short!.updateToolSettings({ stills, stillsCharacterId: bea }));
    await goneQuiet();
    // Finished in the gallery, the page not told yet.
    setGalleryCache([
      {
        id: 'entry-late',
        promptId: 'bea-late',
        prompt: 'x',
        status: 'completed',
        createdAt: Date.now(),
        images: [{ filename: 'late.png', subfolder: '', type: 'output' }],
        imageUrls: ['/late.png'],
      },
    ] as never);
    await pickOnShort(ada);
    const hers = { pictures: ['bea-late', ...made.get(bea)!.pictures] };
    for (const when of ['at once', 'later']) {
      openAndWhole(ada, when);
      putAwayWhole(bea, when, hers);
      await wait(SETTLED);
    }
    await pickOnShort(bea);
    await wait(300);
    openAndWhole(bea, 'opened again', hers);
    const late = short!.stills.find(still => still.promptId === 'bea-late');
    assert.equal(late?.status, 'completed', 'and it is there');
  });

  for (const [typedOn, index] of [
    ['its card', 1],
    ['the other card', 0],
    ['no card', -1],
  ] as const)
    it(`a moment of Bea’s removed on Script while Ada is open, words typed on ${typedOn} just before the pick: it stays removed`, async () => {
      await openOnBea();
      const { script } = made.get(bea)!;
      const source = () => loadSceneScriptStore().scripts.find(one => one.id === script)!.source;
      assert.ok(source().includes('HARBOUR - NIGHT'));
      if (index >= 0)
        await act(async () =>
          short!.updateSlot(short!.slots[index]!.id, {
            sceneHints: 'typed last',
          })
        );
      await pickOnShort(ada);
      await act(async () =>
        applySceneScriptsPatch({
          scripts: loadSceneScriptStore().scripts.map(one =>
            one.id === script
              ? {
                  ...one,
                  source: one.source.slice(0, one.source.indexOf('EXT. HARBOUR - NIGHT')),
                  shots: one.shots?.filter(shot => !shot.sceneId.includes('night')),
                  updatedAt: Date.now() + 1,
                }
              : one
          ),
        })
      );
      assert.ok(!source().includes('HARBOUR - NIGHT'));
      await wait(SETTLED);
      await pickOnShort(bea);
      await wait(5000);
      assert.ok(!source().includes('HARBOUR - NIGHT'), 'not back in the script');
      const card = short!.slots.find(slot => slot.id === 'night');
      assert.equal(card?.sceneHints || '', '', 'its card is empty');
      putAwayWhole(ada, 'Bea opened again');
    });

  describe('Ada’s look has a clothing photo of its own', () => {
    let left: { slots: DaySlot[]; others: string[]; script: string };
    const asSaved = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
    /** Bea's script and her Shots, as saved. */
    const written = () => {
      const { scenes } = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
      const { script } = made.get(bea)!;
      const shots = scenes?.filter(scene => scene.fromScript?.scriptId === script);
      return JSON.stringify([loadSceneScriptStore().scripts.find(one => one.id === script), shots]);
    };
    /** Bea’s open on the page, an automatic kit on her first card. */
    const start = async (hasOne: boolean) => {
      const others = hasOne ? [castId(0), cid, ada] : [castId(0), cid];
      for (const id of [...others, bea]) await writtenShort(id);
      const outfit = { customGarmentImageFilename: 'coat.png', customGarmentDescription: 'a coat' };
      setLookKeptOutfit(ada, activeLook(getCharacter(ada)!).id, { outfit });
      await onShort();
      await act(async () =>
        short!.updateSlot(short!.slots[0]!.id, { wardrobeId: 'dress', wardrobeAuto: true })
      );
      await goneQuiet();
      left = { slots: asSaved(board().slots!), others: [castId(0), cid], script: written() };
      assert.equal(left.slots[0]!.wardrobeId, 'dress');
    };
    const hers = (words?: string) =>
      words ? { words: [words, made.get(bea)!.words[1]!] } : undefined;
    const awayAsLeft = (when: string, words?: string) => {
      const [first, ...rest] = left.slots;
      const slots = words ? [{ ...first!, sceneHints: words }, ...rest] : left.slots;
      const away = Object.keys(board().parkedDays ?? {}).sort();
      assert.deepEqual(away, [...left.others, bea].sort(), `each once, ${when}`);
      putAwayWhole(bea, when, hers(words));
      assert.deepEqual(asSaved(board().parkedDays![bea]!.slots), slots, `Bea’s cards, ${when}`);
      for (const id of left.others) putAwayWhole(id, when);
    };
    /**
     * The cards Ada takes over: whole, in her own photo, with no pictures and nothing of Bea's
     * link. Short open for a while makes them a Short of her own, as any board without one.
     */
    const takenOver = (when: string, words?: string) => {
      const day = board();
      const [first] = day.slots!;
      assert.equal(day.customGarmentImageFilename, 'coat.png', when);
      assert.deepEqual([first!.wardrobeId, first!.wardrobeAuto], [undefined, undefined], when);
      const script = day.shortLink?.scriptId;
      if (when.includes('at once')) assert.equal(day.shortLink, undefined, when);
      else if (script) assert.equal(day.shortLink!.castId, ada, when);
      assert.notEqual(script, made.get(bea)!.script, when);
      const expected = { ...made.get(bea)!, ...hers(words), pictures: [], script };
      assert.deepEqual(held(day), expected, `the cards, ${when}`);
      if (!short) return;
      const shown = { ...short.toolSettings, slots: short.slots, stills: short.stills };
      assert.deepEqual(held(shown), expected, `the cards on the page, ${when}`);
      assert.equal(short.slots[0]!.wardrobeId, undefined, `on the page, ${when}`);
    };
    const openedAgain = async (words?: string) => {
      await pickOnShort(bea);
      await wait(SETTLED);
      openAndWhole(bea, 'opened again', hers(words));
      assert.equal(board().slots![0]!.wardrobeId, 'dress');
    };

    it('her Short opens: Bea’s cards stay as she left them', async () => {
      await start(true);
      for (const when of ['at once', 'later']) {
        if (when === 'at once') await pickOnShort(ada);
        else await wait(SETTLED);
        openAndWhole(ada, when);
        assert.equal(board().customGarmentImageFilename, 'coat.png', when);
        awayAsLeft(when);
      }
      await openedAgain();
    });

    it('she has no Short: Bea’s is put away once, as she left it', async () => {
      await start(false);
      // An older copy of hers that's still put away doesn't come back.
      await savedElsewhere(parked => {
        const slots = left.slots.map(slot => ({ ...slot, sceneHints: 'old' }));
        return { ...parked, [bea]: { ...parked[cid]!, slots } };
      });
      await pickOnShort(ada);
      for (const when of ['at once', 'later', 'after a reload']) {
        if (when === 'later') await wait(SETTLED);
        if (when === 'after a reload') await reload();
        awayAsLeft(when);
        takenOver(when);
      }
      await openedAgain();
    });

    for (const before of [0, 300])
      it(`she has no Short, words typed on Bea’s card ${before} ms before the pick: they are Bea’s, once`, async () => {
        await start(false);
        const type = () => short!.updateSlot(left.slots[0]!.id, { sceneHints: 'typed last' });
        if (before) {
          await act(async () => type());
          await wait(before);
        }
        await act(async () => {
          if (!before) type();
          picked(ada, short!.updateShared);
        });
        await wait();
        for (const when of ['at once', 'later']) {
          awayAsLeft(when, 'typed last');
          takenOver(when, 'typed last');
          await wait(SETTLED);
        }
        await openedAgain('typed last');
      });

    for (const tool of ['fitting', 'roleplay'] as const)
      it(`she has no Short, picked on ${tool === 'fitting' ? 'Outfit' : 'Story'} with Short closed: Bea’s Shots and script stay`, async () => {
        await start(false);
        await leave();
        let update: Short['updateShared'] | null = null;
        const defaults =
          tool === 'fitting' ? DEFAULT_FITTING_TOOL_CACHE : DEFAULT_ROLEPLAY_TOOL_CACHE;
        const Page = () => {
          const { updateShared } = useCachedSettings(tool, defaults as never);
          useEffect(() => void (update = updateShared));
          return null;
        };
        await visit(createElement(Page));
        await act(async () => picked(ada, update!));
        await wait();
        for (const when of ['at once', '4 s later']) {
          awayAsLeft(when);
          takenOver(when);
          assert.equal(written(), left.script, when);
          await wait(4000);
        }
        await onShort();
        await wait(300);
        awayAsLeft('on Short');
        takenOver('on Short');
        await openedAgain();
      });

    it('she has no Short and types on a card: she gets one of her own, Undo takes back her words, Bea’s stays', async () => {
      await start(false);
      await pickOnShort(ada);
      await act(async () => short!.updateSlot(short!.slots[0]!.id, { sceneHints: 'hers' }));
      await wait(3000);
      const link = board().shortLink;
      assert.equal(link?.castId, ada);
      assert.notEqual(link?.scriptId, made.get(bea)!.script);
      assert.equal(board().slots![0]!.sceneHints, 'hers');
      awayAsLeft('Ada has her own');
      assert.equal(written(), left.script);
      assert.ok(short!.canUndoPlan, 'her words can be undone');
      await act(async () => short!.undoPlan());
      await wait(300);
      assert.equal(short!.slots[0]!.sceneHints, made.get(bea)!.words[0]);
      await wait(SETTLED);
      assert.equal(board().shortLink?.scriptId, link!.scriptId, 'still her own Short');
      awayAsLeft('after Undo');
      assert.equal(written(), left.script);
      await openedAgain();
    });

    it('the pick is never finished: Bea opens with her own Short, whole', async () => {
      await start(false);
      await act(async () => followCastOutfitInSessions(getCharacter(bea), getCharacter(ada)));
      for (const when of ['at once', 'after a reload']) {
        if (when !== 'at once') await reload();
        openAndWhole(bea, when);
        assert.deepEqual(asSaved(board().slots), left.slots, when);
        const away = Object.keys(board().parkedDays ?? {}).sort();
        assert.deepEqual(away, [...left.others].sort(), when);
        assert.equal(written(), left.script, when);
      }
    });

    for (const owned of [true, false])
      it(`no Cast was open and the board is Ada’s own${owned ? '' : ' by its link alone'}: link and cards stay`, async () => {
        for (const id of [bea, ada]) await writtenShort(id);
        const cards = [{ ...board().slots![0]!, wardrobeId: 'dress', wardrobeAuto: true }];
        const day = {
          ...board(),
          slots: [...cards, ...board().slots!.slice(1)],
          customGarmentImageFilename: 'coat.png',
          stillsCharacterId: owned ? ada : undefined,
        };
        saveToolSettings('day', day);
        const cache = loadSettingsCache();
        const shared = { ...cache.shared, activeCharacterId: undefined };
        saveSettingsCache({ ...cache, shared });
        const { slots, shortLink } = board();
        await saveShared(applyCharacterRecord(getCharacter(ada)!));
        assert.deepEqual([board().slots, board().shortLink], [slots, shortLink]);
        assert.equal(board().slots![0]!.wardrobeId, 'dress');
      });
  });
});
