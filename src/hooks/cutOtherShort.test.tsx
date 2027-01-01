/**
 * A cut with the pictures of a Short that isn't open (#852): Cut says so and asks before every film,
 * before anything is recorded, widened or stored. How it tells: cut-other-short.test.ts.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement, memo, useMemo } from 'react';
import { saveCharacters } from '../lib/character/os';
import { applySceneScriptsPatch } from '../lib/day/scene-script-store-client';
import { applyCutShotEdits, type CutShotEdits } from '../lib/film/cut-plan';
import { DEFAULT_CUT_TOOL_CACHE } from '../lib/film/cut-room';
import { saveComfyGallery } from '../lib/gallery/comfyui-gallery';
import { savePlaySeriesStore } from '../lib/play/series';
import { DEFAULT_DAY_TOOL_CACHE } from '../lib/play/settings';
import { loadSettingsCache, loadToolSettings, saveSharedSettings, saveToolSettings } from '../lib/settings/cache';
import { resetBrowserStorageCache } from '../lib/storage/browser-storage';

/** What Cut hands over to be made into a film. */
type Asked = { characterId?: string; shots: Array<Record<string, unknown>> };
const asked: Asked[] = [];
type Question = { title: string; body: string; confirmLabel: string; testId: string };
const questions: Question[] = [];
let answer = false;
/** Holds the answer back. */
let waits: Promise<void> | undefined;
const requests: string[] = [];

const MOMENTS = ['morning', 'afternoon'];
/** A Short by its letter; `narrated`: lines to be read aloud as the film is made. */
const short = (name: string, narrated = false) => ({
  slots: MOMENTS.map(id => ({ id, label: id, sceneHints: `${name} at ${id}`, line: `${name} says ${id}`, ...(narrated ? { narration: `${name} tells of ${id}` } : {}) })),
  stills: MOMENTS.map(id => ({ slotId: id, status: 'completed', promptId: `${name}-${id}`, imageUrl: `/${name}-${id}.png` })),
});
const pinsOfA: CutShotEdits = {
  shots: Object.fromEntries(MOMENTS.map(id => [`day:${id}`, { pin: { url: `/A-${id}.png`, kind: 'still' as const, entryId: `A-${id}`, title: id, at: 1 } }])),
};
const link = (name: string, castId = 'cast-a') => ({ castId, scriptId: `script-${name}`, fingerprint: 'x', syncedAt: 1 });
/** A linked Short's script and Shots, as Short makes them. */
const linked = (name: string, castId = 'cast-a') => {
  const { slots } = short(name);
  const scriptId = `script-${name}`;
  return {
    script: {
      id: scriptId, castId, name, source: 'INT. ROOM - DAY\n\nA lamp.', createdAt: 1, updatedAt: 1,
      shots: slots.map(slot => ({ id: `k-${name}-${slot.id}`, sceneId: slot.id, purpose: 'action', framing: 'full', who: [], seconds: 3, madeSceneId: `${name}-${slot.id}` })),
    },
    scenes: slots.map(slot => ({
      id: `${name}-${slot.id}`, castId, name: slot.id, slot, fromDaySlot: slot.id, fromScript: { scriptId, sceneId: slot.id, shotId: `k-${name}-${slot.id}` },
      takes: [{ id: `${name}-${slot.id}`, promptId: `${name}-${slot.id}`, imageUrl: `/${name}-${slot.id}.png`, at: 1 }], keptTakeId: `${name}-${slot.id}`, createdAt: 1, updatedAt: 1,
    })),
  };
};

