/**
 * A press that first makes a new board and then asks for its stills (Next short, Same look, a theme,
 * Queue day filling in blanks): the stills are sent, and they are the new board's. The real page runs
 * here; only the LLM's and ComfyUI's answers are stood in for.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement, useEffect, useRef } from 'react';
import { useDayShortSync } from '../../components/day-planner/useDayShortSync';
import { clearSystemTrayMessages, getSystemTrayMessages } from '../../lib/app/system-tray-messages';
import { loadComfyUiSettings, saveComfyUiSettings } from '../../lib/comfyui/settings';
import { createBlankCharacter, saveCharacters } from '../../lib/character/os';
import { saveDayAsShort } from '../../lib/day/scene-links';
import { clearLocalSceneScripts, loadSceneScriptStore } from '../../lib/day/scene-script-store-client';
import { normalizeSavedScenes, upsertScene } from '../../lib/day/scenes';
import { shortPageSyncing as pageSyncing } from '../../lib/day/short-page-syncing';
import { loadComfyGallery, saveComfyGallery } from '../../lib/gallery/comfyui-gallery';
import {
  DEFAULT_DAY_TOOL_CACHE,
  DEFAULT_SCENE_TOOL_CACHE,
  type DayToolCache,
} from '../../lib/play/settings';
import {
  loadSettingsCache,
  loadToolSettings,
  saveSharedSettings,
  saveToolSettings,
} from '../../lib/settings/cache';
import { resetBrowserStorageCache } from '../../lib/storage/browser-storage';
import { scriptsNotOnServer } from '@/lib/day/__tests__/scripts-not-on-server';

mock.module('next/navigation', {
  namedExports: {
    useRouter: () => ({ push() {}, replace() {}, prefetch() {} }),
    usePathname: () => '/day',
    useSearchParams: () => new URLSearchParams(),
  },
});
/** When a timer without a wait runs: before React shows a change (1), between that and its effects (2), after both. */
let turns = 1;
/** Requests without an answer yet. */
let underWay = 0;
const answer = async (...request: Parameters<typeof reply>) => {
  underWay += 1;
  try {
    return await reply(...request);
  } finally {
    underWay -= 1;
  }
};
const reply = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (QUEUES.test(url)) sent.push(String(init?.body));
  // (A real answer takes a while: the page shows the new board meanwhile.)
  await new Promise(done => setTimeout(done, 5));
  if (QUEUES.test(url)) return new Response(JSON.stringify({ promptId: `job-${sent.length}` }));
  const script = scriptsNotOnServer(input, init);
  if (script) return script;
  // (The check of the workflow before each job.)
  if (url.endsWith('/api/comfyui/preview'))
    return new Response('{"ok":true,"workflowSource":"minimal","workflowJson":"{}"}');
  if (url.includes('/api/health')) return new Response('{"comfyui":{"ok":true}}');
  if (!url.includes('day-premise')) return new Response('{}');
  calls += 1;
  await gate;
  if (!llm) return new Response('{}', { status: 500 });
  const { slotIds = [] } = JSON.parse(String(init?.body)) as { slotIds?: string[] };
  const beats = slotIds.map(id => ({ slotId: id, slot: id, setting: 'late place', beat: `LATE ${calls} ${id}` }));
  return new Response(JSON.stringify({ beats }));
};
/** How often the LLM was asked, and what its answer waits for. */
let calls = 0;
let gate: Promise<void> | undefined;
/** Whether the LLM answers. */
let llm = true;
/** How many films the page has begun to cut, and whether it is cutting one. */
let cut = 0;
let cutting = false;
/** What the stills sent to be made say. */
let sent: string[] = [];
const QUEUES = /\/api\/comfyui$/;

type Short = ReturnType<
  typeof import('../useDayPlannerToolOrchestration').useDayPlannerToolOrchestration
>;
let useShort: typeof import('../useDayPlannerToolOrchestration').useDayPlannerToolOrchestration;
let createRoot: typeof import('react-dom/client').createRoot;
let root: ReturnType<typeof createRoot> | null = null;
let short: Short;
const shown = (vm: Short) => {
  short = vm;
  if (vm.assemblingFilm && !cutting) cut += 1;
  cutting = vm.assemblingFilm;
};
let show = shown;
/** Short, with what keeps a linked one in step with its script. */
function ShortPage() {
  const vm = useShort('day');
  const { activeCharacterId: id } = vm.shared;
  useDayShortSync({
    character: id ? { id, name: id } : null,
    toolSettings: vm.toolSettings,
    slots: vm.slots,
    stills: vm.stills,
    link: vm.toolSettings.shortLink,
    updateDay: vm.updateToolSettings,
  } as unknown as Parameters<typeof useDayShortSync>[0]);
  show(vm);
  // Cut's "Start tomorrow on Day" (useDayPlannerSectionsState.tsx).
  const { startTomorrow } = vm;
  const asked = useRef(false);
  useEffect(() => {
    if (id && !asked.current && window.location.search === '?tomorrow=1') {
      asked.current = true;
      void startTomorrow();
    }
  }, [id, startTomorrow]);
  return null;
}

