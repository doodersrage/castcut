/**
 * Shoot from the masters and Remove a take write onto the Shots as they are when they write, not
 * as they were at the click (#809). The real useScenePage, useCachedSettings and
 * SceneShootFromMasters on made-up Shots, under a small stand-in for React that runs effects (the
 * repo has no DOM renderer): renders and effects run when the test says so.
 */
import assert from 'node:assert/strict';
import { before, beforeEach, describe, it, mock } from 'node:test';
import * as realReact from 'react';
import { DEFAULT_EPISODE_AUTOPILOT } from '../../lib/day/episode-autopilot';
import { SCENE_SCRIPTS_CHANGED_EVENT } from '../../lib/day/scene-script-store';
import { loadSceneScriptStore } from '../../lib/day/scene-script-store-client';
import { setScriptShotsPatch } from '../../lib/day/scene-scripts';
import { draftShots, shotsForScene } from '../../lib/day/script-shots';
import { parseScript } from '../../lib/script/parse';
import type { DaySlot } from '../../lib/day/planner';
import type { SavedScene, SceneTake, SceneToolCache } from '../../lib/day/scenes';

type Hook = {
  value?: unknown;
  set?: (next: unknown) => void;
  deps?: readonly unknown[];
  run?: () => unknown;
  cleanup?: unknown;
};

/** One mounted component: its hooks by position. */
class Root<T> {
  hooks: Hook[] = [];
  at = 0;
  dirty = true;
  renders = 0;
  left = false;
  out!: T;
  constructor(readonly body: () => T) {}
  hook(): Hook {
    return (this.hooks[this.at++] ??= {});
  }
  render() {
    focus(this);
    this.at = 0;
    this.dirty = false;
    this.renders += 1;
    this.out = this.body();
  }
  effects() {
    for (const hook of this.hooks) {
      const run = hook.run;
      if (!run) continue;
      hook.run = undefined;
      if (typeof hook.cleanup === 'function') hook.cleanup();
      hook.cleanup = run();
    }
  }
  /** Renders and effects until nothing is left to do; a loop fails. */
  async settle() {
    for (let round = 0; round < 25; round += 1) {
      await tick();
      if (this.left || !this.dirty) return;
      this.render();
      this.effects();
    }
    assert.fail('the page keeps rendering');
  }
  leave() {
    this.left = true;
    for (const hook of this.hooks) if (typeof hook.cleanup === 'function') hook.cleanup();
  }
}
let current: Root<unknown>;
function focus(root: Root<unknown>) {
  current = root;
}
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const same = (a?: readonly unknown[], b?: readonly unknown[]) =>
  Boolean(a && b && a.length === b.length && a.every((entry, i) => Object.is(entry, b[i])));
const memo = <V,>(make: () => V, deps: readonly unknown[]): V => {
  const hook = current.hook();
  if (!same(hook.deps, deps)) Object.assign(hook, { value: make(), deps });
  return hook.value as V;
};
const hooks = {
  useState(initial: unknown) {
    const root = current;
    const hook = root.hook();
    if (!hook.set) {
      hook.value = typeof initial === 'function' ? initial() : initial;
      hook.set = next => {
        const value = typeof next === 'function' ? next(hook.value) : next;
        if (Object.is(value, hook.value)) return;
        hook.value = value;
        root.dirty = true;
      };
    }
    return [hook.value, hook.set];
  },
  useRef(initial: unknown) {
    const hook = current.hook();
    return (hook.value ??= { current: initial });
  },
  useMemo: memo,
  useCallback: (fn: unknown, deps: readonly unknown[]) => memo(() => fn, deps),
  useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get(),
  useEffect(run: () => unknown, deps?: readonly unknown[]) {
    const hook = current.hook();
    if (deps && same(hook.deps, deps)) return;
    Object.assign(hook, { run, deps });
  },
};
const { default: _default, ...reactExports } = realReact as Record<string, unknown>;
mock.module('react', {
  defaultExport: { ...reactExports, ...hooks },
  namedExports: { ...reactExports, ...hooks },
});

