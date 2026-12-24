/**
 * Auto-review on Short: a review that ends when another Short is open puts no take on that one
 * (the earlier take it brings back) and makes none for it (the redo). The real page runs here;
 * only the review's answers are stood in for.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement } from 'react';
import { useDayShortSync } from '../../components/day-planner/useDayShortSync';
import { clearSystemTrayMessages, getSystemTrayMessages } from '../../lib/app/system-tray-messages';
import { createBlankCharacter, saveCharacters } from '../../lib/character/os';
import { saveDayAsShort } from '../../lib/day/scene-links';
import * as realReview from '../../lib/day/still-review';
import {
  DEFAULT_DAY_TOOL_CACHE,
  type DayToolCache,
} from '../../lib/play/settings';
import {
  loadSettingsCache,
  loadToolSettings,
  saveSharedSettings,
  saveToolSettings,
} from '../../lib/settings/cache';
import { resetBrowserStorageCache } from '../../lib/storage/browser-storage';
import { withMergedSettingsRecords } from '../../lib/storage/tool-record-merge';

mock.module('next/navigation', {
  namedExports: {
    useRouter: () => ({ push() {}, replace() {}, prefetch() {} }),
    usePathname: () => '/day',
    useSearchParams: () => new URLSearchParams(),
  },
});
/** What was asked of the server, and the reviews held back until the test lets them go. */
let asked: string[] = [];
let held: Array<() => void> = [];
const answer = async (input: RequestInfo | URL) => {
  asked.push(String(input instanceof Request ? input.url : input));
  return new Response('{}');
};
/** Stills sent to be made. */
const queued = () => asked.filter(url => QUEUES.test(url));
const QUEUES = /\/api\/comfyui(\/preview)?$/;

/** The reviews in the order they are asked for; the one that ends late is held back. */
let reviews: Array<{ action: 'keep' | 'flag' | 'reroll'; face: number; late?: boolean }> = [];
mock.module('../../lib/day/still-review', {
  namedExports: {
    ...realReview,
    stillReviewRedo: () => ({}),
    reviewStill: async () => {
      const { action, face, late } = reviews.shift() ?? { action: 'keep', face: 0.9 };
      if (late) {
        const { promise, resolve } = Promise.withResolvers<void>();
        held.push(resolve);
        await promise;
      }
      const faceMiss = action !== 'keep';
      return {
        decision: { action, reasons: ['face'], warnings: [], overall: faceMiss ? 1 : 5, faceMiss },
        ...{ faceMatch: face, poseMatch: null, detectedPeople: [], checks: {} },
        ...{ poseNote: '', missView: null },
      };
    },
  },
});

type Short = ReturnType<
  typeof import('../useDayPlannerToolOrchestration').useDayPlannerToolOrchestration
>;
let useShort: typeof import('../useDayPlannerToolOrchestration').useDayPlannerToolOrchestration;
let createRoot: typeof import('react-dom/client').createRoot;
let root: ReturnType<typeof createRoot> | null = null;
let short: Short;
const show = (vm: Short) => void (short = vm);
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
  return null;
}

const wait = (ms: number) => act(async () => void (await new Promise(done => setTimeout(done, ms))));
const settle = () => wait(20);
/** Longer than a Short waits before it goes into its script. */
const synced = () => wait(1_700);
async function open() {
  const container = Object.assign(new EventTarget(), {
    nodeType: 1,
    nodeName: 'DIV',
    tagName: 'DIV',
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    ownerDocument: document,
  });
  root = createRoot(container as never);
  await act(async () => root!.render(createElement(ShortPage)));
  await settle();
}
async function leave() {
  await act(async () => root?.unmount());
  root = null;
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

  // What a Cast change does to the stored Short, as the app has it.
  await import('../../lib/play/features');
  ({ createRoot } = await import('react-dom/client'));
  useShort = (await import('../useDayPlannerToolOrchestration')).useDayPlannerToolOrchestration;
});

