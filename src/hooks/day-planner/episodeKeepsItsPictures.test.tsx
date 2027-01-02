/**
 * A film cut from the Short, finished after another Cast was opened: the season's episode keeps
 * the pictures it was started with. The real Short and Cut hooks, run by React on a page with no
 * elements; only the encoder and the server's answers are stand-ins.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement } from 'react';
import * as realAssemble from '../../lib/film/character-film-assemble-lazy';
import * as realNarration from '../../lib/film/narration-client';
import {
  createBlankCharacter,
  getCharacter,
  removeCharacter,
  restoreCharacterRecord,
  saveCharacters,
} from '../../lib/character/os';
import { clearSystemTrayMessages } from '../../lib/app/system-tray-messages';
import { saveComfyGallery } from '../../lib/gallery/comfyui-gallery';
import type { ComfyGalleryEntry } from '../../lib/gallery/comfyui-gallery-entry';
import { loadPlaySeriesStore } from '../../lib/play/series';
import { DEFAULT_DAY_TOOL_CACHE, type DayToolCache } from '../../lib/play/settings';
import {
  loadSettingsCache,
  loadToolSettings,
  saveSharedSettings,
  saveToolSettings,
} from '../../lib/settings/cache';
import { resetBrowserStorageCache } from '../../lib/storage/browser-storage';

mock.module('next/navigation', {
  namedExports: {
    useRouter: () => ({ push() {}, replace() {}, prefetch() {} }),
    usePathname: () => '/day',
    useSearchParams: () => new URLSearchParams(),
  },
});
/** The films being made, each held back until the test ends it. */
type Film = {
  cast: string;
  shots: string[];
  /** The narration each shot plays. */
  says: Array<string | undefined>;
  end: PromiseWithResolvers<void>;
};
let films: Film[] = [];
/** Whether the studio could keep the film. */
let keeps = true;
let stamped: string[] = [];
mock.module('../../lib/film/character-film-assemble-lazy', {
  namedExports: {
    ...realAssemble,
    downloadFilmBlob: () => {},
    assembleAndStampFilm: async (input: {
      characterId: string;
      shots: { url: string; narrationUrl?: string }[];
    }) => {
      const number = films.length + 1;
      const end = Promise.withResolvers<void>();
      const { characterId: cast, shots } = input;
      const says = shots.map(shot => shot.narrationUrl);
      films.push({ cast, shots: shots.map(shot => shot.url), says, end });
      const kept = keeps ? { persisted: true, entryId: `film-${number}` } : { persisted: false };
      await end.promise;
      return { blob: new Blob(['x']), filename: `film-${number}.mp4`, cutNotes: [], ...kept };
    },
    stampAssembledFilm: async (input: { characterId: string; filename: string }) => {
      stamped.push(`${input.filename} on ${input.characterId}`);
      return { persisted: true, entryId: 'stamped' };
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
function ShortPage() {
  showShort(useShort('day'));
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
/** A still as the Gallery lists it. */
const entryOf = (cast: string, id: string, over: Partial<ComfyGalleryEntry> = {}) =>
  ({
    id: `entry-${cast}-${id}`,
    promptId: `take-${cast}-${id}`,
    prompt: '',
    status: 'completed',
    queuedAt: 1,
    completedAt: 2,
    images: [],
    imageUrl: `/${cast}-${id}.png`,
    ...over,
  }) as unknown as ComfyGalleryEntry;
const clipsOf = (cast: string) => ids.map(id => `/${cast}-${id}.mp4`);
/** An episode as it should be: its own Cast's poster, stills, clips and words, in order. */
const episodeOf = (cast: string, film: string) => ({
  cast,
  film,
  poster: `/${cast}-morning.png`,
  stills: ids.map(id => `/${cast}-${id}.png`),
  clips: clipsOf(cast),
  words: ids.map(() => `${cast} makes tea`),
  beats: ids.map(() => `${cast} makes tea`),
});
const episodes = () =>
  loadPlaySeriesStore().series.flatMap(season =>
    season.episodes.map(episode => ({
      cast: season.characterId,
      film: episode.galleryEntryId,
      poster: episode.posterUrl,
      stills: episode.day?.stills?.map(still => still.imageUrl),
      clips: episode.day?.stills?.map(still => still.clipUrl),
      words: episode.day?.slots?.map(slot => slot.sceneHints),
      beats: episode.beats,
    }))
  );
const day = () => loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE);

const activate = (id: string) =>
  saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId: id });
const openCast = async (page: Page, id: string) => {
  await act(async () =>
    page === 'Cut' ? activate(id) : short.updateShared({ activeCharacterId: id })
  );
  await settle();
};
/** Presses Cut film and waits until it is being encoded; `end` lets the encoder finish. */
async function cutFilm(page: Page, pressed: () => void = () => undefined) {
  const index = films.length;
  let done!: Promise<unknown>;
  await act(async () => {
    done = page === 'Cut' ? cut.cutFilm() : short.cutDayFilm();
    pressed();
  });
  for (let tries = 0; tries < 60 && films.length === index; tries += 1) await settle();
  assert.equal(films.length, index + 1, 'being encoded');
  return async () => {
    await act(async () => {
      films[index]!.end.resolve();
      await done;
    });
    await settle();
  };
}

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
  stamped = [];
  keeps = true;
  clearSystemTrayMessages();
  saveComfyGallery(['mia', 'nora'].flatMap(cast => ids.map(id => entryOf(cast, id))));
  saveCharacters(['mia', 'nora'].map(id => ({ ...createBlankCharacter(id), id })));
  activate('mia');
  saveToolSettings('day', {
    ...DEFAULT_DAY_TOOL_CACHE,
    ...plan('mia'),
    stillsCharacterId: 'mia',
    parkedDays: { nora: { ...plan('nora'), at: 1 } },
  } as unknown as DayToolCache);
});
after(leave);

