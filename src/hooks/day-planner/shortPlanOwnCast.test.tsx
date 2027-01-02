/**
 * A plan the LLM writes for a Short (Next short, a short from an idea, one event, its dialogue),
 * when another Short is open by the time it is done: it never goes on that one, nor into its
 * script or Scenes. The real page runs here; only the LLM's answers are stood in for.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement, useEffect } from 'react';
import { flushSync } from 'react-dom';
import { useCachedSettings } from '../useCachedSettings';
import ShortScriptWatcher from '../../components/play/ShortScriptWatcher';
import { useDayShortSync } from '../../components/day-planner/useDayShortSync';
import { clearSystemTrayMessages, getSystemTrayMessages } from '../../lib/app/system-tray-messages';
import { createBlankCharacter, getCharacter, saveCharacters } from '../../lib/character/os';
import { registerShortPage } from '../../lib/day/late-take-client';
import { saveDayAsShort } from '../../lib/day/scene-links';
import {
  applySceneScriptsPatch,
  loadSceneScriptStore,
  takeScriptsFromOtherTab,
} from '../../lib/day/scene-script-store-client';
import { addScriptPatch } from '../../lib/day/scene-scripts';
import { scriptsCacheOf } from '../../lib/day/scene-script-store';
import { normalizeSavedScenes } from '../../lib/day/scenes';
import {
  DEFAULT_DAY_TOOL_CACHE,
  DEFAULT_SCENE_TOOL_CACHE,
  type DayToolCache,
} from '../../lib/play/settings';
import {
  invalidateSettingsCache,
  loadSettingsCache,
  loadToolSettings,
  saveSharedSettings,
  saveToolSettings,
  SETTINGS_CACHE_KEY,
} from '../../lib/settings/cache';
import { removeBrowserKey, resetBrowserStorageCache } from '../../lib/storage/browser-storage';
import { withMergedSettingsRecords } from '../../lib/storage/tool-record-merge';
import { scriptsNotOnServer } from '@/lib/day/__tests__/scripts-not-on-server';

mock.module('next/navigation', {
  namedExports: {
    useRouter: () => ({ push() {}, replace() {}, prefetch() {} }),
    usePathname: () => '/day',
    useSearchParams: () => new URLSearchParams(),
  },
});
/** What was asked of the server, and the LLM's answers, each held back until the test lets it go. */
let asked: string[] = [];
let held: Array<() => void> = [];
/** When a timer without a wait runs: before React shows a change (1), between that and its effects (2), after both. */
let turns = 1;
/** Moments the LLM leaves out of its answer. */
let left: string[] = [];
const TOOLS_KEY = 'comfy-prompt-tool-settings-tools-v1';
const LINE = 'LATE line of mia.';
const answer = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  asked.push(url);
  if (QUEUES.test(url)) sent.push(String(init?.body));
  if (!/day-premise|day-event|script-episode/.test(url))
    return scriptsNotOnServer(input, init) ?? new Response('{}');
  const { slotIds = [] } = JSON.parse(String(init?.body)) as { slotIds?: string[] };
  const { promise, resolve } = Promise.withResolvers<void>();
  held.push(resolve);
  await promise;
  const beats = slotIds.filter(id => !left.includes(id)).map(slotId => ({
    ...{ slotId, slot: slotId },
    ...{ setting: 'late place', beat: `LATE ${slotId} of mia`, title: 'Late title', timeOfDay: 'night' },
  }));
  const moments = ids.map(id => ({ label: id, beat: `LATE ${id} of mia`, move: 'she turns' }));
  const event = { place: 'late place', time: 'night', props: [], moments };
  const text = `INT. KITCHEN - DAY\n\nmia waits.\n\nMIA\n${LINE}\n`;
  return new Response(JSON.stringify({ beats, plan: event, text }));
};
/** Stills sent to be made. */
const queued = () => asked.filter(url => QUEUES.test(url));
/** What each of them says. */
let sent: string[] = [];
const QUEUES = /\/api\/comfyui(\/preview)?$/;

type Short = ReturnType<
  typeof import('../useDayPlannerToolOrchestration').useDayPlannerToolOrchestration
>;
type Dialogue = ReturnType<
  typeof import('../../components/day-planner/useShortDialogue').useShortDialogue
>;
let useShort: typeof import('../useDayPlannerToolOrchestration').useDayPlannerToolOrchestration;
let useShortDialogue: typeof import('../../components/day-planner/useShortDialogue').useShortDialogue;
let app: ReturnType<typeof import('react-dom/client').createRoot> | null = null;
let createRoot: typeof import('react-dom/client').createRoot;
let root: ReturnType<typeof createRoot> | null = null;
let short: Short;
let dialogue: Dialogue;
const show = (vm: Short, words: Dialogue) => {
  short = vm;
  dialogue = words;
};
/** Short, with its dialogue writer and what keeps a linked one in step with its script. */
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
  const words = useShortDialogue({ character: getCharacter(id ?? '') ?? null });
  show(vm, words);
  return null;
}

