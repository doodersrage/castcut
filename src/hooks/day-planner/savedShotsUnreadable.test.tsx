/**
 * The saved Shots damaged (#782): the page's own copy, the stored one, or both are no list. Nothing
 * is saved over them, no script says its shot was made, no run starts, no take is called kept, and
 * the page says why. The real Shot and Script pages' hooks on the real settings and script stores;
 * the server is a stand-in.
 */
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement, useEffect } from 'react';
import type { Root } from 'react-dom/client';
import { createBlankCharacter, saveCharacters } from '@/lib/character/os';
import { createScene, SAVED_SHOTS_UNREADABLE, sceneWorkingBaseOf } from '@/lib/day/scenes';
import type { SavedScene, SceneToolCache } from '@/lib/day/scenes';
import type { SceneRun } from '@/lib/day/scene-run';
import { createScript, type SavedScript } from '@/lib/day/scene-scripts';
import { applySceneScriptsPatch, loadSceneScriptStore } from '@/lib/day/scene-script-store-client';
import { draftShots } from '@/lib/day/script-shots';
import { parseScript } from '@/lib/script/parse';
import {
  invalidateSettingsCache,
  loadSettingsCache,
  saveSharedSettings,
  saveToolSettings,
} from '@/lib/settings/cache';
import { resetBrowserStorageCache } from '@/lib/storage/browser-storage';

const MSG = 'The saved Shots can’t be read, so nothing was saved over them.';
const CAST = 'mara';
const DAMAGED = { broken: 'not a list' };

type Props = Record<string, unknown> & { onClick?: (event: unknown) => void };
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
  closest() {
    return null;
  }
  get options() {
    return all(this).filter(node => node.nodeName === 'OPTION');
  }
  getBoundingClientRect() {
    return { top: 0, left: 0, width: 0, height: 0, bottom: 0, right: 0 };
  }
}
const all = (node: Node): Node[] => [node, ...node.childNodes.flatMap(all)];
const props = (node: Node) =>
  (node as unknown as Record<string, Props>)[
    Object.keys(node).find(key => key.startsWith('__reactProps$')) ?? ''
  ] ?? ({} as Props);

const router = { push() {}, replace() {}, prefetch() {} };
mock.module('next/navigation', {
  namedExports: {
    useRouter: () => router,
    usePathname: () => '/script',
    useSearchParams: () => new URLSearchParams(),
  },
});
/** The script the writer's sheet hands over when Make the episode is pressed. */
const SOURCE = `INT. KITCHEN - DAY

Mara makes tea.

EXT. PIER - DUSK

Mara waits for the boat.
`;
mock.module('@/components/day-planner/EpisodeWriterSheet', {
  defaultExport: (sheet: { onDone: (source: string, pilot: unknown) => void }) =>
    createElement(
      'button',
      {
        'data-testid': 'episode-use',
        onClick: () =>
          sheet.onDone(SOURCE, {
            makeCast: false,
            redo: 1,
            animate: 'none',
            cutWhenDone: false,
            wideStills: true,
          }),
      },
      'Make the episode'
    ),
});
/**
 * The take a run on the page picks. In the app it picks none (it can't ask the adult check's list,
 * useSceneRun NOT_ASKED), so this stands in for a pick: what is tested is what follows one.
 */
let picks: string | null = null;

/** What the server of a run has to hand over. */
let steps: unknown[] = [];
let planned = 0;
const serve = async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input), 'http://localhost');
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  if (url.pathname === '/api/scene-scripts' && init?.method === 'POST')
    return Response.json({ script: body.script });
  if (url.pathname === '/api/script-shots') {
    planned += 1;
    return Response.json({ shots: draftShots(body.scene) });
  }
  // Answered after the page has drawn the run it starts, as a real one is.
  if (url.pathname === '/api/scene-runs/lease') {
    await new Promise(done => setTimeout(done, 50));
    return Response.json({ held: true });
  }
  if (url.pathname === '/api/scene-runs/bundle') return Response.json({});
  if (url.pathname === '/api/scene-runs/server') {
    const past = Number(url.searchParams.get('after') ?? 0);
    return Response.json({ active: true, patches: past < 1 ? steps : [] });
  }
  return new Response('{}', { status: 503 });
};

