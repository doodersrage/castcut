/**
 * "Edit this scene" on Script, with the script changed on the same page while the editor is open:
 * Save never writes over words that weren't there when the editor was opened, and an editor that
 * goes leaves what was typed in it on the page. The real Script section, drawn, its own buttons pressed; the LLM is a stand-in.
 */
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { Worker } from 'node:worker_threads';
import { act, createElement } from 'react';
import type { Root } from 'react-dom/client';
import {
  createScene,
  sceneCutShots,
  scriptScenesInOrder,
  type SavedScene,
} from '../../lib/day/scenes';
import { draftShots } from '../../lib/day/script-shots';
import { createScript, type SavedScript } from '../../lib/day/scene-scripts';
import type { TabStep } from '../../lib/day/__tests__/script-two-tabs-page';
import {
  applySceneScriptsPatch,
  loadSceneScriptStore,
} from '../../lib/day/scene-script-store-client';
import { SCENE_SCRIPTS_CHANGED_EVENT, SCENE_SCRIPTS_KEY } from '../../lib/day/scene-script-store';
import { parseScript } from '../../lib/script/parse';
import { resetBrowserStorageCache, writeBrowserValue } from '../../lib/storage/browser-storage';

type Props = Record<string, unknown> & { [key: `on${string}`]: ((event: unknown) => void) | undefined };
/** As much of an element as the page draws on. */
class Node extends EventTarget {
  nodeType = 1;
  childNodes: Node[] = [];
  parentNode: Node | null = null;
  attributes: Record<string, unknown> = {};
  style = { setProperty() {} };
  namespaceURI = 'http://www.w3.org/1999/xhtml';
  nodeValue = '';
  open = false;
  constructor(
    public nodeName: string,
    public ownerDocument: unknown
  ) {
    super();
  }
  get tagName() {
    return this.nodeName;
  }
  get textContent(): string {
    return this.nodeValue + this.childNodes.map(child => child.textContent).join('');
  }
  set textContent(text: string) {
    this.childNodes = [];
    this.nodeValue = text;
  }
  setAttribute(name: string, value: unknown) {
    this.attributes[name] = value;
  }
  removeAttribute(name: string) {
    delete this.attributes[name];
  }
  getAttribute(name: string) {
    return this.attributes[name] ?? null;
  }
  hasAttribute(name: string) {
    return name in this.attributes;
  }
  insertBefore(child: Node, next: Node | null) {
    child.parentNode?.removeChild(child);
    this.childNodes.splice(next ? this.childNodes.indexOf(next) : this.childNodes.length, 0, child);
    child.parentNode = this;
    return child;
  }
  appendChild(child: Node) {
    return this.insertBefore(child, null);
  }
  removeChild(child: Node) {
    this.childNodes = this.childNodes.filter(one => one !== child);
    child.parentNode = null;
    return child;
  }
  get firstChild(): Node | null {
    return this.childNodes[0] ?? null;
  }
  get lastChild(): Node | null {
    return this.childNodes.at(-1) ?? null;
  }
  contains() {
    return false;
  }
  focus() {}
  scrollIntoView() {}
  querySelector() {
    return null;
  }
  querySelectorAll() {
    return [];
  }
  get options() {
    return all(this).filter(node => node.nodeName === 'OPTION');
  }
  getBoundingClientRect() {
    return { top: 0, left: 0, width: 0, height: 0, bottom: 0, right: 0 };
  }
}

const LEAD = 'lead-1';
const KITCHEN = 'INT. KITCHEN - DAY';
type Scene = readonly [heading: string, words: string];
const ONE: Scene = [KITCHEN, 'ONE pours coffee.'];
const TWO: Scene = [KITCHEN, 'TWO waits.'];
const ATTIC: Scene = ['INT. ATTIC - NIGHT', 'Rain.'];
const written = (...scenes: Scene[]) =>
  scenes.map(([heading, words]) => `${heading}\n\n${words}\n`).join('\n');

let asked: string[] = [];
let notices: string[] = [];
let answer = true;
let fixed = '';
let toFix = '';
let drafts: { name?: string }[] = [];
let sameKeys: string[] = [];
/** The Shots the page has. */
let made: SavedScene[] = [];
mock.module('@/components/ui/confirm-loss', {
  namedExports: {
    confirmLoss: async (question: { lost: string[] }) => {
      asked.push(question.lost.join());
      return answer;
    },
    loseWithUndo: async (input: { act: () => void }) => (input.act(), true),
  },
});