const same = (film: string) => assert.equal(JSON.stringify(episodes()), JSON.stringify([episodeOf('mia', film)]));
for (const page of ['Short', 'Cut'] as const)
  describe(`A film cut on ${page}`, () => {
    it('control: nothing else happens', async () => {
      await open(page);
      const end = await cutFilm(page);
      await end();
      same('film-1');
    });
    it('another Cast is opened while it is made', async () => {
      await open(page);
      const end = await cutFilm(page);
      assert.equal(films.length, 1);
      await openCast(page, 'nora');
      assert.equal(day().stills?.[0]?.imageUrl, '/nora-morning.png');
      await end();
      same('film-1');
    });
    it('another Cast is opened and the page is left', async () => {
      await open(page);
      const end = await cutFilm(page);
      await openCast(page, 'nora');
      await leave();
      await end();
      same('film-1');
    });
    it('a new still is made meanwhile', async () => {
      await open(page);
      const end = await cutFilm(page);
      const stills = day().stills!.map((still, index) =>
        index ? still : { ...still, promptId: 'newer', imageUrl: '/newer.png' }
      );
      await act(async () => saveToolSettings('day', { stills } as never));
      await settle();
      await end();
      same('film-1');
    });
    it('a new still is made while the film is prepared: film and episode both have the old one', async () => {
      await open(page);
      const end = await cutFilm(page, () => {
        const stills = day().stills!.map((still, index) =>
          index
            ? still
            : { ...still, promptId: 'newer', imageUrl: '/newer.png', clipUrl: '/newer.mp4' }
        );
        saveToolSettings('day', { stills } as never);
      });
      await end();
      assert.deepEqual(films[0]!.shots, clipsOf('mia'));
      same('film-1');
    });
    for (const other of [false, true])
      it(`its Cast is removed meanwhile${other ? ', another one open' : ''}: kept in their season, and said`, async () => {
        await open(page);
        const end = await cutFilm(page);
        if (other) await openCast(page, 'nora');
        const mia = getCharacter('mia')!;
        await act(async () => void removeCharacter('mia'));
        await end();
        same('film-1');
        assert.match(
          (page === 'Cut' ? cut.status : short.filmStatus) ?? '',
          /^Saved film-1\.mp4\. mia was removed while it was made; the film is in the Gallery\./
        );
        if (page === 'Short') assert.equal(short.filmNeedsCast, false);
        await act(async () => void restoreCharacterRecord(mia));
        assert.equal(getCharacter('mia')?.name, 'mia');
        same('film-1');
      });
  });