let page: Node;
let root: Root | null = null;
let createRoot: typeof import('react-dom/client').createRoot;
let hooks: {
  vm: typeof import('../useDayPlannerToolOrchestration').useDayPlannerToolOrchestration;
  page: typeof import('./useScenePage').useScenePage;
  run: typeof import('./useSceneRun').useSceneRun;
};
let ScriptTool: typeof import('@/components/day-planner/ScriptTool').default;
let MobileSceneTool: typeof import('@/components/mobile/MobileSceneTool').default;
let gallery: typeof import('@/lib/gallery/comfyui-gallery');
let patches: typeof import('@/lib/day/run-patches-client');
const realFetch = globalThis.fetch;

before(async () => {
  const doc = Object.assign(new EventTarget(), {
    nodeType: 9,
    nodeName: '#document',
    activeElement: null as unknown,
    visibilityState: 'visible',
    documentElement: { style: { setProperty() {}, removeProperty() {} }, dataset: {}, classList: { add() {}, remove() {}, toggle() {} } },
    createElement: (name: string): Node => new Node(name.toUpperCase(), doc),
    createElementNS: (_: string, name: string): Node => new Node(name, doc),
    createTextNode: (text: string): Node =>
      Object.assign(new Node('#text', doc), { nodeType: 3, nodeValue: text }),
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: () => null,
  });
  const kept = new Map<string, string>();
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, String(value)),
    removeItem: (key: string) => void kept.delete(key),
    clear: () => kept.clear(),
    key: (index: number) => [...kept.keys()][index] ?? null,
    get length() {
      return kept.size;
    },
  };
  const view = Object.assign(new EventTarget(), {
    document: doc,
    localStorage: storage,
    sessionStorage: { ...storage, getItem: () => null, setItem: () => undefined },
    location: { pathname: '/script', search: '?script=a', href: 'http://localhost/script?script=a' },
    history: { replaceState() {}, state: null },
    navigator,
    HTMLIFrameElement: class {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout: (run: () => void, ms?: number) => setTimeout(run, ms).unref(),
    setInterval: (run: () => void, ms?: number) => setInterval(run, ms).unref(),
    clearTimeout,
    clearInterval,
    requestAnimationFrame: (run: () => void) => setTimeout(run, 0),
    cancelAnimationFrame: clearTimeout,
  });
  Object.assign(view, { window: view });
  Object.assign(doc, { defaultView: view, body: new Node('BODY', doc) });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: view });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, BroadcastChannel: undefined });
  globalThis.fetch = serve as typeof fetch;
  // Play's own clean-up when the Cast changes (cast-change.ts), as the app registers it.
  await import('@/lib/play/features');
  const episode = await import('@/lib/day/episode-run');
  mock.module('@/lib/day/episode-run', {
    namedExports: {
      ...episode,
      bestSceneTake: (scene: SavedScene) => {
        const take = scene.takes.find(one => one.id === picks);
        return take
          ? { take, misses: [], advisories: [], unchecked: [], checked: true, stale: [] }
          : null;
      },
    },
  });
  ({ createRoot } = await import('react-dom/client'));
  hooks = {
    vm: (await import('../useDayPlannerToolOrchestration')).useDayPlannerToolOrchestration,
    page: (await import('./useScenePage')).useScenePage,
    run: (await import('./useSceneRun')).useSceneRun,
  };
  ScriptTool = (await import('@/components/day-planner/ScriptTool')).default;
  MobileSceneTool = (await import('@/components/mobile/MobileSceneTool')).default;
  gallery = await import('@/lib/gallery/comfyui-gallery');
  patches = await import('@/lib/day/run-patches-client');
  // Next's links look for it; set before the imports, it breaks the test's own loader.
  Object.assign(globalThis, { self: view });
});
after(() => void (globalThis.fetch = realFetch));

const wait = (ms = 60) => act(async () => void (await new Promise(done => setTimeout(done, ms))));
async function until(done: () => boolean, ms = 12_000) {
  for (const end = Date.now() + ms; Date.now() < end && !done(); ) await wait(50);
}

const shot = (id: string, extra: Partial<SavedScene> = {}): SavedScene => ({
  ...createScene({
    castId: CAST,
    id,
    name: `Shot ${id}`,
    slot: { id: 'evening', label: 'Stairs', location: 'stairwell', sceneHints: `words of ${id}` },
    now: 1,
  } as Parameters<typeof createScene>[0]),
  ...extra,
});
const take = (id: string) => ({ id, promptId: id, imageUrl: `/view/${id}.png`, at: 1 });
const good = () => [shot('one', { takes: [take('t1'), take('t2')], keptTakeId: 't1' }), shot('two')];
/** The open card of Shot one: its words, its still, and that it is open. */
const card = (): Partial<SceneToolCache> => ({
  activeSceneId: 'one',
  slots: [good()[0]!.slot],
  workingBase: sceneWorkingBaseOf(good()[0]!),
  stills: [
    { slotId: 'evening', promptId: 't1', status: 'completed', imageUrl: '/view/t1.png' },
  ] as never,
});

