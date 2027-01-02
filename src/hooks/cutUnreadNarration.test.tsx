/**
 * On Cut, a Story scene narration, a spoken line on a still, or a describe line that couldn't be
 * read leaves the film made and names the shot once after assembly (or in the render queue's
 * label). Cutting again reads only the failed line. A stopped line isn't named, and a failed film
 * says nothing (#858).
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement } from 'react';
import { clearSystemTrayMessages, getSystemTrayMessages } from '../lib/app/system-tray-messages';
import { createBlankCharacter, saveCharacters } from '../lib/character/os';
import { DEFAULT_CUT_TOOL_CACHE } from '../lib/film/cut-room';
import {
  DEFAULT_DAY_TOOL_CACHE,
  DEFAULT_ROLEPLAY_TOOL_CACHE,
  DEFAULT_SCENE_TOOL_CACHE,
} from '../lib/play/settings';
import {
  loadSettingsCache,
  saveSharedSettings,
  saveToolSettings,
} from '../lib/settings/cache';
import { resetBrowserStorageCache } from '../lib/storage/browser-storage';

let readAttempts: string[] = [];
let failLines = new Map<string, string>();
let queuedLabels: string[] = [];
let assembledCount = 0;
let assembleError: string | null = null;

type Page = ReturnType<typeof import('./useCutRoom').useCutRoom>;
let useCut: typeof import('./useCutRoom').useCutRoom;
let createRoot: typeof import('react-dom/client').createRoot;
let root: ReturnType<typeof createRoot> | null = null;
let page: Page;

const show = (now: Page) => void (page = now);
function Probe() {
  show(useCut());
  return null;
}
const pause = (ms: number) =>
  act(async () => void (await new Promise(done => setTimeout(done, ms))));

async function leave() {
  await act(async () => root?.unmount());
  root = null;
}
async function openCut() {
  await leave();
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
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => ({
      style: {},
      setAttribute() {},
      appendChild() {},
      getContext: () => null,
    }),
  });
  Object.assign(view, { window: view, document: doc });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: view });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, BroadcastChannel: undefined });
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/api/film/narration')) return new Response('{}', { status: 404 });
    return new Response('{}', { status: 200 });
  }) as typeof fetch;

  mock.module('next/navigation', {
    namedExports: {
      useRouter: () => ({ push() {}, replace() {}, prefetch() {} }),
      usePathname: () => '/cut',
      useSearchParams: () => new URLSearchParams(),
    },
  });

  const realNarration = await import('../lib/film/narration-client');
  mock.module('../lib/film/narration-client', {
    namedExports: {
      ...realNarration,
      renderNarrationLine: async ({ line }: { line: string }) => {
        readAttempts.push(line);
        const err = failLines.get(line);
        if (err) throw new Error(err);
        return `/api/comfyui/view?filename=${encodeURIComponent(line.slice(0, 8))}.wav&type=output`;
      },
      renderSpokenLine: async ({ line }: { line: string }) => {
        readAttempts.push(line);
        const err = failLines.get(line);
        if (err) throw new Error(err);
        return {
          url: `/api/comfyui/view?filename=${encodeURIComponent(line.slice(0, 8))}.wav&type=output`,
          seconds: 2,
        };
      },
    },
  });

  const realReadLines = await import('../lib/film/read-lines');
  const lineStore = new Map<string, string>();
  mock.module('../lib/film/read-lines', {
    namedExports: {
      ...realReadLines,
      readLinesKept: async (cache: Map<string, string>, keys: readonly string[]) => {
        const out: Record<string, string> = {};
        for (const key of keys) {
          const val = cache.get(key) ?? lineStore.get(key);
          if (val) out[key] = val;
        }
        return out;
      },
      keepReadLineEverywhere: (cache: Map<string, string>, key: string, url: string) => {
        cache.set(key, url);
        lineStore.set(key, url);
      },
      readLinesOnServer: async () => ({}),
    },
  });

  const realAssemble = await import('../lib/film/character-film-assemble-lazy');
  mock.module('../lib/film/character-film-assemble-lazy', {
    namedExports: {
      ...realAssemble,
      downloadFilmBlob: () => {},
      queueCutFilmRender: async ({ label }: { label: string }) => {
        queuedLabels.push(label);
        return { id: 'r1234567', cutNotes: [] };
      },
      assembleAndStampFilm: async () => {
        assembledCount += 1;
        if (assembleError) throw new Error(assembleError);
        return { blob: new Blob(['ok']), filename: 'test.mp4', chapters: [] };
      },
    },
  });

  mock.module('../lib/film/line-delivery', {
    namedExports: {
      ...(await import('../lib/film/line-delivery')),
      requestLineDeliveries: async () => ({}),
    },
  });

  ({ createRoot } = await import('react-dom/client'));
  useCut = (await import('./useCutRoom')).useCutRoom;
});

after(leave);

beforeEach(() => {
  window.localStorage.clear();
  resetBrowserStorageCache();
  readAttempts = [];
  failLines = new Map();
  queuedLabels = [];
  assembledCount = 0;
  assembleError = null;
  clearSystemTrayMessages();
  saveCharacters([{ ...createBlankCharacter('cast-a'), id: 'cast-a', name: 'Alice' }]);
  saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId: 'cast-a' });
});

function setupStoryWorld(options: Record<string, unknown> = {}) {
  saveToolSettings('roleplay', {
    ...DEFAULT_ROLEPLAY_TOOL_CACHE,
    story: [
      {
        id: 'b1',
        at: 1,
        title: 'Kitchen',
        narration: 'Morning light spills across the table.',
        beat: 'Alice makes coffee.',
        imageUrl: '/b1.png',
        clipUrl: '/b1.mp4',
        clipStatus: 'completed',
        status: 'completed',
      },
      {
        id: 'b2',
        at: 2,
        title: 'Porch',
        narration: 'A cool breeze moves through the pines.',
        beat: 'Alice steps outside.',
        imageUrl: '/b2.png',
        clipUrl: '/b2.mp4',
        clipStatus: 'completed',
        status: 'completed',
      },
    ],
  } as never);
  saveToolSettings('day', { ...DEFAULT_DAY_TOOL_CACHE, stillsCharacterId: 'cast-a', slots: [], stills: [] } as never);
  saveToolSettings('scene', { ...DEFAULT_SCENE_TOOL_CACHE, slots: [], stills: [] } as never);
  saveToolSettings('cut', {
    ...DEFAULT_CUT_TOOL_CACHE,
    sources: ['roleplay'],
    narrate: true,
    widenStills: false,
    previouslyOn: false,
    ...options,
  } as never);
}

describe('Cut reports unread narration lines (#858)', () => {
  it('Story scene narration failure: film is made, shot named, next cut reads only that line', async () => {
    setupStoryWorld();
    failLines.set('A cool breeze moves through the pines.', 'The voice failed.');
    await openCut();

    let ok = false;
    await act(async () => {
      await page.cutFilm();
    });
    ok = getSystemTrayMessages().length > 0;
    assert.equal(ok, true);
    assert.equal(assembledCount, 1, `status=${page.status} error=${page.error} shots=${page.shots.length}`);
    const notices = getSystemTrayMessages();
    assert.equal(notices.length, 1);
    assert.match(notices[0]!.text, /The film has no narration for Porch: its line couldn't be read\./);
    assert.match(notices[0]!.text, /Cut the film again to read it; lines already read are kept\./);

    // Second cut retries only the failed line; the first line is already kept.
    readAttempts = [];
    clearSystemTrayMessages();
    failLines.clear();
    await act(async () => {
      await page.cutFilm();
    });
    assert.deepEqual(readAttempts, ['A cool breeze moves through the pines.']);
    assert.equal(getSystemTrayMessages().length, 0);
  });

  it('Spoken line on a still failure: film is made, shot named, next cut reads only that line', async () => {
    saveToolSettings('day', { ...DEFAULT_DAY_TOOL_CACHE, stillsCharacterId: 'cast-a', slots: [], stills: [] } as never);
    saveToolSettings('roleplay', { ...DEFAULT_ROLEPLAY_TOOL_CACHE, story: [] } as never);
    saveToolSettings('scene', {
      ...DEFAULT_SCENE_TOOL_CACHE,
      characterId: 'cast-a',
      scenes: [
        {
          id: 'sc1',
          castId: 'cast-a',
          name: 'Hallway',
          slot: { id: 'morning', label: 'Hallway', sceneHints: 'hallway', line: 'Wait for me.' },
          takes: [{ id: 'sc1-t', at: 1, status: 'completed', imageUrl: '/s1.png', promptId: 'p1' }],
          keptTakeId: 'sc1-t',
          createdAt: 1,
          updatedAt: 1,
        },
        {
          id: 'sc2',
          castId: 'cast-a',
          name: 'Garden',
          slot: { id: 'afternoon', label: 'Garden', sceneHints: 'garden', line: 'The gate is open.' },
          takes: [{ id: 'sc2-t', at: 1, status: 'completed', imageUrl: '/s2.png', promptId: 'p2' }],
          keptTakeId: 'sc2-t',
          createdAt: 2,
          updatedAt: 1,
        },
      ],
    } as never);
    saveToolSettings('cut', {
      ...DEFAULT_CUT_TOOL_CACHE,
      sources: ['scenes'],
      readLines: true,
      narrate: false,
      widenStills: false,
      previouslyOn: false,
    } as never);
    failLines.set('The gate is open.', 'The voice failed.');
    await openCut();
    await act(async () => {
      page.setOptions({ ...page.options, readLines: true, narrate: false, previouslyOn: false });
    });
    await pause(20);

    await act(async () => {
      await page.cutMaster();
    });
    assert.equal(assembledCount, 1, `status=${page.status} error=${page.error} shots=${page.shots.length}`);
    const notices = getSystemTrayMessages();
    assert.equal(notices.length, 1, `readAttempts=${JSON.stringify(readAttempts)}`);
    assert.match(notices[0]!.text, /The film has no narration for Garden: its line couldn't be read\./);

    readAttempts = [];
    clearSystemTrayMessages();
    failLines.clear();
    await act(async () => {
      await page.cutMaster();
    });
    assert.ok(readAttempts.includes('The gate is open.'));
    assert.ok(!readAttempts.includes('Wait for me.'));
    assert.equal(getSystemTrayMessages().length, 0);
  });

  it('Describe line failure: film is made, shot named, next cut reads only that line', async () => {
    saveToolSettings('roleplay', {
      ...DEFAULT_ROLEPLAY_TOOL_CACHE,
      story: [
        {
          id: 'd1',
          at: 1,
          title: 'Bridge',
          scene: 'She stops by the railing.',
          imageUrl: '/d1.png',
          clipUrl: '/d1.mp4',
          clipStatus: 'completed',
          status: 'completed',
        },
        {
          id: 'd2',
          at: 2,
          title: 'Pier',
          scene: 'Boats rock in the harbor.',
          imageUrl: '/d2.png',
          clipUrl: '/d2.mp4',
          clipStatus: 'completed',
          status: 'completed',
        },
      ],
    } as never);
    saveToolSettings('day', { ...DEFAULT_DAY_TOOL_CACHE, stillsCharacterId: 'cast-a', slots: [], stills: [] } as never);
    saveToolSettings('scene', { ...DEFAULT_SCENE_TOOL_CACHE, slots: [], stills: [] } as never);
    saveToolSettings('cut', {
      ...DEFAULT_CUT_TOOL_CACHE,
      sources: ['story'],
      audioDescription: true,
      narrate: false,
      widenStills: false,
      previouslyOn: false,
    } as never);
    failLines.set('Pier.', 'The voice failed.');
    await openCut();
    await act(async () => {
      page.setOptions({
        ...page.options,
        audioDescription: true,
        narrate: false,
        previouslyOn: false,
      });
    });
    await pause(20);

    await act(async () => {
      await page.cutMaster();
    });
    assert.equal(assembledCount, 1, `status=${page.status} error=${page.error} shots=${page.shots.length}`);
    const notices = getSystemTrayMessages();
    assert.equal(notices.length, 1, `readAttempts=${JSON.stringify(readAttempts)}`);
    assert.match(notices[0]!.text, /The film has no narration for Pier: its line couldn't be read\./);

    readAttempts = [];
    clearSystemTrayMessages();
    failLines.clear();
    await act(async () => {
      await page.cutMaster();
    });
    assert.deepEqual(readAttempts, ['Pier.']);
    assert.equal(getSystemTrayMessages().length, 0);
  });

  it('A stopped line in ComfyUI is not named in the notice', async () => {
    setupStoryWorld();
    failLines.set(
      'A cool breeze moves through the pines.',
      'film-narration was stopped in ComfyUI.'
    );
    await openCut();

    await act(async () => {
      await page.cutFilm();
    });
    assert.equal(assembledCount, 1, `status=${page.status} error=${page.error} shots=${page.shots.length}`);
    assert.equal(getSystemTrayMessages().length, 0);
  });

  it('A film assembly failure says nothing about unread narration', async () => {
    setupStoryWorld();
    failLines.set('A cool breeze moves through the pines.', 'The voice failed.');
    assembleError = 'Encoder crashed.';
    await openCut();

    await act(async () => {
      await page.cutFilm();
    });
    assert.equal(assembledCount, 1, `status=${page.status} error=${page.error} shots=${page.shots.length}`);
    assert.equal(getSystemTrayMessages().length, 0);
  });

  it('Record narration says the failed moment with Record it again', async () => {
    saveToolSettings('day', {
      ...DEFAULT_DAY_TOOL_CACHE,
      stillsCharacterId: 'cast-a',
      slots: [
        { id: 'morning', label: 'morning', narration: 'The street is quiet.' },
      ],
      stills: [
        {
          slotId: 'morning',
          imageUrl: '/m.png',
          clipUrl: '/m.mp4',
          clipStatus: 'completed',
          status: 'completed',
        },
      ],
    } as never);
    saveToolSettings('roleplay', { ...DEFAULT_ROLEPLAY_TOOL_CACHE, story: [] } as never);
    saveToolSettings('scene', { ...DEFAULT_SCENE_TOOL_CACHE, slots: [], stills: [] } as never);
    saveToolSettings('cut', { ...DEFAULT_CUT_TOOL_CACHE, sources: ['day'] } as never);
    failLines.set('The street is quiet.', 'The voice failed.');
    await openCut();

    await act(async () => {
      await page.recordDayNarration();
    });
    const notices = getSystemTrayMessages();
    assert.equal(notices.length, 1);
    assert.match(notices[0]!.text, /The narration for morning couldn't be read\./);
    assert.match(notices[0]!.text, /Record it again; lines already read are kept\./);
  });

  it('Render queue label names the unread shot', async () => {
    setupStoryWorld();
    failLines.set('A cool breeze moves through the pines.', 'The voice failed.');
    await openCut();

    await act(async () => {
      page.enqueueRender({ label: 'My Story' });
    });
    await pause(50);
    assert.equal(queuedLabels.length, 1);
    assert.equal(queuedLabels[0], 'My Story (no narration for Porch)');
    const notices = getSystemTrayMessages();
    assert.equal(notices.length, 1);
    assert.match(notices[0]!.text, /Porch/);
  });

  for (const queued of [false, true]) {
    it(`a name Cut can't read, and one two people have, are said once (${queued ? 'queued' : 'downloaded'}) (#627)`, async () => {
      saveCharacters(
        ['Alice', 'Matéo', 'Wren', 'Wren'].map((name, index) => ({
          ...createBlankCharacter(`cast-${index}`),
          id: index ? `cast-${index}` : 'cast-a',
          name,
        }))
      );
      saveToolSettings('day', { ...DEFAULT_DAY_TOOL_CACHE, stillsCharacterId: 'cast-a', slots: [], stills: [] } as never);
      saveToolSettings('roleplay', { ...DEFAULT_ROLEPLAY_TOOL_CACHE, story: [] } as never);
      saveToolSettings('scene', {
        ...DEFAULT_SCENE_TOOL_CACHE,
        characterId: 'cast-a',
        scenes: ['Matéo says: “Hola.”', 'Wren says: “Hi.”'].map((sceneHints, index) => ({
          id: `sc${index}`,
          castId: 'cast-a',
          name: `Shot ${index}`,
          slot: { id: index ? 'afternoon' : 'morning', label: `Shot ${index}`, sceneHints },
          takes: [{ id: `t${index}`, at: 1, status: 'completed', imageUrl: `/s${index}.png`, promptId: `p${index}` }],
          keptTakeId: `t${index}`,
          createdAt: index + 1,
          updatedAt: 1,
        })),
      } as never);
      saveToolSettings('cut', {
        ...DEFAULT_CUT_TOOL_CACHE,
        sources: ['scenes'],
        readLines: true,
        narrate: false,
        widenStills: false,
        previouslyOn: false,
      } as never);
      await openCut();
      await act(async () => {
        page.setOptions({ ...page.options, readLines: true, narrate: false, previouslyOn: false });
      });
      await pause(20);
      await act(async () => {
          if (queued) page.enqueueRender({ label: 'My film' });
          else await page.cutMaster();
        });
        await pause(50);
      assert.equal(queued ? queuedLabels.length : assembledCount, 1, `status=${page.status} error=${page.error}`);
      assert.deepEqual(
        readAttempts.filter(line => /^(Hi|Hola)\./.test(line)),
        ['Hi.'],
        JSON.stringify({ readAttempts, said: getSystemTrayMessages().map(entry => entry.text) })
      );
      const notices = getSystemTrayMessages();
      assert.equal(notices.length, 1);
      assert.equal(notices[0]!.sticky, true);
      assert.equal(
        notices[0]!.text,
        '1 line of Matéo has no voice in this film: Cut can’t read the name. ' +
          '2 of your Cast are called Wren: the lines are in the voice of the one saved last.'
      );
    });
  }
});