const wait = (ms: number) => act(async () => void (await new Promise(done => setTimeout(done, ms))));
const settle = () => wait(20);
/** Longer than a Short waits before it goes into its script. */
const synced = () => wait(1_700);
const newRoot = () =>
  createRoot(
    Object.assign(new EventTarget(), {
    nodeType: 1,
    nodeName: 'DIV',
    tagName: 'DIV',
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    ownerDocument: document,
    }) as never
  );
async function open(Page: () => null = ShortPage) {
  if (!app) {
    // On every page of the app: it puts a changed Short into its script.
    app = newRoot();
    await act(async () => app!.render(createElement(ShortScriptWatcher)));
  }
  root = newRoot();
  await act(async () => root!.render(createElement(Page)));
  await settle();
}
type DaySettings = ReturnType<typeof useCachedSettings<'day'>>;
let cut: DaySettings;
const showCut = (settings: DaySettings) => void (cut = settings);
/** Cut's hold on the Short's settings (useCutRoom.ts). */
function CutPage() {
  const settings = useCachedSettings('day', DEFAULT_DAY_TOOL_CACHE);
  const { flushToolSettings: flush, rereadToolSettings: show } = settings;
  useEffect(() => registerShortPage({ flush, show }), [flush, show]);
  showCut(settings);
  return null;
}
async function leave() {
  await act(async () => root?.unmount());
  root = null;
}

async function quit() {
  await leave();
  await act(async () => app?.unmount());
  app = null;
}

const ids = ['morning', 'afternoon', 'night'];
const plan = (cast: string) => ({
  dayLength: ids.length,
  slots: ids.map(id => ({ id, label: id, location: 'kitchen', sceneHints: `${cast} makes tea` })),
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
const openCast = async (id: string) => {
  await act(async () => short.updateShared({ activeCharacterId: id }));
  await settle();
};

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
    location: { pathname: '/day', search: '', href: 'http://localhost/day' },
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
  ({ useShortDialogue } = await import('../../components/day-planner/useShortDialogue'));
});

beforeEach(async () => {
  await quit();
  window.localStorage.clear();
  resetBrowserStorageCache();
  asked = [];
  sent = [];
  held = [];
  left = [];
  turns = 1;
  clearSystemTrayMessages();
  saveCharacters(['mia', 'nora'].map(id => ({ ...createBlankCharacter(id), id, name: id })));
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
after(quit);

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

/** A Cast's Short as it is stored: on the board or put away. */
const shortOf = (cast: string, from: Partial<DayToolCache> = day()) => {
  const away = from.parkedDays?.[cast];
  const theirs = [from.stillsCharacterId, from.shortLink?.castId].includes(cast);
  const kept = away ?? (theirs ? from : undefined);
  const slots = ids.map(id => kept?.slots?.find(slot => slot.id === id));
  const stills = ids.map(id => kept?.stills?.find(still => still.slotId === id));
  return {
    words: slots.map(slot => slot?.sceneHints),
    lines: slots.map(slot => slot?.line),
    stills: stills.map(still => still?.imageUrl),
    clips: stills.map(still => still?.clipUrl),
    states: stills.map(still => still?.status),
    script: kept?.shortLink?.scriptId,
  };
};
type Stored = ReturnType<typeof shortOf>;
/** What the scripts and Scenes say, without the script `but` (the one that was asked for). */
const written = (but?: string) => ({
  scripts: loadSceneScriptStore()
    .scripts.filter(({ id }) => id !== but)
    .map(({ id, castId, source }) => ({ id, castId, source }))
    .toSorted((a, b) => a.id.localeCompare(b.id)),
  scenes: normalizeSavedScenes(loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).scenes)
    .filter(({ fromScript }) => !but || fromScript?.scriptId !== but)
    .map(({ id, castId, slot }) => ({ id, castId, words: slot.sceneHints, line: slot.line }))
    .toSorted((a, b) => a.id.localeCompare(b.id)),
});
/** (Not the failed stills': nothing makes them here.) */
const notices = () =>
  getSystemTrayMessages().flatMap(({ text }) => (/^Workflow preview/.test(text) ? [] : [text]));

const JOBS = {
  'the next short': () => short.startTomorrow(),
  'a short from an idea': () => short.writeDayFromIdea('a day at home'),
  'one event': () => short.writeDayEvent('a birthday'),
  dialogue: () => dialogue.write('a day at home'),
};
type Job = keyof typeof JOBS;
/** Starts a job, and waits until the LLM has been asked. */
const start = async (run: () => Promise<unknown>) => {
  const job = { over: false };
  // (A job may say that it wasn't kept by failing.)
  const ended = () => void (job.over = true);
  await act(async () => void run().then(ended, ended));
  for (let tries = 0; tries < 60 && !held.length; tries += 1) await settle();
  assert.ok(held.length, 'the LLM is asked');
  return job;
};
/** Lets every answer go until the job is over; `each` looks at what is stored meanwhile. */
const finish = async (job: { over: boolean }, each: () => void = () => {}) => {
  // (As in a browser: `act` holds back what the page shows, and Next short waits for that.)
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });
  try {
    // (Next short sends its stills a moment after it is over.)
    for (let tries = 0, more = 0; tries < 200 && more < 10; tries += 1) {
      held.splice(0).forEach(done => done());
      await new Promise(done => setTimeout(done, 20));
      each();
      if (job.over) more += 1;
    }
  } finally {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  }
  assert.ok(job.over, 'the job is over');
  await settle();
};
/** A new Short of the same Cast, as New makes one: other words and stills, no script yet. */
const startNew = () =>
  act(async () =>
    short.updateToolSettings({
      slots: plan('mia').slots.map(slot => ({ ...slot, sceneHints: 'mia reads' })),
      stills: ids.map(slotId => ({
        ...{ slotId, status: 'completed' },
        ...{ promptId: `new-${slotId}`, imageUrl: `/new-${slotId}.png` },
      })),
      stillsCharacterId: 'mia',
      shortLink: undefined,
    } as never)
  );
