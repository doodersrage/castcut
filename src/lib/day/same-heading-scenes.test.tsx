/**
 * Two or three scenes with the same heading (#934): one of them edited, moved or removed on Script,
 * then a card changed on Short. Every scene keeps its own card, Shot and picture, and no words go
 * into another one. With the real Short page, the app's own watcher and the saves Script makes.
 *
 * Most of the time is waiting for the page's saves, over 8 minutes in all, so the rows run in four
 * files at once: this one runs part 1, same-heading-scenes.part-<n>.test.tsx load it for the others.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { after, afterEach, before, beforeEach, describe, it as row, mock } from 'node:test';
import { act, createElement, useEffect, type ReactElement } from 'react';
import type { Root } from 'react-dom/client';
import {
  applyCharacterRecord,
  createBlankCharacter,
  getCharacter,
  saveCharacters,
} from '../character/os';
import { DEFAULT_DAY_TOOL_CACHE, DEFAULT_SCENE_TOOL_CACHE } from '../play/settings';
import { parseScript } from '../script/parse';
import { sceneCutShots, sceneRunBaseOf, scriptScenesInOrder, type SavedScene } from './scenes';
import {
  coverShortMoment,
  normalizeDayShortLink,
  planShortMomentWithLlm,
  saveDayAsShort,
} from './scene-links';
import { draftShots, shotIdsInUse } from './script-shots';
import { coverMomentShots } from './short-scene-edit';
import { shortMomentsOf } from './short-moments';
import { applySceneScriptsPatch, loadSceneScriptStore } from './scene-script-store-client';
import { editedScript, sceneSource, withSceneSource } from './script-edit';
import { pairScenes, scenesInUse } from './script-pairing';
import { applyReimport, reconcileScript } from './script-reimport';
import type { ScriptVersionUndo, ShowStored } from './script-version-client';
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
import { scriptsNotOnServer } from './__tests__/scripts-not-on-server';

type Part = 1 | 2 | 3 | 4;
/** The part this run is for, by the file that was started. */
const running = Number(/\.part-(\d)\./.exec(basename(process.argv[1] ?? ''))?.[1] ?? 1) as Part;
for (const n of [2, 3, 4])
  assert.ok(existsSync(`src/lib/day/same-heading-scenes.part-${n}.test.tsx`), `part ${n} has no file: its rows would not run`);
/** The part the rows below belong to. */
let part = 1 as Part;
const it = (name: string, run: () => Promise<void>) => {
  if (part === running) row(name, run);
};

/** Which of the two saves fails now. */
let failing: 'the Shots' | 'the script' | null = null;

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
let usePage: typeof import('../../hooks/day-planner/useScenePage').useScenePage;
let createRoot: typeof import('react-dom/client').createRoot;
let server: typeof import('../../app/api/storage/route');
let sync: typeof import('../storage/auto-storage-sync');
let root: Root | null = null;
let app: Root | null = null;
let short: Short | null = null;
let version: typeof import('./script-version-client');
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
    visibilityState: 'visible',
    documentElement: { style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {} } },
    createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
    querySelector: () => null,
    querySelectorAll: () => [],
  });
  Object.assign(view, { window: view, document: doc });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: view });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });
  resetBrowserStorageCache();
  invalidateSettingsCache();
}

before(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'castcut-same-heading-'));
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
  // The two saves, each able to fail.
  const [settings, scripts] = [await import('../settings/cache'), await import('./scene-script-store-client')];
  mock.module('../settings/cache', {
    namedExports: {
      ...settings,
      saveToolSettings: (...args: Parameters<typeof saveToolSettings>) => {
        if (failing === 'the Shots') throw new Error('made up');
        saveToolSettings(...args);
      },
    },
  });
  mock.module('./scene-script-store-client', {
    namedExports: {
      ...scripts,
      applySceneScriptsPatch: (...args: Parameters<typeof applySceneScriptsPatch>) => {
        if (failing === 'the script') throw new Error('made up');
        applySceneScriptsPatch(...args);
      },
    },
  });
  version = await import('./script-version-client');
  usePage = (await import('../../hooks/day-planner/useScenePage')).useScenePage;
});

after(async () => {
  sync.cancelScheduledAutoPush();
  sync.resetStartupPullRetryForTests();
  if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
  else process.env.PROMPT_DATA_DIR = previousDataDir;
  rmSync(dataDir, { recursive: true, force: true });
});


const LEAD = 'lead-1';
const board = () => loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE);
const CARDS = ['morning', 'afternoon', 'evening', 'night'];
const WORDS = ['ONE pours coffee', 'TWO feeds a stray cat', 'THREE sings to the gulls', 'LAST reads a letter'];
let scriptId = '';
/** The scenes of this row, by their place in CARDS and WORDS. */
let all: number[] = [];

const script = () => loadSceneScriptStore().scripts.find(one => one.id === scriptId)!;
const parsed = () => parseScript(script().source);
const shots = () =>
  (loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).scenes ?? []).filter(
    one => one.fromScript?.scriptId === scriptId
  );
const placeOf = (n: number) =>
  parsed().scenes.findIndex(scene => JSON.stringify(scene.elements).includes(WORDS[n]!));

/** `equal` moments at the harbour in the morning, then one in the attic; a Short of them, open. */
async function shortWith(equal: number, places: Record<number, string> = {}, words = WORDS, line?: string) {
  await act(async () =>
    saveSharedSettings({ ...loadSettingsCache().shared, ...applyCharacterRecord(getCharacter(LEAD)!) })
  );
  all = [...Array(equal).keys(), 3];
  saveToolSettings('day', {
    ...board(),
    dayLength: all.length as never,
    stillsCharacterId: LEAD,
    shortLink: undefined,
    slots: all.map(n => ({
      id: CARDS[n]!,
      label: CARDS[n]!,
      location: places[n] ?? (n === 3 ? 'attic' : 'harbour'),
      sceneHints: words[n]!,
      ...(line ? { line } : {}),
      ...(n === 3 ? {} : { timeOfDay: 'morning' }),
    })) as never,
    stills: all.map(n => ({
      slotId: CARDS[n]!,
      promptId: `picture-${n}`,
      status: 'completed',
      imageUrl: `/view/${n}.png`,
    })) as never,
  });
  const saved = saveDayAsShort({ day: board(), castId: LEAD, leadName: LEAD });
  assert.ok('link' in saved);
  scriptId = saved.link.scriptId;
  saveToolSettings('day', { ...board(), shortLink: saved.link });
  await onShort();
  await wait(4000);
}

