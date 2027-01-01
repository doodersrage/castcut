/**
 * A clip's trim fields in Cut's shot list: a field being edited keeps what is typed, and the trim
 * holds. The real list on Cut's real hook; when a clip's length is known is up to the test.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement, useEffect } from 'react';
import { normalizeSavedScenes } from '../lib/day/scenes';
import { DEFAULT_CUT_TOOL_CACHE } from '../lib/film/cut-room';
import {
  loadSettingsCache,
  loadToolSettings,
  saveSharedSettings,
  saveToolSettings,
} from '../lib/settings/cache';
import { resetBrowserStorageCache } from '../lib/storage/browser-storage';

type Props = Record<string, unknown>;

/** As much of a page as React needs to draw the controls; their handlers are called directly. */
class FakeNode extends EventTarget {
  static all = new Set<FakeNode>();
  nodeType = 1;
  namespaceURI = 'http://www.w3.org/1999/xhtml';
  childNodes: FakeNode[] = [];
  parentNode: FakeNode | null = null;
  style = { setProperty() {} };
  options: FakeNode[] = [];
  nodeName: string;
  tagName: string;
  constructor(name = 'DIV') {
    super();
    this.nodeName = this.tagName = name.toUpperCase();
    FakeNode.all.add(this);
  }
  get ownerDocument() {
    return document;
  }
  get firstChild() {
    return this.childNodes[0] ?? null;
  }
  set textContent(_text: string) {
    this.childNodes = [];
  }
  setAttribute() {}
  removeAttribute() {}
  focus() {}
  contains() {
    return false;
  }
  appendChild(node: FakeNode) {
    return this.insertBefore(node, null);
  }
  insertBefore(node: FakeNode, next: FakeNode | null) {
    node.parentNode?.removeChild(node);
    const at = next ? this.childNodes.indexOf(next) : this.childNodes.length;
    this.childNodes.splice(at, 0, node);
    node.parentNode = this;
    return node;
  }
  removeChild(node: FakeNode) {
    this.childNodes = this.childNodes.filter(child => child !== node);
    node.parentNode = null;
    return node;
  }
}
const propsOf = (node: FakeNode) =>
  Object.entries(node).find(([key]) => key.startsWith('__reactProps$'))?.[1] as Props | undefined;
const byTestId = (id: string): Props => {
  const found = [...FakeNode.all].find(
    node => node.parentNode && propsOf(node)?.['data-testid'] === id
  );
  assert.ok(found, `${id} is on the page`);
  return propsOf(found)!;
};
let createRoot: typeof import('react-dom/client').createRoot;
let List: typeof import('./FilmCutShotList').default;
let useCut: typeof import('../hooks/useCutRoom').useCutRoom;
let root: ReturnType<typeof createRoot> | null = null;
/** Moves the clock on, so an edit is an Undo step of its own (they merge within 700 ms). */
let ahead = 0;
let page: ReturnType<typeof useCut>;
/** Holds the length of a's clip until the test gives it. */
let length: PromiseWithResolvers<number>;
const [A, B] = ['scenes:a', 'scenes:b'] as const;
const scenes = normalizeSavedScenes(
  ['a', 'b'].map((id, at) => ({
    id,
    castId: 'cast-a',
    name: id,
    slot: { id: 'evening', label: id, location: 'hallway' },
    takes: [{ id, promptId: id, imageUrl: `/${id}.png`, clipUrl: `/${id}.mp4`, at: 1 }],
    keptTakeId: id,
    createdAt: at + 1,
    updatedAt: at + 1,
  }))
);
const settle = () => act(async () => void (await new Promise(done => setTimeout(done, 20))));

async function open() {
  saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId: 'cast-a' });
  saveToolSettings('scene', { scenes } as never);
  saveToolSettings('cut', { sources: ['scenes'], editedAt: 1, options: { shotEdits: { order: [A, B] } } } as never);
  function Host() {
    const now = useCut();
    useEffect(() => {
      page = now;
    });
    return createElement(List, {
      shots: now.previewShots,
      edits: now.options.shotEdits,
      captions: false,
      holdsLocked: false,
      testIdPrefix: 't',
      // As CutRoom passes it.
      onChange: (next: unknown) =>
        now.setOptions(was => ({
          ...was,
          shotEdits: (typeof next === 'function' ? next(was.shotEdits) : next) as never,
        })),
    });
  }
  root = createRoot(new FakeNode() as never);
  await act(async () => root!.render(createElement(Host)));
  await settle();
}