const wait = (ms: number) => act(async () => void (await new Promise(done => setTimeout(done, ms))));
const settle = () => wait(20);
async function open(inAct = true) {
  const container = Object.assign(new EventTarget(), {
    nodeType: 1,
    nodeName: 'DIV',
    tagName: 'DIV',
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    ownerDocument: document,
  });
  root = createRoot(container as never);
  if (!inAct) {
    // (The first page takes a while to load: pressed before it has its Cast, it only asks for one.)
    let opened = false;
    show = vm => {
      opened ||= Boolean(vm.character);
      shown(vm);
    };
    root.render(createElement(ShortPage));
    const end = performance.now() + 15_000;
    while (!opened) {
      assert.ok(performance.now() < end, 'After 15 s the page has no Cast yet');
      await new Promise(done => setTimeout(done, 5));
    }
    show = shown;
    return void (await new Promise(done => setTimeout(done, 50)));
  }
  await act(async () => root!.render(createElement(ShortPage)));
  await settle();
}
async function leave() {
  await act(async () => root?.unmount());
  root = null;
}

const ids = ['morning', 'afternoon', 'evening', 'night'];
const plan = (cast: string) => ({
  dayLength: ids.length,
  slots: ids.map(id => ({ id, label: id, location: 'kitchen', sceneHints: `${cast} makes tea, ${id}` })),
  stills: ids.map(id => ({
    slotId: id,
    status: 'completed',
    promptId: `take-${cast}-${id}`,
    imageUrl: `/${cast}-${id}.png`,
    clipPromptId: `clip-${cast}-${id}`,
    clipUrl: `/${cast}-${id}.mp4`,
    clipStatus: 'completed',
  })),
});
const day = () => loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE);
const activate = (id: string) =>
  saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId: id });
before(async () => {
  const kept = new Map<string, string>();
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
    clear: () => kept.clear(),
  };
  const view = Object.assign(new EventTarget(), {
    localStorage: storage,
    sessionStorage: { ...storage, getItem: () => null, setItem: () => undefined },
    location: { pathname: '/day', search: '', hash: '', href: 'http://localhost/day' },
    history: {
      replaceState: (_state: unknown, _title: string, href: string) =>
        visit(new URL(href, 'http://localhost').search),
    },
    navigator,
    HTMLIFrameElement: class {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout: (run: () => void, ms?: number) => setTimeout(run, ms).unref(),
    setInterval: (run: () => void, ms?: number) => setInterval(run, ms).unref(),
    clearTimeout,
    clearInterval,
  });
  const page = Object.assign(new EventTarget(), {
    nodeType: 9,
    nodeName: '#document',
    defaultView: view,
    activeElement: null,
    querySelector: () => null,
    visibilityState: 'visible',
    documentElement: { style: {}, dataset: {} },
    createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
  });
  Object.assign(view, { window: view, document: page });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: view });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: page });
  // (An open channel to other tabs would keep the test process running.)
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, BroadcastChannel: undefined });
  globalThis.fetch = answer as typeof fetch;
  const [later, soon] = [globalThis.setTimeout, globalThis.setImmediate];
  const inTurns = (count: number, run: () => void) =>
    void soon(() => (count > 1 ? inTurns(count - 1, run) : run()));
  mock.method(globalThis, 'setTimeout', (run: () => void, ms?: number) => {
    if (!ms) inTurns(turns, run);
    return later(ms ? run : () => {}, ms || 1);
  });
  // What a Cast change does to the stored Short, as the app has it.
  await import('../../lib/play/features');
  // No server to start from: the start is over.
  (await import('../../lib/storage/sync-status')).noteStartupPull(true);
  ({ createRoot } = await import('react-dom/client'));
  useShort = (await import('../useDayPlannerToolOrchestration')).useDayPlannerToolOrchestration;
});