let page: Node;
let root: Root;
let createRoot: typeof import('react-dom/client').createRoot;
let Section: typeof import('./SceneScripts').SceneScriptsSection;

const all = (node: Node): Node[] => [node, ...node.childNodes.flatMap(all)];
const props = (node: Node) =>
  (node as unknown as Record<string, Props>)[
    Object.keys(node).find(key => key.startsWith('__reactProps$')) ?? ''
  ] ?? ({} as Props);
const find = (id: string) => all(page).filter(node => props(node)['data-testid'] === id);
const one = (id: string) => {
  const [found] = find(id);
  assert.ok(found, `${id} is on the page`);
  return found;
};
const settle = () => act(async () => void (await new Promise(done => setTimeout(done, 20))));
const press = async (node: Node) => {
  assert.ok(!props(node).disabled, `${String(props(node)['data-testid'])} can be pressed`);
  await act(async () => props(node).onClick!({ preventDefault() {}, stopPropagation() {} }));
  await settle();
};
const type = (node: Node, value: string) =>
  act(async () => props(node).onChange!({ target: { value }, currentTarget: { value } }));

/** The nth scene on the page, unfolded; what is in it. */
async function scene(at: number) {
  const place = all(page).filter(
    node => node.nodeName === 'DETAILS' && /^script-scene-/.test(String(props(node)['data-testid']))
  )[at]!;
  if (!place.open) {
    place.open = true;
    await act(async () => props(place).onToggle!({ currentTarget: place, target: place }));
  }
  return (id: string) =>
    all(place).find(node => String(props(node)['data-testid'] ?? '').startsWith(id))!;
}
async function edit(at: number, text: string) {
  await press((await scene(at))('script-scene-edit-'));
  await type((await scene(at))('script-scene-text'), text);
}
const save = async (at: number) => press((await scene(at))('script-scene-save'));
const cancel = () =>
  press(all(page).find(node => node.nodeName === 'BUTTON' && node.textContent === 'Cancel')!);
async function importNew(source: string) {
  await press(one('script-reimport-open'));
  await type(one('script-reimport-text'), source);
  await press(one('script-reimport-apply'));
}
const undo = () => press(one('script-reimport-undo'));

const script = () => loadSceneScriptStore().scripts.find(entry => entry.id === 'a')!;
const says = () =>
  parseScript(script().source).scenes.map(entry =>
    entry.elements.map(element => element.text).join(' ')
  );

async function openPage(...scenes: Scene[]) {
  const act1 = createScript({ id: 'a', castId: LEAD, name: 'Act', source: written(...scenes), now: 1000 })!;
  applySceneScriptsPatch({ scripts: [act1] });
  const toolSettings = {};
  await act(async () =>
    root.render(
      createElement(Section, {
        castId: LEAD,
        cast: [],
        scenes: made,
        makeScene: (draft: { name?: string }) => (drafts.push(draft), null),
        showStored: () => {},
        openScene: () => {},
        llmBody: { llmEnabled: true },
        sceneTool: { mounted: true, toolSettings, updateToolSettings: () => {} },
      })
    )
  );
  await settle();
}

/** The app's channel to other tabs: an open one keeps this process going. */
const channels: BroadcastChannel[] = [];
after(() => {
  for (const open of channels) open.close();
});