const store = (patch: Record<string, unknown>) =>
  saveToolSettings('scene', patch as never, { notify: false });
const storedTool = () => JSON.stringify(loadSettingsCache().tools.scene);
/** The Shots, which is open, and the open card's words and still, as stored. */
const held = () => {
  const { scenes, activeSceneId, slots, stills } = (loadSettingsCache().tools.scene ??
    {}) as SceneToolCache;
  return JSON.stringify([scenes, activeSceneId, slots, stills]);
};
const storedShots = () => JSON.stringify(loadSettingsCache().tools.scene?.scenes);
const storedRun = () => loadSettingsCache().tools.scene?.run as SceneRun | undefined;
const scripts = () => JSON.stringify(loadSceneScriptStore().scripts);
const script = (id = 'a') => loadSceneScriptStore().scripts.find(entry => entry.id === id)!;
const madeShots = (from: SavedScript | undefined) =>
  (from?.shots ?? []).filter(entry => entry.madeSceneId).length;

/** Which copies are damaged: what the page is opened with, and what is stored after that. */
const CASES = [
  ['both copies', DAMAGED, DAMAGED],
  ['only the page’s copy', DAMAGED, null],
  ['only the stored copy', null, DAMAGED],
] as const;

type Open = {
  vm: ReturnType<typeof hooks.vm>;
  page: ReturnType<typeof hooks.page>;
  runner: ReturnType<typeof hooks.run>;
};
let now: Open;
function ShotPage() {
  const vm = hooks.vm('scene');
  const scenePage = hooks.page(vm);
  // Rendered here to the end: a Queue all's hand-over to ComfyUI is left out of its record.
  const { run } = scenePage;
  const runner = hooks.run(
    vm,
    picks && run?.handOff ? { ...scenePage, run: { ...run, handOff: undefined } } : scenePage
  );
  useEffect(() => {
    now = { vm, page: scenePage, runner };
  });
  return null;
}
const mount = async (what: Parameters<typeof createElement>[0]) => {
  page = new Node('DIV', document);
  root = createRoot(page as never);
  await act(async () => root!.render(createElement(what as never)));
  await wait(150);
};
/** A page opened with one value in its copy, and another stored under it since. */
async function opened(
  what: Parameters<typeof createElement>[0],
  drawn: unknown,
  kept: unknown,
  extra: Record<string, unknown> = {}
) {
  store({ scenes: drawn ?? good(), ...extra });
  await mount(what);
  if (drawn !== kept) store({ scenes: kept ?? good() });
}

beforeEach(() => {
  window.localStorage.clear();
  resetBrowserStorageCache();
  invalidateSettingsCache();
  gallery.saveComfyGallery([]);
  picks = null;
  steps = [];
  planned = 0;
  saveCharacters([{ ...createBlankCharacter('Mara'), id: CAST }]);
  saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId: CAST });
  const made = createScript({ id: 'a', castId: CAST, name: 'Act', source: SOURCE, now: 1000 })!;
  const shots = parseScript(SOURCE).scenes.flatMap(scene => draftShots(scene));
  applySceneScriptsPatch({ scripts: [{ ...made, shots }] });
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
});

it('says the sentence the pages show', () => {
  assert.equal(SAVED_SHOTS_UNREADABLE, MSG);
});