beforeEach(async () => {
  for (const off of added.splice(0)) off();
  await leave();
  window.localStorage.clear();
  resetBrowserStorageCache();
  sent = [];
  calls = 0;
  cut = 0;
  cutting = false;
  saveComfyGallery([]);
  // (Without live progress, whose connection a job waits for.)
  saveComfyUiSettings({ ...loadComfyUiSettings(), useWebSocketProgress: false });
  gate = undefined;
  llm = true;
  visit('');
  turns = 1;
  clearSystemTrayMessages();
  // (A fixed look: a new Cast is a man or a woman by chance, and a man's stills say "his" for "her".)
  const look = { descriptor: 'a woman in her thirties', hints: 'woman', traits: { sex: 'woman' } };
  saveCharacters(
    ['mia', 'nora'].map(id => ({ ...createBlankCharacter(id), id, name: id, ...look })) as never
  );
  activate('mia');
  saveToolSettings('day', {
    ...DEFAULT_DAY_TOOL_CACHE,
    ...plan('mia'),
    stillsCharacterId: 'mia',
    // (Next short asks the LLM only when there is a day before to follow.)
    dayThread: { premise: 'a week away', yesterday: ['mia packs'] },
    parkedDays: { nora: { ...plan('nora'), at: 1 } },
  } as unknown as DayToolCache);
});
after(leave);

/** A Cast's Short, linked to a script made from it. */
const link = (cast: string) => {
  const own = day().stillsCharacterId === cast;
  const short = own ? day() : { ...DEFAULT_DAY_TOOL_CACHE, ...day().parkedDays![cast] };
  const made = saveDayAsShort({
    day: { ...short, stillsCharacterId: cast },
    castId: cast,
    leadName: cast,
  });
  assert.ok('link' in made);
  const linked = { ...short, shortLink: made.link };
  saveToolSettings(
    'day',
    (own ? linked : { parkedDays: { ...day().parkedDays, [cast]: linked } }) as never
  );
};


const notices = () =>
  getSystemTrayMessages().flatMap(({ text }) => (/^Queued to ComfyUI/.test(text) ? [] : [text]));
/** The address the page is opened with. */
const visit = (search: string) => Object.assign(window.location, { search });
/** What the page is doing, by what it shows and what its address still asks for: null when nothing. */
const shortWorks = (search: string) => {
  if (short.busy) return 'busy';
  if (short.writingTomorrow) return 'writing the next day';
  if (short.assemblingFilm) return 'cutting a film';
  if (/queueing/.test(short.filmStatus ?? '')) return short.filmStatus;
  return /[?&](remix|autoqueue)=1/.test(search) ? `asked for by its address, ${search}` : null;
};
/**
 * Waits until the page has done what it was asked, and does nothing for 8 ticks on end, however slow
 * the machine is: that nothing was sent says nothing while it is still at work. Fails after 15 s.
 */
const untilDone = async (works: () => string | null, tick: () => Promise<unknown>) => {
  const end = performance.now() + 15_000;
  for (let quiet = 0; quiet < 8; quiet += 1) {
    await tick();
    const now = works();
    if (now) quiet = -1;
    assert.ok(!now || performance.now() < end, `After 15 s the page is still at work: ${now}`);
  }
};
const soon = (ms = 20) => new Promise<void>(done => void setTimeout(done, ms));
/** (A page that was left shows nothing any more.) */
const works = () => (underWay ? 'a request is under way' : root && shortWorks(window.location.search));
/** A click, as in a browser (`act` holds back what the page shows), until it is over and all is done. */
const press = async (run: () => unknown) => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });
  try {
    Object.assign(window, { event: { type: 'click' } });
    let pressing = true;
    const over = Promise.resolve(run()).finally(() => (pressing = false));
    Object.assign(window, { event: undefined });
    await Promise.all([over, untilDone(() => (pressing ? 'the press isn’t over' : works()), soon)]);
  } finally {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  }
  await settle();
};
const board = (change: Partial<DayToolCache>) => saveToolSettings('day', change as never);
const event = () => board({ dayEvent: { place: 'an old hall', time: 'night' } as never });
const blank = () =>
  board({ slots: day().slots!.map(slot => ({ ...slot, location: '', sceneHints: '' })) });