type Hook = typeof import('./useCutRoom').useCutRoom;
let useCut: Hook;
let useAutopilot: typeof import('../components/cut/useCutAutopilot').useCutAutopilot;
let createRoot: typeof import('react-dom/client').createRoot;
let root: ReturnType<typeof createRoot> | null = null;
let page: ReturnType<Hook>;
const show = (vm: ReturnType<Hook>) => void (page = vm);
/** What the page was opened with, and what the autopilot says. */
let query = '';
let autopilot: string | null = null;
const feelingOf = () => '';
const note = (value: string | null) => void (autopilot = value);
function Probe() {
  const vm = useCut();
  show(vm);
  // (The monitor lays the cut out anew when its options change.)
  const loaded = useMemo(() => ({ timeline: { items: [] }, shots: [], keys: [], of: vm.options }) as never, [vm.options]);
  note(useAutopilot({ vm, loaded, feelingOf }));
  return null;
}
const pause = (ms: number) => act(async () => void (await new Promise(done => setTimeout(done, ms))));
async function openCut() {
  const container = Object.assign(new EventTarget(), {
    nodeType: 1,
    nodeName: 'DIV',
    tagName: 'DIV',
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    ownerDocument: document,
  });
  root = createRoot(container as never);
  await act(async () => root!.render(createElement(Probe)));
  await pause(20);
  assert.equal(page.mounted, true);
}
async function leave() {
  await act(async () => root?.unmount());
  root = null;
}

before(async () => {
  mock.module('next/navigation', {
    namedExports: {
      useRouter: () => ({ push() {}, replace() {}, prefetch() {} }),
      usePathname: () => '/cut',
      useSearchParams: () => new URLSearchParams(query),
    },
  });
  // What a Cast change does to the stored Short, as the app has it.
  await import('../lib/play/features');
  const { default: Dialog, ...dialog } = await import('../components/ui/ConfirmDialog');
  const confirmAction = async (question: Question) => {
    questions.push(question);
    await waits;
    return answer;
  };
  mock.module('../components/ui/ConfirmDialog', { defaultExport: memo(Dialog), namedExports: { ...dialog, confirmAction } });
  mock.module('../lib/film/character-film-assemble-lazy', {
    namedExports: {
      ...(await import('../lib/film/character-film-assemble-lazy')),
      assembleAndStampFilm: async (input: Asked) => {
        asked.push(JSON.parse(JSON.stringify(input)));
        throw new Error('Not made in this test.');
      },
      queueCutFilmRender: async (input: Asked) => void asked.push(JSON.parse(JSON.stringify(input))),
    },
  });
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
    location: { pathname: '/cut', search: '', href: 'http://localhost/cut' },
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
    documentElement: { style: {}, dataset: {} },
    createElement: () => ({ style: {}, setAttribute() {}, removeAttribute() {}, appendChild() {}, load() {}, getContext: () => null }),
  });
  Object.assign(view, { window: view, document: doc });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: view });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, BroadcastChannel: undefined });
  globalThis.fetch = (async (url: string) => {
    requests.push(String(url));
    return new Response('{}');
  }) as typeof fetch;
  ({ createRoot } = await import('react-dom/client'));
  useCut = (await import('./useCutRoom')).useCutRoom;
  useAutopilot = (await import('../components/cut/useCutAutopilot')).useCutAutopilot;
});

const episodeOfA = () =>
  savePlaySeriesStore({
    version: 1,
    series: [{ id: 's', characterId: 'cast-a', title: 'Ada · Season 1', createdAt: 1, updatedAt: 1, episodes: [{ id: 'e', cutAt: 1, filename: 'a.mp4', day: short('A') as never }] }],
  });
const openShort = (day: object) => saveToolSettings('day', { ...DEFAULT_DAY_TOOL_CACHE, stillsCharacterId: 'cast-a', ...day } as never);
const saveLinked = (...shorts: Array<ReturnType<typeof linked>>) => {
  applySceneScriptsPatch({ scripts: shorts.map(one => one.script) } as never);
  saveToolSettings('scene', { scenes: shorts.flatMap(one => one.scenes) } as never);
};
/** `scriptsModel: 2`: a cut of a release that plays Shorts as scripts. */
const saveCut = (more: object = {}) =>
  saveToolSettings('cut', { sources: ['day'], scriptsModel: 2, editedAt: 1_000, options: { titles: false, shotEdits: pinsOfA }, ...more } as never);
const stored = () => JSON.stringify([loadToolSettings('cut', DEFAULT_CUT_TOOL_CACHE), loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE)]);

beforeEach(async () => {
  await leave();
  window.localStorage.clear();
  resetBrowserStorageCache();
  applySceneScriptsPatch({ scripts: [] } as never);
  saveToolSettings('scene', { scenes: [] } as never);
  asked.length = questions.length = 0;
  answer = false;
  waits = undefined;
  query = '';
  saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId: 'cast-a' });
  saveCharacters([{ id: 'cast-a', name: 'Ada' }, { id: 'cast-b', name: 'Bo' }] as never);
});
after(leave);