type Side = 'start' | 'end';
const field = (side: Side) => byTestId(`t-shot-trim-${A}-${side}`);
const shows = (side: Side = 'end') => String(field(side).value);
const send = (name: string, side: Side, event?: unknown) =>
  act(async () => {
    ahead += 1000;
    (field(side)[name] as ((event?: unknown) => void) | undefined)?.(event);
  });
const enter = (side: Side = 'end') => send('onFocus', side);
const leave = (side: Side = 'end') => send('onBlur', side);
const put = (value: string, side: Side = 'end') => send('onChange', side, { target: { value } });
/** Typed behind what the field shows. */
const type = async (digits: string, side: Side = 'end') => {
  for (const digit of digits) await put(shows(side) + digit, side);
};
const lengthIs = async (sec: number) => {
  await act(async () => length.resolve(sec));
  await settle();
};
const edited = (key: string = A) =>
  loadToolSettings('cut', DEFAULT_CUT_TOOL_CACHE).options?.shotEdits?.shots?.[key];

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
    createElement: (name: string) => new FakeNode(name),
    createElementNS: (_ns: string, name: string) => new FakeNode(name),
    createTextNode: () => Object.assign(new FakeNode('#text'), { nodeType: 3 }),
  });
  Object.assign(view, { window: view, document: doc });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: view });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });
  Object.assign(globalThis, {
    IS_REACT_ACT_ENVIRONMENT: true,
    BroadcastChannel: undefined,
    fetch: async () => new Response('{}'),
  });
  const now = Date.now.bind(Date);
  Date.now = () => now() + ahead;

  mock.module('next/navigation', {
    namedExports: {
      useRouter: () => ({ push() {}, replace() {}, prefetch() {} }),
      usePathname: () => '/cut',
      useSearchParams: () => new URLSearchParams(),
    },
  });
  mock.module('../lib/film/cut-media', {
    namedExports: {
      ...(await import('../lib/film/cut-media')),
      probeMediaDurationSec: (url: string) =>
        url === '/a.mp4' ? length.promise : Promise.resolve(url === '/c.mp4' ? 8 : 12),
    },
  });
  ({ createRoot } = await import('react-dom/client'));
  List = (await import('./FilmCutShotList')).default;
  useCut = (await import('../hooks/useCutRoom')).useCutRoom;
});

async function close() {
  await act(async () => root?.unmount());
  root = null;
}
after(close);