async function reopened() {
  await leave();
  await flushBrowserStorageNow();
  resetBrowserStorageCache();
  invalidateSettingsCache();
  await onShort();
  await wait(4000);
}

/** Where the open page takes what was saved: Script's own page, else nowhere. */
let show: ShowStored = () => {};

/** The scene with these words changed on Script, as its editor there saves it. */
async function changed(n: number, change: (text: string) => string) {
  const at = placeOf(n);
  let saved: ScriptVersionUndo | string = '';
  await act(async () => {
    const text = change(sceneSource(script().source, parsed().scenes[at]!));
    saved = version.saveSceneText({ script: script(), parsed: parsed(), at, text, show });
  });
  return saved as ScriptVersionUndo | string;
}
const heading = (to: string) => (text: string) => text.replace(/^.*/, to);

/** A new version of the whole script, as Import a new version saves it; or why not. */
async function imported(change: (scenes: string[]) => string[]) {
  const [now, before] = [script(), parsed()];
  const lines = now.source.split('\n');
  const texts = before.scenes.map(scene => sceneSource(now.source, scene));
  const source = `${[lines.slice(0, before.scenes[0]!.from - 1).join('\n'), ...change(texts)].join('\n\n')}\n`;
  const next = parseScript(source);
  const pairing = pairScenes(before, next, { inUse: scenesInUse(now, shots()) });
  if ('unsure' in pairing) return [...pairing.unsure, ...(pairing.shared ? ['shared'] : [])];
  const made = new Set(shots().map(one => one.id));
  const rows = reconcileScript(before, next, now.shots, made, pairing.map);
  let failed: string | null = null;
  await act(async () => {
    const applied = applyReimport(now, source, rows, { madeSceneIds: made });
    const done = version.saveScriptVersion({ before: now, applied, map: pairing.map }, show);
    failed = typeof done === 'string' ? done : null;
  });
  return failed;
}

/** Each of these scenes has its own words in the script, on its card and its Shot, and its picture. */
function eachItsOwn(when: string, scenes = all) {
  for (const n of scenes) {
    const at = placeOf(n);
    assert.ok(at >= 0, `${WORDS[n]} in the script, ${when}`);
    const id = parsed().scenes[at]!.id;
    const card = board().slots!.find(slot => slot.id === CARDS[n]);
    const picture = board().stills!.find(still => still.slotId === CARDS[n])?.promptId;
    assert.deepEqual([card?.sceneHints, picture], [WORDS[n], `picture-${n}`], `its card, ${when}`);
    const own = shots().filter(one => one.fromDaySlot === CARDS[n]);
    assert.deepEqual(
      own.map(one => [one.slot.sceneHints, one.fromScript!.sceneId]),
      [[WORDS[n], id]],
      `its Shot, ${when}`
    );
    const planned = (script().shots ?? []).filter(one => one.sceneId === id);
    assert.ok(planned.some(one => one.madeSceneId === own[0]!.id), `its planned shot, ${when}`);
  }
}

/** A card changed more than once: the words go into its own scene, and into no other. */
async function typedTwice(n: number) {
  const id = parsed().scenes[placeOf(n)]!.id;
  for (const words of ['NEW paints the boat', 'NEW paints the boat blue']) {
    await act(async () => short!.updateSlot(CARDS[n]! as never, { sceneHints: words }));
    await wait(4000);
  }
  const own = parsed().scenes.find(scene => JSON.stringify(scene.elements).includes('boat blue'));
  assert.equal(own?.id, id);
}

const state = () => JSON.stringify([script(), shots(), board().slots, board().stills]);

