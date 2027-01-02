/**
 * Duplicate, Split and the speed ramp on a shot added or made on Cut: every piece plays (#1136).
 * The real Cut hook and settings; the renders' answers are held back by the test.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement } from 'react';
import { clearSystemTrayMessages } from '../lib/app/system-tray-messages';
import { applyCutShotEdits } from '../lib/film/cut-plan';
import { DEFAULT_CUT_TOOL_CACHE, type CutExtra } from '../lib/film/cut-room';
import {
  DEFAULT_DAY_TOOL_CACHE,
  DEFAULT_ROLEPLAY_TOOL_CACHE,
  DEFAULT_SCENE_TOOL_CACHE,
} from '../lib/play/settings';
import {
  loadSettingsCache,
  loadToolSettings,
  saveSharedSettings,
  saveToolSettings,
} from '../lib/settings/cache';
import { resetBrowserStorageCache } from '../lib/storage/browser-storage';

let waits: Array<{ id: string; answer: PromiseWithResolvers<unknown> }> = [];
const waitFor = (id: string) => {
  const answer = Promise.withResolvers<unknown>();
  waits.push({ id, answer });
  return answer.promise;
};
const finish = (id: string, answer: unknown) => {
  for (const wait of waits) if (wait.id === id) wait.answer.resolve(answer);
};
let gallery: unknown[] = [];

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
const cut = () => loadToolSettings('cut', DEFAULT_CUT_TOOL_CACHE);
const last = () => cut().extras!.at(-1)!;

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
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  Object.assign(globalThis, { BroadcastChannel: undefined });
  globalThis.fetch = (async () => new Response('{}')) as typeof fetch;
  mock.module('next/navigation', {
    namedExports: {
      useRouter: () => ({ push() {}, replace() {}, prefetch() {} }),
      usePathname: () => '/cut',
      useSearchParams: () => new URLSearchParams(),
    },
  });
  mock.module('../lib/best-of-n/vision-queue', {
    namedExports: {
      ...(await import('../lib/best-of-n/vision-queue')),
      waitForGalleryPromptIds: ([id]: string[]) => waitFor(id!),
    },
  });
  mock.module('../lib/clip/extend', {
    namedExports: {
      ...(await import('../lib/clip/extend')),
      waitForClipExtend: (id: string) => waitFor(id),
      startClipExtend: () => waitFor('extend'),
    },
  });
  mock.module('../lib/gallery/comfyui-gallery', {
    namedExports: {
      ...(await import('../lib/gallery/comfyui-gallery')),
      loadComfyGallery: () => gallery,
    },
  });
  mock.module('../lib/comfyui/requeue', {
    namedExports: {
      ...(await import('../lib/comfyui/requeue')),
      requeueComfyJobFromEntry: () => waitFor('requeue'),
    },
  });
  ({ createRoot } = await import('react-dom/client'));
  useCut = (await import('./useCutRoom')).useCutRoom;
});
after(leave);

const U = (name: string) => `/api/comfyui/view?filename=${name}.mp4&subfolder=&type=output`;
const file = (url: string) => /filename=([^&]+?)\.(?:mp4|png)/.exec(url)?.[1] ?? url;
const entry = (promptId: string) => ({
  id: `entry-${promptId}`,
  promptId,
  status: 'completed',
  comfyUrl: 'http://127.0.0.1:1',
  images: [{ filename: `${promptId}.mp4`, subfolder: '', type: 'output' }],
});
const SLOT: Record<string, string> = { one: 'morning', two: 'afternoon' };
/** Two clips each in Short, Story and Shot; the cut plays one of the three. */
function world(source: string, extras: CutExtra[] = [], shotEdits?: object) {
  const ids = ['one', 'two'];
  const clip = (id: string) => ({
    status: 'completed',
    promptId: `p-${id}`,
    imageUrl: `/${id}.png`,
    clipUrl: U(id),
    clipStatus: 'completed',
    clipPromptId: `c-${id}`,
  });
  saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId: 'cast-a' });
  saveToolSettings('day', {
    ...DEFAULT_DAY_TOOL_CACHE,
    stillsCharacterId: 'cast-a',
    slots: ids.map(id => ({ id: SLOT[id]!, label: id, sceneHints: id, line: `Line ${id}.` })),
    stills: ids.map(id => ({ slotId: SLOT[id]!, ...clip(id) })),
  } as never);
  saveToolSettings('roleplay', {
    ...DEFAULT_ROLEPLAY_TOOL_CACHE,
    story: ids.map((id, at) => ({ id, at: at + 1, title: id, line: `Line ${id}.`, ...clip(id) })),
  } as never);
  saveToolSettings('scene', {
    ...DEFAULT_SCENE_TOOL_CACHE,
    scenes: ids.map((id, at) => ({
      id,
      castId: 'cast-a',
      name: id,
      slot: { id, label: id, sceneHints: id, line: `Line ${id}.` },
      takes: [{ id: `${id}-t`, at: 1, ...clip(id) }],
      keptTakeId: `${id}-t`,
      createdAt: at + 1,
      updatedAt: 1,
    })),
  } as never);
  saveToolSettings('cut', {
    sources: [source],
    scriptsModel: 2,
    editedAt: 1_000,
    editBase: 900,
    extras,
    options: { credits: '', ...(shotEdits ? { shotEdits } : {}) },
  } as never);
}
const editOf = (key: string) => page.options.shotEdits?.shots?.[key];
const shotOf = (key: string) => page.shots.find(shot => shot.key === key);
/** Presses Make longer on `key`; the longer clip, `name`, is ready unless it `waits`. */
async function longer(key: string, name: string, waiting = false) {
  await act(async () => void page.extendClip(key, 4));
  await act(async () => finish('extend', { id: name }));
  await pause(5);
  const made = last().key;
  if (!waiting) await act(async () => finish(name, { url: U(name) }));
  await pause(5);
  return made;
}
/** Presses New take on `key`; the take is render `name`. */
async function take(key: string, name: string) {
  await act(async () => void page.newTake(key));
  await act(async () => finish(shotOf(key)!.entryId!, [entry('made')]));
  await pause(5);
  await act(async () => finish('requeue', { ok: true, promptId: name }));
  await pause(5);
  const made = last().key;
  gallery.push(entry(name));
  await act(async () => finish(name, [entry(name)]));
  await pause(5);
  return made;
}