describe('prepare a run', () => {
  const prepare = async () => {
    let result: ReturnType<Open['page']['prepareRun']> | 'threw' = null;
    const from = script();
    const made = from.shots!.slice(0, 1).map(entry => ({
      shot: entry,
      draft: { name: 'Made', slot: { id: 'evening', label: 'Made', location: 'kitchen' } },
    }));
    await act(async () => {
      try {
        result = now.page.prepareRun(from, made as never);
      } catch {
        result = 'threw';
      }
    });
    await wait();
    return result as ReturnType<Open['page']['prepareRun']> | 'threw';
  };

  for (const [what, drawn, kept] of CASES)
    it(`${what} damaged: no run comes back, and the script and the Shots stay`, async () => {
      await opened(ShotPage, drawn, kept);
      const before = [scripts(), storedShots()];
      const result = await prepare();
      assert.equal(result, null);
      assert.deepEqual([scripts(), storedShots()], before);
      assert.equal(storedRun() === undefined, true, 'no run is stored');
      assert.equal(now.page.note, MSG);
    });

  it('good Shots: the run comes back, the script names the Shot made', async () => {
    await opened(ShotPage, null, null);
    const result = await prepare();
    assert.equal(result !== 'threw' && result?.created, 1);
    assert.equal(madeShots(script()), 1);
    assert.equal((loadSettingsCache().tools.scene?.scenes as unknown[]).length, 3);
    assert.equal(Boolean(storedRun()), true);
    assert.equal(now.page.note, null);
  });
});

describe('the page opened with a card open', () => {
  it('a damaged list: nothing is written, the card stays as it is', async () => {
    store({ scenes: DAMAGED, ...card() });
    const before = held();
    await mount(ShotPage);
    await wait(300);
    assert.equal(held(), before);
    assert.equal(now.vm.slots[0]?.sceneHints, 'words of one');
    assert.equal(now.vm.stills[0]?.promptId, 't1');
    assert.equal(now.page.note, MSG);
  });

  it('only the stored list damaged, the open Shot gone from the page: the card stays', async () => {
    await opened(ShotPage, null, DAMAGED, card());
    const [, , ...before] = JSON.parse(held());
    await act(async () => now.vm.updateToolSettings({ activeSceneId: 'gone' } as never));
    await wait(300);
    assert.equal(before[0][0].sceneHints, 'words of one');
    assert.equal(held(), JSON.stringify([DAMAGED, 'gone', ...before]));
    assert.equal(now.page.note, MSG);
  });

  it('good Shots: the open one stays open; another Cast’s gives way to this Cast’s newest', async () => {
    store({ scenes: good(), ...card() });
    await mount(ShotPage);
    assert.equal(now.page.active?.id, 'one');
    assert.equal(now.page.note, null);
    await act(async () => root?.unmount());
    store({
      scenes: [shot('theirs', { castId: 'someone-else' }), shot('mine')],
      ...card(),
      activeSceneId: 'theirs',
    });
    await mount(ShotPage);
    assert.equal(now.page.active?.id, 'mine');
  });
});

