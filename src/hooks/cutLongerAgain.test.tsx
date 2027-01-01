/**
 * On Cut, a longer copy or new take of a longer copy, of another take, of a duplicate or of a split
 * half plays in its place, and is stored in a form earlier releases play too. The real Cut hook and
 * settings; the renders' answers are held back by the test.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement } from 'react';
import { clearSystemTrayMessages, getSystemTrayMessages } from '../lib/app/system-tray-messages';
import { applyCutShotEdits, orderedCutShots } from '../lib/film/cut-plan';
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
const film = () =>
  applyCutShotEdits(page.shots, page.options.shotEdits).map(shot => file(shot.url));
const listed = () => orderedCutShots(page.shots, page.options.shotEdits).map(shot => shot.key);
const editOf = (key: string) => page.options.shotEdits?.shots?.[key];
const shotOf = (key: string) => page.shots.find(shot => shot.key === key);
async function edit(key: string, patch: object) {
  const { options } = page;
  const shots = { ...options.shotEdits?.shots, [key]: { ...editOf(key), ...patch } };
  await act(async () =>
    page.setOptions({ ...options, shotEdits: { ...options.shotEdits, order: listed(), shots } })
  );
}
/** Drags shot `key` to `place` in the list. */
async function drag(key: string, place: number) {
  const { options } = page;
  const order = listed().filter(entry => entry !== key);
  order.splice(place, 0, key);
  await act(async () => page.setOptions({ ...options, shotEdits: { ...options.shotEdits, order } }));
}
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

const SOURCES = [
  ['Short', 'day', 'day:morning'],
  ['Story', 'story', 'story:one@1'],
  ['Shot', 'scenes', 'scenes:one'],
] as const;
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