/** What is said above the list. */
const said = () => {
  const { otherWords, missing, nothingPlays } = page.shortCheck;
  return JSON.parse(JSON.stringify({ otherWords, missing, nothingPlays }));
};
const ANOTHER = (name: string) => `Some pictures in this cut are from another Short, ${name}. The words and voices are from the Short that is open now.`;
const EPISODE = ANOTHER('Ada · Season 1, episode 1');
const WOULD = 'The film would show those, not the ones of the Short that is open. The words and voices would be the open Short’s.';
const ASKS = `Some pictures in this cut are from another Short, Ada · Season 1, episode 1. ${WOULD}`;

describe('a cut with another Short’s pictures says so', () => {
  it('an unlinked Short on the board', async () => {
    episodeOfA();
    openShort(short('B'));
    saveCut();
    await openCut();
    assert.deepEqual(said(), { otherWords: EPISODE });
  });

  it('a linked one, in a cut of now and one from before Shorts were scripts', async () => {
    for (const scriptsModel of [2, undefined]) {
      episodeOfA();
      saveLinked(linked('B'));
      openShort({ ...short('B'), shortLink: link('B') });
      saveCut({ scriptsModel });
      await openCut();
      assert.ok(page.shots.length >= 2);
      assert.deepEqual(said(), { otherWords: EPISODE }, String(scriptsModel));
      await leave();
    }
  });

  it('a linked one, after the cut was edited: said and asked as before', async () => {
    episodeOfA();
    saveLinked(linked('B'));
    openShort({ ...short('B'), shortLink: link('B') });
    saveCut();
    await openCut();
    await act(async () => page.setOptions({ ...page.options, titles: true }));
    const kept = loadToolSettings('cut', DEFAULT_CUT_TOOL_CACHE).options?.shotEdits?.shots;
    assert.deepEqual(Object.keys(kept ?? {}), ['scenes:B-morning', 'scenes:B-afternoon']);
    assert.deepEqual(said(), { otherWords: EPISODE });
    await act(async () => page.cutFilm());
    await pause(20);
    assert.deepEqual([questions.length, asked.length], [1, 0]);
  });

  it('another Cast’s Short on the board, linked or not; this Cast’s is the one put away', async () => {
    for (const shortLink of [undefined, link('B', 'cast-b')]) {
      if (shortLink) saveLinked(linked('B', 'cast-b'));
      openShort({ ...short('B'), stillsCharacterId: 'cast-b', shortLink, parkedDays: { 'cast-a': { ...short('A'), at: 1 } } });
      saveCut();
      await openCut();
      assert.deepEqual(said(), { otherWords: ANOTHER('Ada’s Short') });
      await leave();
    }
  });

  it('another Cast’s Short with the same words: said, whichever way the record is kept', async () => {
    const kept = { ...short('A'), at: 1 };
    const sameWords = { ...short('B'), slots: short('A').slots, stillsCharacterId: 'cast-b' };
    const ways: Array<[string, object]> = [
      ['Ada · Season 1, episode 1', {}],
      ['Ada’s Short', { parkedDays: { 'cast-a': kept } }],
      ['the Short kept aside', { setAsideDay: { ...kept, castId: 'cast-a', reason: 'A reason' } }],
      // One picture the same in both.
      ['Ada’s Short', { parkedDays: { 'cast-a': kept }, stills: [short('A').stills[0], short('B').stills[1]] }],
    ];
    for (const [name, more] of ways) {
      savePlaySeriesStore({ version: 1, series: [] });
      if (name.includes('episode')) episodeOfA();
      openShort({ ...sameWords, parkedDays: undefined, setAsideDay: undefined, ...more });
      saveCut();
      await openCut();
      assert.deepEqual(said(), { otherWords: ANOTHER(name) }, name);
      await leave();
    }
  });
  it('one kept aside, linked: known by its Shots', async () => {
    saveLinked(linked('A'), linked('B'));
    const aside = { ...short('A'), stills: [], shortLink: link('A'), ownLink: true, castId: 'cast-a', reason: 'A reason', at: 1 };
    openShort({ ...short('B'), shortLink: link('B'), setAsideDay: aside });
    saveCut();
    await openCut();
    assert.deepEqual(said(), { otherWords: ANOTHER('the Short kept aside') });
  });

  it('nothing with its own Short open, also after new stills or linked', async () => {
    episodeOfA();
    for (const day of [
      short('A'),
      { ...short('A'), stills: short('A').stills.map(one => ({ ...one, promptId: `new-${one.slotId}`, imageUrl: `/new-${one.slotId}.png` })) },
    ]) {
      openShort(day);
      saveCut();
      await openCut();
      assert.deepEqual(said(), {});
      answer = true;
      await act(async () => page.cutFilm());
      await pause(20);
      assert.equal(questions.length, 0);
      assert.equal(asked.length, 1);
      asked.length = 0;
      await leave();
    }
    saveLinked(linked('A'));
    openShort({ ...short('A'), shortLink: link('A') });
    saveCut();
    await openCut();
    assert.deepEqual(said(), {});
  });
});