let answer: ((ok: boolean) => void) | null = null;
mock.module('@/components/ui/ConfirmDialog', {
  namedExports: { confirmAction: () => new Promise<boolean>(resolve => (answer = resolve)) },
});
/** The Undo notice: shown (its undo kept), or not shown at all. */
let noticeShows = true;
let undo: (() => void) | null = null;
mock.module('@/lib/app/undo-notice', {
  namedExports: {
    undoNotice: (input: { undo: () => void }) => {
      undo = input.undo;
      return noticeShows;
    },
  },
});

type Element = { props?: Record<string, unknown> };
/** The element with this test id in what a component returned. */
function byTestId(node: unknown, id: string): Element | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = byTestId(child, id);
      if (found) return found;
    }
    return null;
  }
  const element = node as Element | null;
  if (!element || typeof element !== 'object') return null;
  if (element.props?.['data-testid'] === id) return element;
  return byTestId(element.props?.children, id);
}

let modules: {
  settings: typeof import('../useCachedSettings');
  page: typeof import('./useScenePage');
  masters: typeof import('../../components/day-planner/SceneShootFromMasters');
  scenes: typeof import('../../lib/day/scenes');
  cache: typeof import('../../lib/settings/cache');
  storage: typeof import('../../lib/storage/browser-storage');
  trash: typeof import('../../lib/gallery/trash');
  script: typeof import('../../components/day-planner/useSceneScriptsState');
  scriptStore: typeof import('./useSceneScripts');
};
before(async () => {
  modules = {
    settings: await import('../useCachedSettings'),
    page: await import('./useScenePage'),
    masters: await import('../../components/day-planner/SceneShootFromMasters'),
    scenes: await import('../../lib/day/scenes'),
    cache: await import('../../lib/settings/cache'),
    storage: await import('../../lib/storage/browser-storage'),
    trash: await import('../../lib/gallery/trash'),
    script: await import('../../components/day-planner/useSceneScriptsState'),
    scriptStore: await import('./useSceneScripts'),
  };
});

const CAST = 'mara';
/** The Cast the page is on. */
let castNow = CAST;
const SLOT = { id: 'evening', label: 'Stairs', location: 'stairwell' } as DaySlot;
const take = (id: string, extra: Partial<SceneTake> = {}): SceneTake => ({
  id,
  promptId: id,
  imageUrl: `/${id}.png`,
  at: 1,
  ...extra,
});
function shot(id: string, name: string, extra: Partial<SavedScene> = {}): SavedScene {
  return {
    ...modules.scenes.createScene({
      castId: CAST,
      id,
      name,
      slot: { ...SLOT, sceneHints: `beat of ${id}` } as DaySlot,
      fromScript: { scriptId: 's1', sceneId: 'a', shotId: id },
      now: 1,
    }),
    ...extra,
  };
}
/** The wide with its kept take, and two shots to cut from it. */
const shots = (): SavedScene[] => [
  shot('wide', '1A · Establishing', {
    allowCompanions: true,
    takes: [take('wide-1')],
    keptTakeId: 'wide-1',
  }),
  shot('close', '1B close', {
    takes: [take('c1'), take('c2')],
    keptTakeId: 'c1',
    keptBy: { takeId: 'c1', by: 'run' },
  }),
  shot('other', '1C other'),
];

let windowListeners: Map<string, Set<() => void>>;
function installWindow() {
  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  };
  windowListeners = new Map();
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: storage,
      sessionStorage: storage,
      location: { pathname: '/scene', search: '', href: 'http://localhost/scene' },
      addEventListener: (type: string, listener: () => void) => {
        windowListeners.set(type, (windowListeners.get(type) ?? new Set()).add(listener));
      },
      removeEventListener: (type: string, listener: () => void) =>
        void windowListeners.get(type)?.delete(listener),
      dispatchEvent: (event: Event) => {
        if (event.type === SCENE_SCRIPTS_CHANGED_EVENT)
          for (const run of windowListeners.get(event.type) ?? []) run();
        return true;
      },
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
    },
  });
  modules.storage.resetBrowserStorageCache();
}