describe('a longer copy or new take of a shot made on Cut', () => {
  for (const [name, source, first] of SOURCES) {
    it(`${name}: longer copies and takes of each other play one after the other`, async () => {
      world(source);
      await openCut();
      const line = shotOf(first)!.spoken;
      await edit(first, { caption: 'Tea', trimStartSec: 1, volume: 0.4 });
      let key = await longer(first, 'l1');
      for (const [make, id] of [[longer, 'l2'], [take, 't1'], [take, 't2'], [longer, 'l3']] as const) {
        key = await make(key, id);
        assert.deepEqual(film(), [id, 'two']);
        assert.equal((last() as { of?: string }).of, first);
        assert.equal(shotOf(key)!.spoken, line);
        const { caption, trimStartSec, volume, include } = editOf(key)!;
        assert.deepEqual([caption, trimStartSec, volume, include], ['Tea', 1, 0.4, true]);
      }
      // The newest of the others comes back; none does for one that was left out.
      await act(async () => page.removeAdded(key));
      assert.deepEqual(film(), ['t2', 'two']);
      await act(async () => page.removeAdded(cut().extras![0]!.key));
      assert.deepEqual(film(), ['t2', 'two']);
    });

    it(`${name}: made longer twice from the original, one taken out: the other plays alone`, async () => {
      world(source);
      await openCut();
      await longer(first, 'l1');
      const second = await longer(first, 'l2');
      await act(async () => page.removeAdded(second));
      assert.deepEqual(film(), ['l1', 'two']);
      await act(async () => page.removeAdded(last().key));
      assert.deepEqual(film(), ['one', 'two']);
    });

    it(`${name}: of a duplicate and of a split half; the other one stays`, async () => {
      world(source);
      await openCut();
      let copy = '';
      await act(async () => void (copy = page.duplicate(first)));
      const made = await longer(copy, 'l1');
      assert.deepEqual(film(), ['one', 'l1', 'two']);
      await act(async () => page.removeAdded(made));
      assert.deepEqual(film(), ['one', 'one', 'two']);

      await leave();
      world(source);
      await openCut();
      await act(async () => page.split(first, 1));
      const half = last().key;
      const was = editOf(first);
      const again = await take(half, 't1');
      assert.deepEqual(film(), ['one', 't1', 'two']);
      assert.deepEqual(editOf(first), was);
      assert.equal(editOf(again)?.trimStartSec, 1);
    });
  }

  for (const [name, source, first] of SOURCES) {
    for (const [what, original, place] of [
      ['the original’s longer copy, dragged behind the duplicate', true, 2],
      ['the duplicate’s longer copy, dragged to the front', false, 0],
    ] as const)
      it(`${name}: Remove on ${what}, brings back the one left out`, async () => {
        world(source);
        await openCut();
        let copy = '';
        await act(async () => void (copy = page.duplicate(first)));
        const out = original ? first : copy;
        const made = await longer(out, 'l1');
        await drag(made, place);
        assert.equal(film().filter(shot => shot === 'l1').length, 1);
        await act(async () => page.removeAdded(made));
        assert.deepEqual(film(), ['one', 'one', 'two']);
        assert.equal(editOf(out)?.include, true);
        assert.deepEqual(getSystemTrayMessages().map(({ text }) => text), [
          `“${shotOf(out)!.title}” is back in the film, in place of the shot you removed.`,
        ]);
      });

    it(`${name}: Remove names a duplicate it brings back that was left out by hand`, async () => {
      world(source);
      await openCut();
      let copy = '';
      await act(async () => void (copy = page.duplicate(first)));
      const made = await longer(first, 'l1');
      await edit(first, { include: true });
      await edit(copy, { include: false });
      await act(async () => page.removeAdded(made));
      assert.deepEqual(film(), ['one', 'one', 'two']);
      const said = getSystemTrayMessages().map(({ text }) => text);
      assert.deepEqual(said, [`“${shotOf(copy)!.title}” is back in the film, in place of the shot you removed.`]);
    });

    it(`${name}: Remove brings nothing back, and says nothing, while another longer copy plays`, async () => {
      world(source);
      await openCut();
      let copy = '';
      await act(async () => void (copy = page.duplicate(first)));
      await longer(first, 'l1');
      const made = await longer(first, 'l2');
      await edit(copy, { include: false });
      await act(async () => page.removeAdded(made));
      assert.deepEqual(film(), ['l1', 'two']);
      assert.deepEqual(getSystemTrayMessages(), []);
    });

    it(`${name}: Remove says so when it isn’t clear which shot comes back`, async () => {
      world(source);
      await openCut();
      let copy = '';
      let other = '';
      await act(async () => void (other = page.duplicate(first)));
      await act(async () => void (copy = page.duplicate(first)));
      const made = await longer(first, 'l1');
      // The original and one duplicate are left out; the longer copy is behind the other one.
      await edit(other, { include: false });
      await drag(made, 3);
      await drag(copy, 2);
      const was = film().filter(shot => shot !== 'l1');
      await act(async () => page.removeAdded(made));
      assert.deepEqual(film(), was);
      assert.match(getSystemTrayMessages().at(-1)?.text ?? '', /can’t tell which.*” and “.*stay left out/);
      await act(async () => page.undo());
      assert.equal(film().length, 3);
    });

    it(`${name}: of the middle of three pieces: a new take ends where it did`, async () => {
      world(source);
      await openCut();
      await act(async () => page.split(first, 1));
      const middle = last().key;
      await act(async () => page.split(middle, 2));
      const made = await take(middle, 't1');
      assert.deepEqual(film(), ['one', 't1', 'one', 'two']);
      const { trimStartSec, trimEndSec } = editOf(made)!;
      assert.deepEqual([trimStartSec, trimEndSec], [1, 2]);
      // The seconds a longer copy adds are past that end.
      assert.equal(editOf(await longer(middle, 'l1'))!.trimEndSec, undefined);
    });
  }

  it('one Undo takes it back, also with an edit made while it rendered; Redo brings it', async () => {
    world('day');
    await openCut();
    const one = await longer('day:morning', 'l1');
    await longer(one, 'l2');
    await act(async () => page.undo());
    assert.deepEqual(film(), ['l1', 'two']);
    await act(async () => page.redo());
    await pause(5);
    assert.deepEqual(film(), ['l2', 'two']);
    await act(async () => page.undo());
    await longer(one, 'l3', true);
    await act(async () => page.setOptions({ ...page.options, credits: 'Tea' }));
    await act(async () => finish('l3', { url: U('l3') }));
    await pause(5);
    assert.deepEqual(film(), ['l3', 'two']);
  });

  it('sounds and markers stay at their second, and the shots in their order', async () => {
    world('day', [lamp], { order: ['day:afternoon', 'day:morning', 'x:g'] });
    await openCut();
    const sound = { effects: [{ id: 'e', url: '/door.wav', atSec: 3 }] };
    const markers = [{ id: 'm', timeSec: 3, note: 'Door' }];
    await act(async () => page.setOptions({ ...page.options, sound, markers } as never));
    await longer(await longer('day:morning', 'l1'), 'l2');
    assert.deepEqual(film(), ['two', 'l2', 'lamp']);
    assert.deepEqual([page.options.sound, page.options.markers], [sound, markers]);
  });

  it('a new take of a shot generated on Cut, and of that take, is a clip of its own', async () => {
    world('day', [generated], { order: ['day:morning', 'x:n', 'day:afternoon'], shots: { 'x:n': { volume: 0 } } });
    await openCut();
    const one = await take('x:n', 't1');
    assert.deepEqual(film(), ['one', 't1', 'two']);
    const key = await take(one, 't2');
    assert.deepEqual(film(), ['one', 't2', 'two']);
    const { url, entryId } = shotOf(key)!;
    assert.deepEqual([file(url), entryId, editOf(key)?.volume], ['t2', 't2', 0]);
    clearSystemTrayMessages();
    const stored = last();
    await act(async () => page.removeAdded(key));
    assert.deepEqual(film(), ['one', 'two']);
    assert.match(getSystemTrayMessages().at(-1)?.text ?? '', /“a lamp \(new take\)” stays left out/);
    assert.deepEqual(Object.keys(stored).sort(), ['entryId', 'key', 'kind', 'shotKind', 'thumbUrl', 'title', 'url']);
  });
});