describe('it asks before every film', () => {
  const open = async (narrated = true) => {
    episodeOfA();
    openShort(short('B', narrated));
    saveCut();
    await openCut();
    await pause(450);
    requests.length = 0;
  };
  const ways: Array<[string, () => unknown, boolean]> = [
    ['Cut film', () => page.cutFilm(), true],
    ['the problems dialog', () => page.resolveProblems('cut-anyway'), true],
    ['a part', () => page.cutPart({ fromSec: 0, toSec: 2 } as never), false],
    ['the master', () => page.cutMaster(), false],
    ['the queue', () => page.enqueueRender({ label: 'For later' }), false],
  ];
  for (const [name, make, episode] of ways) {
    it(`${name}: Don’t make it starts, records and stores nothing`, async () => {
      await open();
      const before = stored();
      await act(async () => void (await make()));
      await pause(20);
      assert.equal(questions.length, 1);
      const [title, yes] = name === 'the queue' ? ['Queue the film with these pictures?', 'Queue it with these'] : ['Make the film with these pictures?', 'Make it with these'];
      assert.deepEqual([questions[0]!.title, questions[0]!.confirmLabel], [title, yes]);
      assert.equal(questions[0]!.body, episode ? `${ASKS}\n\nSeasons will list it as an episode of the open Short.` : ASKS);
      assert.deepEqual([asked.length, page.assembling, stored()], [0, false, before]);
      assert.deepEqual(requests.filter(url => !/check|media|\.png/.test(url)), []);
    });
    it(`${name}: yes goes on, isn’t asked again for the same film, and is once a picture changed`, async () => {
      await open(false);
      answer = true;
      const again = async () => {
        await act(async () => void (await make()));
        await pause(20);
        return [questions.length, asked.length];
      };
      assert.deepEqual(await again(), [1, 1]);
      assert.deepEqual(await again(), [1, 2]);
      const pins = { shots: { ...pinsOfA.shots, 'day:morning': { pin: { ...pinsOfA.shots!['day:morning']!.pin!, url: '/A-morning-2.png' } } } };
      await act(async () => page.setOptions({ ...page.options, shotEdits: pins as never }));
      assert.deepEqual(await again(), [2, 3]);
    });
  }

  it('no question when the other Short’s shots are left out in the problems dialog; one when another is', async () => {
    for (const [flagged, asks] of [['A-morning', 0], ['B-afternoon', 1]] as const) {
      episodeOfA();
      openShort(short('B'));
      saveCut({ options: { titles: false, shotEdits: { shots: { 'day:morning': pinsOfA.shots!['day:morning'] } } } });
      saveComfyGallery([
        { id: flagged, promptId: flagged, status: 'completed', queuedAt: 1, prompt: '', tool: 'day', playChecks: { poseMiss: true } },
      ] as never);
      await openCut();
      assert.deepEqual(said(), { otherWords: EPISODE });
      await act(async () => page.cutFilm());
      await pause(20);
      assert.equal(page.problems?.length, 1, flagged);
      await act(async () => void (await page.resolveProblems('leave-out')));
      await pause(20);
      assert.deepEqual([questions.length, asked.length], [asks, 1 - asks], flagged);
      questions.length = asked.length = 0;
      await leave();
    }
    saveComfyGallery([]);
  });

  it('after a no it asks again', async () => {
    await open(false);
    for (const count of [1, 2]) {
      await act(async () => page.cutFilm());
      await pause(20);
      assert.deepEqual([questions.length, asked.length], [count, 0]);
    }
  });

  it('one edited shot, the same Cast’s, and no record of the old Short: a later film asks as well', async () => {
    openShort(short('B'));
    const { 'day:morning': morning } = pinsOfA.shots!;
    saveCut({ options: { titles: false, shotEdits: { shots: { 'day:morning': morning } } } });
    answer = true;
    for (const count of [1, 2]) {
      await openCut();
      await act(async () => page.cutFilm());
      await pause(450);
      assert.deepEqual([questions.length, asked.length], [count, count]);
      assert.deepEqual(asked.at(-1)!.shots.map(shot => shot.url), ['/A-morning.png', '/B-afternoon.png']);
      // The cut is as it was: its own picture kept, the open Short's not among them.
      const kept = loadToolSettings('cut', DEFAULT_CUT_TOOL_CACHE).options?.shotEdits?.shots;
      assert.deepEqual(Object.entries(kept ?? {}).map(([key, edit]) => [key, edit?.pin?.url]), [['day:morning', '/A-morning.png']]);
      await leave();
    }
  });

  it('a cut of the open Short’s own pictures keeps them all, as before', async () => {
    openShort(short('A'));
    const { 'day:morning': morning } = pinsOfA.shots!;
    saveCut({ options: { titles: false, shotEdits: { shots: { 'day:morning': morning } } } });
    await openCut();
    await act(async () => page.cutFilm());
    await pause(20);
    assert.deepEqual([questions.length, asked.length], [0, 1]);
    assert.deepEqual(Object.keys(page.options.shotEdits?.shots ?? {}), ['day:morning', 'day:afternoon']);
  });

  for (const linkedB of [false, true]) {
    const other = () => ({ ...short('B'), ...(linkedB ? { shortLink: link('B') } : {}) });
    const its = linkedB ? 'with a script too' : 'without one';
    it(`a cut of a Short with a script, another opened ${its}: nothing mixes`, async () => {
      saveLinked(linked('A'), ...(linkedB ? [linked('B')] : []));
      openShort({ ...short('A'), shortLink: link('A') });
      saveCut({ options: { titles: false } });
      const pictures = async () => {
        await openCut();
        await act(async () => page.cutFilm());
        await pause(450);
        assert.deepEqual([said(), questions.length], [{}, 0]);
        await leave();
        return asked.splice(0).flatMap(film => film.shots.map(shot => [shot.url, shot.caption]));
      };
      const film = (name: string) => MOMENTS.map(id => [`/${name}-${id}.png`, `${name} at ${id}`]);
      assert.deepEqual(await pictures(), film('A'));
      openShort(other());
      // (Cut goes to the open Short's script, where it has one.)
      assert.deepEqual(await pictures(), film(linkedB ? 'B' : 'A'));
    });
  }

  it('a cut of a Short without a script, one with a script opened: it asks', async () => {
    openShort(short('A'));
    saveCut({ options: { titles: false } });
    await openCut();
    await act(async () => page.cutFilm());
    await pause(450);
    assert.deepEqual([questions.length, asked.length], [0, 1]);
    await leave();
    saveLinked(linked('B'));
    openShort({ ...short('B'), shortLink: link('B') });
    await openCut();
    await act(async () => page.cutFilm());
    await pause(20);
    assert.deepEqual([questions.length, asked.length], [1, 1]);
  });

  it('asked for one Cast’s cut, another Cast opened, then yes: the film is the one asked about', async () => {
    episodeOfA();
    openShort({ ...short('B'), parkedDays: { 'cast-b': { ...short('C'), at: 1 } } });
    saveCut({ options: { titles: false, previouslyOn: false, shotEdits: pinsOfA } });
    await openCut();
    const held = Promise.withResolvers<void>();
    waits = held.promise;
    answer = true;
    let done!: Promise<unknown>;
    await act(async () => void (done = page.cutFilm()));
    await pause(20);
    assert.deepEqual([questions.length, asked.length], [1, 0]);
    const kept = JSON.stringify(loadToolSettings('cut', DEFAULT_CUT_TOOL_CACHE).options?.shotEdits);
    await act(async () => saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId: 'cast-b' }));
    await pause(20);
    assert.deepEqual(page.dayStills.slice(0, 2).map(still => still.imageUrl), ['/C-morning.png', '/C-afternoon.png']);
    await act(async () => {
      held.resolve();
      await done;
    });
    await pause(450);
    assert.deepEqual(asked.map(film => film.shots.map(shot => shot.url)), [['/A-morning.png', '/A-afternoon.png']]);
    assert.equal(asked[0]!.characterId, 'cast-a');
    // The yes was to that film alone, and nothing of it is kept on the cut that is open now.
    assert.equal(JSON.stringify(loadToolSettings('cut', DEFAULT_CUT_TOOL_CACHE).options?.shotEdits), kept);
    await act(async () => page.cutFilm());
    await pause(20);
    assert.equal(questions.length, 2);
  });

  it('the autopilot, with nobody there: no question, no film, and it says why', async () => {
    query = 'autocut=1';
    await open(false);
    assert.deepEqual([questions.length, asked.length], [0, 0]);
    assert.equal(autopilot, `Autopilot: the film isn’t made. ${EPISODE} Press Cut film to decide.`);
    // Nothing goes on by itself later, and the cut's own picture is kept.
    await pause(450);
    assert.deepEqual([questions.length, asked.length], [0, 0]);
    assert.equal(page.options.shotEdits?.shots?.['day:morning']?.pin?.url, '/A-morning.png');
    answer = true;
    await act(async () => page.cutFilm());
    await pause(20);
    assert.deepEqual([questions.length, asked.length], [1, 1]);
  });

  it('the autopilot with the open Short’s own pictures makes its film', async () => {
    query = 'autocut=1';
    openShort(short('A'));
    saveCut();
    await openCut();
    await pause(450);
    assert.deepEqual([questions.length, asked.length], [0, 1]);
  });

  it('Export for an editor asks its own question', async () => {
    await open();
    let goes: boolean | undefined;
    await act(async () => void (goes = await page.askAboutShort('editor')));
    assert.equal(goes, false);
    assert.equal(questions[0]!.confirmLabel, 'Export with these');
  });

  it('nothing can play with its own Short open: not told to open that Short', async () => {
    saveLinked(linked('A'));
    openShort({ ...short('A'), shortLink: link('A') });
    saveCut({ castScripts: { 'cast-a': { scripts: [], loose: false } } });
    await openCut();
    assert.equal(page.shots.length, 0);
    assert.equal(page.shortCheck.nothingPlays, undefined);
    assert.equal(page.shortCheck.otherWords, undefined);
  });

  it('nothing can play: only the message, no question', async () => {
    episodeOfA();
    saveLinked(linked('B'));
    openShort({ ...short('B'), shortLink: link('B') });
    saveCut({ castScripts: { 'cast-a': { scripts: [], loose: false } } });
    await openCut();
    const words = 'None of this cut’s shots can play with the Short that is open. Open the Short it was made from, or use the open Short’s pictures.';
    assert.deepEqual(said(), { nothingPlays: words });
    await act(async () => void (await page.cutMaster()));
    assert.equal(page.error, words);
    // After an edit too: its shots go by their Scenes' keys then.
    await act(async () => page.setOptions({ ...page.options, titles: true }));
    const kept = loadToolSettings('cut', DEFAULT_CUT_TOOL_CACHE).options?.shotEdits?.shots;
    assert.deepEqual(Object.keys(kept ?? {}), ['scenes:B-morning', 'scenes:B-afternoon']);
    assert.deepEqual(said(), { nothingPlays: words });
    assert.equal(questions.length, 0);
  });
});