describe('the Cast changed with an edit on the open card', () => {
  const typed = { ...good()[0]!.slot, sceneHints: 'typed just now' };
  const cardNow = () => {
    const { activeSceneId, slots, stills } = loadSettingsCache().tools.scene as SceneToolCache;
    return [activeSceneId, slots?.[0]?.sceneHints, stills?.[0]?.promptId];
  };
  const changeCast = async (id: string) => {
    await act(async () => now.vm.updateShared({ activeCharacterId: id }));
    await wait(300);
  };
  const start = async (extra: Record<string, unknown> = {}) => {
    saveCharacters(
      [CAST, 'zoe'].map(id => ({ ...createBlankCharacter(id), id })) as Parameters<
        typeof saveCharacters
      >[0]
    );
    store({
      scenes: [...good(), shot('hers', { castId: 'zoe' })],
      ...card(),
      stillsCharacterId: CAST,
      plateImageUrl: '/view/plate-of-mara.png',
      plateCharacterId: CAST,
      ...extra,
    });
    await mount(ShotPage);
  };
  const type = async () => {
    await act(async () => now.vm.updateToolSettings({ slots: [typed] } as never));
    await wait();
  };

  it('only the stored copy damaged: it stays, the edit stays on its card, and the page says so', async () => {
    await start();
    store({ scenes: DAMAGED });
    await type();
    assert.equal(now.page.scenes.length, 3, 'the page’s own copy is good');
    await act(async () => now.page.setNote(null));
    await changeCast('zoe');
    assert.equal(storedShots(), JSON.stringify(DAMAGED));
    assert.deepEqual(cardNow(), ['one', 'typed just now', 't1']);
    assert.equal(now.page.note, MSG);
    // The Cast did change, and doesn't get the last one's plate.
    assert.equal(loadSettingsCache().shared.activeCharacterId, 'zoe');
    assert.equal(loadSettingsCache().tools.scene?.plateImageUrl, undefined);
    assert.equal(now.page.active === null, true);
    // Back again: the card is open with the edit on it.
    await changeCast(CAST);
    assert.equal(now.page.active?.id, 'one');
    assert.equal(now.vm.slots[0]?.sceneHints, 'typed just now');
    assert.equal(storedShots(), JSON.stringify(DAMAGED));
    // The saved Shots can be read again: the edit goes into its Shot.
    store({ scenes: [...good(), shot('hers', { castId: 'zoe' })] });
    await act(async () => now.vm.updateToolSettings({ notes: 'x' } as never));
    await wait(300);
    assert.equal(storedShots()?.includes('typed just now'), true);
  });

  // The saved Shots read again with the other Cast open: whose plate each Shot then has.
  const plateOf = (cast: string) => ({
    plateImageUrl: `/view/plate-of-${cast}.png`,
    plateImageFilename: `plate-of-${cast}.png`,
    plateOriginalUrl: `/view/photo-of-${cast}.png`,
    plateOriginalFilename: `photo-of-${cast}.png`,
    plateIsolateSourceKey: `key-of-${cast}`,
    plateCharacterId: cast,
  });
  const readAgainAsZoe = async (pagePlate?: Record<string, unknown>) => {
    const saved = [
      { ...good()[0]!, outfit: plateOf(CAST) },
      good()[1]!,
      shot('hers', { castId: 'zoe' }),
    ];
    await start({
      scenes: saved,
      ...plateOf(CAST),
      workingBase: sceneWorkingBaseOf(saved[0]!),
    });
    store({ scenes: DAMAGED });
    await type();
    await changeCast('zoe');
    assert.equal(storedShots(), JSON.stringify(DAMAGED));
    if (pagePlate) await act(async () => now.vm.updateToolSettings(pagePlate as never));
    await wait();
    store({ scenes: saved });
    await act(async () => now.vm.updateToolSettings({ notes: 'x' } as never));
    await wait(300);
    assert.equal(now.page.active?.id, 'hers');
    const shots = loadSettingsCache().tools.scene?.scenes as SavedScene[];
    const one = shots.find(entry => entry.id === 'one');
    assert.equal(one?.slot.sceneHints, 'typed just now');
    assert.deepEqual(one?.outfit, plateOf(CAST));
    return shots.find(entry => entry.id === 'hers')?.outfit ?? {};
  };

  it('read again with the other Cast open, no plate on the page: the Shot keeps its own plate', async () => {
    assert.deepEqual(await readAgainAsZoe(), {});
  });

  it('read again with the other Cast’s plate on the page: each Shot has its own Cast’s', async () => {
    // As useDayPlateIsolate saves a cut-out.
    const hers = await readAgainAsZoe({
      referenceIsolated: true,
      plateIsolateFailedKey: undefined,
      ...plateOf('zoe'),
    });
    assert.deepEqual(hers, plateOf('zoe'));
  });

  it('good copies: the edit goes into its Shot, the other Cast’s opens, and back again', async () => {
    await start();
    await type();
    await changeCast('zoe');
    assert.equal(now.page.active?.id, 'hers');
    assert.equal(storedShots()?.includes('typed just now'), true);
    assert.equal(now.page.note, null);
    await changeCast(CAST);
    assert.equal(now.page.active?.id, 'one');
    assert.equal(now.vm.slots[0]?.sceneHints, 'typed just now');
    assert.equal(now.vm.stills[0]?.promptId, 't1');
  });
});