const next = () => short.startTomorrow();
const same = () => short.remixSameLookDay();
const all = () => short.queueAll();
const none = () => {};
const visited = (search: string) => () => void visit(search);
/** What is pressed, what is there before it, and whether the board before it is the one that stays. */
const CASES: Array<[string, () => void, () => unknown, boolean?]> = [
  ['Next short', none, next],
  ['Next short, no LLM', () => void (llm = false), next],
  ['Next short after one event', event, next],
  ['Next short, asked for on Cut', visited('?tomorrow=1'), none],
  ['Same look', none, same],
  ['Same look, after a wait', none, async () => (await Promise.resolve(), same())],
  [
    'Same look, its script let go of',
    none,
    async () => {
      await Promise.resolve();
      short.updateToolSettings({ shortLink: undefined });
      same();
    },
  ],
  ['a theme', none, () => short.remixThemeDay('rainy-day')],
  ['Quick stills', none, all, true],
  ['Quick stills, blanks filled in', blank, all],
  ['Same look, by a link', visited('?remix=1&autoqueue=1'), none],
  ['a theme, by a link', visited('?remix=1&theme=workday&autoqueue=1'), none],
  ['a starter film', visited('?starter=1&autoqueue=1'), none, true],
];
const start = async (given: () => void, pressed: () => unknown, linked: boolean) => {
  if (linked) link('mia');
  given();
  // (Out of `act`: the page itself presses in some.)
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });
  await open(false);
  await press(pressed);
};
/** One job for each moment of the board that is open now, with that moment's words. */
const sentIsTheBoard = () => {
  assert.equal(sent.length, ids.length, 'one still for each moment');
  for (const { id, sceneHints } of day().slots!)
    assert.equal(sent.filter(body => body.includes(sceneHints!)).length, 1, `${id}: ${sceneHints}`);
};
describe('a press that makes a new board sends its stills', () => {
  for (const [name, given, pressed, stays] of CASES)
    for (const linked of [false, true])
      for (const at of [1, 2, 3])
        it(`${name}${linked ? ', with a script' : ''} (${at})`, async () => {
          turns = at;
          await start(given, pressed, linked);
          const old = sent.filter(body => body.includes('mia makes tea')).length;
          if (process.env.PROBE)
            console.log(`ROW|${name}|${linked}|${at}|${sent.length}|${old} old|${notices().join(' ')}`);
          assert.equal(short.error, null, 'what the page says');
          assert.deepEqual(notices(), []);
          sentIsTheBoard();
          assert.doesNotMatch(short.filmStatus ?? '', /queueing/);
          assert.equal(old, stays ? ids.length : 0, 'of the board that is open now');
        });

  const other = () => short.updateShared({ activeCharacterId: 'nora' });
  /** Presses Next short, and does `meanwhile` while the LLM writes. */
  const whileWriting = (meanwhile: () => unknown) => async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    gate = promise;
    const pressed = short.startTomorrow();
    while (!calls) await new Promise(done => setTimeout(done, 5));
    await meanwhile();
    await new Promise(done => setTimeout(done, 40));
    resolve();
    await pressed;
  };
  const SWITCHES: Array<[string, () => unknown, string[]]> = [
    ['as soon as it is made', async () => (await short.startTomorrow(), other()), []],
    [
      'while it is written',
      whileWriting(other),
      ["mia's Short isn't open any more, so the next short wasn't kept."],
    ],
  ];
  for (const [when, pressed, said] of SWITCHES)
    for (const linked of [false, true])
      it(`another Cast opened ${when}: nothing lands there${linked ? ', with a script' : ''}`, async () => {
        board({ parkedDays: { nora: { ...plan('nora'), at: 1 } } as never });
        await start(none, pressed, linked);
        assert.equal(loadSettingsCache().shared.activeCharacterId, 'nora');
        const { slots, stills } = day();
        assert.deepEqual(slots!.map(slot => slot.sceneHints), ids.map(id => `nora makes tea, ${id}`));
        assert.deepEqual(stills!.map(still => still.imageUrl), ids.map(id => `/nora-${id}.png`));
        assert.equal(sent.length, 0);
        assert.deepEqual(notices(), said);
        assert.equal(short.filmStatus, null);
      });
  const goAway = () => {
    root!.unmount();
    root = null;
  };
  const LEAVES: Array<[string, () => unknown, string[]]> = [
    ['as soon as it is made', async () => (await short.startTomorrow(), goAway()), []],
    [
      'while it is written',
      whileWriting(() => goAway()),
      ["mia's next short is written, but its stills aren't made yet."],
    ],
  ];
  for (const [when, pressed, said] of LEAVES)
    it(`the page left ${when}: nothing is sent`, async () => {
      await start(none, pressed, true);
      assert.equal(sent.length, 0);
      assert.deepEqual(notices(), said);
    });
  it('pressed twice at once: one set of stills', async () => {
    await start(none, () => (void next(), next()), true);
    sentIsTheBoard();
  });
  it('pressed again as soon as it is made: the second Short’s stills only', async () => {
    await start(none, async () => (await short.startTomorrow(), next()), true);
    assert.equal(calls, 2);
    sentIsTheBoard();
    for (const body of sent) assert.match(body, /LATE 2/);
  });

  /** The one whose picture check hasn't answered yet. */
  let unchecked = '';
  /** These are made now, and in the Gallery. */
  const land = (...made: string[]) => {
    const entries = made.map(id => ({
      ...{ id: `entry-${id}`, promptId: id, prompt: 'x', status: 'completed', createdAt: Date.now() },
      images: [{ filename: `${id}.png`, subfolder: '', type: 'output' }],
      imageUrls: [`/${id}.png`],
    }));
    // A sent job's own row is finished, and its check passed; one with no row gets one.
    const rows = loadComfyGallery() as unknown as typeof entries;
    const finished = rows.map(row => {
      const { images, imageUrls } = entries.find(entry => entry.promptId === row.promptId) ?? {};
      const at = Date.now();
      // (`classify`: its picture is still being read.)
      const adultCheck =
        row.promptId === unchecked
          ? { state: 'pending', classify: true, at }
          : { state: 'passed', at };
      return images ? { ...row, status: 'completed', images, imageUrls, adultCheck } : row;
    });
    const fresh = entries.filter(entry => !rows.some(row => row.promptId === entry.promptId));
    saveComfyGallery([...finished, ...fresh] as never);
    window.dispatchEvent(new Event('comfyui-gallery-updated'));
  };
  /** The old Short's take and clip, still being made, are done now. */
  const landLate = () => land('late-take', 'late-clip');
  const making = () => {
    const [first, second, ...rest] = day().stills!;
    board({
      stills: [
        { slotId: first!.slotId, status: 'queued', promptId: 'late-take' },
        { ...second!, clipPromptId: 'late-clip', clipStatus: 'queued', clipUrl: undefined },
        ...rest,
      ],
    });
  };
  const late = () => JSON.stringify(day().stills).match(/\/?late-(take|clip)[^"]*\.png/g) ?? [];
  it('a take and a clip that are done go on the Short they were made for', async () => {
    await start(making, landLate, true);
    assert.equal(late().length, 2);
  });
  const GAPS: Array<[string, () => unknown]> = [
    ['just before the press', () => (landLate(), next())],
    ['once the new Short is made', async () => (await short.startTomorrow(), landLate())],
    [
      'once its first still is sent',
      async () => {
        await short.startTomorrow();
        while (!sent.length) await new Promise(done => setTimeout(done, 1));
        landLate();
      },
    ],
  ];
  for (const [when, pressed] of GAPS)
    it(`the old Short’s take and clip, done ${when}, don’t go on the new one`, async () => {
      await start(making, pressed, true);
      assert.deepEqual(late(), []);
      sentIsTheBoard();
    });

  const CUTS: Array<[string, () => unknown, boolean]> = [
    ['its stills are done: it is cut', () => land('job-1', 'job-2', 'job-3', 'job-4'), true],
    ['another Cast is opened: that one’s Short is not cut', other, false],
  ];
  /** Waits for so many stills to be sent, and once they all are, until the page is done. */
  const until = async (count: number) => {
    const end = performance.now() + 15_000;
    while (sent.length < count) {
      assert.ok(performance.now() < end, `After 15 s only ${sent.length} of ${count} are sent`);
      await soon(1);
    }
    if (count === ids.length) await untilDone(works, soon);
  };
  for (const [what, then, cuts] of CUTS)
    for (const count of cuts ? [ids.length] : [1, ids.length])
      it(`${count} sent, and ${what}`, async () => {
        board({ parkedDays: { nora: { ...plan('nora'), at: 1 } } as never });
        const pressed = async () => {
          await short.startTomorrow();
          await until(count);
          then();
        };
        await start(none, pressed, true);
        assert.equal(cut, cuts ? 1 : 0);
      });

  it('its stills are done, and one still waits for its check: cut once that passes, not before', async () => {
    const all = ['job-1', 'job-2', 'job-3', 'job-4'];
    let before = -1;
    const pressed = async () => {
      await short.startTomorrow();
      await until(ids.length);
      unchecked = 'job-3';
      land(...all);
      await soon(50);
      await untilDone(works, soon);
      before = cut;
      unchecked = '';
      land(...all);
    };
    await start(none, pressed, true);
    assert.deepEqual([before, cut], [0, 1]);
  });

  // (A theme and these moods word every moment anew just before the stills are sent.)
  const REWORDED: Array<[string, () => void, () => unknown]> = [
    ['a theme', none, () => short.remixThemeDay('rainy-day')],
    ['Same look by a link', visited('?remix=1&autoqueue=1'), none],
    ['a theme by a link', visited('?remix=1&theme=workday&autoqueue=1'), none],
    ...(
      [
        ['Next short', next],
        ['Same look', same],
      ] as const
    ).flatMap(([what, pressed]) =>
      ['date-night', 'cosplay', 'suggestive'].map((dayMood): [string, () => void, () => unknown] => [
        `${what}, ${dayMood}`,
        () => board({ dayMood } as never),
        pressed,
      ])
    ),
  ];
  const ENDS: Array<[string, () => unknown, number]> = [
    ['its stills are done: it is cut', () => land(...ids.map((_, n) => `job-${n + 1}`)), 1],
    ['another Cast is opened: that one’s Short is not cut', other, 0],
    ['the Short set aside is brought back: it is not cut', () => short.bringBackSetAsideDay(), 0],
  ];
  for (const [name, given, begin] of REWORDED)
    for (const [what, then, cuts] of ENDS)
      for (const count of cuts ? [ids.length] : [1, ids.length])
        it(`${name}, ${count} sent, and ${what}`, async () => {
          given();
          board({
            parkedDays: { nora: { ...plan('nora'), at: 1 } } as never,
            setAsideDay: { ...plan('mia'), castId: 'mia', at: 1, ownLink: true } as never,
          });
          const pressed = async () => {
            begin();
            await until(count);
            then();
          };
          await start(none, pressed, false);
          assert.equal(cut, cuts);
          assert.doesNotMatch(window.location.search, /autocut|autoqueue|remix/);
        });
  // A film asked for is the open Short's, once its stills are done: here one still isn't.
  const undone = () => {
    const [first, ...rest] = day().stills!;
    board({
      stills: [{ slotId: first!.slotId, status: 'queued', promptId: 'late-take' }, ...rest],
      parkedDays: { nora: { ...plan('nora'), at: 1 } } as never,
      setAsideDay: { ...plan('mia'), castId: 'mia', at: 1, ownLink: true } as never,
    });
  };
  const back = () => short.bringBackSetAsideDay();
  for (const ask of ['starter=1', 'autocut=1'])
    for (const who of ['character=mia&', '']) {
      const asked = `?${who}${ask}`;
      it(`${asked}: cut once its stills are done`, async () => {
        await start(() => (undone(), visit(asked)), () => land('late-take'), false);
        assert.equal(cut, 1);
      });
      it(`${asked}, another Cast opened: that one’s Short is not cut`, async () => {
        await start(() => (undone(), visit(asked)), other, false);
        assert.equal(day().slots![0]!.sceneHints, 'nora makes tea, morning');
        assert.equal(cut, 0);
      });
      it(`${asked}, the Short set aside brought back: it is not cut`, async () => {
        await start(() => (undone(), visit(asked)), back, false);
        assert.ok(day().stills!.every(still => still.status === 'completed'));
        assert.equal(cut, 0);
      });
    }
  it('a link that opens its own Cast: that one’s Short is cut', async () => {
    await start(() => (undone(), visit('?character=nora&starter=1')), none, false);
    assert.equal(day().slots![0]!.sceneHints, 'nora makes tea, morning');
    assert.equal(cut, 1);
  });
  it('a new Short’s stills queued, then the Short set aside brought back: it is not cut', async () => {
    const pressed = async () => {
      await short.startTomorrow();
      await until(ids.length);
      back();
    };
    await start(undone, pressed, false);
    assert.ok(day().stills!.every(still => still.status === 'completed'));
    assert.equal(cut, 0);
  });
});

describe('Same look by a link, over a Short with a script and a moment without a still', () => {
  const five = ['morning', 'morning-2', 'afternoon', 'evening', 'night'];
  const stored = () => {
    const { scripts } = loadSceneScriptStore();
    const scenes = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).scenes ?? [];
    return scripts.map(script => ({
      script,
      shots: scenes.filter(scene => scene.fromScript?.scriptId === script.id),
    }));
  };
  for (const path of ['/day', '/m/day'])
    for (const theme of ['', '&theme=workday'])
      for (const at of [1, 2, 3])
        it(`${path}${theme} (${at}): each new moment is sent once, the old Short stays whole`, async () => {
          turns = at;
          board({
            dayLength: five.length,
            slots: five.map(id => ({ id, label: id, location: 'kitchen', sceneHints: `mine at ${id}` })),
            stills: five.flatMap(id =>
              id === 'afternoon'
                ? []
                : [{ slotId: id, status: 'completed', promptId: `old-${id}`, imageUrl: `/old-${id}.png` }]
            ),
          } as never);
          link('mia');
          const before = JSON.stringify(stored());
          for (const id of five) assert.ok(before.includes(`mine at ${id}`));
          Object.assign(window.location, { pathname: path });
          visit(`?character=mia&from=look&remix=1${theme}&autoqueue=1`);
          Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });
          await open(false);
          await press(none);
          Object.assign(window.location, { pathname: '/day' });
          const hints = short.slots.map(slot => slot.sceneHints!);
          assert.equal(hints.length, five.length);
          // (A theme leaves the words of a second morning as they are.)
          if (!theme) assert.equal(sent.some(body => body.includes('mine at')), false, 'no old words');
          // (#841: one more for a moment without a card.)
          for (const hint of new Set(hints))
            assert.equal(
              sent.filter(body => body.includes(hint)).length,
              hints.filter(other => other === hint).length,
              hint
            );
          const kept = day().slots!.map(slot => slot.sceneHints);
          assert.deepEqual(kept.filter(hint => hints.includes(hint!)), hints);
          await wait(1900);
          const [old, own, ...more] = stored().sort((a, b) =>
            Number(b.script.id === JSON.parse(before)[0].script.id) - Number(a.script.id === JSON.parse(before)[0].script.id)
          );
          assert.equal(JSON.stringify([old]), before);
          assert.equal(more.length, 0);
          const shots = own!.shots.map(shot => shot.slot.sceneHints);
          for (const hint of hints) assert.ok(shots.includes(hint), hint);
          if (!theme) assert.doesNotMatch(JSON.stringify([day().slots, own]), /mine at/);
          assert.equal(cut, 0);
        });
});