beforeEach(async () => {
  await leave();
  window.localStorage.clear();
  resetBrowserStorageCache();
  clearSystemTrayMessages();
  waits = [];
  gallery = [];
});

const lamp: CutExtra = {
  key: 'x:g',
  kind: 'media',
  title: 'Lamp',
  url: U('lamp'),
  shotKind: 'clip',
  entryId: 'g',
};
const generated: CutExtra = {
  key: 'x:n',
  kind: 'generated',
  prompt: 'a lamp',
  shotKind: 'clip',
  status: 'ready',
  stage: 'clip',
  promptId: 'n',
  stillUrl: '/n.png',
  url: U('n'),
};

/** What the film plays after Cut is opened again, with each piece's cut-out part. */
async function pieces() {
  await openCut();
  return playing();
}
function playing() {
  const { shots } = page.options.shotEdits ?? {};
  return applyCutShotEdits(page.shots, page.options.shotEdits).map(shot => {
    const { trimStartSec = 0, trimEndSec } = shots?.[shot.key] ?? {};
    const part = trimStartSec || trimEndSec ? `[${trimStartSec}-${trimEndSec ?? 'end'}]` : '';
    return `${file(shot.url)}${part}`;
  });
}
const bridge: CutExtra = {
  key: 'x:b',
  kind: 'bridge',
  from: 'day:morning',
  to: 'day:afternoon',
  status: 'ready',
  promptId: 'b',
  url: U('b'),
};
const card: CutExtra = { key: 'x:t', kind: 'text', text: 'The end', sub: 'of it' };
/** Name, the cut's added shots, what makes the shot, its file, the whole film. */
const START: Array<[string, CutExtra[], () => Promise<string>, string, string[]]> = [
  ['control: a shot of the Short', [lamp], async () => 'day:morning', 'one', ['one', 'two', 'lamp']],
  ['an added Gallery clip', [lamp], async () => 'x:g', 'lamp', ['one', 'two', 'lamp']],
  ['a shot generated on Cut', [generated], async () => 'x:n', 'n', ['one', 'two', 'n']],
  ['a longer copy', [], () => longer('day:morning', 'l1'), 'l1', ['l1', 'two']],
  ['a new take', [], () => take('day:morning', 't1'), 't1', ['t1', 'two']],
  ['a bridge', [bridge], async () => 'x:b', 'b', ['one', 'two', 'b']],
];
/** `film` with `clip` as `now`. */
const as = (film: string[], clip: string, now: string[]) =>
  film.flatMap(shot => (shot === clip ? now : [shot]));