before(async () => {
  const Channel = globalThis.BroadcastChannel;
  globalThis.BroadcastChannel = class extends Channel {
    constructor(name: string) {
      super(name);
      channels.push(this);
    }
  };
  const document = Object.assign(new EventTarget(), {
    nodeType: 9,
    nodeName: '#document',
    activeElement: null as unknown,
    visibilityState: 'visible',
    documentElement: { style: {}, dataset: {} },
    createElement: (name: string): Node => new Node(name.toUpperCase(), document),
    createElementNS: (_: string, name: string): Node => new Node(name, document),
    createTextNode: (text: string): Node =>
      Object.assign(new Node('#text', document), { nodeType: 3, nodeValue: text }),
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: () => null,
  });
  const kept = new Map<string, string>();
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  };
  const window = Object.assign(new EventTarget(), {
    document,
    localStorage: storage,
    sessionStorage: { ...storage, getItem: () => null, setItem: () => {} },
    location: { href: 'http://localhost/script?script=a', pathname: '/script', search: '?script=a' },
    history: { replaceState() {} },
    HTMLIFrameElement: class {},
    navigator,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    requestAnimationFrame: (run: () => void) => setTimeout(run, 0),
    cancelAnimationFrame: clearTimeout,
  });
  Object.assign(document, { defaultView: window, body: new Node('BODY', document) });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: window });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: document });
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST' && url === '/api/script-episode') {
      toFix = JSON.parse(String(init.body)).scene;
      return Response.json({ text: fixed });
    }
    // The server keeps what it is sent.
    if (init?.method === 'POST' && url === '/api/scene-scripts')
      return Response.json({ script: JSON.parse(String(init.body)).script });
    return new Response('{}', { status: 503 });
  }) as typeof fetch;
  const toast = await import('@/lib/app/toast');
  mock.module('@/lib/app/toast', {
    namedExports: { ...toast, pushAppToast: ({ text }: { text: string }) => (notices.push(text), null) },
  });
  ({ createRoot } = await import('react-dom/client'));
  ({ SceneScriptsSection: Section } = await import('./SceneScripts'));
  // Next's links look for it; set before the imports, it breaks the test's own loader.
  Object.assign(globalThis, { self: window });
});