/** Another save of the page's, until the row is over. */
const added: Array<() => void> = [];
const shortPageSyncing = (...args: Parameters<typeof pageSyncing>) =>
  void added.push(pageSyncing(...args));

describe('what is changed on a Short just before a new one takes its place (#1074)', () => {
  const CHANGES = [
    ['an outfit', { wardrobeId: 'coat-1074' }, /coat-1074/],
    ['a line', { line: 'Said just now.' }, /Said just now\./],
    ['a pose', { poseLayout: 'pose-1074' }, /pose-1074/],
  ] as const;
  const PRESSES: Array<[string, () => unknown]> = [
    ['the next short', next],
    ['the next short, no LLM', () => ((llm = false), next())],
    ['the same look', same],
  ];
  for (const [press, run] of PRESSES)
    for (const [what, change, kept] of CHANGES)
      it(`${press}: ${what} is kept in the old Short's script`, async () => {
        link('mia');
        const { scriptId } = day().shortLink!;
        await start(
          none,
          async () => {
            if (/no LLM|look/.test(press)) {
              short.updateSlot('night', change as never);
              return run();
            }
            let answered!: () => void;
            gate = new Promise(done => (answered = done));
            const pressed = run();
            while (!calls) await soon(5);
            short.updateSlot('night', change as never);
            await soon();
            answered();
            await pressed;
          },
          false
        );
        const old = loadSceneScriptStore().scripts.find(({ id }) => id === scriptId);
        const scenes = (loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).scenes ?? []).filter(
          ({ fromScript }) => fromScript?.scriptId === scriptId
        );
        assert.match(JSON.stringify([old, scenes]), kept);
        assert.match(JSON.stringify([old, scenes]), /mia makes tea/, 'its own words');
        assert.notEqual(day().shortLink?.scriptId, scriptId);
        sentIsTheBoard();
      });

  /** Presses while `change` is made: before the press, or while the next short is written. */
  const pressAfter = (press: string, run: () => unknown, change: () => unknown) => async () => {
    if (/no LLM|look/.test(press)) {
      await change();
      return run();
    }
    let answered!: () => void;
    gate = new Promise(done => (answered = done));
    const pressed = run();
    while (!calls) await soon(5);
    await change();
    await soon();
    answered();
    await pressed;
  };
  const shotsOf = (scriptId: string) =>
    normalizeSavedScenes(loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).scenes).filter(
      ({ fromScript }) => fromScript?.scriptId === scriptId
    );
  /** A moment's line, changed on Shot in another tab. */
  const onShot = (scriptId: string, where: string) => {
    const cache = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
    const shot = shotsOf(scriptId).find(({ fromDaySlot }) => fromDaySlot === where)!;
    const slot = { ...shot.slot, line: 'Said on Shot.' };
    const next = { ...shot, slot, updatedAt: Date.now() + 5 };
    const scenes = upsertScene(normalizeSavedScenes(cache.scenes), next);
    saveToolSettings('scene', { ...cache, scenes });
  };
  for (const [press, run] of PRESSES)
    for (const where of ['night', 'morning'] as const)
      it(`${press}: a line changed on Shot in another tab (${where}) and an outfit on the card are both kept`, async () => {
        link('mia');
        const { scriptId } = day().shortLink!;
        const change = () => (coat(), onShot(scriptId, where));
        await start(none, pressAfter(press, run, change), false);
        const slotOf = (id: string) => shotsOf(scriptId).find(s => s.fromDaySlot === id)!.slot;
        assert.equal(slotOf(where).line, 'Said on Shot.');
        assert.equal(slotOf('night').wardrobeId, 'coat-1074');
        assert.notEqual(day().shortLink?.scriptId, scriptId);
        sentIsTheBoard();
      });

  for (const where of ['night', 'morning'] as const)
    it(`no press: a line changed on Shot in another tab (${where}) while an outfit on the card waits: both are kept`, async () => {
      link('mia');
      const { scriptId } = day().shortLink!;
      const change = () => (coat(), onShot(scriptId, where));
      await start(none, async () => (change(), await soon(2500)), false);
      const slotOf = (id: string) => shotsOf(scriptId).find(s => s.fromDaySlot === id)!.slot;
      assert.equal(slotOf(where).line, 'Said on Shot.');
      assert.equal(slotOf('night').wardrobeId, 'coat-1074');
      assert.equal(day().slots!.find(({ id }) => id === where)!.line, 'Said on Shot.');
      assert.equal(day().shortLink?.scriptId, scriptId);
    });

  const coat = () => short.updateSlot('night', { wardrobeId: 'coat-1074' } as never);
  const NOT_SAVED: Array<[string, () => unknown]> = [
    [
      'the save returns an error',
      () => {
        coat();
        shortPageSyncing(() => ({ error: 'The script could not be kept — try again.' }));
      },
    ],
    [
      'the save throws',
      () => {
        coat();
        shortPageSyncing(() => {
          throw new Error('no room');
        });
      },
    ],
    [
      'its script isn’t in this browser',
      () => {
        coat();
        clearLocalSceneScripts();
      },
    ],
    [
      'the board has another Cast’s mark',
      () => {
        coat();
        short.updateToolSettings({ dayMood: day().dayMood });
        saveToolSettings('day', { stillsCharacterId: 'nora' } as never);
      },
    ],
  ];
  for (const [press, run] of PRESSES)
    for (const [why, change] of NOT_SAVED) {
      // (The next short is refused for that mark already.)
      if (/mark/.test(why) && !/look/.test(press)) continue;
      it(`${press}: ${why}, so the Short stays, and it is said`, async () => {
        link('mia');
        const { scriptId } = day().shortLink!;
        await start(none, pressAfter(press, run, change), false);
        assert.equal(sent.length, 0);
        assert.equal(day().shortLink?.scriptId, scriptId);
        const night = day().slots!.find(({ id }) => id === 'night')!;
        assert.equal(night.wardrobeId, 'coat-1074');
        assert.match(night.sceneHints!, /mia makes tea/);
        assert.doesNotMatch(short.filmStatus ?? '', /./);
        if (/look/.test(press)) {
          assert.deepEqual(notices(), []);
          assert.match(short.error ?? '', /^The last change to this Short couldn't be saved/);
          return;
        }
        assert.deepEqual(notices(), [
          "mia's Short has a change that couldn't be saved in its script, so the next short wasn't kept.",
        ]);
        const [{ buttons } = {}] = getSystemTrayMessages();
        assert.deepEqual(
          (buttons ?? []).map(({ label }) => label),
          /no LLM/.test(press) ? [] : ['Copy it']
        );
      });
    }
  const SAFE: Array<[string, () => unknown]> = [
    [
      'nothing is waiting, its script not in this browser',
      () => clearLocalSceneScripts(),
    ],
    [
      'a board without moments',
      () => {
        for (const id of ids) short.updateSlot(id as never, { location: '', sceneHints: '' });
      },
    ],
  ];
  for (const [what, change] of SAFE)
    it(`the same look: ${what}: it is replaced`, async () => {
      link('mia');
      const { scriptId } = day().shortLink!;
      await start(none, pressAfter('look', same, change), false);
      assert.equal(short.error, null);
      assert.notEqual(day().shortLink?.scriptId, scriptId);
      sentIsTheBoard();
    });

  it('the page left while the next short is written: it says that no still is made yet', async () => {
    let answered!: () => void;
    gate = new Promise(done => (answered = done));
    await start(
      none,
      async () => {
        const pressed = next();
        while (!calls) await soon(5);
        root!.unmount();
        root = null;
        answered();
        await pressed;
      },
      true
    );
    assert.match(day().slots![0]!.sceneHints!, /LATE/);
    assert.equal(sent.length, 0);
    const [notice, ...more] = getSystemTrayMessages();
    assert.equal(more.length, 0);
    assert.equal(notice?.text, "mia's next short is written, but its stills aren't made yet.");
    assert.equal(notice?.href, '/day');
    assert.equal(notice?.sticky, true);
  });
});