const save = (patch: Partial<SceneToolCache>) =>
  modules.cache.saveToolSettings('scene', patch as never, { notify: false });
const stored = (): SavedScene[] =>
  modules.scenes.normalizeSavedScenes(modules.cache.loadSettingsCache().tools.scene?.scenes);
const storedShot = (id: string) => stored().find(scene => scene.id === id);
const takeIds = (scene?: SavedScene) => scene?.takes.map(entry => entry.id) ?? [];
const isCut = (id?: string) => Boolean(id?.startsWith('master-'));

function openPage() {
  return new Root(() => {
    const settings = modules.settings.useCachedSettings('scene', { scenes: [] } as never);
    const cache = settings.toolSettings as SceneToolCache;
    const stillsRef = hooks.useRef([]) as { current: unknown[] };
    const page = modules.page.useScenePage({
      mounted: settings.mounted,
      toolSettings: cache,
      updateToolSettings: settings.updateToolSettings,
      stillsRef,
      character: { id: castNow },
      stills: cache.stills ?? [],
      slots: cache.slots?.length ? cache.slots : [SLOT],
      shared: settings.shared,
    } as never);
    const masters = modules.masters.default({ page });
    return { page, masters, update: settings.updateToolSettings as (patch: object) => void };
  });
}
type Page = ReturnType<typeof openPage>;

async function opened(scenes = shots(), extra: Partial<SceneToolCache> = {}): Promise<Page> {
  save({ scenes, activeSceneId: 'close', ...extra });
  const root = openPage();
  root.render();
  root.effects();
  await root.settle();
  return root;
}

let cuts: Array<() => void> = [];
/** Presses the button; `land` answers every cut and waits for the save. */
async function shoot(root: Page) {
  const button = byTestId(root.out.masters, 'scene-shoot-from-masters');
  assert.ok(button, 'the button is there');
  (button.props!.onClick as () => void)();
  await root.settle();
  return async () => {
    while (cuts.length) {
      cuts.shift()!();
      await tick();
      await root.settle();
    }
  };
}
const noteOf = (root: Page) =>
  String(byTestId(root.out.masters, 'scene-shoot-from-masters-done')?.props?.children ?? '');

beforeEach(() => {
  installWindow();
  castNow = CAST;
  cuts = [];
  answer = null;
  undo = null;
  noticeShows = true;
  mock.method(globalThis, 'fetch', (url: unknown) =>
    String(url) === '/api/scene-master'
      ? new Promise(resolve =>
          cuts.push(() =>
            resolve({
              json: async () => ({ available: true, image: { filename: 'cut.png' } }),
            })
          )
        )
      : Promise.reject(new Error('no server'))
  );
});