beforeEach(async () => {
  await leave();
  window.localStorage.clear();
  resetBrowserStorageCache();
  asked = [];
  held = [];
  reviews = [];
  clearSystemTrayMessages();
  saveCharacters(['mia', 'nora'].map(id => ({ ...createBlankCharacter(id), id, name: id })));
  activate('mia');
  saveToolSettings('day', {
    ...DEFAULT_DAY_TOOL_CACHE,
    ...plan('mia'),
    stillsCharacterId: 'mia',
    autoReviewStills: true,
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

/** A Cast's Short as it is stored: on the board or put away. */
const shortOf = (cast: string, from: Partial<DayToolCache> = day()) => {
  const away = from.parkedDays?.[cast];
  const kept = away ?? (from.stillsCharacterId === cast ? from : undefined);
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

/** (Not the failed stills': nothing makes them here.) */
const notices = () =>
  getSystemTrayMessages().flatMap(({ text }) => (/^Workflow preview/.test(text) ? [] : [text]));

/** A new take of the first moment lands. */
const land = (take: number) =>
  act(async () =>
    short.updateToolSettings({
      stills: short.stills.map(still =>
        still.slotId === 'morning'
          ? {
              ...{ slotId: 'morning', status: 'completed' },
              ...{ promptId: `mia-${take}`, imageUrl: `/mia-take-${take}.png` },
            }
          : still
      ),
    } as never)
  );
const until = async (is: () => boolean, what: string) => {
  for (let tries = 0; tries < 60 && !is(); tries += 1) await settle();
  assert.ok(is(), what);
};
/** A review of Mia's first moment that will bring back its earlier take, or make it again. */
const review = async (what: 'earlier take' | 'redo') => {
  if (what === 'redo') reviews = [{ action: 'reroll', face: 0.05, late: true }];
  else {
    reviews = [
      { action: 'keep', face: 0.9 },
      { action: 'flag', face: 0.05, late: true },
    ];
    await land(1);
    await until(() => reviews.length === 1, 'the first take is reviewed');
    await wait(100);
  }
  await land(2);
  await until(() => held.length === 1, 'the last take is being reviewed');
};
const finish = async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });
  held.splice(0).forEach(done => done());
  await new Promise(done => setTimeout(done, 300));
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  await settle();
};
/** A new Short of the same Cast, as New makes one: other words and stills, no script yet. */
const startNew = () =>
  act(async () =>
    short.updateToolSettings({
      slots: plan('mia').slots.map(slot => ({ ...slot, sceneHints: 'mia reads' })),
      stills: ids.map(slotId => ({
        ...{ slotId, status: 'completed', clipStatus: 'completed' },
        ...{ promptId: `new-${slotId}`, imageUrl: `/new-${slotId}.png` },
        ...{ clipPromptId: `new-clip-${slotId}`, clipUrl: `/new-${slotId}.mp4` },
      })),
      stillsCharacterId: 'mia',
      shortLink: undefined,
    } as never)
  );

for (const linked of [true, false])
  describe(linked ? 'Shorts linked to their scripts' : 'Shorts without a script yet', () => {
    for (const what of ['earlier take', 'redo'] as const)
      for (const how of ['open', 'open, a moment ago', 'left'] as const)
        for (const other of ['another Cast', 'the same Cast'] as const)
          it(`${what}: a Short of ${other} stays as it was (the page: ${how})`, async () => {
            if (linked) ['mia', 'nora'].forEach(link);
            await open();
            await settle();
            await review(what);
            if (how === 'left') await leave();
            const cast = other === 'another Cast' ? 'nora' : 'mia';
            if (cast === 'nora') await (root ? openCast('nora') : act(async () => activate('nora')));
            else {
              if (!root) await open();
              await startNew();
            }
            if (root && how !== 'open, a moment ago') await synced();
            const settings = structuredClone(loadSettingsCache());
            const was = shortOf(cast);
            const owner = day().stillsCharacterId;
            const name = cast === 'nora' ? 'nora' : 'new';
            assert.deepEqual(was.stills, ids.map(id => `/${name}-${id}.png`));
            assert.deepEqual(was.clips, ids.map(id => `/${name}-${id}.mp4`));
            const sent = queued().length;

            await finish();
            assert.deepEqual(shortOf(cast), was, 'once the review is in');
            assert.equal(day().stillsCharacterId, owner, 'whose stills they are');
            assert.equal(queued().length, sent, 'no still is made');
            assert.deepEqual(notices(), [
              `mia's Short ${cast === 'nora' ? "isn't open any more" : 'has changed since'}, so ${
                what === 'redo'
                  ? "morning wasn't made again after its review"
                  : "the better, earlier take of morning wasn't put back"
              }.`,
            ]);
            const server = withMergedSettingsRecords(
              structuredClone(loadSettingsCache()) as never,
              settings
            ) as typeof settings;
            const stored = shortOf(cast, settings.tools.day);
            assert.deepEqual(shortOf(cast, server.tools.day), stored, 'on the server');

            await leave();
            await open();
            await synced();
            for (const id of cast === 'nora' ? ['mia', 'nora'] : []) {
              await openCast(id);
              await synced();
            }
            const end = shortOf(cast);
            // (Without a script, it gets one.)
            assert.deepEqual({ ...end, script: was.script && end.script }, was, 'opened again');
          });
  });

describe('The Short that was reviewed is still open', () => {
  it('its earlier take comes back', async () => {
    link('mia');
    await open();
    await settle();
    await review('earlier take');
    await finish();
    assert.deepEqual(shortOf('mia').stills, ['/mia-take-1.png', ...plan('mia').stills.slice(1).map(({ imageUrl }) => imageUrl)]);
  });

  it('its take is made again', async () => {
    link('mia');
    await open();
    await settle();
    await review('redo');
    const sent = queued().length;
    await finish();
    assert.equal(queued().length, sent + 1);
  });

  it('a take that is kept is said by no one, on another Short either', async () => {
    await open();
    await settle();
    reviews = [{ action: 'keep', face: 0.9, late: true }];
    await land(1);
    await until(() => held.length === 1, 'the take is being reviewed');
    await openCast('nora');
    await finish();
    assert.deepEqual(notices(), []);
  });

  it('another take on its moment meanwhile stays, and has its own review', async () => {
    link('mia');
    await open();
    await settle();
    await review('redo');
    const sent = queued().length;
    await land(3);
    await finish();
    await until(() => !reviews.length, 'reviewed');
    assert.equal(shortOf('mia').stills[0], '/mia-take-3.png');
    assert.equal(queued().length, sent);
    assert.deepEqual(notices(), []);
  });

  it("a Cast's earlier take is never brought back on another Cast's moment", async () => {
    await open();
    await settle();
    reviews = [{ action: 'keep', face: 0.9 }];
    await land(1);
    await until(() => reviews.length === 0, "mia's take is reviewed");
    await wait(100);
    reviews = Array.from({ length: 9 }, () => ({ action: 'flag' as const, face: 0.05 }));
    await openCast('nora');
    await until(() => reviews.length <= 6, "nora's takes are reviewed");
    await synced();
    assert.deepEqual(shortOf('nora').stills, ids.map(id => `/nora-${id}.png`));
  });
});