describe('a saved Shot with no slot', () => {
  /** Zoe's newest Shot, as a damaged backup holds it. */
  const hers = (slot: 'good' | 'missing' | 'null') => {
    const { slot: words, ...rest } = shot('hers', {
      castId: 'zoe',
      name: 'Terrace',
      takes: [{ ...take('t8'), note: 'softer light' }, take('t9')],
      keptTakeId: 't8',
      outfit: { footwear: 'boots' },
      fromScript: { scriptId: 'a', sceneId: 's1', shotId: 'p1' },
      updatedAt: 9,
    });
    return slot === 'good' ? { ...rest, slot: words } : slot === 'null' ? { ...rest, slot: null } : rest;
  };
  const saved = () =>
    (loadSettingsCache().tools.scene?.scenes as SavedScene[]).find(entry => entry.id === 'hers')!;
  const kept = ({ name, takes, keptTakeId, outfit, fromScript, castId }: Partial<SavedScene>) =>
    JSON.parse(JSON.stringify({ name, takes, keptTakeId, outfit, fromScript, castId }));
  const people = (active: string) => {
    saveCharacters(
      [CAST, 'zoe'].map(id => ({ ...createBlankCharacter(id), id })) as Parameters<
        typeof saveCharacters
      >[0]
    );
    saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId: active });
  };
  /** The Shot is open, nothing was saved over it, and the next save keeps what it holds. */
  const opensAndKeeps = async (before: string, slotId: string, words: string | undefined) => {
    assert.equal(now.page.active?.id, 'hers');
    assert.equal(now.vm.slots[0]?.id, slotId);
    assert.equal(now.vm.slots[0]?.sceneHints, words);
    assert.equal(now.vm.stills[0]?.promptId, 't8');
    assert.equal(storedShots(), before, 'opening alone saves nothing');
    const held = kept(saved());
    await act(async () =>
      now.vm.updateToolSettings({
        slots: [{ ...now.vm.slots[0]!, sceneHints: 'typed just now' }],
      } as never)
    );
    await wait(300);
    assert.equal(saved().slot.sceneHints, 'typed just now');
    assert.deepEqual(kept(saved()), held);
    assert.equal((loadSettingsCache().tools.scene?.scenes as unknown[]).length, 3);
  };

  for (const [what, slot, slotId, words] of [
    ['missing', 'missing', 'afternoon', undefined],
    ['null', 'null', 'afternoon', undefined],
    ['there (control)', 'good', 'evening', 'words of hers'],
  ] as const) {
    it(`${what}: the page opens it by itself`, async () => {
      people('zoe');
      store({ scenes: [...good(), hers(slot)] });
      const before = storedShots()!;
      await mount(ShotPage);
      await opensAndKeeps(before, slotId, words);
    });

    it(`${what}: a Cast change opens it`, async () => {
      people(CAST);
      store({ scenes: [...good(), hers(slot)] });
      await mount(ShotPage);
      assert.equal(now.page.active?.castId, CAST);
      const before = storedShots()!;
      await act(async () => now.vm.updateShared({ activeCharacterId: 'zoe' }));
      await wait(300);
      await opensAndKeeps(before, slotId, words);
    });

    it(`${what}: the phone page opens it by itself`, async () => {
      people('zoe');
      store({ scenes: [...good(), hers(slot)] });
      const before = storedShots()!;
      await mount(MobileSceneTool);
      await wait(300);
      assert.equal(loadSettingsCache().tools.scene?.activeSceneId, 'hers');
      assert.equal(storedShots(), before, 'opening alone saves nothing');
      const drawn = all(page).flatMap(node => Object.values(props(node)).filter(v => typeof v === 'string'));
      assert.equal(drawn.some(text => String(text).includes('Terrace')), true, 'the Shot is drawn');
    });
  }
});

describe('a damaged copy on the page over good saved Shots', () => {
  const DO: Record<string, () => unknown> = {
    'New shot': () => now.page.newScene(),
    'Delete a shot': () => now.page.deleteScene('one'),
    'a script’s save handed to the page': () => now.page.writeStored([]),
  };
  for (const [what, act_] of Object.entries(DO)) {
    it(`${what}: the saved Shots stay`, async () => {
      await opened(ShotPage, DAMAGED, null);
      const before = storedTool();
      await act(async () => void act_());
      await wait();
      assert.equal(storedTool(), before);
      assert.equal(now.page.note, MSG);
    });
    it(`${what}, both copies good: saved as before`, async () => {
      await opened(ShotPage, null, null);
      const before = storedShots();
      await act(async () => void act_());
      await wait();
      assert.equal(storedShots() === before, false);
      assert.equal(now.page.note, null);
    });
  }

  for (const [what, drawn] of [
    ['its takes are not added, and it says so', DAMAGED],
    ['both copies good: added and kept', null],
  ] as const)
    it(`Shoot from the masters, ${what}`, async () => {
      await opened(ShotPage, drawn, null);
      const before = storedShots();
      let result: unknown;
      await act(async () => {
        result = now.page.keepNewTakes([{ sceneId: 'two', take: take('cut'), from: {} }], 'run');
      });
      await wait();
      assert.deepEqual(result, { gone: [], beside: [], ...(drawn ? { unread: true } : {}) });
      assert.equal(storedShots() === before, Boolean(drawn));
      assert.equal(now.page.note, drawn ? MSG : null);
    });

  it('Restore a removed take: it stays in Recently deleted, and comes back once they can be read', async () => {
    const { addToTrash, loadTrash, sceneTakeTrashItem } = await import('@/lib/gallery/trash');
    const item = sceneTakeTrashItem({
      take: take('gone'),
      sceneId: 'one',
      sceneName: 'Shot one',
      index: 0,
      wasKept: false,
      castId: CAST,
    } as never);
    await opened(ShotPage, DAMAGED, null);
    addToTrash([item]);
    const before = storedShots();
    await act(async () => void now.page.restoreTake(item.id));
    await wait();
    assert.equal(storedShots(), before);
    assert.equal(loadTrash().some(entry => entry.id === item.id), true);
    await act(async () => root?.unmount());
    await mount(ShotPage);
    await act(async () => void now.page.restoreTake(item.id));
    await wait();
    assert.equal(loadTrash().some(entry => entry.id === item.id), false);
    assert.equal(storedShots() === before, false);
  });
});

