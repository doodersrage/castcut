/**
 * Narration read, and a still widened, for a film cut on Short or in Cut, when another Short is
 * open by the time it is done: it goes on its own Cast's Short or is said, and never on another.
 * The real pages run here; only the voice, the pictures and the encoder are stood in for.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement } from 'react';
import { useDayShortSync } from '../../components/day-planner/useDayShortSync';
import { clearSystemTrayMessages, getSystemTrayMessages } from '../../lib/app/system-tray-messages';
import { createBlankCharacter, saveCharacters } from '../../lib/character/os';
import { saveDayAsShort } from '../../lib/day/scene-links';
import { loadSceneScriptStore } from '../../lib/day/scene-script-store-client';
import { normalizeSavedScenes } from '../../lib/day/scenes';
import {
  writeBoardIntoShort,
  writeParkedBoardsIntoShorts,
} from '../../lib/day/short-write-through';
import * as realAssemble from '../../lib/film/character-film-assemble-lazy';
import * as realNarration from '../../lib/film/narration-client';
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
import { withMergedSettingsRecords } from '../../lib/storage/tool-record-merge';
import * as realCard from '../../lib/video/cut-text-card';

mock.module('next/navigation', {
  namedExports: {
    useRouter: () => ({ push() {}, replace() {}, prefetch() {} }),
    usePathname: () => '/day',
    useSearchParams: () => new URLSearchParams(),
  },
});
/** The films being made, each held back until the test ends it. */
type Film = {
  shots: string[];
  /** The narration each shot plays. */
  read: Array<string | undefined>;
  end: PromiseWithResolvers<void>;
};
let films: Film[] = [];
mock.module('../../lib/film/character-film-assemble-lazy', {
  namedExports: {
    ...realAssemble,
    downloadFilmBlob: () => {},
    assembleAndStampFilm: async (input: {
      shots: { url: string; narrationText?: string; narrationUrl?: string }[];
    }) => {
      const end = Promise.withResolvers<void>();
      const read = input.shots.map(shot => (shot.narrationUrl ? shot.narrationText : undefined));
      films.push({ shots: input.shots.map(shot => shot.url), read, end });
      const number = films.length;
      await end.promise;
      const film = { persisted: true, entryId: `film-${number}`, filename: `film-${number}.mp4` };
      return { blob: new Blob(['x']), cutNotes: [], ...film };
    },
  },
});
/** Before the encode: stills being widened and narration being read, each held back. */
let steps: Array<{ of: string; done: () => void }> = [];
const step = async (of: string) => {
  const { promise, resolve } = Promise.withResolvers<void>();
  steps.push({ of, done: resolve });
  await promise;
  return `${of}-done`;
};
mock.module('../../lib/video/cut-text-card', { namedExports: { ...realCard, renderTextCard: () => '/card.png' } });
mock.module('../../lib/film/widen-client', {
  namedExports: {
    stillIsWide: async () => false,
    widenStillForFilm: ({ imageUrl }: { imageUrl: string }) => step(imageUrl),
  },
});
mock.module('../../lib/film/narration-client', {
  namedExports: {
    ...realNarration,
    renderNarrationLine: ({ line }: { line: string }) => step(line),
  },
});

type Short = ReturnType<
  typeof import('../useDayPlannerToolOrchestration').useDayPlannerToolOrchestration
>;
type Cut = ReturnType<typeof import('../useCutRoom').useCutRoom>;
let useShort: typeof import('../useDayPlannerToolOrchestration').useDayPlannerToolOrchestration;
let useCut: typeof import('../useCutRoom').useCutRoom;
let createRoot: typeof import('react-dom/client').createRoot;
let root: ReturnType<typeof createRoot> | null = null;
let short: Short;
let cut: Cut;
const showShort = (vm: Short) => void (short = vm);
const showCut = (vm: Cut) => void (cut = vm);
/** Short, with what keeps a linked one in step with its script. */
function ShortPage() {
  const vm = useShort('day');
  showShort(vm);
  const { activeCharacterId: id } = vm.shared;
  useDayShortSync({
    character: id ? { id, name: id } : null,
    toolSettings: vm.toolSettings,
    slots: vm.slots,
    stills: vm.stills,
    link: vm.toolSettings.shortLink,
    updateDay: vm.updateToolSettings,
  } as unknown as Parameters<typeof useDayShortSync>[0]);
  return null;
}
function CutPage() {
  showCut(useCut());
  return null;
}