describe('Cut: pieces of a shot added or made on Cut', () => {
  for (const [name, extras, ready, clip, whole] of START) {
    const start = async () => {
      world('day', extras);
      await openCut();
      const key = await ready();
      assert.deepEqual(playing(), whole);
      return key;
    };
    it(`Duplicate, ${name}: plays twice, and so does a copy of the copy`, async () => {
      const key = await start();
      let copy = '';
      await act(async () => void (copy = page.duplicate(key)));
      assert.deepEqual(await pieces(), as(whole, clip, [clip, clip]));
      await act(async () => void page.duplicate(copy));
      assert.deepEqual(await pieces(), as(whole, clip, [clip, clip, clip]));
    });
    it(`Split, ${name}: both halves play, a half splits again, Undo joins them`, async () => {
      const key = await start();
      await act(async () => page.split(key, 1));
      const halves = as(whole, clip, [`${clip}[0-1]`, `${clip}[1-end]`]);
      assert.deepEqual(playing(), halves);
      await act(async () => page.undo());
      assert.deepEqual(playing(), whole);
      await act(async () => page.split(key, 1));
      assert.deepEqual(await pieces(), halves);
      await act(async () => page.split(last().key, 2));
      assert.deepEqual(
        await pieces(),
        as(whole, clip, [`${clip}[0-1]`, `${clip}[1-2]`, `${clip}[2-end]`])
      );
    });
    it(`Slow from here, ${name}: every piece plays`, async () => {
      const key = await start();
      await act(async () => page.ramp(key, 1, 5, 0.5));
      assert.deepEqual(
        await pieces(),
        as(whole, clip, ['[0-1]', '[1-1.5]', '[1.5-2]', '[2-end]'].map(part => clip + part))
      );
    });
  }
  it('a text card: a duplicate has words of its own', async () => {
    world('day', [card]);
    await openCut();
    const before = page.shots.length;
    await act(async () => void page.duplicate('x:t'));
    await openCut();
    assert.equal(page.shots.length, before + 1);
    assert.deepEqual(last(), { ...card, key: last().key });
    assert.notEqual(last().key, 'x:t');
  });
  it('the first half taken out: the second still plays', async () => {
    world('day', [lamp]);
    await openCut();
    await act(async () => page.split('x:g', 1));
    await act(async () => page.removeAdded('x:g'));
    assert.deepEqual(await pieces(), ['one', 'two', 'lamp[1-end]']);
  });
  it('both halves of a longer copy taken out: the shot itself comes back', async () => {
    world('day');
    await openCut();
    const key = await longer('day:morning', 'l1');
    await act(async () => page.split(key, 1));
    const half = last().key;
    await act(async () => page.removeAdded(key));
    assert.deepEqual(await pieces(), ['l1[1-end]', 'two']);
    await act(async () => page.removeAdded(half));
    assert.deepEqual(await pieces(), ['one', 'two']);
  });
  it('a cut saved before with a piece that never played: the same film, also after a new split', async () => {
    const hidden: CutExtra = { key: 'x:g~2', kind: 'copy', of: 'x:g' };
    world('day', [lamp, hidden], {
      order: ['day:morning', 'day:afternoon', 'x:g', 'x:g~2'],
      shots: { 'x:g': { trimEndSec: 3 }, 'x:g~2': { trimStartSec: 3, transition: 'cut' } },
    });
    await openCut();
    assert.deepEqual(playing(), ['one', 'two', 'lamp[0-3]']);
    assert.deepEqual(cut().extras, [lamp, hidden]);
    await act(async () => page.split('x:g', 1));
    assert.deepEqual(await pieces(), ['one', 'two', 'lamp[0-1]', 'lamp[1-3]']);
    assert.deepEqual(cut().extras!.slice(0, 2), [lamp, hidden]);
    assert.deepEqual(editOf('x:g~2'), { trimStartSec: 3, transition: 'cut' });
  });
});