describe('a clip’s trim, typed', () => {
  beforeEach(async () => {
    await close();
    FakeNode.all.clear();
    window.localStorage.clear();
    resetBrowserStorageCache();
    length = Promise.withResolvers();
    await open();
  });

  it('the clip’s length arrives while the field is edited: the number typed next stands alone', async () => {
    await enter();
    await lengthIs(12);
    assert.equal(shows(), '');
    await type('7');
    assert.equal(shows(), '7');
    assert.equal(edited()?.trimEndSec, 7);
    await leave();
    assert.equal(shows(), '7');
  });

  it('it arrives between two digits, and below the first number typed', async () => {
    await enter();
    await type('1');
    await lengthIs(9.6);
    await type('5');
    assert.equal(shows(), '15');
    await put('');
    await type('8');
    assert.equal(edited()?.trimEndSec, 8);
  });

  it('nothing typed: the length shows once the field is left, and the shot stays untouched', async () => {
    await enter();
    await lengthIs(12);
    await leave();
    assert.equal(shows(), '12');
    assert.equal(edited(), undefined);
    assert.equal(page.canUndo, false);
  });

  it('a field emptied to type another number stays empty until then', async () => {
    await lengthIs(12);
    await enter();
    await put('');
    assert.equal(shows(), '');
    await type('7');
    assert.equal(edited()?.trimEndSec, 7);
    await leave();
    await enter('start');
    await put('', 'start');
    await type('2.5', 'start');
    assert.equal(shows('start'), '2.5');
    assert.equal(edited()?.trimStartSec, 2.5);
  });

  it('the trim counts as it is typed; a number at or above the length is no trim, and isn’t shown once left', async () => {
    await lengthIs(12);
    await enter();
    await put('');
    await type('1');
    assert.equal(edited()?.trimEndSec, 1);
    await type('27');
    assert.equal(edited()?.trimEndSec, undefined);
    await leave();
    assert.equal(shows(), '12');
  });

  it('Undo takes the trim back, and the field shows it', async () => {
    await lengthIs(12);
    await enter();
    await put('7');
    await leave();
    assert.equal(edited()?.pin?.url, '/a.mp4');
    assert.equal(edited(B), undefined, 'the other shot is untouched');
    await act(async () => page.undo());
    await settle();
    assert.equal(shows(), '12');
    assert.equal(edited(), undefined);
    await act(async () => page.redo());
    await settle();
    assert.equal(shows(), '7');
  });

  const elsewhere = async (trim: { trimStartSec?: number; trimEndSec?: number }) => {
    const { options } = page;
    const shots = { ...options.shotEdits?.shots, [A]: { ...edited(), ...trim } };
    await act(async () => {
      ahead += 1000;
      page.setOptions({ ...options, shotEdits: { ...options.shotEdits, shots } });
    });
    await settle();
  };

  it('Undo while the field is edited: it shows the trim as it is now, and what is typed next counts', async () => {
    await lengthIs(12);
    await enter();
    await put('3');
    await put('7');
    await act(async () => page.undo());
    await settle();
    assert.equal(shows(), '3');
    await type('.5');
    assert.equal(edited()?.trimEndSec, 3.5);
  });

  it('so does a change from elsewhere, and a length that comes in after it still changes nothing', async () => {
    await enter();
    await type('7');
    await elsewhere({ trimEndSec: 4 });
    assert.equal(shows(), '4');
    await elsewhere({ trimEndSec: undefined });
    assert.equal(shows(), '');
    await lengthIs(12);
    assert.equal(shows(), '');
    await type('5');
    assert.equal(edited()?.trimEndSec, 5);
  });

  it('a change of the shot’s other end leaves what is being typed', async () => {
    await lengthIs(12);
    await enter();
    await put('8.');
    await elsewhere({ trimStartSec: 2 });
    assert.equal(edited()?.trimStartSec, 2);
    assert.equal(shows(), '8.');
  });

  // Each is the control as drawn before the trim, used once the trim is there (#851).
  for (const [what, id, prop, event] of [
    ['a move', `t-shot-down-${A}`, 'onClick', undefined],
    ['another choice on the shot', `t-shot-speed-${A}`, 'onChange', { target: { value: '0.5' } }],
    ['a choice on the other shot', `t-shot-speed-${B}`, 'onChange', { target: { value: '0.5' } }],
    [
      'a shot dropped elsewhere',
      `t-shot-${B}`,
      'onDrop',
      { preventDefault() {}, dataTransfer: { getData: () => A } },
    ],
  ] as const)
    it(`${what}, drawn before a trim and used after it, leaves the trim`, async () => {
      await lengthIs(12);
      const drawn = byTestId(id)[prop] as (event: unknown) => void;
      await enter();
      await put('7');
      assert.equal(edited()?.trimEndSec, 7);
      const before = page.options.shotEdits;
      await act(async () => {
        ahead += 1000;
        drawn(event);
      });
      assert.notDeepEqual(page.options.shotEdits, before, `${what} counts`);
      assert.equal(edited()?.trimEndSec, 7);
    });

  it('another clip on the shot while the field is edited: nothing of the old one stays', async () => {
    await lengthIs(12);
    await enter();
    assert.equal(shows(), '12');
    const other = scenes.map(scene => ({ ...scene, takes: scene.takes.map(take => ({ ...take, clipUrl: '/c.mp4' })) }));
    await act(async () => saveToolSettings('scene', { scenes: other } as never));
    await settle();
    assert.equal(page.previewShots[0]?.url, '/c.mp4');
    assert.equal(shows(), '8');
  });
});