describe('what follows a save of Shots that is refused, only the stored copy damaged', () => {
  /** A Short card's own version of a shot of the script, waiting for an answer. */
  const waiting = () => {
    const sceneId = parseScript(SOURCE).scenes[0]!.id;
    const own = shot('card', {
      fromDaySlot: 'morning',
      fromScript: { scriptId: 'a', sceneId, shotId: script().shots![0]!.id },
      slot: { id: 'morning', label: 'Kitchen', location: 'KITCHEN', sceneHints: 'Mara makes tea.' },
    } as Partial<SavedScene>);
    return {
      ...own,
      pendingEdit: {
        slot: { ...own.slot, sceneHints: 'Mara breaks a cup.' },
        baseRev: 0,
        at: 2,
        from: 'short' as const,
      },
    } as SavedScene;
  };
  const DO: Record<string, () => unknown> = {
    'Keep the card’s version': () => now.page.chooseVersion('card', 'page'),
    'Make it a shot': () => {
      const from = script();
      return now.page.makeSceneFrom(
        { name: 'Made', slot: { id: 'evening', label: 'Made', location: 'kitchen' } } as never,
        id => ({
          scripts: [
            { ...from, shots: from.shots!.map((one, n) => (n ? one : { ...one, madeSceneId: id })) },
          ],
        })
      );
    },
  };
  for (const [what, act_] of Object.entries(DO)) {
    for (const [copy, kept] of [
      ['damaged: the script stays', DAMAGED],
      ['good: the script follows', null],
    ] as const)
      it(`${what}, ${copy}`, async () => {
        store({ scenes: [...good(), waiting()] });
        await mount(ShotPage);
        if (kept) store({ scenes: kept });
        const before = scripts();
        await act(async () => void act_());
        await wait();
        assert.equal(scripts() === before, Boolean(kept));
        assert.equal(now.page.note, kept ? MSG : null);
        if (kept) assert.equal(storedShots(), JSON.stringify(kept));
      });
  }
  it('Remove a take: said, and nothing goes to Recently deleted', async () => {
    const { loadTrash } = await import('@/lib/gallery/trash');
    await opened(ShotPage, null, DAMAGED, card());
    await act(async () => void now.page.removeTake('t2'));
    await wait();
    assert.equal(loadTrash().some(entry => entry.sceneId === 'one'), false);
    assert.equal(now.page.note, MSG);
  });
});

const run = (extra: Partial<SceneRun>): SceneRun =>
  ({
    id: 'run-1',
    castId: CAST,
    label: 'A run',
    items: [{ sceneId: 'one', include: true }],
    maxTakes: 4,
    maxMinutes: 60,
    skipKept: false,
    state: 'prepared',
    position: 0,
    log: [],
    createdAt: 1,
    updatedAt: 1,
    ...extra,
  }) as SceneRun;

describe('a step of a server run', () => {
  const onServer = run({ onServer: true, state: 'running' });
  const step = () => [
    {
      seq: 1,
      at: 1,
      patch: {
        scene: { ...good()[0]!, takes: [...good()[0]!.takes, take('from-the-server')] },
        run: { ...onServer, position: 1 },
      },
    },
  ];
  for (const [what, drawn, kept] of CASES)
    it(`${what} damaged: said as not shown, tried again, nothing of it saved`, async () => {
      await opened(ShotPage, drawn, kept, { run: onServer });
      const before = storedTool();
      steps = step();
      await until(() => now.runner.serverRunNotShown, 9000);
      assert.equal(now.runner.serverRunNotShown, true);
      assert.equal(patches.appliedServerSeq('run-1'), 0);
      assert.equal(storedTool(), before);
    });
  it('good Shots: its take is filed and the step is done with', async () => {
    await opened(ShotPage, null, null, { run: onServer });
    steps = step();
    await until(() => patches.appliedServerSeq('run-1') === 1, 9000);
    await wait();
    assert.equal(now.runner.serverRunNotShown, false);
    assert.equal(patches.appliedServerSeq('run-1'), 1);
    assert.equal(storedShots()?.includes('from-the-server'), true);
  });
});