describe('a scene’s editor open on Script while the script changes', () => {
  beforeEach(() => {
    asked = [];
    notices = [];
    answer = true;
    made = [];
    window.localStorage.removeItem('castcut-scene-scripts-v1');
    resetBrowserStorageCache();
    page = document.createElement('div') as unknown as Node;
    root = createRoot(page as unknown as Element);
  });
  afterEach(() => act(async () => root.unmount()));

  const MINE = `${KITCHEN}\n\nTYPED here.`;
  /** Save is refused: the script is as it was, the text and why are there, and what may follow. */
  async function refused(at: number, replace: boolean) {
    const now = script().source;
    await save(at);
    assert.equal(script().source, now, 'nothing is written over');
    const within = await scene(at);
    assert.equal(props(within('script-scene-text')).value, MINE);
    const why = within('script-scene-refused').textContent;
    assert.match(why, /^Not saved: .*“INT\. KITCHEN - DAY”.*What you typed is still in the box/);
    assert.equal(find('script-scene-replace').length, replace ? 1 : 0);
  }

  it('Undo gives another scene the heading it was opened on', async () => {
    await openPage(ONE, TWO, ATTIC);
    await edit(0, `EXT. ROOF - DAY\n\n${ONE[1]}`);
    await save(0);
    await edit(1, MINE);
    await undo();
    assert.deepEqual(says(), [ONE[1], TWO[1], ATTIC[1]]);
    await refused(0, false);
  });

  for (const [what, scenes, at] of [
    ['without the first of two with one heading', [TWO, ATTIC], 0],
    ['with those two the other way round', [TWO, ONE, ATTIC], 0],
    ['with one more of that heading first', [[KITCHEN, 'ZERO sleeps.'], ONE, TWO, ATTIC], 1],
  ] as [string, Scene[], number][])
    it(`Import a new version ${what}`, async () => {
      await openPage(ONE, TWO, ATTIC);
      await edit(at, MINE);
      await importNew(written(...scenes));
      assert.deepEqual(says(), scenes.map(([, words]) => words));
      await refused(at, false);
    });

  it('another scene saved with one more scene of that heading in its text', async () => {
    await openPage(ONE, TWO, ATTIC);
    await edit(1, MINE);
    await edit(0, written(ONE, [KITCHEN, 'ZERO sleeps.']));
    await save(0);
    assert.deepEqual(says(), [ONE[1], 'ZERO sleeps.', TWO[1], ATTIC[1]]);
    await refused(1, false);
  });

  it('Import a new version changes the scene itself: replaced only when said so, and Undo brings it back', async () => {
    await openPage(ONE, ATTIC);
    await edit(0, MINE);
    await importNew(written([KITCHEN, 'THEIRS pours tea.'], ATTIC));
    asked = [];
    await refused(0, true);
    assert.match((await scene(0))('script-scene-refused').textContent, /THEIRS pours tea\./);
    answer = false;
    await press(one('script-scene-replace'));
    assert.deepEqual([says()[0], asked.length], ['THEIRS pours tea.', 1]);
    answer = true;
    await press(one('script-scene-replace'));
    assert.equal(says()[0], 'TYPED here.');
    await undo();
    assert.equal(says()[0], 'THEIRS pours tea.');
  });

  const NOTED = 'Mara feels sad and remembers her childhood.';
  async function fixNote() {
    fixed = written([KITCHEN, 'FIXED looks at a photo.']);
    const fix = all(page).find(
      node => node.nodeName === 'BUTTON' && /Fix with the LLM/.test(node.textContent)
    );
    assert.ok(fix, 'a note to fix');
    await press(fix);
    await press(one('script-reimport-apply'));
    assert.equal(says()[0], 'FIXED looks at a photo.');
  }
  it('“Fix with the LLM” changes the scene itself', async () => {
    await openPage([KITCHEN, NOTED], ATTIC);
    await edit(0, MINE);
    await fixNote();
    await refused(0, true);
  });
  for (const first of ['saved', 'cancelled'])
    it(`every open editor ${first} before “Fix with the LLM”: no words are written over`, async () => {
      await openPage([KITCHEN, NOTED], ATTIC);
      await edit(0, `${KITCHEN}\n\n${NOTED} TYPED.`);
      if (first === 'saved') await save(0);
      else await cancel();
      assert.equal(says()[0], first === 'saved' ? `${NOTED} TYPED.` : NOTED);
      assert.equal(find('script-scene-text').length, 0);
      await fixNote();
      assert.equal(says()[1], ATTIC[1]);
    });

  const KEPT = 'What you typed for “INT. KITCHEN - DAY” is kept at the top of Script.';
  const FAR = `EXT. ROOF - DAY\n\n${ONE[1]}`;
  /** Another tab's version of the store arrives here. */
  const otherTab = async (scripts: SavedScript[], removedAt: Record<string, number> = {}) => {
    writeBrowserValue(SCENE_SCRIPTS_KEY, { version: 1, scripts, removedAt });
    await act(async () => void window.dispatchEvent(new Event(SCENE_SCRIPTS_CHANGED_EVENT)));
    await settle();
  };
  for (const [what, scenes, leave] of [
    ['an equal heading before it is saved as another', [ONE, TWO, ATTIC], () => edit(0, FAR).then(() => save(0))],
    ['Import a new version without its scene', [TWO, ATTIC], () => importNew(written(ATTIC))],
    ['its script opened no more', [TWO, ATTIC], () => press(one('script-open-a'))],
    ['the storyboard shown', [TWO, ATTIC], () => press(one('script-board-toggle'))],
    ['its scene folded', [TWO, ATTIC], async () => {
      const place = all(page).find(node => node.nodeName === 'DETAILS' && node.open)!;
      place.open = false;
      await act(async () => props(place).onToggle!({ currentTarget: place, target: place }));
      await settle();
    }],
    ['its heading changed in another tab', [TWO, ATTIC], () => {
      const source = written(['EXT. ROOF - DAY', TWO[1]], ATTIC);
      return otherTab([{ ...script(), source, updatedAt: 2000 }]);
    }],
    ['its script deleted in another tab', [TWO, ATTIC], () => otherTab([], { a: 2000 })],
    ['its script archived in another tab, so off the list here', [TWO, ATTIC], () => otherTab([])],
  ] as [string, Scene[], () => Promise<void>][])
    it(`typed text stays on the page: ${what}`, async () => {
      await openPage(...scenes);
      await edit(scenes.indexOf(TWO), MINE);
      await leave();
      assert.equal(find('script-scene-text').length, 0, 'the editor is gone');
      const now = loadSceneScriptStore().scripts.map(entry => entry.source).join();
      const kept = find('script-unsaved-text');
      assert.equal(kept.length, 1);
      assert.match(kept[0]!.textContent, /typed for “INT\. KITCHEN - DAY” in “Act”/);
      assert.equal(props(all(kept[0]!).find(node => node.nodeName === 'TEXTAREA')!).value, MINE);
      assert.ok(!now.includes('TYPED'), 'it is put into no scene');
      assert.deepEqual(notices, [KEPT]);
      asked = [];
      answer = false;
      await press(one('script-unsaved-discard'));
      assert.equal(find('script-unsaved-text').length, 1);
      answer = true;
      await press(one('script-unsaved-discard'));
      const question = 'what you typed for “INT. KITCHEN - DAY” in “Act”';
      assert.deepEqual([find('script-unsaved-text').length, asked], [0, [question, question]]);
      assert.equal(loadSceneScriptStore().scripts.map(entry => entry.source).join(), now);
    });

  it('Undo of a changed heading: what was typed since stays on the page', async () => {
    await openPage(ONE, ATTIC);
    await edit(0, FAR);
    await save(0);
    await edit(0, `EXT. ROOF - DAY\n\nTYPED here.`);
    await undo();
    assert.match(one('script-unsaved-text').textContent, /typed for “EXT\. ROOF - DAY”/);
  });

  it('nothing is left over: saved with a new heading, cancelled, or nothing typed', async () => {
    await openPage(ONE, TWO, ATTIC);
    await edit(0, FAR);
    await save(0);
    await edit(1, MINE);
    await cancel();
    await press((await scene(1))('script-scene-edit-'));
    await importNew(written(ATTIC));
    assert.equal(find('script-unsaved-text').length, 0);
    assert.deepEqual(notices, []);
  });

  it('Script left with typed text: no notice says it is kept', async () => {
    await openPage(ONE, ATTIC);
    await edit(0, MINE);
    await act(async () => root.unmount());
    assert.deepEqual(notices, []);
  });

  it('changed in the script but not drawn here yet', async () => {
    await openPage(ONE, ATTIC);
    await edit(0, MINE);
    const saving = props((await scene(0))('script-scene-save')).onClick!;
    await act(async () => {
      const source = written([KITCHEN, 'THEIRS pours tea.'], ATTIC);
      applySceneScriptsPatch({ scripts: [{ ...script(), source, updatedAt: Date.now() }] });
      saving({});
    });
    assert.equal(says()[0], 'THEIRS pours tea.');
  });

  it('the script no longer stored, and not drawn as gone yet', async () => {
    await openPage(ONE, ATTIC);
    await edit(0, MINE);
    const saving = props((await scene(0))('script-scene-save')).onClick!;
    await act(async () => {
      writeBrowserValue(SCENE_SCRIPTS_KEY, { version: 1, scripts: [], removedAt: { a: 1001 } });
      saving({});
    });
    assert.deepEqual(loadSceneScriptStore().scripts, []);
    assert.equal(props((await scene(0))('script-scene-text')).value, MINE);
    assert.match(one('script-scene-refused').textContent, /^Not saved: this script is no longer here\./);
    assert.equal(find('script-scene-replace').length, 0);
    assert.equal(find('script-reimport-undo').length, 0);
  });

  it('Draft shots: none takes the id of another scene’s shot, or one a Shot was made from', async () => {
    made = [
      createScene({
        castId: LEAD,
        name: 'Made before',
        slot: { id: 'morning', label: 'Made before', location: 'kitchen' } as never,
        fromScript: { scriptId: 'a', sceneId: 'gone', shotId: 'int-kitchen-day~2' },
      })!,
    ];
    await openPage([KITCHEN, 'ONE pours coffee.\n\nLEAD\nMorning.'], ATTIC);
    const ids = (scene: string) =>
      (script().shots ?? []).filter(shot => shot.sceneId === scene).map(shot => shot.id);
    // The attic had the kitchen's heading when its shot got its id.
    const theirs = { id: 'int-kitchen-day~1', sceneId: 'int-attic-night', purpose: 'action', framing: 'waist', who: [], seconds: 3 } as const;
    await act(async () =>
      applySceneScriptsPatch({ scripts: [{ ...script(), shots: [{ ...theirs, who: [] }], updatedAt: Date.now() }] })
    );
    await settle();
    await press((await scene(0))('script-shots-draft-'));
    assert.deepEqual(ids('int-attic-night'), ['int-kitchen-day~1']);
    assert.equal(ids('int-kitchen-day').length, 2, ids('int-kitchen-day').join(' '));
    assert.ok(!ids('int-kitchen-day').includes('int-kitchen-day~2'), ids('int-kitchen-day').join(' '));
  });

  for (const [what, others] of [
    ['one scene', []],
    ['two scenes', [ATTIC]],
  ] as [string, Scene[]][])
    it(`Draft shots after all its planned shots were removed, ${what}: its kept Shots play as before`, async () => {
      const scenes: Scene[] = [[KITCHEN, 'ONE pours coffee.\n\nLEAD\nMorning.'], ...others];
      const planned = parseScript(written(...scenes)).scenes.flatMap(draftShots);
      made = planned.map((shot, at) => ({
        ...createScene({
          castId: LEAD,
          name: `m${at}`,
          id: `m${at}`,
          takes: [{ id: `t${at}`, imageUrl: `/${at}.png`, at: at + 1 }],
          fromScript: { scriptId: 'a', sceneId: shot.sceneId, shotId: shot.id },
          now: at + 1,
        }),
        keptTakeId: `t${at}`,
      }));
      const all = made.map(one => one.id);
      const played = () => sceneCutShots(scriptScenesInOrder(made, script()), LEAD, 3, true).map(shot => shot.key);
      await openPage(...scenes);
      const store = async (shots: typeof planned) => {
        await act(async () => applySceneScriptsPatch({ scripts: [{ ...script(), shots, updatedAt: Date.now() }] }));
        await settle();
      };
      await store(planned.map((shot, at) => ({ ...shot, madeSceneId: `m${at}` })));
      assert.deepEqual(played(), all);
      await store(planned.filter(shot => shot.sceneId !== 'int-kitchen-day'));
      await press((await scene(0))('script-shots-draft-'));
      assert.deepEqual(played(), all);
    });

  it('nothing changed, or only another scene: it is saved, and again, without a question', async () => {
    await openPage(ONE, TWO, ATTIC);
    await edit(0, MINE);
    await edit(2, `${ATTIC[0]}\n\nSnow.`);
    await save(2);
    await save(0);
    assert.deepEqual(says(), ['TYPED here.', TWO[1], 'Snow.']);
    await edit(0, `${KITCHEN}\n\nTYPED again.`);
    await save(0);
    assert.deepEqual([says(), asked], [['TYPED again.', TWO[1], 'Snow.'], []]);
    assert.equal(find('script-scene-text').length, 0);
  });

  const SECOND: Scene = ['INT. KITCHEN - DAY 2', 'THREE sings.'];
  async function openSharedId() {
    await openPage(ONE, TWO, SECOND, ATTIC);
    const ids = parseScript(script().source).scenes.map(entry => entry.id);
    assert.equal(ids[1], ids[2], 'the second and the third are known by one id');
  }
  it('two scenes known by one id: each is saved in its own place', async () => {
    await openSharedId();
    await press((await scene(2))('script-scene-edit-'));
    const saveButton = props((await scene(2))('script-scene-save'));
    assert.equal(saveButton['aria-disabled'], true, 'nothing to save yet');
    await type((await scene(2))('script-scene-text'), `${SECOND[0]}\n\nTYPED here.`);
    await save(2);
    assert.deepEqual(says(), [ONE[1], TWO[1], 'TYPED here.', ATTIC[1]]);
    await edit(1, MINE);
    await save(1);
    assert.deepEqual(says(), [ONE[1], 'TYPED here.', 'TYPED here.', ATTIC[1]]);
    assert.equal(find('script-scene-refused').length, 0);
  });
  it('two scenes known by one id, the second changed meanwhile: only that one is refused', async () => {
    await openSharedId();
    await edit(1, MINE);
    await edit(2, `${SECOND[0]}\n\nTYPED too.`);
    await importNew(written(ONE, [KITCHEN, 'THEIRS pours tea.'], SECOND, ATTIC));
    await refused(1, false);
    await save(2);
    assert.deepEqual(says(), [ONE[1], 'THEIRS pours tea.', 'TYPED too.', ATTIC[1]]);
  });

  for (const [what, second] of [
    ['both changed meanwhile', [[KITCHEN, 'THEIRS pours tea.']]],
    ['the one that was open removed, the other changed', []],
  ] as [string, Scene[]][])
    it(`two scenes known by one id, ${what}: refused, never replaced`, async () => {
      await openSharedId();
      await edit(1, MINE);
      await importNew(written(ONE, ...second, [SECOND[0], 'THEIRS sings.'], ATTIC));
      await refused(1, false);
    });

  const PLANNED = { id: 'shot-1', sceneId: '', purpose: 'action', framing: 'full', who: [], action: 'Waits.', seconds: 3 };
  const planned = (...at: number[]) =>
    act(async () => {
      const { scenes } = parseScript(script().source);
      const shots = at.map(n => ({ ...PLANNED, id: `shot-${n}`, sceneId: scenes[n]!.id }));
      applySceneScriptsPatch({ scripts: [{ ...script(), shots: shots as never, updatedAt: 2000 }] });
    });

  it('two scenes known by one id: “Fix with the LLM” takes the one it was pressed on, and each is drawn once', async () => {
    const { error } = console;
    sameKeys = [];
    console.error = (...said: unknown[]) => void (/same key/.test(String(said[0])) && sameKeys.push(said.join(' ').slice(0, 400)));
    try {
      await openPage(ONE, [KITCHEN, `TWO. ${NOTED}`], [SECOND[0], `THREE. ${NOTED}`], ATTIC);
      fixed = written([SECOND[0], 'FIXED looks at a photo.']);
      await scene(2);
      const place = all(page).filter(node => node.nodeName === 'DETAILS' && /^script-scene-/.test(String(props(node)['data-testid'])))[2]!;
      await press(all(place).find(node => node.nodeName === 'BUTTON' && /Fix with the LLM/.test(node.textContent))!);
      assert.match(toFix, /THREE\./);
      await press(one('script-reimport-apply'));
      assert.deepEqual(says(), [ONE[1], `TWO. ${NOTED}`, 'FIXED looks at a photo.', ATTIC[1]]);
      assert.deepEqual(sameKeys, []);
    } finally {
      console.error = error;
    }
  });

  it('two scenes known by one id: a Shot made from a storyboard card is of the scene it was pressed under', async () => {
    drafts = [];
    await openSharedId();
    await planned(2);
    await press(one('script-board-toggle'));
    const cards = find('storyboard-card-shot-2');
    for (const card of cards) await press(card);
    assert.deepEqual(drafts.map(draft => /^\d+/.exec(draft.name ?? '')?.[0]), ['2', '3']);
  });

  it('scenes with one heading and planned shots: a new version without the first is refused, and why is said', async () => {
    await openPage(ONE, TWO, ATTIC);
    await planned(0, 1);
    const now = script().source;
    await press(one('script-reimport-open'));
    await type(one('script-reimport-text'), written(TWO, ATTIC));
    const go = props(one('script-reimport-apply'));
    assert.ok(go.disabled || (go as Record<string, unknown>)['aria-disabled'], 'it can’t be put in');
    await act(async () => go.onClick?.({ preventDefault() {}, stopPropagation() {} }));
    assert.match(one('script-reimport').textContent, /Scenes 1 \(INT\. KITCHEN - DAY\), 2 \(INT\. KITCHEN - DAY\) have the same heading/);
    assert.equal(props(one('script-reimport-text')).value, written(TWO, ATTIC));
    assert.equal(script().source, now);
  });

  it('two scenes known by one id with planned shots: words can be changed, a heading is refused and the text stays', async () => {
    await openSharedId();
    await planned(0, 1);
    await edit(2, `${SECOND[0]}\n\nTYPED here.`);
    await save(2);
    assert.equal(says()[2], 'TYPED here.');
    const now = script().source;
    await edit(2, FAR);
    await save(2);
    assert.equal(script().source, now);
    assert.equal(props((await scene(2))('script-scene-text')).value, FAR);
    assert.match(one('script-scene-refused').textContent, /share their planned shots.*You can change their words/);
  });

  for (const words of ['BEN reads.', ONE[1]])
    it(`another script opened, its scene with that heading says “${words}”`, async () => {
      await openPage(ONE, ATTIC);
      const source = written([KITCHEN, words], ATTIC);
      const other = createScript({ id: 'b', castId: LEAD, name: 'Other', source, now: 1000 })!;
      await act(async () => void applySceneScriptsPatch({ scripts: [script(), other] }));
      await settle();
      await edit(0, MINE);
      await press(one('script-open-b'));
      assert.ok((await scene(0))('script-scene-edit-'), 'no editor is open in it');
      assert.equal(find('script-scene-text').length, 0);
      assert.deepEqual(
        loadSceneScriptStore().scripts.map(entry => entry.source),
        [written(ONE, ATTIC), source]
      );
      const kept = one('script-unsaved-text');
      assert.deepEqual(notices, [KEPT]);
      assert.match(kept.textContent, /typed for “INT\. KITCHEN - DAY” in “Act”/);
      assert.equal(props(all(kept).find(node => node.nodeName === 'TEXTAREA')!).value, MINE);
    });

  for (const [what, change] of [
    ['Undo', undo],
    ['Import a new version', () => importNew(written(TWO, ATTIC))],
  ] as const)
    for (const first of ['saved', 'cancelled'])
      it(`every open editor ${first} before ${what}: no words are written over`, async () => {
        await openPage(ONE, TWO, ATTIC);
        await edit(0, `EXT. ROOF - DAY\n\n${ONE[1]}`);
        await save(0);
        await edit(1, MINE);
        if (first === 'saved') await save(1);
        else await cancel();
        assert.equal(find('script-scene-text').length, 0);
        await change();
        const expected = what === 'Undo' ? [ONE[1], TWO[1], ATTIC[1]] : [TWO[1], ATTIC[1]];
        if (what === 'Undo' && first === 'saved') expected.splice(0, 2, ONE[1], TWO[1]);
        assert.deepEqual(says(), expected);
      });

  /**
   * A real second tab (script-two-tabs-page.ts, in its own thread) makes the change, and its own
   * message arrives through TabSyncInit here. The server between them is a stand-in.
   */
  for (const [what, step] of [
    ['its heading changed', { do: 'text', id: 'a', to: written(['EXT. ROOF - DAY', TWO[1]], ATTIC) }],
    ['its script deleted', { do: 'delete', id: 'a' }],
    ['its script archived', { do: 'archive', id: 'a' }],
  ] as [string, TabStep][])
    it(`typed text stays on the page: ${what} in a real second tab`, async () => {
      const { default: TabSyncInit } = await import('../TabSyncInit');
      const listening = createRoot(document.createElement('div') as unknown as Element);
      await act(async () => listening.render(createElement(TabSyncInit)));
      await openPage(TWO, ATTIC);
      await edit(0, MINE);

      const other = new Worker(new URL('../../lib/day/__tests__/script-two-tabs-page.ts', import.meta.url), {
        workerData: { castcutTab: true },
      });
      const ask = (asking: TabStep) =>
        new Promise<void>((done, failed) => {
          other.removeAllListeners('message');
          other.on('message', message => {
            if (message.failed) return failed(new Error(message.failed));
            if (!message.request) return done();
            const { request, method, body } = message;
            const kept =
              method === 'POST' ? JSON.parse(body) : { scripts: [script()], removedAt: {} };
            other.postMessage({ do: 'answer', request, body: kept } satisfies TabStep);
          });
          other.once('error', failed);
          other.postMessage(asking);
        });
      try {
        await ask({ do: 'open' });
        await settle();
        assert.equal(find('script-scene-text').length, 1, 'still open before the change');
        await ask(step);
        for (let turn = 0; turn < 250 && find('script-scene-text').length; turn += 1) await settle();
        assert.equal(find('script-scene-text').length, 0, 'the change came, the editor is gone');
        const kept = find('script-unsaved-text');
        assert.equal(kept.length, 1);
        assert.match(kept[0]!.textContent, /typed for “INT\. KITCHEN - DAY” in “Act”/);
        assert.equal(props(all(kept[0]!).find(node => node.nodeName === 'TEXTAREA')!).value, MINE);
        assert.deepEqual(notices, [KEPT]);
        const now = loadSceneScriptStore().scripts.map(entry => entry.source);
        assert.deepEqual(now, step.do === 'text' ? [step.to] : []);
      } finally {
        await other.terminate();
        await act(async () => listening.unmount());
      }
    });
});