describe('Make longer on a shot added on Cut', () => {
  for (const extra of [lamp, generated]) {
    it(`${extra.kind}: says that it doesn’t work yet and asks for nothing`, async () => {
      world('day', [extra]);
      await openCut();
      await act(async () => void page.extendClip(extra.key, 4));
      assert.match(page.error ?? '', /doesn’t work yet/);
      assert.deepEqual([waits.length, cut().extras!.length], [0, 1]);
    });

    it(`${extra.kind}: one already rendering leaves the shot in the film and names its file`, async () => {
      const waiting: CutExtra = { key: 'x:l', kind: 'extended', of: extra.key, bySec: 4, status: 'rendering', jobId: 'job' };
      world('day', [extra, waiting], { order: ['day:morning', extra.key, 'x:l', 'day:afternoon'] });
      await openCut();
      const was = film();
      await act(async () => finish('job', { url: U('long') }));
      await pause(5);
      assert.deepEqual(film(), was);
      assert.equal(was.length, 3);
      assert.match(getSystemTrayMessages().at(-1)?.text ?? '', /can’t play it yet.*long\.mp4/);
      await openCut();
      assert.deepEqual(film(), was);
    });
  }

  it('one already rendering of a longer copy takes its place', async () => {
    const made = (key: string, of: string, more: object) =>
      ({ key, kind: 'extended', of, bySec: 4, ...more }) as CutExtra;
    world(
      'day',
      [
        made('x:l', 'day:morning', { status: 'ready', url: U('l1') }),
        made('x:m', 'x:l', { status: 'rendering', jobId: 'job' }),
      ],
      { order: ['day:morning', 'x:l', 'x:m', 'day:afternoon'], shots: { 'day:morning': { include: false } } }
    );
    await openCut();
    assert.deepEqual(film(), ['l1', 'two']);
    await act(async () => finish('job', { url: U('l2') }));
    await pause(5);
    assert.deepEqual(film(), ['l2', 'two']);
  });
});