describe('Shoot from the masters adds its cuts to the Shots as they are when they land', () => {
  it('nothing else happens: every cut is added and kept as the run’s', async () => {
    const root = await opened();
    const land = await shoot(root);
    await land();
    for (const id of ['close', 'other']) {
      const scene = storedShot(id)!;
      assert.ok(isCut(scene.keptTakeId), id);
      assert.equal(scene.keptBy?.by, 'run');
    }
    assert.deepEqual(takeIds(storedShot('close')).slice(0, 2), ['c1', 'c2']);
    assert.match(noteOf(root), /^2 shots cut from their masters and kept — Animate/);
    assert.deepEqual(root.out.page.scenes, stored(), 'the screen shows what is stored');
  });

  it('an edit, a new Shot and a take that arrive during the cuts stay', async () => {
    const root = await opened();
    const land = await shoot(root);
    root.out.page.renameScene('other', 'Renamed');
    await root.settle();
    const list = stored();
    save({
      scenes: [
        ...list.map(scene =>
          scene.id === 'close' ? { ...scene, takes: [...scene.takes, take('landed')] } : scene
        ),
        shot('new', 'Added'),
      ],
    });
    await land();
    assert.equal(storedShot('other')!.name, 'Renamed');
    assert.ok(storedShot('new'));
    assert.deepEqual(takeIds(storedShot('close')).slice(0, 3), ['c1', 'c2', 'landed']);
    assert.ok(isCut(storedShot('close')!.keptTakeId));
  });

  it('a Shot deleted during the cuts stays deleted, and the note says so', async () => {
    const root = await opened();
    const land = await shoot(root);
    root.out.page.deleteScene('other');
    await root.settle();
    await land();
    assert.equal(storedShot('other'), undefined);
    assert.ok(isCut(storedShot('close')!.keptTakeId));
    assert.match(noteOf(root), /^1 shot cut from their masters and kept · 1 cut but deleted/);
    assert.match(noteOf(root), /\(1C\)/);
  });

  it('a take kept by hand during the cuts stays kept, the cut beside it', async () => {
    const root = await opened();
    const land = await shoot(root);
    root.out.page.keepTake('c2');
    await root.settle();
    await land();
    const scene = storedShot('close')!;
    assert.equal(scene.keptTakeId, 'c2');
    assert.equal(scene.keptBy?.by, 'hand');
    assert.ok(takeIds(scene).some(isCut));
    assert.match(noteOf(root), /1 cut and added beside the take you kept meanwhile \(1B\)/);
  });

  it('a take kept by hand before the cuts gives way to the cut, as before', async () => {
    const list = shots();
    list[1] = { ...list[1]!, keptBy: { takeId: 'c1', by: 'hand' } };
    const root = await opened(list);
    const land = await shoot(root);
    await land();
    assert.ok(isCut(storedShot('close')!.keptTakeId));
  });

  it('a take removed during the cuts stays removed', async () => {
    const root = await opened();
    const land = await shoot(root);
    await root.out.page.removeTake('c2');
    await root.settle();
    await land();
    const ids = takeIds(storedShot('close'));
    assert.ok(!ids.includes('c2'));
    assert.ok(ids.some(isCut));
  });

  it('the settings can’t be read as the cuts land: the note doesn’t call the Shots deleted', async () => {
    const root = await opened();
    const land = await shoot(root);
    const { SETTINGS_CACHE_KEY: key } = modules.cache;
    const settings = modules.storage.readBrowserValue<unknown>(key);
    modules.storage.removeBrowserKey(key);
    await land();
    assert.match(noteOf(root), /^0 shots .* · 2 cut but not added, because your Shots couldn’t be/);
    assert.doesNotMatch(noteOf(root), /deleted/);
    assert.equal(modules.cache.loadSettingsCache().tools.scene?.scenes, undefined, 'not written');
    modules.storage.writeBrowserValue(key, settings);
    assert.deepEqual(takeIds(storedShot('close')), ['c1', 'c2']);
  });

  it('the page left during the cuts: they are still added to the stored Shots', async () => {
    const root = await opened();
    const land = await shoot(root);
    root.leave();
    save({ scenes: stored().map(s => (s.id === 'other' ? { ...s, name: 'Later' } : s)) });
    await land();
    assert.equal(storedShot('other')!.name, 'Later');
    assert.ok(isCut(storedShot('other')!.keptTakeId));
  });
});

const MADE = (from: SavedScene) => [
  { sceneId: from.id, take: { id: 'master-lead-waist-x', imageUrl: '/cut.png' }, from },
];