describe('a run on the page that keeps its take', () => {
  const ready = async (kept: unknown) => {
    picks = 't2';
    gallery.saveComfyGallery([
      {
        id: 'entry-t2',
        promptId: 't2',
        status: 'completed',
        images: [{ filename: 't2.png', subfolder: '', type: 'output' }],
        prompt: 'a stairwell',
        createdAt: 1,
        updatedAt: 1,
      },
    ] as never);
    await opened(ShotPage, null, kept, {
      ...card(),
      run: run({
        auto: { keep: true, redo: 0, animate: 'none' } as never,
        current: { sceneId: 'one', promptId: 't2', at: 1 } as never,
      }),
    });
    await act(async () => now.runner.queueAll());
    await until(() => ['paused', 'done', 'handed'].includes(storedRun()?.state ?? ''), 20_000);
  };
  const keptLines = () => storedRun()!.log.filter(line => line.event === 'kept').length;

  it('not saved: the run pauses saying why, and no take is called kept', async () => {
    await ready(DAMAGED);
    assert.equal(keptLines(), 0);
    assert.equal(storedRun()!.state, 'paused');
    assert.equal(storedRun()!.stopReason?.includes(MSG), true);
    assert.equal(storedShots(), JSON.stringify(DAMAGED));
  });
  it('good Shots: the take is kept and the run goes on to its end', async () => {
    await ready(null);
    assert.equal(keptLines(), 1);
    assert.equal(storedRun()!.state, 'done');
    const one = (loadSettingsCache().tools.scene?.scenes as SavedScene[]).find(s => s.id === 'one');
    assert.equal(one?.keptTakeId, 't2');
  });
});

describe('the Script page', () => {
  const find = (id: string) => all(page).filter(node => props(node)['data-testid'] === id);
  const text = (id: string) => find(id).map(node => node.textContent).join(' ');
  const press = async (id: string) => {
    const [found] = find(id);
    assert.equal(Boolean(found), true, `${id} is on the page`);
    let threw = '';
    await act(async () => {
      try {
        props(found!).onClick!({ preventDefault() {}, stopPropagation() {} });
      } catch (error) {
        threw = String(error);
      }
    });
    await wait();
    return threw;
  };

  for (const [what, drawn, kept] of CASES) {
    it(`Prepare a run, ${what} damaged: says so beside the button, the script stays`, async () => {
      await opened(ScriptTool, drawn, kept);
      const before = [scripts(), storedShots()];
      assert.equal(await press('script-prepare-run'), '');
      assert.equal(text('script-prepare-note'), MSG);
      assert.equal(text('script-page-note'), MSG);
      assert.deepEqual([scripts(), storedShots()], before);
    });
    it(`Make the episode, ${what} damaged: says so, no run, no shot marked as made`, async () => {
      await opened(ScriptTool, drawn, kept);
      const before = storedShots();
      await press('episode-use');
      await until(() => text('script-autopilot').includes('stopped'));
      assert.equal(text('script-autopilot'), `The autopilot stopped: ${MSG}`);
      assert.equal(storedShots(), before);
      assert.equal(storedRun() === undefined, true);
      assert.equal(loadSceneScriptStore().scripts.reduce((n, one) => n + madeShots(one), 0), 0);
    });
  }

  it('Prepare a run, good Shots: the shots are made and the run listed', async () => {
    await opened(ScriptTool, null, null);
    assert.equal(await press('script-prepare-run'), '');
    assert.match(text('script-prepare-note'), /planned shots? made · the run is listed below/);
    assert.equal(text('script-page-note'), '');
    assert.equal(madeShots(script()) > 0, true);
    assert.equal(Boolean(storedRun()), true);
  });
  it('Make the episode, good Shots: the run is started', async () => {
    await opened(ScriptTool, null, null);
    await press('episode-use');
    await until(() => /The run has started|stopped/.test(text('script-autopilot')));
    assert.match(text('script-autopilot'), /^The run has started/);
    assert.equal(planned > 0, true);
    assert.equal(Boolean(storedRun()), true);
  });
});