// The same on releases before and after this one: what is stored now, and what was stored before.
describe('a stored cut', () => {
  const ready = (key: string, of: string, more: object = {}) =>
    ({ key, kind: 'extended', of, bySec: 4, status: 'ready', url: U(key.slice(2)), ...more }) as CutExtra;
  const OUT = { include: false };
  const IN = { include: true, caption: 'Tea', volume: 0.4 };
  for (const [name, source, first] of SOURCES) {
    const second = first.replace('one@1', 'two@2').replace(':one', ':two').replace('morning', 'afternoon');
    const opens = (what: string, extras: CutExtra[], order: string[], shots: object, plays: string[]) =>
      it(`${name}: ${what}`, async () => {
        world(source, extras, { order: [...order, second], shots });
        await openCut();
        assert.deepEqual(film(), plays);
        for (const shot of applyCutShotEdits(page.shots, page.options.shotEdits))
          if (shot.key.startsWith('x:') && plays.length === 2 && shot.key !== 'x:t2')
            assert.equal(shot.spoken, shotOf(first)!.spoken);
      });
    const copy: CutExtra = { key: `${first}~2`, kind: 'copy', of: first };
    opens(
      'a longer copy of a longer copy',
      [ready('x:l1', first), ready('x:l2', first)],
      [first, 'x:l1', 'x:l2'],
      { [first]: OUT, 'x:l1': OUT, 'x:l2': IN },
      ['l2', 'two']
    );
    opens(
      'a new take of a longer copy',
      [ready('x:l1', first), ready('x:t1', first, { bySec: 0, take: true, promptId: 't1' })],
      [first, 'x:l1', 'x:t1'],
      { [first]: OUT, 'x:l1': OUT, 'x:t1': IN },
      ['t1', 'two']
    );
    opens(
      'a longer copy of a duplicate',
      [copy, ready('x:l1', first)],
      [first, copy.key, 'x:l1'],
      { [copy.key]: OUT, 'x:l1': IN },
      ['one', 'l1', 'two']
    );
    opens(
      'one that was dropped before stays out',
      [ready('x:l1', first), ready('x:l2', 'x:l1')],
      [first, 'x:l1', 'x:l2'],
      { [first]: OUT, 'x:l1': OUT, 'x:l2': IN },
      ['two']
    );
  }
  it('a longer copy of an added shot that can’t play leaves that shot in the film', async () => {
    world('day', [lamp, ready('x:l', 'x:g')], { order: ['day:morning', 'x:g', 'x:l', 'day:afternoon'] });
    await openCut();
    assert.deepEqual(film(), ['one', 'lamp', 'two']);
    assert.equal(shotOf('x:l'), undefined);
  });
  it('a new take of a generated shot', async () => {
    const made: CutExtra = {
      key: 'x:t1',
      kind: 'media',
      title: 'a lamp (new take)',
      url: U('t1'),
      shotKind: 'clip',
      thumbUrl: '/n.png',
      entryId: 't1',
    };
    world('day', [generated, made], {
      order: ['day:morning', 'x:n', 'x:t1', 'day:afternoon'],
      shots: { 'x:n': { volume: 0, include: false }, 'x:t1': { volume: 0, include: true } },
    });
    await openCut();
    assert.deepEqual(film(), ['one', 't1', 'two']);
    assert.equal(shotOf('x:t1')!.entryId, 't1');
  });
});

describe('a render that ends after Cut was left and opened again (#828)', () => {
  const credits = (text: string) =>
    act(async () => page.setOptions({ ...page.options, credits: text }));
  for (const [name, first] of [['the page that was left', 0], ['the open page', 1]] as const)
    it(`${name} hears first: the film has it, and what was typed since stays`, async () => {
      world('day');
      await openCut();
      await longer('day:morning', 'l1', true);
      await openCut();
      await credits('Tea');
      const was = cut().editedAt;
      const both = waits.filter(wait => wait.id === 'l1');
      assert.equal(both.length, 2);
      await act(async () => both[first]!.answer.resolve({ url: U('l1') }));
      await pause(20);
      assert.equal(cut().editBase, was);
      await act(async () => both[1 - first]!.answer.resolve({ url: U('l1') }));
      await pause(20);
      assert.deepEqual([cut().options!.credits, page.options.credits], ['Tea', 'Tea']);
      assert.deepEqual(film(), ['l1', 'two']);
    });
  it('an edit between the two: the longer copy still plays alone', async () => {
    world('day');
    await openCut();
    await longer('day:morning', 'l1', true);
    await openCut();
    const both = waits.filter(wait => wait.id === 'l1');
    await act(async () => both[0]!.answer.resolve({ url: U('l1') }));
    await pause(20);
    await credits('Tea');
    await act(async () => both[1]!.answer.resolve({ url: U('l1') }));
    await pause(600);
    assert.equal(cut().options!.credits, 'Tea');
    assert.deepEqual(film(), ['l1', 'two']);
  });
  it('another version is open by then: it is left alone, and the notice says so', async () => {
    world('day');
    await openCut();
    await act(async () => page.saveVersion('Before'));
    await longer('day:morning', 'l1', true);
    await act(async () => page.openVersion(page.versions[0]!.id));
    clearSystemTrayMessages();
    const was = film();
    await act(async () => finish('l1', { url: U('l1') }));
    await pause(20);
    assert.deepEqual(film(), was);
    const notices = getSystemTrayMessages().map(({ text }) => text);
    assert.equal(notices.length, 1);
    assert.match(notices[0]!, /^A longer copy or new take finished, but it isn’t in the cut that is open\. Its clip is .+ in ComfyUI\.$/);
  });
  it('two that end together are both in the film', async () => {
    world('day');
    await openCut();
    await longer('day:morning', 'l1', true);
    await longer('day:afternoon', 'l2', true);
    await act(async () => {
      finish('l1', { url: U('l1') });
      finish('l2', { url: U('l2') });
    });
    await pause(20);
    assert.deepEqual(film().sort(), ['l1', 'l2']);
  });
});