describe('a save on the stored Shots and this page’s other saves', () => {
  it('an edit not stored yet is kept, and doesn’t come back over the cut', async () => {
    const root = await opened();
    const from = storedShot('close')!;
    const { page } = root.out;
    page.renameScene('other', 'First');
    page.renameScene('wide', 'Second · Establishing');
    assert.equal(storedShot('wide')!.name, '1A · Establishing', 'not stored yet');
    page.keepNewTakes(MADE(from), 'run');
    page.keepNewTakes([{ ...MADE(from)[0]!, sceneId: 'other' }], 'run');
    await root.settle();
    assert.equal(storedShot('wide')!.name, 'Second · Establishing');
    assert.ok(isCut(storedShot('close')!.keptTakeId));
    assert.ok(isCut(storedShot('other')!.keptTakeId));
  });

  it('saves that follow each other in microtasks: each reads the one before', async () => {
    const root = await opened();
    const from = storedShot('close')!;
    const { page, update } = root.out;
    // A save of something else queues the flush first; the Shots' save then joins it.
    update({ jobLog: [] });
    let seen = '';
    queueMicrotask(() => {
      // Runs after the first save lets its list go, and before the rename below is stored.
      queueMicrotask(() => {
        queueMicrotask(() => {
          page.keepNewTakes([{ ...MADE(from)[0]!, sceneId: 'other' }], 'run');
          seen = 'ran';
        });
        page.keepNewTakes(MADE(from), 'run');
      });
      page.renameScene('wide', 'Between · Establishing');
    });
    page.renameScene('other', 'Outer');
    await root.settle();
    assert.equal(seen, 'ran');
    assert.equal(storedShot('wide')!.name, 'Between · Establishing');
    assert.ok(isCut(storedShot('close')!.keptTakeId));
    assert.ok(isCut(storedShot('other')!.keptTakeId));
  });

  it('the unsaved list is let go once stored: a later change elsewhere is read', async () => {
    const root = await opened();
    const from = storedShot('close')!;
    root.out.page.renameScene('other', 'Mine');
    // No macrotask between: only the save's own microtasks.
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
    assert.equal(storedShot('other')!.name, 'Mine');
    save({ scenes: [...stored(), shot('elsewhere', 'From another tab')] });
    root.out.page.keepNewTakes(MADE(from), 'run');
    await root.settle();
    assert.ok(storedShot('elsewhere'));
  });

  it('before the settings are loaded nothing is written over them', async () => {
    save({ scenes: shots(), activeSceneId: 'close' });
    const root = openPage();
    root.render();
    root.effects();
    const from = storedShot('close')!;
    const stopped = root.out.page.keepNewTakes([{ ...MADE(from)[0]!, sceneId: 'none' }], 'run');
    assert.deepEqual(stopped.gone, ['none']);
    assert.ok(!root.out.page.restoreTake('none'));
    await root.settle();
    assert.deepEqual(
      stored().map(scene => [scene.id, takeIds(scene)]),
      shots().map(scene => [scene.id, takeIds(scene)])
    );
    assert.deepEqual(root.out.page.scenes, stored());
  });

  it('a save the disk refuses: the next one still builds on it', async () => {
    const root = await opened();
    const from = storedShot('close')!;
    let refused = 0;
    (window.localStorage as { setItem: unknown }).setItem = () => {
      refused += 1;
      throw new Error('quota exceeded');
    };
    root.out.page.renameScene('other', 'Refused');
    await root.settle();
    root.out.page.keepNewTakes(MADE(from), 'run');
    await root.settle();
    assert.ok(refused > 0, 'the disk was asked');
    assert.equal(storedShot('other')!.name, 'Refused');
    assert.ok(isCut(storedShot('close')!.keptTakeId));
  });
});