describe('scenes with the same heading', () => {
  beforeEach(async () => {
    failing = null;
    show = () => {};
    process.env.PROMPT_DATA_DIR = mkdtempSync(join(dataDir, 'server-'));
    installBrowser();
    saveCharacters([{ ...createBlankCharacter('Lead'), id: LEAD }]);
    app = newRoot();
    await act(async () => app!.render(createElement(ShortScriptWatcher)));
  });
  afterEach(async () => {
    await leave();
    await act(async () => app?.unmount());
    app = null;
    sync.cancelScheduledAutoPush();
  });

  for (const equal of [2, 3])
    for (const n of [0, equal - 1])
      for (const [what, to] of [
        ['one word more', 'EXT. HARBOUR PIER - MORNING'],
        ['another one', 'INT. BAKERY - NOON'],
      ] as const)
        for (const again of [false, true])
          it(`${equal} of them, number ${n + 1} given ${what}${again ? ', Short opened again' : ''}: each keeps its own; a card changed stays with its scene; Undo`, async () => {
            await shortWith(equal);
            eachItsOwn('at the start');
            const saved = await changed(n, heading(to));
            assert.ok(typeof saved !== 'string', String(saved));
            if (again) await reopened();
            else await wait(4000);
            eachItsOwn('after the edit');
            await act(async () => assert.equal(version.undoScriptVersion(saved, show), null));
            await wait(4000);
            eachItsOwn('after Undo');
            assert.ok((await changed(n, heading(to))) as ScriptVersionUndo);
            if (again) await reopened();
            await typedTwice(0);
            eachItsOwn('after another card changed', all.slice(1));
          });

  it('an import that changes only another scene goes in; removing or swapping one of them is refused', async () => {
    await shortWith(2);
    assert.equal(await imported(([a, b, c]) => [a!, b!, `${c}\n\nThe door creaks.`]), null);
    await reopened();
    eachItsOwn('after the import');
    const before = state();
    const both = ['1 (EXT. HARBOUR - MORNING)', '2 (EXT. HARBOUR - MORNING)'];
    assert.deepEqual(await imported(([, b, c]) => [b!, c!]), both);
    assert.deepEqual(await imported(([a, b, c]) => [b!, a!, c!]), both);
    assert.deepEqual(await imported(([a, b, c]) => [a!, b!, c!, a!.replace('ONE', 'NEW')]), both);
    assert.deepEqual(await imported(([a, b, c]) => [a!, a!.replace('ONE', 'NEW'), b!, c!]), both);
    assert.equal(state(), before);
  });

  for (const equal of [2, 3])
    for (const again of [false, true])
      it(`${equal} of them: the last given one word more, then the first removed${again ? ', Short opened again each time' : ''}`, async () => {
        await shortWith(equal);
        const step = async () => (again ? reopened() : wait(4000));
        for (let n = equal - 1; n > 0; n -= 1) {
          const word = ['', 'PIER', 'LIGHTHOUSE'][n]!;
          assert.ok(typeof (await changed(n, heading(`EXT. HARBOUR ${word} - MORNING`))) !== 'string');
          await step();
        }
        assert.equal(await imported(texts => texts.slice(1)), null);
        await step();
        eachItsOwn('after the first is removed', all.slice(1));
        await typedTwice(1);
        eachItsOwn('after a card changed', all.slice(2));
      });

  for (const what of ['the Shots', 'the script'] as const)
    it(`${what} can’t be saved: nothing is changed, and it is said; the same for Undo`, async () => {
      await shortWith(2);
      const before = state();
      failing = what;
      const said = await changed(0, heading('INT. BAKERY - NOON'));
      assert.match(String(said), /^Nothing is changed: .* could not be saved \(made up\)/);
      failing = null;
      assert.equal(state(), before);
      const saved = await changed(0, heading('INT. BAKERY - NOON'));
      assert.ok(typeof saved !== 'string');
      await wait(4000);
      const after = state();
      failing = what;
      await act(async () => assert.match(String(version.undoScriptVersion(saved, show)), /could not be saved/));
      failing = null;
      assert.equal(state(), after);
      await act(async () => assert.equal(version.undoScriptVersion(saved, show), null));
      await wait(4000);
      eachItsOwn('after Undo at last');
    });

  it('a cut plays the same, scene by scene, and nothing of a Shot changes but its scene', async () => {
    await shortWith(3);
    const cut = () => {
      const played = sceneCutShots(scriptScenesInOrder(shots(), script()), LEAD, 3, true);
      const groups = [...new Set(played.map(shot => shot.sceneGroup))];
      return played.map(shot => [shot.key, shot.url, shot.holdSec, groups.indexOf(shot.sceneGroup)]);
    };
    const bare = () => shots().map(({ rev: _rev, updatedAt: _at, ...one }) => ({
        ...one,
        fromScript: { ...one.fromScript, sceneId: '' },
      }));
    const was = [cut(), bare()];
    assert.equal(cut().length, 4);
    const saved = await changed(0, heading('INT. BAKERY - NOON'));
    assert.ok(typeof saved !== 'string');
    assert.deepEqual([cut(), bare()], was);
    await act(async () => assert.equal(version.undoScriptVersion(saved, show), null));
    assert.deepEqual([cut(), bare()], was);
  });

  for (const only of ['the Shots', 'the script'] as const)
    it(`stopped between the two saves, only ${only} saved: no Shot, take or picture is lost`, async () => {
      await shortWith(2);
      const [scenesWas, scriptWas] = [loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).scenes, script()];
      const taken = () => shots().map(one => [one.id, one.takes.map(take => take.id), one.keptTakeId]);
      const had = taken();
      await leave();
      assert.ok(typeof (await changed(0, heading('INT. BAKERY - NOON'))) !== 'string');
      await act(async () => {
        if (only === 'the script') saveToolSettings('scene', { scenes: scenesWas });
        else applySceneScriptsPatch({ scripts: [{ ...scriptWas, updatedAt: Date.now() }] });
      });
      await reopened();
      assert.deepEqual(taken(), had);
      assert.deepEqual(board().slots!.map(slot => slot.sceneHints), all.map(n => WORDS[n]));
      assert.deepEqual(board().stills!.map(still => still.promptId), all.map(n => `picture-${n}`));
      // Then a card changed: its words go into its own scene all the same.
      for (const words of ['NEW paints the boat', 'NEW paints the boat blue']) {
        await act(async () => short!.updateSlot(CARDS[0]! as never, { sceneHints: words }));
        await wait(4000);
      }
      assert.deepEqual(
        parsed().scenes.map(scene => scene.elements.map(element => element.text).join()),
        ['NEW paints the boat blue', WORDS[1], WORDS[3]]
      );
      eachItsOwn('after a card changed', [1, 3]);
      // The choice for the old words is let go, as after any such change; the take stays.
      const listed = (list: ReturnType<typeof taken>) => list.map(([id, takes]) => [id, takes]);
      assert.deepEqual(listed(taken()), listed(had));
    });

  it('the Shots can’t be saved: an edit that moves none goes in', async () => {
    await shortWith(2);
    failing = 'the Shots';
    const saved = await changed(0, text => `${text}\n\nA gull lands.`);
    failing = null;
    assert.ok(typeof saved !== 'string', String(saved));
    assert.match(script().source, /A gull lands\./);
  });

  it('Undo is newer than the script as it is stored then, also changed since where the clock is ahead', async () => {
    await shortWith(2);
    const saved = await changed(0, heading('INT. BAKERY - NOON'));
    assert.ok(typeof saved !== 'string');
    await wait(4000);
    const before = saved.before.source;
    const ahead = Date.now() + 3_600_000;
    applySceneScriptsPatch({ scripts: [{ ...script(), name: 'Named elsewhere', updatedAt: ahead }] });
    await act(async () => assert.equal(version.undoScriptVersion(saved, show), null));
    assert.equal(script().source, before);
    assert.ok(script().updatedAt > ahead, String(script().updatedAt - ahead));
  });

  it('Undo gives the Shots only their scenes back: what was changed on them since stays', async () => {
    await shortWith(2);
    const saved = await changed(0, heading('INT. BAKERY - NOON'));
    assert.ok(typeof saved !== 'string');
    await act(async () => {
      const tool = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
      saveToolSettings('scene', {
        scenes: tool.scenes!.map(one => (one.fromDaySlot === CARDS[1] ? { ...one, name: 'Named since' } : one)),
      });
    });
    await act(async () => assert.equal(version.undoScriptVersion(saved, show), null));
    eachItsOwn('after Undo');
    assert.equal(shots().find(one => one.fromDaySlot === CARDS[1])!.name, 'Named since');
  });

  /** Whose each Shot is, by its id: noted once the Short is rendered. */
  let whose = new Map<string, number>();
  const DRAFT = { cutWhenDone: true, animate: 'all', redo: false, twoTakes: false };

  /** Rendered: each scene has another voice, so two shots or more, and each shot its own Shot and kept take. */
  /** `planned`: each card's own Shot is one of its scene's planned ones (its text ends in a stop). */
  async function renderedWith(equal: number, places: Record<number, string> = {}, planned = false) {
    const words = planned ? WORDS.map(text => `${text}.`) : WORDS;
    await shortWith(equal, places, words, planned ? 'It is early.' : undefined);
    for (const n of all)
      assert.ok(typeof (await changed(n, text => `${text}\n\nMEL\nGood morning, ${CARDS[n]}.`)) !== 'string');
    await wait(4000);
    // A card changed: its scene's shots are planned from its text.
    for (const more of [' slowly', ''])
      for (const n of all) {
        // The first has a line of hers too, so one shot more than the others.
        const line = n || planned ? {} : { line: 'Look at the sea.' };
        await act(async () => short!.updateSlot(CARDS[n]! as never, { sceneHints: `${words[n]}${more}`, ...line }));
        await wait(4000);
      }
    await act(async () => {
      const saved = saveDayAsShort({
        day: board(),
        castId: LEAD,
        leadName: LEAD,
        link: normalizeDayShortLink(board().shortLink),
        render: DRAFT as never,
      });
      assert.ok('link' in saved, JSON.stringify(saved));
      saveToolSettings('day', { ...board(), shortLink: saved.link });
    });
    whose = new Map(
      shots().map(one => [one.id, all.find(n => parsed().scenes[placeOf(n)]!.id === one.fromScript!.sceneId)!])
    );
    await act(async () =>
      saveToolSettings('scene', {
        scenes: loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).scenes!.map(one =>
          one.fromDaySlot
            ? one
            : {
                ...one,
                takes: [{ id: `take-${one.id}`, promptId: `take-${one.id}`, imageUrl: `/view/${one.id}.png`, at: 1 }],
                keptTakeId: `take-${one.id}`,
              }
        ),
      })
    );
    await reopened();
    for (const n of all) {
      const mine = shots().filter(one => whose.get(one.id) === n);
      assert.ok(mine.filter(one => one.keptTakeId?.startsWith('take-')).length >= 2, `rendered: ${CARDS[n]}`);
      const own = mine.find(one => one.fromDaySlot)!;
      assert.equal(script().shots!.some(shot => shot.madeSceneId === own.id), planned, `its card’s Shot: ${own.fromScript!.shotId}`);
    }
    eachRendered('rendered', words);
  }

  /** Each Shot hangs on its own scene with its take, and no scene shows another one's Shot. */
  function eachRendered(when: string, words = WORDS) {
    const place = (n: number) =>
      parsed().scenes.find(scene => JSON.stringify(scene.elements).includes(words[n]!))!.id;
    const had = shots().filter(one => whose.has(one.id));
    assert.equal(had.length, whose.size, `Shots, ${when}`);
    assert.deepEqual(
      had.map(one => [one.id, one.fromScript!.sceneId]),
      had.map(one => [one.id, place(whose.get(one.id)!)]),
      `the Shots’ scenes, ${when}`
    );
    const strangers = shortMomentsOf(script(), shots()).flatMap(moment => {
      const n = all.find(one => place(one) === moment.sceneId);
      return [...moment.shots.map(entry => entry.scene), ...moment.loose]
        .filter(one => one && whose.has(one.id) && whose.get(one.id) !== n)
        .map(one => `${one!.id} in ${moment.sceneId}`);
    });
    assert.deepEqual(strangers, [], `another scene’s Shots, ${when}`);
    for (const n of all) {
      const own = shots().filter(one => one.fromDaySlot === CARDS[n]);
      assert.deepEqual(own.map(one => one.slot.sceneHints), [words[n]], `its card’s Shot, ${when}`);
      assert.equal(board().slots!.find(slot => slot.id === CARDS[n])?.sceneHints, words[n], `its card, ${when}`);
      const shown = shots().filter(one => one.takes.some(take => take.promptId === board().stills!.find(still => still.slotId === CARDS[n])?.promptId));
      assert.ok(shown.every(one => whose.get(one.id) === n), `its card’s picture, ${when}`);
    }
  }

  part = 2;
  for (const equal of [2, 3])
    for (const n of [0, equal - 1])
      for (const again of [false, true])
        it(`rendered, ${equal} of them, number ${n + 1} given another${again ? ', Short opened again' : ''}: no scene gets another one’s Shot or picture, also after each card is changed, and after Undo`, async () => {
          const step = async () => (again ? reopened() : wait(4000));
          await renderedWith(equal);
          const saved = await changed(n, heading('INT. BAKERY - NOON'));
          assert.ok(typeof saved !== 'string', String(saved));
          await step();
          eachRendered('after the edit');
          await act(async () => assert.equal(version.undoScriptVersion(saved, show), null));
          await step();
          eachRendered('after Undo');
          assert.ok(typeof (await changed(n, heading('INT. BAKERY - NOON'))) !== 'string');
          await step();
          const words = [...WORDS];
          const type = async (one: number, patch: { sceneHints?: string; line?: string }) => {
            await act(async () => short!.updateSlot(CARDS[one]! as never, patch));
            await step();
            eachRendered(`after ${CARDS[one]} changed: ${JSON.stringify(patch)}`, words);
          };
          // A line of hers first: a shot more in that scene.
          for (const one of [...all].reverse()) await type(one, { line: `Look, ${CARDS[one]}.` });
          for (const more of ['', ' blue'])
            for (const one of all) {
              words[one] = `NEW ${CARDS[one]} paints the boat${more}`;
              await type(one, { sceneHints: words[one]! });
            }
        });

  /** The scene each card's Shot hangs on: as saved, and as it should be. */
  const shotScenes = () =>
    Object.fromEntries(
      shots().flatMap(one => (one.fromDaySlot ? [[one.fromDaySlot, one.fromScript!.sceneId]] : []))
    );
  const ownScenes = () =>
    Object.fromEntries(all.map(n => [CARDS[n]!, parsed().scenes[placeOf(n)]!.id]));
  /** As fast as in the browser: what the page holds back for a moment is what these are about. */
  const inTruth = async (ms: number) => {
    const until = Date.now() + ms;
    while (Date.now() < until)
      await act(async () => void (await new Promise(done => setTimeout(done, 5))));
  };

  let onScript: { vm: Short; page: ReturnType<typeof usePage> };
  function ScriptPage() {
    const vm = useShort('scene');
    const page = usePage(vm, { from: 'script' });
    useEffect(() => {
      onScript = { vm, page };
    });
    return null;
  }
  async function onScriptPage() {
    await visit(createElement(ScriptPage));
    await wait(4000);
    show = (scenes, also) => onScript.page.writeStored?.(scenes, also);
  }
  /** Something saved on the page just before: for a moment it doesn't look at what others save. */
  let wide = false;
  async function pageSaves() {
    wide = !wide;
    await act(async () => onScript.vm.updateToolSettings({ wideStills: wide } as never));
    await inTruth(20);
  }
  const TAKE = { id: 'server-take', promptId: 'server-take', imageUrl: '/s.png', at: 1 };
  /** A server run's answer for a Shot as the run had it, with a take more. */
  const answer = (scene: SavedScene, base = true) =>
    onScript.page.applyServerPatch({
      scene: { ...scene, takes: [...scene.takes, TAKE] },
      ...(base ? { sceneBase: sceneRunBaseOf(scene) } : {}),
    });
  const PAGE_WRITES: Record<string, (first: SavedScene, last: SavedScene) => void> = {
    'a run’s take for another Shot': (_, last) => answer(last),
    'a run’s take for the renamed Shot': first => answer(first),
    'an older run’s take for the renamed Shot': first => answer(first, false),
    'Make a shot': () =>
      void onScript.page.makeSceneFrom({
        name: 'made',
        slot: { id: 'x', label: 'x', location: 'pier' },
      } as never),
    'a new Shot': () => onScript.page.newScene(),
  };
  part = 3;
  for (const [what, write] of Object.entries(PAGE_WRITES))
    for (const ms of [0, 60, 300, 3000])
      it(`saved on the page, a heading changed, ${ms} ms, ${what}: no old scene id comes back, nor after Undo`, async () => {
        await shortWith(2);
        await onScriptPage();
        const card = (n: number) => shots().find(one => one.fromDaySlot === CARDS[n])!;
        const landed = (when: string) => {
          if (!what.includes('take')) return;
          const takes = card(what.includes('another') ? 3 : 0).takes.map(take => take.id);
          assert.ok(takes.includes(TAKE.id), `the run’s take is in, ${when}`);
        };
        const [first, last] = [card(0), card(3)];
        await pageSaves();
        const saved = await changed(0, heading('INT. BAKERY - NOON'));
        assert.ok(typeof saved !== 'string', String(saved));
        await inTruth(ms);
        await act(async () => write(first, last));
        await wait(4000);
        landed('after the edit');
        assert.deepEqual(shotScenes(), ownScenes());
        await pageSaves();
        const [firstNow, lastNow] = [card(0), card(3)];
        await act(async () => assert.equal(version.undoScriptVersion(saved, show), null));
        await inTruth(ms);
        await act(async () => write(firstNow, lastNow));
        await wait(4000);
        assert.deepEqual(shotScenes(), ownScenes(), 'after Undo');
      });

  it('saved on the page, the script can’t be saved, saved on the page: every Shot stays on its scene', async () => {
    await shortWith(2);
    await onScriptPage();
    await pageSaves();
    failing = 'the script';
    assert.equal(typeof (await changed(0, heading('INT. BAKERY - NOON'))), 'string');
    failing = null;
    await inTruth(60);
    await act(async () => onScript.page.newScene());
    await wait(4000);
    assert.deepEqual(shotScenes(), ownScenes());
  });

  const tool = () => loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
  const kept = () => JSON.stringify([tool().scriptRooms ?? null, tool().scriptSides ?? null]);
  const SIDES = ['left', 'right', 'left', 'right'] as const;
  /** Each scene its own room picture and side; another script has the same scene id. */
  function roomsAndSides(leftover?: string) {
    const keys = all.map(n => `${scriptId}|${parsed().scenes[placeOf(n)]!.id}`);
    const old = `${scriptId}|${leftover}`;
    saveToolSettings('scene', {
      scriptRooms: {
        ...(leftover ? { [old]: 'leftover.png' } : {}),
        'script-other|ext-harbour-morning': 'other.png',
        ...Object.fromEntries(keys.map((key, at) => [key, `room-${all[at]}.png`])),
      },
      scriptSides: {
        ...(leftover ? { [old]: { lead: 'right' as const, set: true as const } } : {}),
        ...Object.fromEntries(keys.map((key, at) => [key, { lead: SIDES[all[at]!]! }])),
      },
    });
  }
  function eachItsRoom(when: string) {
    const key = (n: number) => `${scriptId}|${parsed().scenes[placeOf(n)]!.id}`;
    assert.deepEqual(
      all.map(n => [CARDS[n], tool().scriptRooms?.[key(n)], tool().scriptSides?.[key(n)]?.lead]),
      all.map(n => [CARDS[n], `room-${n}.png`, SIDES[n]]),
      when
    );
    assert.equal(tool().scriptRooms!['script-other|ext-harbour-morning'], 'other.png', when);
    assert.equal(Object.keys(tool().scriptSides!).length, all.length, when);
  }

  for (const equal of [2, 3])
    for (const n of [0, equal - 1])
      it(`${equal} of them, number ${n + 1} given another: each room picture and side stays with its scene, also after Undo`, async () => {
        await shortWith(equal);
        roomsAndSides();
        const before = kept();
        const saved = await changed(n, heading('INT. BAKERY - NOON'));
        assert.ok(typeof saved !== 'string', String(saved));
        eachItsRoom('after the edit');
        await act(async () => assert.equal(version.undoScriptVersion(saved, show), null));
        eachItsRoom('after Undo');
        assert.equal(kept(), before);
      });

  it('room pictures and sides: as they were when the script can’t be saved, and the page has them too', async () => {
    await shortWith(2);
    roomsAndSides();
    await onScriptPage();
    const before = kept();
    failing = 'the script';
    assert.equal(typeof (await changed(0, heading('INT. BAKERY - NOON'))), 'string');
    failing = null;
    assert.equal(kept(), before);
    await pageSaves();
    assert.ok(typeof (await changed(0, heading('INT. BAKERY - NOON'))) !== 'string');
    await inTruth(60);
    await act(async () => onScript.page.newScene());
    await wait(4000);
    eachItsRoom('after the page saved');
    const { scriptRooms, scriptSides } = onScript.vm.toolSettings as ReturnType<typeof tool>;
    assert.equal(JSON.stringify([scriptRooms, scriptSides]), kept());
  });

  it('a scene removed earlier left a Shot, a room picture and a side: a scene given its heading, then Undo, leaves them as they were', async () => {
    await shortWith(2);
    roomsAndSides('int-bakery-noon');
    const [one] = shots();
    const like = (id: string): SavedScene => ({
      ...one!,
      id,
      fromDaySlot: undefined,
      fromScript: { scriptId, sceneId: 'int-bakery-noon', shotId: `${id}-shot` },
    });
    const add = (id: string) =>
      act(async () => saveToolSettings('scene', { scenes: [...tool().scenes!, like(id)] }));
    await add('leftover');
    const before = kept();
    const saved = await changed(0, heading('INT. BAKERY - NOON'));
    assert.ok(typeof saved !== 'string', String(saved));
    assert.equal(tool().scriptRooms![`${scriptId}|int-bakery-noon`], 'room-0.png');
    await add('made-since');
    await act(async () => assert.equal(version.undoScriptVersion(saved, show), null));
    const on = (id: string) => shots().find(scene => scene.id === id)!.fromScript!.sceneId;
    assert.equal(on('leftover'), 'int-bakery-noon');
    assert.equal(on('made-since'), 'ext-harbour-morning');
    assert.deepEqual(shotScenes(), ownScenes());
    assert.deepEqual([tool().scriptRooms, tool().scriptSides], JSON.parse(before));
  });

  /** Every card its own words and line, no card more; every take kept is still the one kept. */
  function cardsAre(words: readonly string[], when: string) {
    assert.deepEqual(
      board().slots!.map(slot => [slot.id, slot.sceneHints]),
      all.map(n => [CARDS[n], words[n]]),
      `the cards, ${when}`
    );
    const rendered = shots().filter(one => whose.has(one.id) && !one.fromDaySlot);
    const lost = rendered.filter(one => one.keptTakeId !== `take-${one.id}`).map(one => one.id);
    assert.deepEqual(lost, [], `takes no longer kept, ${when}`);
  }

  part = 4;
  for (const again of [false, true]) {
    const step = async () => (again ? reopened() : wait(4000));
    const short_ = again ? 'Short opened again' : 'Short open';

    it(`rendered, no equal headings: a scene given another, then another scene its old one, ${short_}: every Shot stays with its scene`, async () => {
      await renderedWith(1);
      assert.ok(typeof (await changed(0, heading('INT. BAKERY - NOON'))) !== 'string');
      await step();
      eachRendered('after the first');
      assert.ok(typeof (await changed(3, heading('EXT. HARBOUR - MORNING'))) !== 'string');
      await step();
      eachRendered('after the second');
      cardsAre(WORDS, 'after the second');
    });

    for (const equal of [2, 3])
      it(`rendered, ${equal} of them, each later one a word more, ${short_}: no card more, nothing left behind, every take still kept`, async () => {
        await renderedWith(equal);
        for (const n of all.slice(1, -1).reverse()) {
          const to = `EXT. HARBOUR ${['', 'PIER', 'STEPS'][n]} - MORNING`;
          assert.ok(typeof (await changed(n, heading(to))) !== 'string');
          await step();
          eachRendered(`after ${to}`);
        }
        const words = [...WORDS];
        for (const n of all) {
          words[n] = `${WORDS[n]} again`;
          await act(async () => short!.updateSlot(CARDS[n]! as never, { sceneHints: words[n]!, line: `Look, ${CARDS[n]}.` }));
          await wait(4000);
          eachRendered(`after ${CARDS[n]} changed`, words);
          cardsAre(words, `after ${CARDS[n]} changed`);
        }
      });
  }

  // Before this, only the script was saved: the Shots stayed on the scene's old id.
  // Two rows for a Short damaged before: nothing more is lost, and it isn't repaired. Their numbers of
  // cards and old links need this change.
  for (const open of [false, true])
    it(`guard: rendered, a word added before this fix, ${open ? 'Short open and a card changed' : 'Short opened after: Shots left behind'}: opened now, and a heading changed, nothing goes`, async () => {
      await renderedWith(2);
      const [now, was] = [script(), parsed()];
      const at = placeOf(1);
      const text = heading('EXT. HARBOUR PIER - MORNING')(sceneSource(now.source, was.scenes[at]!));
      const source = withSceneSource(now.source, was.scenes[at]!, text);
      const pairing = pairScenes(was, parseScript(source), {
        known: at,
        inUse: scenesInUse(now, shots()),
      });
      assert.ok('map' in pairing);
      const madeSceneIds = new Set(shots().map(one => one.id));
      const next = editedScript(now, was, source, { parse: parseScript, madeSceneIds, map: pairing.map });
      const scripts = loadSceneScriptStore().scripts.map(one => (one.id === now.id ? next.script : one));
      if (!open) await leave();
      await act(async () => applySceneScriptsPatch({ scripts }));
      await onShort();
      await wait(4000);
      if (open) {
        await act(async () => short!.updateSlot(CARDS[0]! as never, { line: 'Look, morning.' }));
        await wait(4000);
      }
      const nowhere = () => {
        const scenes = new Set(parsed().scenes.map(scene => scene.id));
        return shots().filter(one => !scenes.has(one.fromScript!.sceneId)).length;
      };
      assert.deepEqual([board().slots!.length, nowhere()], open ? [3, 0] : [3, 3], 'as it was left');
      const theirs = () =>
        JSON.stringify([
          board().slots!.map(slot => [slot.id, slot.sceneHints]),
          shots().map(one => [one.id, one.fromDaySlot, one.slot.sceneHints, one.takes, one.keptTakeId]),
        ]);
      const before = [state(), theirs()];
      await reopened();
      assert.deepEqual([state(), theirs()], before, 'opened again');
      await onScriptPage();
      assert.deepEqual([state(), theirs()], before, 'on Script');
      for (const [n, to] of [
        [1, 'EXT. HARBOUR DOCK - MORNING'],
        [0, 'INT. BAKERY - NOON'],
      ] as const) {
        assert.ok(typeof (await changed(n, heading(to))) !== 'string');
        await wait(4000);
        assert.deepEqual([theirs(), nowhere()], [before[1], open ? 0 : 3], to);
      }
      await onShort();
      await wait(4000);
      assert.equal(theirs(), before[1], 'Short again');
    });

  /** A card's line as typed; every line its scene has keeps a planned shot there. */
  async function lineTyped(n: number, line: string) {
    await act(async () => short!.updateSlot(CARDS[n]! as never, { line }));
    await wait(4000);
    const scene = parsed().scenes[placeOf(n)]!;
    const said = scene.elements.filter(one => one.kind === 'dialogue').map(one => one.text);
    const planned = script()
      .shots!.filter(one => one.sceneId === scene.id && one.purpose === 'dialogue')
      .map(one => one.line);
    assert.ok(!line || said.includes(line), `in the script: ${said.join(' / ')}`);
    assert.deepEqual([...planned].sort(), [...said].sort(), `each line of ${CARDS[n]} has a shot`);
  }

  /** The first of two given another heading, or (one at the harbour) its old one to the last. */
  const NEW_OLD = { 'the first of two given another': 1, 'its heading given to another scene': 3 };
  async function renamed(how: keyof typeof NEW_OLD) {
    await renderedWith(how.startsWith('its') ? 1 : 2);
    assert.ok(typeof (await changed(0, heading('INT. BAKERY - NOON'))) !== 'string');
    await wait(4000);
    if (how.startsWith('its')) {
      assert.ok(typeof (await changed(3, heading('EXT. HARBOUR - MORNING'))) !== 'string');
      await wait(4000);
    }
    return NEW_OLD[how];
  }
  /** A card changed once more: what is saved then is what counts. */
  async function savedAgain(n: number) {
    const words = [...WORDS];
    words[n] = `${WORDS[n]} again`;
    await act(async () => short!.updateSlot(CARDS[n]! as never, { sceneHints: words[n]! }));
    await wait(4000);
    eachRendered('saved again', words);
  }

  for (const how of Object.keys(NEW_OLD) as (keyof typeof NEW_OLD)[]) {
    it(`rendered, ${how}: a line typed on that one’s card has a shot of its own`, async () => {
      const n = await renamed(how);
      await lineTyped(n, 'Look, a gull.');
      eachRendered('after the line');
      await savedAgain(n);
    });

    it(`rendered, ${how}, the first one’s line taken away: a line typed on that one’s card never shows or takes the first one’s Shots`, async () => {
      const n = await renamed(how);
      await lineTyped(0, '');
      await lineTyped(n, 'Look, a gull.');
      eachRendered('after the line');
      await savedAgain(n);
      assert.deepEqual(
        shots().filter(one => whose.get(one.id) === 0 && !one.keptTakeId),
        []
      );
    });
  }

  it('rendered, the first of two given another: the LLM’s plan of the second has all its shots', async () => {
    const n = await renamed('the first of two given another');
    await act(async () => short!.updateSlot(CARDS[n]! as never, { line: 'Look, a gull.' }));
    await wait(4000);
    const scene = parsed().scenes[placeOf(n)]!;
    const before = fetch;
    globalThis.fetch = (async () => Response.json({ shots: draftShots(scene) })) as typeof fetch;
    await act(async () =>
      assert.equal(await planShortMomentWithLlm({ scriptId, sceneId: scene.id, adultAllowed: false }), null)
    );
    globalThis.fetch = before;
    const plan = (id: string) => script().shots!.filter(one => one.sceneId === id);
    assert.equal(plan(scene.id).length, draftShots(scene).length);
    assert.equal(plan('int-bakery-noon').length, 4);
    eachRendered('planned');
  });

  // With part 3, or part 4 takes over three minutes.
  part = 3;
  for (const planned of [false, true])
    it(`rendered, each card’s own Shot ${planned ? 'planned' : 'in no plan'}, the first of two given another and another tab’s older Shots saved over it: the second’s card rewritten leaves the first one’s takes kept and in the film`, async () => {
      await renderedWith(2, {}, planned);
      await leave();
      const film = () => sceneCutShots(scriptScenesInOrder(shots(), script()), LEAD, 3, true).map(shot => shot.key);
      const played = film();
      const [first, second, last] = [0, 1, 3].map(n => played.filter(id => whose.get(id) === n)) as [string[], string[], string[]];
      assert.ok(first.length >= 2 && second.length >= 2 && last.length >= 2);
      const kept = () => shots().filter(one => one.keptTakeId && played.includes(one.id)).map(one => one.id);
      const takes = (ids: string[]) => ids.map(id => shots().find(one => one.id === id)!.takes.map(take => take.id));
      const had = takes(second);
      const older = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).scenes!;
      assert.ok(typeof (await changed(0, heading('INT. BAKERY - NOON'))) !== 'string');
      saveToolSettings('scene', { scenes: older });
      const inStep = board();
      const day = { ...inStep, slots: inStep.slots!.map(slot => (slot.id === CARDS[1] ? { ...slot, sceneHints: 'NEW paints the boat' } : slot)) };
      const saved = saveDayAsShort({ day, castId: LEAD, leadName: LEAD, link: normalizeDayShortLink(day.shortLink), inStep });
      assert.ok('link' in saved, JSON.stringify(saved));
      assert.deepEqual(kept().sort(), [...first, ...last].sort());
      assert.deepEqual(film(), [...first, ...last]);
      assert.deepEqual(parsed().scenes.map(scene => scene.heading), ['INT. BAKERY - NOON', 'EXT. HARBOUR - MORNING', 'INT. ATTIC - NIGHT']);
      eachRendered('rewritten', WORDS.map((words, n) => (n === 1 ? 'NEW paints the boat' : planned ? `${words}.` : words)));
      // The rewritten one's takes are all still there.
      assert.deepEqual(takes(second), had);
    });

  for (const some of [false, true])
    it(`rendered, the first of two given another, ${some ? 'some' : 'all'} older Shots saved over it by another tab, then Undo: each Shot on its scene, no card more, and the film stays`, async () => {
      await renderedWith(2);
      await leave();
      const film = () => sceneCutShots(scriptScenesInOrder(shots(), script()), LEAD, 3, true).map(shot => shot.key);
      const [older, played, was] = [loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).scenes!, film(), script().source];
      const saved = await changed(0, heading('INT. BAKERY - NOON'));
      assert.ok(typeof saved !== 'string', String(saved));
      const newer = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).scenes!;
      saveToolSettings('scene', {
        scenes: some ? newer.map((one, at) => (at % 2 ? one : older.find(other => other.id === one.id)!)) : older,
      });
      if (some) assert.equal(new Set(shots().map(one => one.fromScript!.sceneId)).size, 4);
      assert.equal(version.undoScriptVersion(saved, show), null);
      assert.equal(script().source, was);
      eachRendered('after Undo');
      await onShort();
      await wait(4000);
      assert.deepEqual([parsed().scenes.length, board().slots!.length], [3, 3]);
      assert.deepEqual(film(), played);
      eachRendered('Short opened');
    });

  it('rendered, three headings, one changed and another tab’s older Shots saved over it: a card changed makes no scene or card, and the film stays', async () => {
    await renderedWith(2, { 1: 'fish market' });
    assert.equal(new Set(parsed().scenes.map(scene => scene.heading)).size, 3);
    await leave();
    const film = () => sceneCutShots(scriptScenesInOrder(shots(), script()), LEAD, 3, true).map(shot => shot.key);
    const [older, played] = [loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).scenes!, film()];
    assert.ok(played.length >= 6);
    assert.ok(typeof (await changed(0, heading('INT. BAKERY - NOON'))) !== 'string');
    saveToolSettings('scene', { scenes: older });
    const inStep = board();
    const day = { ...inStep, slots: inStep.slots!.map(slot => (slot.id === CARDS[0] ? { ...slot, sceneHints: `${WORDS[0]} slowly` } : slot)) };
    const saved = saveDayAsShort({ day, castId: LEAD, leadName: LEAD, link: normalizeDayShortLink(day.shortLink), inStep });
    assert.ok('link' in saved, JSON.stringify(saved));
    saveToolSettings('day', { ...day, shortLink: saved.link });
    await onShort();
    await wait(4000);
    assert.deepEqual(parsed().scenes.map(scene => scene.heading), ['INT. BAKERY - NOON', 'EXT. FISH MARKET - MORNING', 'INT. ATTIC - NIGHT']);
    assert.deepEqual(board().slots!.map(slot => slot.id), [CARDS[0], CARDS[1], CARDS[3]]);
    assert.deepEqual(film(), played);
    eachRendered('a card changed', WORDS.map((words, n) => (n ? words : `${words} slowly`)));
  });

  part = 4;
  /** The first of two is a whole scene, its own shot still under the name its card gave it. */
  async function firstIsWhole() {
    await shortWith(2);
    await act(async () => short!.updateSlot(CARDS[0]! as never, { line: 'Morning.' }));
    await wait(4000);
    await act(async () => short!.updateSlot(CARDS[1]! as never, { line: 'Ahoy.' }));
    await wait(4000);
    assert.ok(typeof (await changed(0, text => `${text}\n\nMEL\nGood morning.`)) !== 'string');
    await act(async () => short!.updateSlot(CARDS[0]! as never, { label: 'Up early' }));
    await wait(4000);
    whose = new Map(shots().map(one => [one.id, CARDS.indexOf(one.fromDaySlot!)]));
    assert.ok(typeof (await changed(0, heading('INT. BAKERY - NOON'))) !== 'string');
    await wait(4000);
  }
  const planOf = (n: number) =>
    script().shots!.filter(one => one.sceneId === parsed().scenes[placeOf(n)]!.id);

  it('the first a whole scene, given another: the second one’s card changed keeps its shot and the first one’s stay', async () => {
    await firstIsWhole();
    const firsts = planOf(0).map(one => one.id);
    assert.ok(firsts.length > 1 && firsts.includes('ext-harbour-morning-moment'), firsts.join(' '));
    for (const more of ['', ' blue']) {
      const words = [...WORDS];
      words[1] = `NEW paints the boat${more}`;
      await act(async () => short!.updateSlot(CARDS[1]! as never, { sceneHints: words[1]! }));
      await wait(4000);
      assert.deepEqual(planOf(0).map(one => one.id), firsts);
      const scene = parsed().scenes.find(one => JSON.stringify(one.elements).includes(words[1]!))!;
      const own = script().shots!.filter(one => one.sceneId === scene.id);
      assert.deepEqual(own.map(one => whose.get(one.madeSceneId!)), [1]);
      eachRendered(`after its card changed${more}`, words);
    }
  });

  it('the first a whole scene, given another: Cover this moment on the second plans all its shots', async () => {
    await firstIsWhole();
    const firsts = planOf(0).map(one => one.id);
    const sceneId = parsed().scenes[placeOf(1)]!.id;
    const covered = coverMomentShots(
      parsed().scenes[placeOf(1)]!,
      planOf(1),
      ['LEAD'],
      shotIdsInUse({ id: '' }, [], '')
    )!;
    await act(async () =>
      assert.equal(coverShortMoment({ scriptId, sceneId, leadSpeakers: ['LEAD'] }), null)
    );
    assert.equal(planOf(1).length, covered.length);
    assert.deepEqual(planOf(0).map(one => one.id), firsts);
    eachRendered('covered');
  });
});