const nothingLate = (of: Stored, whose: string) => {
  const own = whose === 'nora' ? 'nora makes tea' : 'mia reads';
  assert.deepEqual(of.words, ids.map(() => own));
  assert.deepEqual(
    of.stills,
    ids.map(id => (whose === 'nora' ? `/nora-${id}.png` : `/new-${id}.png`))
  );
};

for (const linked of [true, false])
  describe(linked ? 'Shorts linked to their scripts' : 'Shorts without a script yet', () => {
    for (const name of Object.keys(JOBS) as Job[])
      for (const how of ['open', 'left'] as const)
        for (const other of ['another Cast', 'the same Cast'] as const) {
          const when = how === 'open' ? 'with the page open' : 'after the page is left';
          it(`${name}: a Short of ${other} opened ${when} stays as it was`, async () => {
            if (linked) ['mia', 'nora'].forEach(link);
            await open();
            await settle();
            const job = await start(JOBS[name]);
            // (Dialogue makes its Short a script before it asks.)
            const own = day().shortLink?.scriptId;
            const cast = other === 'another Cast' ? 'nora' : 'mia';
            if (how === 'left') await leave();
            if (cast === 'nora') await (root ? openCast('nora') : act(async () => activate('nora')));
            else {
              if (!root) await open();
              await startNew();
            }
            if (root) await synced();
            const settings = structuredClone(loadSettingsCache());
            const was = shortOf(cast);
            const mine = shortOf('mia');
            nothingLate(was, cast);
            const asked0 = queued().length;
            // Dialogue goes on into its own script; nothing else may be written.
            const but = name === 'dialogue' ? own : undefined;
            const wrote = written(but);

            await finish(job, () => assert.deepEqual(written(but), wrote, 'scripts and Scenes'));
            assert.deepEqual(shortOf(cast), was, 'once the plan is in');
            if (name !== 'dialogue') assert.equal(notices().length, 1, 'said once');
            const server = withMergedSettingsRecords(
              structuredClone(loadSettingsCache()) as never,
              settings
            ) as typeof settings;
            // (Both as stored: a linked Short's words are in its Scenes.)
            const stored = shortOf(cast, settings.tools.day);
            assert.deepEqual(shortOf(cast, server.tools.day), stored, 'on the server');

            // Opened again, each in turn, as a person would.
            await leave();
            await open();
            await synced();
            for (const id of cast === 'nora' ? ['mia', 'nora'] : []) {
              await openCast(id);
              await synced();
            }
            const end = shortOf(cast);
            // (Opened for the first time, a Short without a script gets one.)
            assert.deepEqual(end, { ...was, script: was.script ?? end.script }, 'opened again');
            if (cast === 'nora') {
              const { words, stills, lines } = shortOf('mia');
              assert.deepEqual({ words, stills }, { words: mine.words, stills: mine.stills });
              if (name === 'dialogue') assert.ok(lines?.includes(LINE), 'kept on its own Short');
            }
            const now = written(but);
            if (linked || cast === 'mia') assert.deepEqual(now, wrote, 'no other script or Scene');
            else {
              const perCast = loadSceneScriptStore().scripts.map(({ castId }) => castId).toSorted();
              assert.deepEqual(perCast, ['mia', 'nora'], 'one script each');
              assert.doesNotMatch(JSON.stringify(now), /LATE/);
              for (const { castId, source } of now.scripts)
                assert.doesNotMatch(source, castId === 'mia' ? /nora/ : /mia/);
            }
            assert.equal(queued().length, asked0, 'no still is made');
          });
        }
  });