describe('effects left over from the render before such a save', () => {
  it('don’t write their older list back, and run again: a take landing is filed', async () => {
    const root = await opened();
    const from = storedShot('close')!;
    // A take lands on the card: rendered, its effects not run yet.
    root.out.update({
      stills: [{ slotId: 'evening', promptId: 'fresh', imageUrl: '/fresh.png', status: 'completed' }],
    });
    root.render();
    root.out.page.keepNewTakes(MADE(from), 'run');
    root.effects();
    await root.settle();
    const ids = takeIds(storedShot('close'));
    assert.ok(ids.some(isCut), 'the cut is there');
    assert.ok(ids.includes('fresh'), 'and the take that landed');
    const { renders } = root;
    await root.settle();
    assert.equal(root.renders, renders, 'and it rests');
  });

  /** What a run on the server sends for a Shot: one more take. */
  const runPatch = () => {
    const other = storedShot('other')!;
    return { scene: { ...other, takes: [...other.takes, take('run-1')] } };
  };
  const assertBoth = () => {
    assert.ok(isCut(storedShot('close')!.keptTakeId), 'the cut is there');
    assert.ok(takeIds(storedShot('other')).includes('run-1'), 'and the run’s take');
  };

  it('a run’s patch before the next render builds on the save', async () => {
    const root = await opened();
    root.out.page.keepNewTakes(MADE(storedShot('close')!), 'run');
    root.out.page.applyServerPatch(runPatch());
    await root.settle();
    assertBoth();
  });

  it('and still does after the effects of the render before it', async () => {
    const root = await opened();
    root.out.page.renameScene('wide', 'Renamed · Establishing');
    root.render();
    root.out.page.keepNewTakes(MADE(storedShot('close')!), 'run');
    root.effects();
    root.out.page.applyServerPatch(runPatch());
    await root.settle();
    assertBoth();
    assert.equal(storedShot('wide')!.name, 'Renamed · Establishing');
  });

  it('the Cast changed just before: its Shot opens, the last edit and the cut are kept', async () => {
    const root = await opened([...shots(), shot('hers', 'Her shot', { castId: 'nia' })]);
    root.out.update({ slots: [{ ...SLOT, sceneHints: 'edited on the card' }] });
    castNow = 'nia';
    root.render();
    root.out.page.keepNewTakes(MADE(storedShot('close')!), 'run');
    root.effects();
    await root.settle();
    assert.equal(root.out.page.active?.id, 'hers');
    assert.ok(isCut(storedShot('close')!.keptTakeId));
    assert.equal(storedShot('close')!.slot.sceneHints, 'edited on the card');
  });

  it('a check that settles right after the save is filed too', async () => {
    const list = shots();
    list[2] = { ...list[2]!, renderingTakeIds: ['job-1'] };
    const root = await opened(list);
    const from = storedShot('close')!;
    root.out.page.keepNewTakes(MADE(from), 'run');
    const gallery = await import('../../lib/gallery/comfyui-gallery');
    gallery.saveComfyGallery(
      [
        {
          id: 'g1',
          promptId: 'job-1',
          status: 'completed',
          prompt: '',
          queuedAt: 1,
          images: [{ filename: 'job.png', subfolder: '', type: 'output' }],
        } as never,
      ],
      { syncRemote: false }
    );
    // The gallery's event reaches the listener of the render before the save.
    for (const listeners of windowListeners.values()) {
      for (const listener of [...listeners]) listener();
    }
    assert.equal(root.dirty, true);
    await root.settle();
    assert.ok(isCut(storedShot('close')!.keptTakeId));
    assert.deepEqual(storedShot('other')!.renderingTakeIds ?? [], []);
    assert.deepEqual(takeIds(storedShot('other')), ['job-1']);
  });
});

/** While a question or a notice is open: an edit, a new Shot, a take landing on the same Shot. */
function meanwhile() {
  save({
    scenes: [
      ...stored().map(scene =>
        scene.id === 'close'
          ? { ...scene, name: 'Edited', takes: [...scene.takes, take('landed')] }
          : scene
      ),
      shot('new', 'Added'),
    ],
  });
}
function assertMeanwhileKept() {
  assert.equal(storedShot('close')!.name, 'Edited');
  assert.ok(takeIds(storedShot('close')).includes('landed'));
  assert.ok(storedShot('new'));
}