const settle = () => act(async () => void (await new Promise(done => setTimeout(done, 20))));
type Page = 'Short' | 'Cut';
async function open(page: Page) {
  const container = Object.assign(new EventTarget(), {
    nodeType: 1,
    nodeName: 'DIV',
    tagName: 'DIV',
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    ownerDocument: document,
  });
  root = createRoot(container as never);
  await act(async () => root!.render(createElement(page === 'Cut' ? CutPage : ShortPage)));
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
const openCast = async (page: Page, id: string) => {
  await act(async () =>
    page === 'Cut' ? activate(id) : short.updateShared({ activeCharacterId: id })
  );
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
  globalThis.fetch = (async () => new Response('{}')) as typeof fetch;
  // What a Cast change does to the stored Short, as the app has it.
  await import('../../lib/play/features');
  ({ createRoot } = await import('react-dom/client'));
  useShort = (await import('../useDayPlannerToolOrchestration')).useDayPlannerToolOrchestration;
  useCut = (await import('../useCutRoom')).useCutRoom;
});

beforeEach(async () => {
  await leave();
  window.localStorage.clear();
  resetBrowserStorageCache();
  films = [];
  steps = [];
  clearSystemTrayMessages();
  saveCharacters(['mia', 'nora'].map(id => ({ ...createBlankCharacter(id), id, name: '' })));
  activate('mia');
  saveToolSettings('day', {
    ...DEFAULT_DAY_TOOL_CACHE,
    ...plan('mia'),
    stillsCharacterId: 'mia',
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

/** The parts of a Short a late job may touch, wherever it is stored: on the board or put away. */
const shortOf = (cast: string, from: Partial<DayToolCache> = day()) => {
  const away = from.parkedDays?.[cast];
  const short = away ?? (from.stillsCharacterId === cast ? from : undefined);
  const stills = ids.flatMap(id => short?.stills?.filter(still => still.slotId === id) ?? []);
  return (
    short && {
      words: short.slots?.map(slot => slot.sceneHints),
      stills: stills.map(still => still.imageUrl),
      clips: stills.map(still => still.clipUrl),
      read: stills.map(still => still.narrationFor),
      wide: stills.map(still => still.wideFor),
    }
  );
};
const none = ids.map(() => undefined);
const asItWas = (cast: string) => ({
  words: ids.map(() => `${cast} makes tea`),
  stills: ids.map(id => `/${cast}-${id}.png`),
  clips: ids.map(id => `/${cast}-${id}.mp4`),
  read: none,
  wide: none,
});
const LINES = ids.map(id => `mia, ${id}`);
const notices = () => getSystemTrayMessages().map(({ text }) => text);
const LOST = "This Cast's Short isn't open any more, so 3 narration lines are only in the film.";

/** Mia's Short on the board with three lines to read, Nora's put away unless `nora` is false. */
const seed = ({ nora = true, over = {} as object } = {}) =>
  saveToolSettings('day', {
    slots: plan('mia').slots.map((slot, at) => ({ ...slot, narration: LINES[at] })),
    ...(nora ? {} : { parkedDays: undefined }),
    ...over,
  } as never);
type How = 'open' | 'left';
/** Nora's opened with the page kept open, or after it was left. */
const openNora = async (page: Page, how: How) => {
  if (how === 'open') return openCast(page, 'nora');
  await leave();
  await act(async () => activate('nora'));
};
const start = async (page: Page, count = 1) => {
  let done!: Promise<unknown>;
  await act(async () => void (done = page === 'Cut' ? cut.cutFilm() : short.cutDayFilm()));
  for (let tries = 0; tries < 60 && steps.length < count; tries += 1) await settle();
  assert.equal(steps.length, count, 'being made');
  // (Not returned as it is: awaiting this would wait for it.)
  return { done };
};
/** Ends what is being read or widened, one after another, then the film. */
const finish = async ({ done }: { done: Promise<unknown> }, count: number, fails = false) => {
  for (let at = 0; at < count; at += 1) {
    for (let tries = 0; tries < 60 && steps.length <= at; tries += 1) await settle();
    await act(async () => steps[at]!.done());
    await settle();
  }
  for (let tries = 0; tries < 60 && !films.length; tries += 1) await settle();
  await act(async () => {
    if (fails) films[0]!.end.reject(new Error('It broke.'));
    else films[0]!.end.resolve();
    await done;
  });
  await settle();
};
/** Each Cast opened in turn, as a person would: a Cast change puts the Shorts where they go. */
const openBoth = async () => {
  if (!root) await open('Short');
  for (const cast of ['mia', 'nora', 'mia']) await openCast('Short', cast);
};
const backOnShort = async () => {
  await leave();
  await open('Short');
};

for (const page of ['Short', 'Cut'] as const)
  describe(`A film cut on ${page}`, () => {
    it('keeps its lines on its Short when nothing else happens', async () => {
      seed();
      await open(page);
      await finish(await start(page), 3);
      assert.deepEqual(shortOf('mia'), { ...asItWas('mia'), read: LINES });
      assert.deepEqual(films[0]!.read, LINES);
      assert.deepEqual(notices(), []);
    });

    for (const how of ['open', 'left'] as const) {
      const when = how === 'open' ? 'with the page open' : 'after the page is left';

      it(`another Cast's Short opened ${when}: both stay as they were, on the server too`, async () => {
        seed();
        await open(page);
        const film = await start(page);
        await openNora(page, how);
        const before = structuredClone(loadSettingsCache());
        await finish(film, 3);
        assert.deepEqual(notices(), [LOST]);
        assert.deepEqual(films[0]!.read, LINES);
        await backOnShort();
        await openBoth();
        const stored = withMergedSettingsRecords(
          structuredClone(loadSettingsCache()) as never,
          before
        ) as ReturnType<typeof loadSettingsCache>;
        for (const from of [day(), stored.tools.day])
          for (const cast of ['mia', 'nora'])
            assert.deepEqual(shortOf(cast, from), asItWas(cast));
      });

      it(`another Cast without a Short opened ${when}: this one stays as it was`, async () => {
        seed({ nora: false });
        await open(page);
        const film = await start(page);
        await openNora(page, how);
        await finish(film, 3);
        await backOnShort();
        await openBoth();
        assert.deepEqual(shortOf('mia'), asItWas('mia'));
        assert.deepEqual(notices(), [LOST]);
      });

      it(`another Cast's Short opened ${when} as a still is widened: both stay as they were`, async () => {
        const stills = plan('mia').stills.map(({ slotId, status, promptId, imageUrl }) => ({
          ...{ slotId, status, promptId, imageUrl },
        }));
        saveToolSettings('day', { widescreenFilm: true, stills } as never);
        await open(page);
        const film = await start(page);
        await openNora(page, how);
        await finish(film, 3);
        await backOnShort();
        await openBoth();
        assert.deepEqual(shortOf('mia'), { ...asItWas('mia'), clips: none });
        assert.deepEqual(shortOf('nora'), asItWas('nora'));
        assert.deepEqual(films[0]!.shots, ids.map(id => `/mia-${id}.png-done`));
      });

      // (Cut plays a linked Short's script, and reads none of its lines.)
      for (const linked of page === 'Cut' ? [false] : [false, true])
        it(`a new Short of the same Cast ${when}${linked ? ', linked to its script' : ''}: no line of the old one`, async () => {
          seed();
          if (linked) link('mia');
          await open(page);
          const film = await start(page);
          if (how === 'left') await backOnShort();
          const fresh = {
            slots: plan('mia').slots.map(slot => ({
              ...slot,
              sceneHints: 'mia reads',
              narration: `new, ${slot.id}`,
            })),
            stills: ids.map(slotId => ({
              slotId,
              status: 'completed',
              promptId: `new-${slotId}`,
              imageUrl: `/new-${slotId}.png`,
            })),
          };
          await act(async () => {
            if (page === 'Cut' && how === 'open') saveToolSettings('day', fresh as never);
            else short.updateToolSettings(fresh as never);
          });
          await settle();
          const scripts = loadSceneScriptStore().scripts.map(({ id }) => id);
          await finish(film, 3);
          // (Longer than a Short waits before it goes into its script.)
          if (linked) await act(async () => void (await new Promise(done => setTimeout(done, 1_700))));
          assert.deepEqual(
            loadSceneScriptStore().scripts.map(({ id }) => id),
            scripts
          );
          assert.deepEqual(shortOf('mia'), {
            words: ids.map(() => 'mia reads'),
            stills: ids.map(id => `/new-${id}.png`),
            clips: none,
            read: none,
            wide: none,
          });
          assert.deepEqual(notices(), [
            "This Cast's Short has changed since, so 3 narration lines are only in the film.",
          ]);
        });
    }

    it('left and opened again: its lines are on it', async () => {
      seed();
      await open(page);
      const film = await start(page);
      await leave();
      await open(page);
      await finish(film, 3);
      assert.deepEqual(shortOf('mia'), { ...asItWas('mia'), read: LINES });
      assert.deepEqual(notices(), []);
    });

    it('a line with quotes and double spaces is kept, and not read again', async () => {
      const slots = plan('mia').slots.map((slot, at) =>
        at ? slot : { ...slot, narration: ' She said  “tea”,   then "more". ' }
      );
      seed({ over: { slots } });
      await open(page);
      await finish(await start(page), 1);
      assert.deepEqual(notices(), []);
      assert.equal(shortOf('mia')!.read[0], 'She said tea, then more.');
      await act(async () => {
        void (page === 'Cut' ? cut.cutFilm() : short.cutDayFilm());
      });
      for (let tries = 0; tries < 60 && films.length < 2; tries += 1) await settle();
      assert.equal(steps.length, 1);
      await act(async () => films[1]!.end.resolve());
      await settle();
    });

    for (const how of ['open', 'left'] as const)
      it(`its stored Short can't be read, page ${how}: nothing is written, and it is said`, async () => {
        seed();
        await open(page);
        const film = await start(page);
        if (how === 'left') await leave();
        window.localStorage.clear();
        resetBrowserStorageCache();
        await finish(film, 3);
        assert.equal(loadSettingsCache().tools.day, undefined);
        assert.deepEqual(notices(), [
          "This Cast's Short couldn't be updated just now, so 3 narration lines are only in the film.",
        ]);
      });

    for (const fails of [false, true])
      it(`one line only, and the film ${fails ? 'fails' : 'is made'}: it is said by its moment`, async () => {
        const slots = plan('mia').slots.map((slot, at) =>
          at ? slot : { ...slot, narration: LINES[at] }
        );
        seed({ over: { slots } });
        await open(page);
        const film = await start(page);
        await openNora(page, 'open');
        await finish(film, 1, fails);
        assert.deepEqual(notices(), [
          `This Cast's Short isn't open any more, so the narration for morning ${fails ? "wasn't kept" : 'is only in the film'}.`,
        ]);
      });

    it('the film fails: the lines not on their Short are lost, and it is said', async () => {
      seed();
      await open(page);
      const film = await start(page);
      await openNora(page, 'open');
      await finish(film, 3, true);
      assert.deepEqual(notices(), [
        "This Cast's Short isn't open any more, so 3 narration lines weren't kept.",
      ]);
    });
  });

for (const how of ['open', 'left'] as const)
  it(`Another Cast's Short opened as a close-up is widened, page ${how}: both stay as they were`, async () => {
    const [first, ...others] = plan('mia').stills;
    const angles = [{ kind: 'face', imageUrl: '/face.png', for: first!.imageUrl }];
    saveToolSettings('day', {
      widescreenFilm: true,
      stills: [{ ...first!, angles }, ...others],
    } as never);
    await open('Short');
    const film = await start('Short');
    await openNora('Short', how);
    await finish(film, 1);
    await backOnShort();
    await openBoth();
    for (const cast of ['mia', 'nora']) assert.deepEqual(shortOf(cast), asItWas(cast));
    assert.ok(films[0]!.shots.includes('/face.png-done'));
  });

/** A Short with stills only, the first one's wide picture made already. */
const widened = (name: string) => ({
  slots: plan(name).slots,
  stills: ids.map((slotId, at) => ({
    slotId,
    status: 'completed',
    promptId: `take-${name}-${slotId}`,
    imageUrl: `/${name}-${slotId}.png`,
    ...(at ? {} : { wideUrl: `/${name}-wide.png`, wideFor: `/${name}-${slotId}.png` }),
  })),
});
for (const other of ["another Cast's Short", 'a new Short of the same Cast'])
  for (const how of ['is still open', 'is opened again'])
    it(`A cut of a Short ${how} with ${other} on the board: its wide pictures go on none of it`, async () => {
      const [cast, name] = other.startsWith('a new') ? ['mia', 'new'] : ['nora', 'nora'];
      const own = widened('mia');
      own.stills = own.stills.map(({ slotId, status, promptId, imageUrl }) => ({
        ...{ slotId, status, promptId, imageUrl },
      }));
      saveToolSettings('day', {
        ...own,
        widescreenFilm: true,
        parkedDays: { nora: { ...widened('nora'), at: 1 } },
      } as never);
      await open('Cut');
      await act(async () => cut.saveVersion('Hers'));
      await settle();
      const versions = cut.versions;
      assert.equal(versions.length, 1);
      if (cast === 'nora') await openCast('Cut', 'nora');
      else await act(async () => saveToolSettings('day', widened('new') as never));
      await settle();
      if (how === 'is opened again') await act(async () => cut.openVersion(versions[0]!.id));
      await settle();
      const before = shortOf(cast);
      assert.deepEqual(before?.stills, ids.map(id => `/${name}-${id}.png`), 'on the board');
      const film = await start('Cut');
      await finish(film, 3);
      assert.deepEqual(steps.map(({ of }) => of), ids.map(id => `/mia-${id}.png`));
      assert.deepEqual(films[0]!.shots, ids.map(id => `/mia-${id}.png-done`));
      assert.deepEqual(shortOf(cast), before);
      assert.equal(day().stills?.[0]?.wideUrl, `/${name}-wide.png`);
      assert.deepEqual(notices(), []);
      // The next cut has them still, the page opened again too.
      await leave();
      await open('Cut');
      if (how === 'is opened again') await act(async () => cut.openVersion(versions[0]!.id));
      await act(async () => void cut.cutFilm());
      for (let tries = 0; tries < 60 && films.length < 2; tries += 1) await settle();
      assert.equal(steps.length, 3);
      await act(async () => films[1]!.end.resolve());
      await settle();
    });

for (const what of ['still', 'close-up'])
  for (const how of ['open', 'left'] as const)
    it(`A new Short of the same Cast as a ${what} is widened, page ${how}: it stays as it is`, async () => {
      const own = widened('mia');
      own.stills = own.stills.map(({ slotId, status, promptId, imageUrl }, at) => ({
        ...{ slotId, status, promptId, imageUrl },
        ...(what === 'close-up'
          ? {
              ...{ wideUrl: `${imageUrl}-done`, wideFor: imageUrl },
              angles: at ? [] : [{ kind: 'face', imageUrl: '/face.png', for: imageUrl }],
            }
          : {}),
      }));
      saveToolSettings('day', { ...own, widescreenFilm: true } as never);
      await open('Short');
      const film = await start('Short');
      if (how === 'left') await backOnShort();
      const fresh = widened('new');
      const angles = [{ kind: 'face', imageUrl: '/new-face.png', for: '/new-morning.png' }];
      fresh.stills = fresh.stills.map((still, at) => (at ? still : { ...still, angles }));
      await act(async () => short.updateToolSettings(fresh as never));
      await settle();
      const before = structuredClone(day().stills);
      // (With the new one on the page, the other stills' wide pictures aren't found on it.)
      await finish(film, what === 'still' || how === 'open' ? 3 : 1);
      assert.deepEqual(day().stills, before);
      assert.equal(day().stills?.[0]?.angles?.[0]?.imageUrl, '/new-face.png');
      assert.deepEqual(notices(), []);
      assert.ok(films[0]!.shots.includes(what === 'still' ? '/mia-night.png-done' : '/face.png-done'));
    });

it('Narration recorded in Cut, another Cast opened: theirs untouched, and it is said', async () => {
  seed();
  await open('Cut');
  let done!: Promise<unknown>;
  await act(async () => void (done = cut.recordDayNarration()));
  await openCast('Cut', 'nora');
  for (const at of ids.keys()) {
    await act(async () => steps[at]!.done());
    await settle();
  }
  await act(async () => void (await done));
  assert.deepEqual(shortOf('mia'), asItWas('mia'));
  assert.deepEqual(shortOf('nora'), asItWas('nora'));
  assert.deepEqual(notices(), [
    "This Cast's Short isn't open any more, so 3 narration lines weren't kept.",
  ]);
});

/** What the scripts and Scenes say, by Cast; a Short's own script is made from it. */
const written = () => ({
  scripts: loadSceneScriptStore().scripts.map(({ id, castId, source }) => ({ id, castId, source })),
  scenes: normalizeSavedScenes(loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).scenes).map(
    ({ id, castId, slot }) => ({ id, castId, words: slot.sceneHints })
  ),
});
const linkOf = (cast: string) =>
  (day().stillsCharacterId === cast ? day() : day().parkedDays?.[cast])?.shortLink?.scriptId;

for (const linked of [['mia'], ['nora'], ['mia', 'nora']])
  for (const page of ['Short', 'Cut'] as const)
    for (const how of ['open', 'left'] as const)
      it(`Linked to a script: ${linked.join(' and ')}. A film on ${page}, page ${how}: no script or Scene is made or changed`, async () => {
        seed();
        for (const cast of linked) link(cast);
        const before = written();
        const links = { mia: linkOf('mia'), nora: linkOf('nora') };
        await open(page);
        const film = await (page === 'Cut' && linked.includes('mia')
          ? // (Cut plays a linked Short's script, and reads none of its lines.)
            start(page, 0)
          : start(page));
        await openNora(page, how);
        await finish(film, page === 'Cut' && linked.includes('mia') ? 0 : 3);
        await leave();
        for (const cast of ['mia', 'nora']) {
          activate(cast);
          await open('Short');
          // (Longer than a Short waits before it goes into its script.)
          await act(async () => void (await new Promise(done => setTimeout(done, 1_700))));
          await leave();
          writeBoardIntoShort();
          writeParkedBoardsIntoShorts();
        }
        const own = (all: ReturnType<typeof written>) => ({
          scripts: all.scripts.filter(({ castId }) => linked.includes(castId)),
          scenes: all.scenes.filter(({ castId }) => linked.includes(castId)),
        });
        assert.deepEqual(own(written()), own(before));
        for (const cast of ['mia', 'nora']) {
          assert.deepEqual(shortOf(cast), asItWas(cast));
          if (linked.includes(cast)) assert.equal(linkOf(cast), links[cast as 'mia']);
        }
      });