describe('the ways out', () => {
  const edits = () => page.options.shotEdits?.shots ?? {};
  const urls = () => applyCutShotEdits(page.shots, page.options.shotEdits).map(shot => shot.url);
  const versions = [{ id: 'v', name: 'v', savedAt: 1, sources: ['day'], scriptsModel: 2, options: { shotEdits: pinsOfA } }];
  const use = () => act(async () => void (await page.useOpenShortPictures()));

  for (const isLinked of [false, true])
    it(`Use the open Short’s pictures, ${isLinked ? 'linked' : 'not linked'}: one step, versions as they were`, async () => {
      episodeOfA();
      if (isLinked) saveLinked(linked('B'));
      openShort({ ...short('B'), ...(isLinked ? { shortLink: link('B') } : {}) });
      const night = { holdSec: 4, pin: { ...pinsOfA.shots!['day:morning']!.pin!, url: '/A-night.png', entryId: 'A-night', title: 'Night' } };
      saveCut({ versions, options: { titles: false, shotEdits: { shots: { ...pinsOfA.shots, 'day:morning': { ...pinsOfA.shots!['day:morning'], holdSec: 6 }, 'day:night': night } } } });
      await openCut();
      assert.match(page.shortCheck.missing!, /^1 shot .*: Night\.$/);
      const [before, was] = [edits(), urls()];
      const kept = JSON.stringify(loadToolSettings('cut', DEFAULT_CUT_TOOL_CACHE).versions);
      await use();
      assert.deepEqual(urls(), ['/B-morning.png', '/B-afternoon.png']);
      assert.deepEqual(said(), {});
      assert.equal(page.status, '2 shots use the open Short’s pictures now. Ctrl+Z puts them back.');
      const [morning] = page.shots;
      assert.equal(edits()[morning!.key]!.holdSec, 6);
      assert.equal(page.pinStates[morning!.key]!.state === 'pinned' && 'earlier' in page.pinStates[morning!.key]!, true, 'Back to the earlier take');
      assert.deepEqual(Object.values(edits()).filter(edit => edit.pin?.title === 'Night'), []);
      assert.equal(JSON.stringify(loadToolSettings('cut', DEFAULT_CUT_TOOL_CACHE).versions), kept);
      await act(async () => page.undo());
      assert.deepEqual([edits(), urls()], [before, was]);
      assert.match(said().otherWords, /another Short/);
      assert.equal(page.canUndo, false);
    });

  it('when nothing can play: the open Short comes into the cut; Undo and Redo take it out and in', async () => {
    saveLinked(linked('B'));
    openShort({ ...short('B'), shortLink: link('B') });
    saveCut({ castScripts: { 'cast-a': { scripts: [], loose: false } } });
    await openCut();
    const before = edits();
    await use();
    assert.deepEqual(urls(), ['/B-morning.png', '/B-afternoon.png']);
    assert.deepEqual(said(), {});
    assert.match(page.status!, /^2 shots use/);
    await act(async () => page.undo());
    assert.deepEqual([edits(), page.shots.length], [before, 0]);
    assert.match(said().nothingPlays, /^None of this cut’s shots/);
    await act(async () => page.redo());
    assert.deepEqual(urls(), ['/B-morning.png', '/B-afternoon.png']);
  });

  it('nothing can play and the open Short has no pictures: only its own Short is named', async () => {
    saveLinked({ ...linked('B'), scenes: [] });
    openShort({ ...short('B'), stills: [], shortLink: link('B') });
    saveCut({ castScripts: { 'cast-a': { scripts: [], loose: false } } });
    await openCut();
    assert.deepEqual(said(), { nothingPlays: 'None of this cut’s shots can play with the Short that is open. Open the Short it was made from.' });
    assert.equal(page.shortCheck.notOpen, undefined);
  });

  it('the way to the other Short, or why not now', async () => {
    const aside = { ...short('C'), castId: 'cast-a', reason: 'A reason', at: 1 };
    const name = 'Ada · Season 1, episode 1';
    const toCast = { label: 'Show it on the Cast page', href: '/characters/cast-a?tab=film' };
    const ways: Array<[object, unknown]> = [
      [short('B'), toCast],
      [{ ...short('B'), setAsideDay: aside }, { why: `Opening ${name} now would drop the Short that is kept aside.` }],
    ];
    for (const [day, way] of ways) {
      episodeOfA();
      openShort(day);
      saveCut();
      await openCut();
      assert.deepEqual(page.shortCheck.way, way);
      await leave();
    }
    savePlaySeriesStore({ version: 1, series: [] });
    openShort({ ...short('B'), setAsideDay: { ...aside, ...short('A') } });
    await openCut();
    assert.deepEqual(page.shortCheck.way, { label: 'Go to Short', href: '/day' });
  });
});