describe('Remove a take works on the Shots as they are after the question', () => {
  it('the kept take goes; what arrived during the question stays', async () => {
    const root = await opened();
    const removing = root.out.page.removeTake('c1');
    meanwhile();
    answer!(true);
    await removing;
    await root.settle();
    assertMeanwhileKept();
    assert.ok(!takeIds(storedShot('close')).includes('c1'));
    assert.equal(storedShot('close')!.keptTakeId, undefined);
    const [item] = modules.trash.loadTrash();
    assert.equal(item?.take?.id, 'c1');
    assert.equal(item?.wasKept, true);
  });

  it('No changes nothing', async () => {
    const root = await opened();
    const removing = root.out.page.removeTake('c1');
    answer!(false);
    await removing;
    await root.settle();
    assert.equal(storedShot('close')!.keptTakeId, 'c1');
    assert.equal(modules.trash.loadTrash().length, 0);
  });

  it('another take kept by hand during the question stays kept', async () => {
    const root = await opened();
    const removing = root.out.page.removeTake('c1');
    root.out.page.keepTake('c2');
    await root.settle();
    answer!(true);
    await removing;
    await root.settle();
    assert.equal(storedShot('close')!.keptTakeId, 'c2');
    assert.ok(!takeIds(storedShot('close')).includes('c1'));
  });

  it('a Shot deleted during the question stays deleted', async () => {
    const root = await opened();
    const removing = root.out.page.removeTake('c1');
    save({ scenes: stored().filter(scene => scene.id !== 'close') });
    answer!(true);
    await removing;
    await root.settle();
    assert.equal(storedShot('close'), undefined);
  });

  it('Undo puts the take back into the Shot as it is then', async () => {
    const root = await opened();
    await root.out.page.removeTake('c2');
    await root.settle();
    assert.deepEqual(takeIds(storedShot('close')), ['c1']);
    meanwhile();
    undo!();
    await root.settle();
    assertMeanwhileKept();
    assert.equal(storedShot('close')!.takes[1]?.imageUrl, '/c2.png');
    assert.equal(modules.trash.loadTrash().length, 0);
  });

  it('Undo after the Shot was deleted doesn’t bring it back; the take stays in the trash', async () => {
    const root = await opened();
    await root.out.page.removeTake('c2');
    await root.settle();
    save({ scenes: stored().filter(scene => scene.id !== 'close') });
    undo!();
    await root.settle();
    assert.equal(storedShot('close'), undefined);
    assert.equal(modules.trash.loadTrash().length, 1);
  });

  it('with no notice to undo from it asks, and removes the take once', async () => {
    noticeShows = false;
    const root = await opened();
    await root.out.page.removeTake('c2');
    await root.settle();
    assert.equal(storedShot('close')!.takes.length, 2, 'back while it asks');
    answer!(true);
    await root.settle();
    assert.deepEqual(takeIds(storedShot('close')), ['c1']);
    assert.equal(modules.trash.loadTrash().length, 1);
  });
});