describe('An idea with its dialogue, as the idea row writes them', () => {
  for (const how of ['open', 'left'] as const)
    it(`another Cast's Short ${how === 'open' ? 'opened' : 'opened after the page is left'} as the idea is written: no dialogue is written from it`, async () => {
      ['mia', 'nora'].forEach(link);
      await open();
      await settle();
      const [idea, lines] = [short.writeDayFromIdea, dialogue.write];
      const job = await start(async () => {
        await idea('a day at home');
        await lines('a day at home');
      });
      if (how === 'open') await openCast('nora');
      else {
        await leave();
        await act(async () => activate('nora'));
      }
      if (root) await synced();
      const [was, wrote] = [shortOf('nora'), written()];
      nothingLate(was, 'nora');
      await finish(job);
      assert.deepEqual(shortOf('nora'), was);
      assert.deepEqual(written(), wrote);
      assert.ok(!asked.some(url => url.includes('script-episode')), 'the LLM is not asked for it');
    });
});

describe('The Short that asked is still open', () => {
  const LATE = ids.map(id => `LATE ${id} of mia`);
  for (const linked of [true, false])
    for (const name of ['a short from an idea', 'one event'] as const)
      it(`${name} goes on it${linked ? '' : ', also when it got its script meanwhile'}`, async () => {
        if (linked) link('mia');
        await open();
        await settle();
        const job = await start(JOBS[name]);
        if (!linked) await synced();
        assert.ok(day().shortLink, 'it has a script');
        await finish(job);
        assert.deepEqual(shortOf('mia').words, LATE);
        assert.deepEqual(notices(), []);
      });

  it('the next short goes on the board, and its stills are made', async () => {
    link('mia');
    await open();
    await settle();
    await finish(await start(JOBS['the next short']));
    assert.deepEqual(shortOf('mia').words, LATE);
    assert.deepEqual(notices(), []);
    assert.ok(queued().length, 'its stills are asked for');
  });

  const TURNS = { first: 1, 'after the page shows it, before its effects': 2, last: 6 };
  for (const [when, at] of Object.entries(TURNS)) {
    for (const before of ['3 moments', '4 moments', 'one event'])
      it(`the next short after ${before}, its stills queued ${when}: they are made from it, and it stays`, async () => {
        turns = at;
        const all = before === '4 moments' ? [...ids, 'evening'] : ids;
        const [slot, still] = [plan('mia').slots[0]!, plan('mia').stills[0]!];
        const event = {
          ...{ text: 'a birthday', place: 'kitchen', time: 'night' },
          ...{ props: ['a red balloon'], before: plan('mia').slots },
        };
        saveToolSettings('day', {
          ...day(),
          dayLength: all.length,
          slots: all.map(id => ({ ...slot, id, label: id })),
          stills: all.map(slotId => ({ ...still, slotId })),
          ...(before === 'one event' ? { dayEvent: event } : {}),
        } as never);
        link('mia');
        await open();
        await settle();
        await finish(await start(JOBS['the next short']));
        for (const id of all)
          assert.ok(sent.some(body => body.includes(`LATE ${id} of mia`)), `${id}: a still`);
        for (const body of sent) assert.doesNotMatch(body, /mia makes tea|balloon/);
        for (const wait of [settle, synced]) {
          await wait();
          const slots = day().slots!.filter(({ id }) => all.includes(id));
          for (const { id, sceneHints } of slots) assert.equal(sceneHints, `LATE ${id} of mia`);
          assert.equal(slots.length, all.length);
          assert.equal(day().dayEvent, undefined);
        }
      });
    it(`same look, new short, its stills queued ${when}: they are made from it, and it stays`, async () => {
      turns = at;
      link('mia');
      await open();
      await settle();
      Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });
      // (As a press: React shows what it changed at once.)
      flushSync(() => short.remixSameLookDay());
      for (let tries = 0; tries < 40; tries += 1) await new Promise(done => setTimeout(done, 20));
      Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
      await settle();
      assert.ok(sent.length, 'its stills are asked for');
      for (const body of sent) assert.doesNotMatch(body, /mia makes tea/);
      assert.ok(!shortOf('mia').words.includes('mia makes tea'));
    });
  }

  // Cut's link to it (?tomorrow=1) asks in an effect; with no beat to follow, no LLM is asked.
  for (const swap of [false, true])
    it(`the next short from Cut, without the LLM${swap ? ', another Cast opened at once: nothing lands on their Short' : ': its stills are made from it'}`, async () => {
      const slots = plan('mia').slots.map(slot => ({ ...slot, location: 'old hut', sceneHints: '' }));
      saveToolSettings('day', { ...day(), slots, dayThread: undefined } as never);
      ['mia', 'nora'].forEach(link);
      const was = shortOf('nora');
      const said = mock.method(console, 'error', () => {});
      let job: Promise<unknown> | undefined;
      const Page = () => {
        const page = ShortPage();
        useEffect(() => {
          if (job || !short.character?.id) return;
          job = short.startTomorrow();
          if (swap) short.updateShared({ activeCharacterId: 'nora' });
        });
        return page;
      };
      Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });
      const container = { ...{ nodeType: 1, nodeName: 'DIV', tagName: 'DIV' }, ownerDocument: document };
      root = createRoot(
        Object.assign(new EventTarget(), container, {
          namespaceURI: 'http://www.w3.org/1999/xhtml',
        }) as never
      );
      root.render(createElement(Page));
      for (let tries = 0; tries < 40; tries += 1) await new Promise(done => setTimeout(done, 20));
      await job;
      Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
      await settle();
      const errors = said.mock.calls.map(({ arguments: [text] }) => String(text));
      said.mock.restore();
      assert.deepEqual(errors.filter(text => /flushSync|lifecycle/.test(text)), []);
      if (swap) {
        assert.deepEqual(shortOf('nora'), was);
        assert.ok(day().parkedDays!.mia!.slots!.every(slot => slot.location === 'old hut'));
        assert.equal(sent.length, 0);
        assert.deepEqual(notices(), [
          "mia's Short isn't open any more, so the next short wasn't kept.",
        ]);
      } else {
        assert.ok(sent.length, 'its stills are asked for');
        for (const body of sent) assert.doesNotMatch(body, /old hut/);
        for (const { location, sceneHints } of day().slots!) {
          assert.notEqual(location, 'old hut');
          assert.ok(sceneHints);
        }
      }
      assert.ok(!held.length, 'the LLM is not asked');
    });

  it('dialogue goes on its cards', async () => {
    link('mia');
    await open();
    await settle();
    await finish(await start(JOBS.dialogue));
    assert.deepEqual(shortOf('mia').lines, ids.map(() => LINE));
  });

  const type = async (patch: Parameters<Short['updateSlot']>[1]) => {
    await act(async () => short.updateSlot('night', patch));
    await synced();
  };
  /** The Short as it was, with `night` as typed; said once, with the late words to copy. */
  const nothingKept = async (wrote: ReturnType<typeof written>) => {
    assert.deepEqual(shortOf('mia').words, ['mia makes tea', 'mia makes tea', 'mia sleeps']);
    assert.deepEqual(written(), wrote);
    assert.equal(queued().length, 0, 'no still is made');
    const [notice, ...more] = getSystemTrayMessages();
    assert.equal(more.length, 0);
    assert.match(notice!.text, /^mia's Short has changed since, so .+ wasn't kept\.$/);
    const copied: string[] = [];
    const writeText = async (text: string) => void copied.push(text);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    notice!.buttons![0]!.onClick();
    assert.match(copied[0]!, /late place\nLATE morning of mia/);
    // Without a clipboard (a page on plain http) the words are shown.
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    notice!.buttons![0]!.onClick();
    await settle();
    assert.ok(notices().includes(copied[0]!));
  };
  for (const name of ['the next short', 'a short from an idea', 'one event'] as const) {
    it(`${name}: a moment it would replace is typed in meanwhile, so none of it is kept`, async () => {
      link('mia');
      await open();
      await settle();
      const job = await start(JOBS[name]);
      await type({ sceneHints: 'mia sleeps' });
      const wrote = written();
      await finish(job);
      await nothingKept(wrote);
    });

    it(`${name}: another Short of the same Cast that shares a moment stays as it was`, async () => {
      await open();
      await settle();
      const job = await start(JOBS[name]);
      await startNew();
      await act(async () => short.updateSlot('morning', { sceneHints: 'mia makes tea' }));
      await synced();
      const [was, wrote] = [shortOf('mia'), written()];
      await finish(job);
      assert.deepEqual(shortOf('mia'), was);
      assert.deepEqual(written(), wrote);
      assert.equal(notices().length, 1);
      assert.equal(queued().length, 0, 'no still is made');
    });

    it(`${name}: an outfit, a pose, the mood and white space changed meanwhile don't stop it`, async () => {
      link('mia');
      await open();
      await settle();
      const job = await start(JOBS[name]);
      await act(async () => {
        short.updateSlot('night', { sceneHints: ' mia  makes tea ', wardrobeId: 'coat', poseLayout: 'sit' });
        short.updateToolSettings({ dayMood: 'cozy' } as never);
      });
      await synced();
      await finish(job);
      assert.deepEqual(shortOf('mia').words, LATE);
      assert.deepEqual(notices(), []);
    });
  }

  for (const name of ['the next short', 'a short from an idea', 'one event'] as const)
    it(`${name}: a moment changed meanwhile and changed back doesn't stop it`, async () => {
      link('mia');
      await open();
      await settle();
      const job = await start(JOBS[name]);
      await type({ sceneHints: 'mia sleeps' });
      assert.equal(shortOf('mia').words[2], 'mia sleeps');
      await type({ sceneHints: 'mia makes tea' });
      await finish(job);
      assert.deepEqual(shortOf('mia').words, LATE);
      assert.deepEqual(notices(), []);
    });

  it('an idea that writes some of the moments: words typed on another one stay', async () => {
    link('mia');
    await open();
    await settle();
    left = ['night'];
    const job = await start(JOBS['a short from an idea']);
    await type({ sceneHints: 'mia sleeps' });
    await finish(job);
    assert.deepEqual(shortOf('mia').words, [...LATE.slice(0, 2), 'mia sleeps']);
    assert.deepEqual(notices(), []);
  });

  it('dialogue begun just as the page makes its script: one script, and the lines are on the cards', async () => {
    // The page's own timers, held: a slow page fires one after the script is stored and before
    // the page shows it.
    const view = window as unknown as { setTimeout: unknown; clearTimeout: (id: unknown) => void };
    const { setTimeout: later, clearTimeout: clear } = view;
    const waiting = new Map<object, () => void>();
    view.setTimeout = (run: () => void, ms?: number) => {
      if (ms !== 1_500) return (later as (run: () => void, ms?: number) => unknown)(run, ms);
      const id = {};
      waiting.set(id, run);
      return id;
    };
    view.clearTimeout = id => void (waiting.delete(id as object) || clear(id));
    let job: { over: boolean };
    try {
      await open();
      assert.equal(loadSceneScriptStore().scripts.length, 0, 'no script yet');
      assert.ok(waiting.size > 0, 'the page is about to make one');
      job = await start(async () => {
        const writing = JOBS.dialogue();
        for (let tries = 0; tries < 50 && !day().shortLink; tries += 1) await Promise.resolve();
        assert.ok(day().shortLink, 'the dialogue made the script');
        for (const run of [...waiting.values()]) run();
        await writing;
      });
    } finally {
      Object.assign(view, { setTimeout: later, clearTimeout: clear });
    }
    await finish(job);
    await synced();
    const { scripts } = loadSceneScriptStore();
    assert.equal(scripts.length, 1, 'one script');
    assert.equal(shortOf('mia').script, scripts[0]!.id);
    assert.deepEqual(shortOf('mia').lines, [LINE, LINE, LINE]);
    assert.deepEqual(notices(), []);
  });

  it('dialogue: words typed on a moment stay, and so does a line typed there', async () => {
    link('mia');
    await open();
    await settle();
    const job = await start(JOBS.dialogue);
    await type({ sceneHints: 'mia sleeps', line: 'My own line.' });
    await finish(job);
    const { words, lines } = shortOf('mia');
    assert.equal(words[2], 'mia sleeps');
    assert.deepEqual(lines, [LINE, LINE, 'My own line.']);
    await synced();
    assert.deepEqual(shortOf('mia').lines, [LINE, LINE, 'My own line.']);
    const nights = written().scenes.filter(({ line }) => line === 'My own line.');
    assert.equal(nights.length, 1, 'its Scene keeps it too');
  });

  it('dialogue: words typed on a moment stay, with its new line', async () => {
    link('mia');
    await open();
    await settle();
    const job = await start(JOBS.dialogue);
    await type({ sceneHints: 'mia sleeps' });
    await finish(job);
    for (const wait of [settle, synced]) {
      await wait();
      const { words, lines } = shortOf('mia');
      assert.deepEqual([words[2], lines], ['mia sleeps', [LINE, LINE, LINE]]);
    }
    assert.equal(dialogue.note, null);
  });

  it('dialogue: a moment that is another one by now gets none of the old one’s', async () => {
    link('mia');
    await open();
    await settle();
    const job = await start(JOBS.dialogue);
    await type({ location: 'attic', sceneHints: 'mia sleeps' });
    await finish(job);
    for (const wait of [settle, synced]) {
      await wait();
      const { words, lines } = shortOf('mia');
      assert.deepEqual([words[2], lines], ['mia sleeps', [LINE, LINE, undefined]]);
    }
    assert.match(dialogue.note ?? '', /^1 moment changed meanwhile, so its new dialogue wasn't/);
  });

  it('dialogue: a line typed on one moment and another one replaced are both said', async () => {
    link('mia');
    await open();
    await settle();
    const job = await start(JOBS.dialogue);
    await act(async () => short.updateSlot('afternoon', { location: 'attic', sceneHints: 'mia reads' }));
    await type({ line: 'My own line.' });
    await finish(job);
    assert.deepEqual(shortOf('mia').lines, [LINE, undefined, 'My own line.']);
    assert.equal(
      dialogue.note,
      "1 moment keeps the line you typed. 1 moment changed meanwhile, so its new dialogue wasn't kept."
    );
  });

  /** `night`'s scene in mia's script. */
  const nightScene = () => {
    const { source } = loadSceneScriptStore().scripts.find(({ castId }) => castId === 'mia')!;
    return source.slice(source.indexOf('INT. KITCHEN - NIGHT'));
  };
  /** An edit of it on Script, here or in another tab of this browser. */
  const onScript = async (edit: (scene: string) => string, tab: 'here' | 'another tab' = 'here') => {
    const store = loadSceneScriptStore();
    const script = store.scripts.find(({ castId }) => castId === 'mia')!;
    const [was, updatedAt] = [nightScene(), Date.now() + 5];
    assert.match(was, /^INT/);
    const next = { ...script, source: script.source.replace(was, edit(was)), updatedAt };
    assert.notEqual(next.source, script.source);
    await act(async () => {
      if (tab === 'here') applySceneScriptsPatch(addScriptPatch(scriptsCacheOf(store), next));
      else await takeScriptsFromOtherTab({ scripts: [next], removedAt: {} });
    });
    await settle();
  };
  const EDITS: Array<[string, (scene: string) => string, RegExp]> = [
    ['another person’s line', was => `${was.trimEnd()}\n\nZOE\nMine, typed.\n`, /ZOE\nMine, typed\./],
    ['an action', was => was.replace('mia makes tea', 'mia drops the cup'), /mia drops the cup/],
    ['the heading', was => was.replace('KITCHEN', 'CELLAR'), /./],
    [
      'the heading and an action',
      was => `${was.replace('KITCHEN', 'CELLAR').trimEnd()}\n\nThe cup breaks.\n`,
      /INT\. CELLAR - NIGHT[^]*The cup breaks\./,
    ],
  ];
  for (const [what, edit, stays] of EDITS)
    for (const how of ['here', 'here, and the card took it', 'another tab', 'its Short put away'] as const)
      it(`dialogue: ${what} changed on Script meanwhile stays, and it is said (${how})`, async () => {
        link('mia');
        if (how === 'its Short put away') link('nora');
        await open();
        await settle();
        const job = await start(JOBS.dialogue);
        if (how === 'its Short put away') await openCast('nora');
        await onScript(edit, how === 'another tab' ? how : 'here');
        if (how === 'here, and the card took it') await synced();
        await finish(job);
        await synced();
        const { source } = loadSceneScriptStore().scripts.find(({ castId }) => castId === 'mia')!;
        assert.match(source, what === 'the heading' ? /INT\. CELLAR - NIGHT/ : stays);
        // (A heading changed on Script is the card's place too, once it is there: the scene has its
        // new dialogue under it then.)
        const whole = what === 'the heading' && how !== 'its Short put away';
        assert.equal(source.split(LINE).length - 1, whole ? 3 : 2);
        assert.equal(
          dialogue.note,
          whole ? null : '1 scene stays as you changed it, without new dialogue.'
        );
      });

  it('dialogue that is stopped: a scene changed on Script meanwhile is said too', async () => {
    link('mia');
    await open();
    await settle();
    const job = await start(JOBS.dialogue);
    const morning = (source: string) =>
      source.replace('mia makes tea', 'mia drops the cup');
    const store = loadSceneScriptStore();
    const script = store.scripts.find(({ castId }) => castId === 'mia')!;
    const next = { ...script, source: morning(script.source), updatedAt: Date.now() + 5 };
    await act(async () => applySceneScriptsPatch(addScriptPatch(scriptsCacheOf(store), next)));
    await act(async () => dialogue.stop());
    await finish(job);
    assert.equal(
      dialogue.note,
      'Stopped — the moments written so far keep their dialogue. 1 scene stays as you changed it, without new dialogue.'
    );
  });

  it('two ideas that come too late: the words of both can be copied', async () => {
    await open();
    const first = await start(JOBS['a short from an idea']);
    const mine = held.splice(0);
    const second = await start(JOBS['a short from an idea']);
    held.push(...mine);
    await openCast('nora');
    await finish(first);
    await finish(second);
    const late = getSystemTrayMessages().filter(({ buttons }) => buttons?.length);
    assert.equal(late.length, 2);
  });

  it('a board marked as another Cast’s meanwhile: the idea is not put on it', async () => {
    await open();
    const beats = () => day().slots!.map(({ sceneHints }) => sceneHints);
    const was = beats();
    const job = await start(JOBS['a short from an idea']);
    // (As a late job of theirs leaves it. The page itself takes such a mark off when it opens.)
    await act(async () => saveToolSettings('day', { ...day(), stillsCharacterId: 'nora' } as never));
    await finish(job);
    assert.deepEqual(beats(), was);
    assert.match(notices()[0]!, /^mia's Short is mixed up with another Cast's, so /);
  });

  for (const [name, patch, stops] of [
    ['a short from an idea', { label: 'The last cup' }, true],
    ['a short from an idea', { timeOfDay: 'morning' }, true],
    ['one event', { label: 'The last cup' }, true],
    ['one event', { timeOfDay: 'morning' }, false],
    ['the next short', { label: 'The last cup' }, true],
    ['the next short', { timeOfDay: 'morning' }, true],
  ] as const)
    it(`${name}: ${'label' in patch ? 'a title' : 'a time'} set meanwhile ${stops ? 'stops it' : 'stays, and the plan is kept'}`, async () => {
      link('mia');
      await open();
      await settle();
      const job = await start(JOBS[name]);
      await type(patch as never);
      await finish(job);
      const night = day().slots!.find(({ id }) => id === 'night')!;
      const [[field, value]] = Object.entries(patch) as [[keyof typeof night, string]];
      assert.equal(night[field], value);
      assert.equal(night.sceneHints, stops ? 'mia makes tea' : LATE[2]);
      assert.equal(notices().length, stops ? 1 : 0);
    });

  it('dialogue that is refused at the start says so', async () => {
    await open();
    const { write } = dialogue;
    await openCast('nora');
    await act(async () => void (await write('a day at home')));
    assert.equal(dialogue.note, "mia's Short isn't open any more, so its dialogue wasn't written.");
  });

  for (const page of ['open', 'left and opened again'])
    it(`an idea written while dialogue is being written, the page ${page}: the idea's words stay`, async () => {
      link('mia');
      await open();
      await settle();
      const lines = await start(JOBS.dialogue);
      // The dialogue's answers wait; the idea's come first.
      const waiting = held.splice(0);
      if (page !== 'open') {
        await leave();
        await open();
        await settle();
      }
      await finish(await start(JOBS['a short from an idea']));
      assert.deepEqual(shortOf('mia').words, LATE);
      held.push(...waiting);
      await finish(lines);
      for (const wait of [settle, synced]) {
        await wait();
        assert.deepEqual(shortOf('mia').words, LATE);
      }
      const { scripts, scenes } = written();
      const own = scripts.find(({ id }) => id === shortOf('mia').script);
      for (const words of LATE) {
        assert.ok(own?.source.includes(words), 'in its script');
        assert.ok(scenes.some(scene => scene.words === words), 'in its Scenes');
      }
      assert.ok(!own?.source.includes(LINE), 'no dialogue for the words that are gone');
    });

  it("an idea that is done after the dialogue: the idea's words stay", async () => {
    link('mia');
    await open();
    await settle();
    const idea = await start(JOBS['a short from an idea']);
    const waiting = held.splice(0);
    await finish(await start(JOBS.dialogue));
    held.push(...waiting);
    await finish(idea);
    for (const wait of [settle, synced]) {
      await wait();
      assert.deepEqual(shortOf('mia').words, LATE);
    }
    const { scripts, scenes } = written();
    const own = scripts.find(({ id }) => id === shortOf('mia').script);
    for (const words of LATE) {
      assert.ok(own?.source.includes(words), 'in its script');
      assert.ok(scenes.some(scene => scene.words === words), 'in its Scenes');
    }
  });

  it('dialogue: its Short put away for a while and opened again has every line', async () => {
    link('mia');
    link('nora');
    await open();
    await settle();
    const job = await start(JOBS.dialogue);
    await openCast('nora');
    held.splice(0).forEach(done => done());
    await settle();
    await openCast('mia');
    await finish(job);
    await synced();
    assert.deepEqual(shortOf('mia').lines, ids.map(() => LINE));
    assert.deepEqual(notices(), []);
    assert.deepEqual(shortOf('nora').lines, ids.map(() => undefined));
  });

  it('the page left: the next short is on it when it is opened again, and no still is made', async () => {
    link('mia');
    await open();
    await settle();
    const job = await start(JOBS['the next short']);
    await leave();
    await finish(job);
    await open();
    await synced();
    assert.deepEqual(shortOf('mia').words, LATE);
    assert.deepEqual(notices(), [
      "mia's next short is written, but its stills aren't made yet.",
    ]);
    assert.equal(queued().length, 0);
    // Another Cast opened meanwhile doesn't lose it.
    await openCast('nora');
    await synced();
    assert.deepEqual(shortOf('nora').words, ids.map(() => 'nora makes tea'));
    await openCast('mia');
    await synced();
    assert.deepEqual(shortOf('mia').words, LATE);
  });

  it('Cut opened meanwhile shows the plan, and its next save keeps it', async () => {
    link('mia');
    await open();
    await settle();
    const job = await start(JOBS['a short from an idea']);
    await leave();
    await open(CutPage);
    await finish(job);
    const { dayThread, parkedDays } = day();
    assert.ok(parkedDays?.nora);
    await act(async () => cut.updateToolSettings({ slots: cut.toolSettings.slots }));
    await synced();
    assert.deepEqual(shortOf('mia').words, LATE);
    assert.equal(dayThread?.premise, 'a day at home');
    assert.deepEqual(notices(), []);
  });

  for (const name of Object.keys(JOBS) as Job[])
    it(`${name}: the settings can't be read when it is done, so nothing is saved over them`, async () => {
      link('mia');
      await open();
      await settle();
      const job = await start(JOBS[name]);
      await leave();
      for (const key of [SETTINGS_CACHE_KEY, TOOLS_KEY]) removeBrowserKey(key);
      invalidateSettingsCache();
      const tools = () => JSON.stringify(loadSettingsCache().tools);
      const before = tools();
      await finish(job);
      assert.equal(tools(), before);
      if (name !== 'dialogue') assert.match(notices().join(), /couldn't be updated just now, so /);
    });
});