describe('the autopilot starts its run on the Shots as stored then (#807)', () => {
  const SOURCE = 'INT. CAFE - DAY\n\nNORA\nMorning.\n\nEXT. HARBOUR - DUSK\n\nNORA\nRough out there.\n';
  const [cafe] = parseScript(SOURCE).scenes;
  let started: Array<{ items: Array<{ sceneId: string }> }> = [];

  /** Script's page: the Shots, the script store and Script's own state, all real. */
  function openScriptPage() {
    return new Root(() => {
      const settings = modules.settings.useCachedSettings('scene', { scenes: [] } as never);
      const cache = settings.toolSettings as SceneToolCache;
      const page = modules.page.useScenePage({
        mounted: settings.mounted,
        toolSettings: cache,
        updateToolSettings: settings.updateToolSettings,
        stillsRef: hooks.useRef([]),
        character: { id: castNow },
        stills: cache.stills ?? [],
        slots: cache.slots?.length ? cache.slots : [SLOT],
        shared: settings.shared,
      } as never);
      const scripts = modules.scriptStore.useSceneScripts({
        mounted: settings.mounted,
        toolSettings: cache as never,
        updateToolSettings: settings.updateToolSettings as never,
      });
      const script = modules.script.useSceneScriptsState({
        castId: CAST,
        cast: [],
        cache: scripts.cache,
        update: scripts.update,
        scenes: page.castScenes,
        makeScene: page.makeSceneFrom as never,
        openScene: page.openScene,
        prepareRun: page.prepareRun,
        scenesNow: page.scenesNow,
        llmBody: { llmEnabled: true },
        onStartRun: run => {
          started.push(run);
          page.updateRun(run);
        },
      });
      return { page, script, update: settings.updateToolSettings as (patch: object) => void };
    });
  }
  type ScriptPage = ReturnType<typeof openScriptPage>;
  const script = () => loadSceneScriptStore().scripts[0]!;

  /** The autopilot run from the page's first render, `act` done while the second scene is planned. */
  async function run(act: (root: ScriptPage) => void | Promise<void>, scenes?: SavedScene[]) {
    if (scenes) save({ scenes, activeSceneId: 'close' });
    started = [];
    const root = openScriptPage();
    root.render();
    root.effects();
    await root.settle();
    mock.method(globalThis, 'fetch', async (url: unknown, init?: { body?: string }) => {
      if (String(url) !== '/api/script-shots') return new Response('{}', { status: 503 });
      const { scene } = JSON.parse(init!.body!);
      if (scene.heading.startsWith('EXT.')) {
        await root.settle();
        await act(root);
      }
      return new Response(JSON.stringify({ shots: draftShots(scene) }));
    });
    await root.out.script.runAutopilot(SOURCE, { ...DEFAULT_EPISODE_AUTOPILOT, makeCast: false });
    await root.settle();
    return root;
  }
  const planned = () => script().shots!.length;
  const made = () => stored().filter(scene => scene.fromScript?.scriptId === script().id);

  it('nothing changed: each planned shot is made once, and the run has them all', async () => {
    const root = await run(() => {}, shots());
    assert.equal(made().length, planned());
    assert.equal(stored().length, planned() + 3);
    assert.equal(started[0]!.items.length, planned());
    assert.ok(script().shots!.every(entry => stored().some(scene => scene.id === entry.madeSceneId)));
    assert.deepEqual(root.out.page.scenes, stored(), 'the screen shows what is stored');
    assert.equal(root.out.page.run?.items.length, planned());
  });

  it('someone with no Shots yet: the run is made', async () => {
    await run(() => {});
    assert.equal(started.length, 1);
    assert.equal(stored().length, planned());
  });

  it('Shots edited, added and deleted meanwhile, on this page or another, stay so', async () => {
    await run(async root => {
      root.out.page.renameScene('other', 'Renamed');
      await root.settle();
      save({ scenes: [...stored().filter(scene => scene.id !== 'wide'), shot('new', 'Added')] });
      await root.settle();
    }, shots());
    assert.equal(started.length, 1);
    assert.equal(storedShot('other')!.name, 'Renamed');
    assert.equal(storedShot('new')?.name, 'Added');
    assert.equal(storedShot('wide'), undefined);
    assert.equal(made().length, planned());
  });

  it('another Shot opened meanwhile: neither takes the other’s shot', async () => {
    await run(async root => {
      root.out.page.openScene('other');
      await root.settle();
    }, shots());
    assert.equal(modules.cache.loadSettingsCache().tools.scene!.activeSceneId, 'other');
    for (const id of ['close', 'other']) {
      assert.equal(storedShot(id)!.slot.sceneHints, `beat of ${id}`);
      assert.equal(storedShot(id)!.pendingEdit, undefined);
    }
  });

  it('a planned shot made a Shot meanwhile isn’t made twice', async () => {
    let id: string | null = null;
    await run(root => {
      const [first] = shotsForScene(script().shots, cafe!.id);
      id = root.out.page.makeSceneFrom(
        {
          name: 'By hand',
          slot: SLOT,
          fromScript: { scriptId: script().id, sceneId: cafe!.id, shotId: first!.id },
        },
        sceneId =>
          setScriptShotsPatch(
            { scripts: [script()] },
            script().id,
            script().shots!.map(entry =>
              entry.id === first!.id ? { ...entry, madeSceneId: sceneId } : entry
            )
          )
      );
    }, shots());
    assert.equal(storedShot(id!)?.name, 'By hand');
    assert.equal(made().length, planned());
    assert.equal(started[0]!.items.filter(item => item.sceneId === id).length, 1);
  });

  it('the Shots can’t be read: no run, nothing written, and it says so', async () => {
    const root = await run(() => {
      modules.cache.saveToolSettings('scene', { scenes: undefined } as never, { notify: false });
    }, shots());
    assert.equal(started.length, 0);
    assert.equal(modules.cache.loadSettingsCache().tools.scene?.scenes, undefined);
    assert.match(String(root.out.script.prepareNote), /Shots couldn’t be read just then/);
    assert.match(String(root.out.script.autopilotNote), /the run could not be prepared/);
  });
});
