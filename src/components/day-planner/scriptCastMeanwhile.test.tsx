/**
 * Make Cast and the scripts' other waits (issue #807): what you change on Script while they wait
 * stays. The real hooks, rendered on the server with their state kept between renders; the LLM,
 * the server and the plate render are stand-ins that change the script while they are waited for.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import * as React from 'react';
import { renderToString } from 'react-dom/server';
import { DEFAULT_EPISODE_AUTOPILOT } from '../../lib/day/episode-autopilot';
import {
  addScriptPatch,
  createScript,
  readScriptArchive,
  removeScriptPatch,
  renameScriptPatch,
  scriptArchiveText,
  SCRIPTS_PER_CAST,
  scriptChangedAt,
  setScriptCastPatch,
  setScriptShotsPatch,
  type SavedScript,
} from '../../lib/day/scene-scripts';
import { SCENE_SCRIPTS_CHANGED_EVENT, scriptsCacheOf } from '../../lib/day/scene-script-store';
import {
  applySceneScriptsPatch,
  loadSceneScriptStore,
  syncSceneScriptsWithServer,
  takeScriptsFromOtherTab,
} from '../../lib/day/scene-script-store-client';
import {
  createScene,
  sceneCutShots,
  scriptScenesInOrder,
  type SavedScene,
} from '../../lib/day/scenes';
import { draftShots } from '../../lib/day/script-shots';
import { createBlankCharacter, loadCharacters, upsertCharacter } from '../../lib/character/os';
import { DEFAULT_FITTING_TOOL_CACHE, DEFAULT_SCENE_TOOL_CACHE } from '../../lib/play/settings';
import {
  loadSettingsCache,
  loadToolSettings,
  saveSharedSettings,
  saveToolSettings,
} from '../../lib/settings/cache';
import { parseScript } from '../../lib/script/parse';
import { resetBrowserStorageCache } from '../../lib/storage/browser-storage';

const LEAD = 'cast-nora';
const SOURCE = `Title: The Harbour

INT. CAFE - DAY

NORA
Morning.

TOMMY
The usual.

MRS. GABLE
Tea for me.

EXT. HARBOUR - DUSK

TOMMY
Rough out there.

MRS. GABLE
Always is.
`;
const EDITED = SOURCE.replace('Rough out there.', 'Calm out there tonight.');
const WITHOUT_TOMMY = SOURCE.replace(/TOMMY\n.*\n\n/g, '');
const WITHOUT_GABLE = SOURCE.replace(/MRS\. GABLE\n.*\n\n?/g, '');

/** What happens while each is waited for; the part's name, or the plate's. */
let whileCasting: (speaker: string) => void = () => {};
let whilePlate: () => unknown = () => [];
let plateSetsActive = false;
let switchDuringQueue: (() => void) | null = null;
let whileQuestion: () => void = () => {};
let whileServer: (url: string) => void = () => {};
let whilePlanning: (heading: string) => void = () => {};
/** The rendered page's buttons by test id, and the Undo last offered. */
let clicks: Record<string, () => void> = {};
let undo: () => void = () => {};
let asked: string[] = [];
let sent: SavedScript[] = [];
let serverScript: SavedScript | null = null;
let serverJob: Record<string, unknown> | null = null;
/** A server that keeps scripts, with the real one's rules on time; null: it takes what it is sent. */
let kept: { script: SavedScript | null; removedAt: number } | null = null;
let leaveOut: (shotIds: string[]) => void = () => {};

mock.module('@/components/ui/ConfirmDialog', {
  namedExports: {
    confirmAction: async () => {
      whileQuestion();
      return true;
    },
    chooseAction: async () => null,
  },
});
mock.module('@/components/ui/confirm-loss', {
  namedExports: {
    confirmLoss: async () => {
      whileQuestion();
      return true;
    },
    loseWithUndo: async (input: { act: () => void; undo: () => void }) => {
      input.act();
      undo = input.undo;
      return true;
    },
  },
});
mock.module('@/lib/cast/plate-queue', {
  namedExports: {
    queueCastLookPlate: async ({ characterId }: { characterId: string }) => {
      if (plateSetsActive) {
        saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId: characterId });
      }
      if (switchDuringQueue) {
        switchDuringQueue();
        switchDuringQueue = null;
      }
      saveToolSettings('fitting', {
        ...DEFAULT_FITTING_TOOL_CACHE,
        pendingOutfitPlatePromptId: 'plate-1',
      });
      return { result: 'queued', fromOriginal: false };
    },
  },
});
mock.module('@/lib/best-of-n/vision-queue', {
  namedExports: {
    waitForGalleryPromptIds: async () => {
      const result = whilePlate();
      return Array.isArray(result) ? result : [];
    },
  },
});
mock.module('@/lib/film/base-voices-client', {
  namedExports: { giveBaseVoices: async () => undefined },
});

const answer = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = (async (input: string, init?: RequestInit) => {
  const url = String(input);
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  await Promise.resolve();
  if (url.startsWith('/api/script-episode/autopilot')) {
    whileServer(url);
    if (!serverJob) return answer({}, 503);
    return answer({ job: serverJob, ...(url.includes('script=1') ? { script: serverScript } : {}) });
  }
  if (url === '/api/script-episode') {
    asked.push(body.speaker);
    whileCasting(body.speaker);
    return answer({ draft: { sex: 'male', ageBand: '40s' } });
  }
  if (url === '/api/script-shots') {
    whilePlanning(body.scene.heading);
    return answer({ shots: draftShots(body.scene) });
  }
  if (kept && init?.method === 'DELETE') {
    const at = Number(new URL(url, 'http://localhost').searchParams.get('at'));
    const removed = !kept.script || kept.script.updatedAt <= at;
    if (removed) kept = { script: null, removedAt: at };
    return answer({ removed });
  }
  if (kept && url === '/api/scene-scripts' && init?.method === 'POST') {
    const given = body.script as SavedScript;
    if (kept.removedAt >= given.updatedAt) return answer({ removedAt: kept.removedAt });
    if (!kept.script || kept.script.updatedAt <= given.updatedAt)
      kept = { script: given, removedAt: 0 };
    return answer({ script: kept.script });
  }
  if (url === '/api/scene-scripts' && init?.method === 'POST') {
    sent.push(body.script);
    return answer({ script: body.script });
  }
  if (url.startsWith('/api/scene-scripts?id=')) {
    whileServer(url);
    return answer({ script: serverScript });
  }
  return answer({}, 503);
}) as typeof fetch;

let listeners: Array<[string, () => void]> = [];
function installWindow() {
  const kept = new Map<string, string>();
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  };
  listeners = [];
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: storage,
      sessionStorage: { ...storage, getItem: () => null, setItem: () => undefined },
      location: { pathname: '/script', search: '?script=a', href: 'http://localhost/script' },
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
      addEventListener: (name: string, run: () => void) => void listeners.push([name, run]),
      removeEventListener: () => undefined,
      dispatchEvent: (event: Event) => {
        if (event.type === SCENE_SCRIPTS_CHANGED_EVENT)
          for (const [name, run] of listeners) if (name === event.type) run();
        return true;
      },
    },
  });
  resetBrowserStorageCache();
}

type State = ReturnType<typeof import('./useSceneScriptsState').useSceneScriptsState>;
type Settings = ReturnType<typeof import('../../hooks/useCachedSettings').useCachedSettings>;
let Reading: typeof import('./SceneScriptReading').SceneScriptReading;
let Section: typeof import('./SceneScripts').default;
let hooks: {
  useState_: typeof import('./useSceneScriptsState').useSceneScriptsState;
  useScripts: typeof import('../../hooks/day-planner/useSceneScripts').useSceneScripts;
  useSettings: typeof import('../../hooks/useCachedSettings').useCachedSettings;
};
before(async () => {
  // The real buttons, their clicks kept by test id.
  const keep = (id: unknown, run: unknown) => {
    if (typeof id === 'string') clicks[id] = run as () => void;
  };
  const buttons = await import('@/components/ui/Button');
  mock.module('@/components/ui/Button', {
    namedExports: {
      ...buttons,
      Button: (props: Record<string, unknown>) => {
        keep(props['data-testid'], props.onClick);
        return React.createElement(buttons.Button as never, props as never);
      },
    },
  });
  const clickables = await import('@/components/ui/clickables');
  mock.module('@/components/ui/clickables', {
    namedExports: {
      ...clickables,
      DangerAction: (props: Record<string, unknown>) => {
        keep(props.testId, props.onClick);
        return null;
      },
    },
  });
  // Every scene unfolded: its shots are drawn only while it is open.
  const parts = await import('@/components/day-planner/SceneScriptParts');
  mock.module('@/components/day-planner/SceneScriptParts', {
    namedExports: {
      ...parts,
      Reading: ({ parsed, shotsFor }: Parameters<typeof parts.Reading>[0]) =>
        parsed.scenes.map((scene, at) =>
          React.createElement('div', { key: scene.id }, shotsFor?.(scene, at))
        ),
    },
  });
  mock.module('@/components/day-planner/ScriptCostPanel', {
    defaultExport: (props: { onLeaveOut: typeof leaveOut }) => {
      leaveOut = props.onLeaveOut;
      return null;
    },
  });
  Reading = (await import('./SceneScriptReading')).SceneScriptReading;
  Section = (await import('./SceneScripts')).default;
  hooks = {
    useState_: (await import('./useSceneScriptsState')).useSceneScriptsState,
    useScripts: (await import('../../hooks/day-planner/useSceneScripts')).useSceneScripts,
    useSettings: (await import('../../hooks/useCachedSettings')).useCachedSettings,
  };
});

const internals = (React as unknown as Record<string, { H: Record<string, unknown> }>)
  .__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE!;

/**
 * Script's page: the real settings, script store and Script state hooks. The server render keeps
 * no state and runs no effects, so both are kept here: the settings' and the store's effects run
 * once (they load what is stored), and `page()` renders again with the state as it is by then.
 */
async function openScript(over: Record<string, unknown> = {}, drawn = false) {
  const cells: unknown[] = [];
  const effects: Array<() => void> = [];
  let first = true;
  let out!: { s: State; settings: Settings };
  let html = '';
  const { useSettings, useScripts, useState_ } = hooks;
  function Probe() {
    const real = internals.H;
    let at = 0;
    let loading = true;
    const cell = (make: () => unknown) => {
      const index = at++;
      if (!(index in cells)) cells[index] = make();
      return index;
    };
    internals.H = {
      ...real,
      useState: (init: unknown) => {
        const index = cell(() => (typeof init === 'function' ? init() : init));
        const set = (next: unknown) => {
          cells[index] = typeof next === 'function' ? next(cells[index]) : next;
        };
        return [cells[index], set];
      },
      useRef: (init: unknown) => cells[cell(() => ({ current: init }))],
      useEffect: (run: () => void) => {
        if (first && loading) effects.push(run);
      },
    };
    try {
      const settings = useSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
      const { cache, update } = useScripts({
        mounted: true,
        toolSettings: settings.toolSettings as never,
        updateToolSettings: settings.updateToolSettings as never,
      });
      loading = false;
      const props = {
        castId: LEAD,
        castName: 'Nora',
        cast: [],
        cache,
        update,
        scenes: [],
        makeScene: () => null,
        showStored: () => {},
        openScene: () => {},
        llmBody: { llmEnabled: true },
        ...over,
      };
      // The section as a function: its own state is kept here too, what it draws is real.
      if (drawn) return Section(props);
      out = { s: useState_(props), settings: settings as Settings };
    } finally {
      internals.H = real;
    }
    return null;
  }
  const page = () => {
    html = renderToString(React.createElement(Probe));
    first = false;
    return { ...out, html };
  };
  page();
  for (const run of effects) run();
  await new Promise(resolve => setTimeout(resolve, 0));
  return page;
}

const stored = () => scriptsCacheOf(loadSceneScriptStore());
const script = (id = 'a') => stored().scripts.find(entry => entry.id === id);
const seed = (id: string, name: string, source = SOURCE): SavedScript =>
  createScript({ id, castId: LEAD, name, source, now: 1000 })!;
const change = (patch: Parameters<typeof applySceneScriptsPatch>[0] | null) =>
  applySceneScriptsPatch(patch!);
const setText = (source: string) =>
  change({
    scripts: stored().scripts.map(entry =>
      entry.id === 'a' ? { ...entry, source, updatedAt: Date.now() } : entry
    ),
  });
const castName = (id: string | null | undefined) =>
  loadCharacters().find(member => member.id === id)?.name;
const inCast = () => loadCharacters().map(member => member.name);
const PARTS = ['TOMMY', 'MRS. GABLE'];

describe('what you change on Script while it waits stays (#807)', () => {
  beforeEach(() => {
    whileCasting = whilePlate = whileQuestion = whileServer = whilePlanning = () => {};
    clicks = {};
    asked = [];
    serverScript = null;
    serverJob = null;
    installWindow();
    change({ scripts: [seed('a', 'Act one'), seed('b', 'Other')] });
    sent = [];
  });
  const makeCast = async (over?: Record<string, unknown>) => {
    const page = await openScript(over);
    await page().s.makeCast(PARTS);
    return page().s;
  };
  /** Once, while the first part (Tommy) is being cast. */
  const duringTommy = (run: () => void) => {
    whileCasting = speaker => {
      if (speaker === 'TOMMY') run();
    };
  };

  it('nothing changed: every part cast, and said as before', async () => {
    const s = await makeCast();
    assert.deepEqual(asked, PARTS);
    assert.deepEqual(Object.keys(script()!.castMap!).sort(), ['MRS. GABLE', 'TOMMY']);
    assert.equal(castName(script()!.castMap!.TOMMY), 'Tommy');
    assert.equal(s.prepareNote, 'Cast now: Tommy, Mrs. Gable.');
    assert.equal(s.casting, null);
    assert.equal(script()!.source, SOURCE);
  });

  it('the text, the name and the planned shots, here and in what the server is sent', async () => {
    const shots = draftShots(parseScript(SOURCE).scenes[0]!);
    duringTommy(() => {
      setText(EDITED);
      change(renameScriptPatch(stored(), 'a', 'Act two'));
      change(setScriptShotsPatch(stored(), 'a', shots));
    });
    await makeCast();
    for (const copy of [script()!, sent.filter(entry => entry.id === 'a').at(-1)!]) {
      assert.equal(copy.source, EDITED);
      assert.equal(copy.name, 'Act two');
      assert.equal(copy.shots?.length, shots.length);
      assert.equal(Object.keys(copy.castMap ?? {}).length, 2);
    }
  });

  it('an edit while a plate renders', async () => {
    // The first part's plate only: the second part's answer comes after the edit.
    whilePlate = () => {
      whilePlate = () => {};
      setText(EDITED);
    };
    await makeCast({ sendComfyUi: async () => null });
    assert.equal(script()!.source, EDITED);
    assert.equal(Object.keys(script()!.castMap!).length, 2);
  });

  it('a script added, and one deleted', async () => {
    duringTommy(() => {
      change(addScriptPatch(stored(), seed('c', 'New')));
      change(removeScriptPatch(stored(), 'b'));
    });
    await makeCast();
    assert.deepEqual(stored().scripts.map(entry => entry.id).sort(), ['a', 'c']);
    assert.ok(!sent.some(entry => entry.id === 'b' && entry.updatedAt > 1000));
  });

  it('this script deleted: it stays deleted, casting stops and says so', async () => {
    duringTommy(() => change(removeScriptPatch(stored(), 'a')));
    const s = await makeCast();
    assert.equal(script(), undefined);
    assert.ok(!sent.some(entry => entry.id === 'a' && entry.updatedAt > 1000));
    assert.deepEqual(asked, ['TOMMY']);
    assert.deepEqual(inCast(), []);
    assert.match(s.shelfNote!, /“Act one” was deleted or archived meanwhile/);
  });

  it('a part removed before its turn isn’t made', async () => {
    duringTommy(() => setText(WITHOUT_GABLE));
    const s = await makeCast();
    assert.deepEqual(asked, ['TOMMY']);
    assert.deepEqual(inCast(), ['Tommy']);
    assert.match(s.prepareNote!, /^Cast now: Tommy\. Not cast: Mrs\. Gable — /);
  });

  it('a part removed during its turn: made, not put in the script, and said', async () => {
    duringTommy(() => setText(WITHOUT_TOMMY));
    const s = await makeCast();
    assert.ok(inCast().includes('Tommy'));
    assert.deepEqual(Object.keys(script()!.castMap!), ['MRS. GABLE']);
    assert.match(s.prepareNote!, /In the Cast, but not in the script: Tommy — /);
  });

  it('a part you cast by hand meanwhile keeps your choice', async () => {
    duringTommy(() => change(setScriptCastPatch(stored(), 'a', 'TOMMY', null)));
    await makeCast();
    assert.equal(script()!.castMap!.TOMMY, null);
  });

  it('restores the Cast active before Make Cast (#818)', async () => {
    const other = { ...createBlankCharacter('Other'), id: 'cast-other' };
    upsertCharacter(other);
    saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId: other.id });
    plateSetsActive = true;
    whilePlate = () => [{ promptId: 'plate-1', status: 'completed' }];
    try {
      await makeCast({ sendComfyUi: async () => 'plate-1' });
      assert.equal(loadSettingsCache().shared.activeCharacterId, other.id);
    } finally {
      plateSetsActive = false;
    }
  });

  it('keeps a Cast switch made while Make Cast queues a plate (#818)', async () => {
    const other = { ...createBlankCharacter('Other'), id: 'cast-other' };
    const third = { ...createBlankCharacter('Third'), id: 'cast-third' };
    upsertCharacter(other);
    upsertCharacter(third);
    saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId: other.id });
    plateSetsActive = true;
    switchDuringQueue = () => {
      saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId: third.id });
    };
    whilePlate = () => [{ promptId: 'plate-1', status: 'completed' }];
    try {
      await makeCast({ sendComfyUi: async () => 'plate-1' });
      assert.equal(loadSettingsCache().shared.activeCharacterId, third.id);
    } finally {
      plateSetsActive = false;
      switchDuringQueue = null;
    }
  });

  it('puts the note on the shelf naming its script when another script is open (#818)', async () => {
    const page = await openScript();
    whilePlate = () => [{ promptId: 'plate-1', status: 'completed' }];
    duringTommy(() => {
      page().s.setOpenId('b');
    });
    await page().s.makeCast(PARTS);
    assert.match(page().s.shelfNote ?? '', /^Act one:/);
    assert.match(page().s.shelfNote ?? '', /Cast now:/);
    assert.equal(page().s.prepareNote, null);
  });

  it('lists a failed or timed-out plate under No plate yet for <name>, once (#818)', async () => {
    whilePlate = () => [];
    const s = await makeCast({ sendComfyUi: async () => 'plate-1' });
    assert.match(s.prepareNote ?? '', /No plate yet for Tommy, Mrs\. Gable/);
  });

  it('an edit not stored yet: settings typed in the same moment, and the script’s own', async () => {
    const page = await openScript();
    duringTommy(() => {
      const { settings, s } = page();
      settings.updateToolSettings({ notes: 'typed just now' } as never);
      settings.updateShared({ detail: 'typed too' } as never);
      s.update(renameScriptPatch(s.cache, 'a', 'Act two')!);
      // Still waiting to be stored when the LLM's answer is read.
      assert.notEqual(loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).notes, 'typed just now');
    });
    await page().s.makeCast(PARTS);
    assert.equal(loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).notes, 'typed just now');
    assert.equal(loadSettingsCache().shared.detail as string, 'typed too');
    assert.equal(script()!.name, 'Act two');
    assert.equal(Object.keys(script()!.castMap!).length, 2);
  });

  const addNew = () => change(addScriptPatch(stored(), seed('c', 'New')));
  it('delete: a script added while the question is open stays', async () => {
    const page = await openScript();
    whileQuestion = addNew;
    await page().s.remove();
    assert.deepEqual(stored().scripts.map(entry => entry.id).sort(), ['b', 'c']);
  });

  it('Restore: a script added while the server answers stays', async () => {
    const page = await openScript();
    serverScript = seed('old', 'Old one');
    whileServer = url => {
      if (url.includes('id=old')) addNew();
    };
    await page().s.restoreArchived('old');
    assert.deepEqual(stored().scripts.map(entry => entry.id).sort(), ['a', 'b', 'c', 'old']);
  });

  it('a file brought back to a full list: an edit while the question is open stays', async () => {
    for (let n = 2; n < SCRIPTS_PER_CAST; n += 1)
      change(addScriptPatch(stored(), { ...seed(`s${n}`, `S${n}`), updatedAt: 1000 + n }));
    change(renameScriptPatch(stored(), 'a', 'Act one again'));
    const page = await openScript();
    whileQuestion = () => setText(EDITED);
    await page().s.restore(seed('old', 'Old one'));
    assert.equal(script()!.source, EDITED);
    assert.ok(script('old'));
    // The one changed longest ago went to the archive, as asked.
    assert.equal(script('b'), undefined);
  });

  describe('a scene’s shots', () => {
    const [cafe, harbour] = parseScript(SOURCE).scenes as [
      ReturnType<typeof parseScript>['scenes'][0],
      ReturnType<typeof parseScript>['scenes'][0],
    ];
    const shotsOf = (id: string) => (script()?.shots ?? []).filter(shot => shot.sceneId === id);
    const setShots = (shots: ReturnType<typeof draftShots>) =>
      change(setScriptShotsPatch(stored(), 'a', shots));
    /** The open script's page drawn, its buttons ready to click. */
    const draw = async () => {
      const page = await openScript();
      const html = () => renderToString(React.createElement(Reading, { s: page().s }));
      html();
      return { page, html };
    };
    const click = async (id: string) => {
      assert.ok(clicks[id], `${id} is on the page`);
      clicks[id]();
      await new Promise(resolve => setTimeout(resolve, 10));
    };
    const draftCafe = `script-shots-draft-llm-${cafe.id}`;

    it('Draft with the LLM: put in, beside what changed elsewhere meanwhile', async () => {
      await draw();
      whilePlanning = () => {
        setText(EDITED);
        setShots(draftShots(harbour));
        addNew();
      };
      await click(draftCafe);
      assert.deepEqual(shotsOf(cafe.id), draftShots(cafe));
      assert.equal(shotsOf(harbour.id).length, draftShots(harbour).length);
      assert.equal(script()!.source, EDITED);
      assert.ok(script('c'));
    });

    it('Draft with the LLM: shots you planned meanwhile stay, the draft isn’t used', async () => {
      await draw();
      const mine = [{ ...draftShots(cafe)[0]!, action: 'Mine' }];
      whilePlanning = () => setShots(mine);
      await click(draftCafe);
      assert.deepEqual(shotsOf(cafe.id).map(shot => shot.action), ['Mine']);
    });

    it('Draft with the LLM: the scene’s text changed meanwhile, the draft isn’t used', async () => {
      await draw();
      whilePlanning = () => setText(SOURCE.replace('Morning.', 'Evening.'));
      await click(draftCafe);
      assert.deepEqual(shotsOf(cafe.id), []);
      assert.match(script()!.source, /Evening\./);
    });

    it('Draft with the LLM: its heading changed meanwhile, and the page says so', async () => {
      const { html } = await draw();
      whilePlanning = () => setText(SOURCE.replace('INT. CAFE - DAY', 'INT. BAKERY - DAY'));
      await click(draftCafe);
      assert.equal(script()!.shots, undefined);
      assert.match(html(), /draft for “INT\. CAFE - DAY” wasn’t used/);
    });

    it('a planned shot removed: Undo puts back that shot only', async () => {
      const shots = draftShots(cafe);
      setShots(shots);
      await draw();
      await click(`script-shot-remove-${shots[1]!.id}`);
      assert.equal(shotsOf(cafe.id).length, shots.length - 1);
      change(renameScriptPatch(stored(), 'a', 'Act two'));
      setShots([...script()!.shots!.map(shot => ({ ...shot, seconds: 9 })), ...draftShots(harbour)]);
      undo();
      assert.deepEqual(shotsOf(cafe.id).map(shot => shot.id), shots.map(shot => shot.id));
      assert.equal(shotsOf(cafe.id)[0]!.seconds, 9);
      assert.equal(shotsOf(harbour.id).length, draftShots(harbour).length);
      assert.equal(script()!.name, 'Act two');
    });

    it('a shot of a scene no longer in the script removed, and put back', async () => {
      const gone = draftShots(cafe).map((shot, n) => ({ ...shot, id: `old~${n}`, sceneId: 'old' }));
      setShots(gone);
      await draw();
      await click('script-orphan-remove-old~0');
      assert.equal(shotsOf('old').length, gone.length - 1);
      setShots([...script()!.shots!, ...draftShots(harbour)]);
      undo();
      assert.deepEqual(shotsOf('old').map(shot => shot.id), gone.map(shot => shot.id));
      assert.equal(shotsOf(harbour.id).length, draftShots(harbour).length);
    });
  });

  describe('the autopilot', () => {
    const pilot = { ...DEFAULT_EPISODE_AUTOPILOT, makeCast: true };
    const started: Array<{ planNotes?: string[] }> = [];
    let ran: SavedScript | null = null;
    const over = {
      prepareRun: (from: SavedScript) => {
        ran = from;
        return { created: 0, run: { id: 'run', items: [] } };
      },
      onStartRun: (run: { planNotes?: string[] }) => void started.push(run),
    };
    const kept = () => stored().scripts.find(entry => !['a', 'b', 'c'].includes(entry.id));
    beforeEach(() => {
      started.length = 0;
      ran = null;
    });
    const text = (source: string) =>
      change({
        scripts: stored().scripts.map(entry =>
          entry.id === kept()?.id
            ? { ...entry, source, updatedAt: scriptChangedAt(entry) }
            : entry
        ),
      });

    it('nothing changed: cast, planned and started', async () => {
      const page = await openScript(over);
      await page().s.runAutopilot(SOURCE, pilot);
      assert.equal(started.length, 1);
      assert.equal(Object.keys(kept()!.castMap!).length, 2);
      assert.deepEqual(
        [...new Set(ran!.shots!.map(shot => shot.sceneId))],
        parseScript(SOURCE).scenes.map(scene => scene.id)
      );
    });

    it('an edit while it casts stays to the end, and the text now is what gets planned', async () => {
      const page = await openScript(over);
      duringTommy(() => {
        text(EDITED);
        addNew();
      });
      await page().s.runAutopilot(SOURCE, pilot);
      assert.equal(kept()!.source, EDITED);
      assert.ok(script('c'));
      assert.ok(ran!.shots!.some(shot => shot.line === 'Calm out there tonight.'));
      assert.ok(!ran!.shots!.some(shot => shot.line === 'Rough out there.'));
    });

    it('a part removed while it is cast is said in the run’s notes', async () => {
      const page = await openScript(over);
      duringTommy(() => text(WITHOUT_TOMMY));
      await page().s.runAutopilot(SOURCE, pilot);
      assert.ok(started[0]!.planNotes!.some(note => /not in the script: Tommy/.test(note)));
    });

    it('a scene renamed while it is planned is named in the run’s notes, and not counted', async () => {
      const page = await openScript(over);
      whilePlanning = heading => {
        // The other scene: the LLM fails, so the rules plan it.
        if (heading.startsWith('INT. CAFE')) throw new Error('the model stopped');
        if (heading.startsWith('EXT. HARBOUR'))
          text(SOURCE.replace('EXT. HARBOUR - DUSK', 'EXT. PIER - DUSK'));
      };
      await page().s.runAutopilot(SOURCE, pilot);
      assert.equal(started.length, 1);
      const [left, plans, ...rest] = started[0]!.planNotes!;
      assert.equal(
        left,
        'Not in this run: 1 of 2 scenes, with no planned shots. Plan the shots on Script, then prepare a run: EXT. PIER - DUSK.'
      );
      assert.match(plans!, /^Shot plans: 1 scene planned by the rules/);
      assert.deepEqual(rest, []);
      assert.match(page().s.autopilotNote!, /Not in this run: 1 of 2 scenes/);
    });

    it('every scene renamed while it is planned: no run, and it says why', async () => {
      const page = await openScript(over);
      whilePlanning = heading => {
        if (heading.startsWith('EXT. HARBOUR'))
          text(SOURCE.replace('INT. CAFE', 'INT. BAKERY').replace('EXT. HARBOUR', 'EXT. PIER'));
      };
      await page().s.runAutopilot(SOURCE, pilot);
      assert.equal(started.length, 0);
      assert.match(page().s.autopilotNote!, /no scene in the script has planned shots/);
    });

    /** The harbour's shots as planned, with these Shots saved while they were. */
    const harbourWith = async (made: (shotId: (n: number) => string, sceneId: string) => SavedScene[], first = () => {}) => {
      const harbour = parseScript(SOURCE).scenes[1]!.id;
      const page = await openScript(over);
      whilePlanning = heading => {
        if (!heading.startsWith('EXT. HARBOUR')) return;
        saveToolSettings('scene', { ...DEFAULT_SCENE_TOOL_CACHE, scenes: made(n => `${harbour}~${n}`, harbour) });
        first();
      };
      await page().s.runAutopilot(SOURCE, pilot);
      const shots = kept()!.shots!;
      return { harbour, shots, planned: draftShots(parseScript(SOURCE).scenes[1]!), ids: shots.filter(shot => shot.sceneId === harbour).map(shot => shot.id) };
    };
    const madeFrom = (id: string, sceneId: string, shotId: string) => ({
      ...createScene({ castId: LEAD, name: id, id, takes: [{ id: `t-${id}`, imageUrl: `/${id}.png`, at: 1 }], fromScript: { scriptId: kept()!.id, sceneId, shotId }, now: 1 }),
      keptTakeId: `t-${id}`,
    });

    it('its shots take no id another scene’s shot has, or a Shot of another scene names', async () => {
      const { harbour, shots, planned, ids } = await harbourWith(
        id => [madeFrom('theirs', 'gone', id(2))],
        // The café had the harbour's heading when its first shot got its id.
        () => change({ scripts: stored().scripts.map(entry => entry.id === kept()?.id ? { ...entry, shots: entry.shots!.map((shot, at) => (at ? shot : { ...shot, id: `${parseScript(SOURCE).scenes[1]!.id}~1` })) } : entry) })
      );
      assert.ok(planned.length > 1);
      assert.equal(ids.length, planned.length, ids.join(' '));
      assert.ok(!ids.includes(`${harbour}~1`) && !ids.includes(`${harbour}~2`), ids.join(' '));
      assert.equal(shots[0]!.id, `${harbour}~1`);
    });

    it('its shots take back what the scene’s own Shots name, so those play', async () => {
      let made: SavedScene[] = [];
      const { planned } = await harbourWith(
        (id, harbour) => (made = [madeFrom('m0', harbour, id(1)), madeFrom('m1', harbour, id(2))])
      );
      assert.ok(planned.length > 1);
      assert.deepEqual(
        sceneCutShots(scriptScenesInOrder(made, kept()!), LEAD, 3, true).map(shot => shot.key),
        ['m0', 'm1']
      );
    });

    it('its script deleted: no run, and it says why', async () => {
      const page = await openScript(over);
      duringTommy(() => change(removeScriptPatch(stored(), kept()!.id)));
      await page().s.runAutopilot(SOURCE, pilot);
      assert.equal(kept(), undefined);
      assert.equal(started.length, 0);
      assert.match(page().s.autopilotNote!, /was deleted or archived/);
    });

    it('a script added while the server is asked to take it stays', async () => {
      const page = await openScript(over);
      whileServer = () => {
        if (!script('c')) addNew();
      };
      await page().s.runAutopilot(SOURCE, pilot);
      assert.ok(script('c'));
    });

    describe('going on from the server’s steps', () => {
      const go = async () => {
        serverJob = {
          id: 'job',
          status: 'ready',
          stage: '',
          castId: LEAD,
          pilot: { ...pilot, makeCast: false },
          scenes: 2,
          toCast: [],
          draftedText: {},
        };
        serverScript = seed('made', 'Made there');
        const page = await openScript(over);
        page().s.followAutopilot('job');
        await new Promise(resolve => setTimeout(resolve, 5));
        const s = page().s;
        s.goAutopilot();
        await new Promise(resolve => setTimeout(resolve, 50));
        return page().s;
      };

      it('takes its script in beside one added meanwhile', async () => {
        whileServer = url => {
          if (url.includes('script=1')) addNew();
        };
        await go();
        assert.ok(script('made') && script('c'));
        assert.equal(started.length, 1);
      });

      it('never brings back a script deleted here', async () => {
        whileServer = url => {
          if (url.includes('script=1')) change({ removedScriptAt: { made: Date.now() } });
        };
        const s = await go();
        assert.equal(script('made'), undefined);
        assert.equal(started.length, 0);
        assert.match(s.autopilotNote!, /was deleted or archived/);
      });
    });
  });
});

describe('a script last changed on a computer whose clock runs ahead (#939)', () => {
  const settle = () => new Promise(resolve => setTimeout(resolve, 20));
  const LAST = Date.now() + 3_600_000;
  /** What the server holds now. */
  const held = (): SavedScript | null => kept?.script ?? null;
  beforeEach(async () => {
    clicks = {};
    kept = null;
    installWindow();
    const [cafe] = parseScript(SOURCE).scenes;
    const coffee = { ...seed('a', 'Act one'), shots: draftShots(cafe!), updatedAt: LAST };
    kept = { script: null, removedAt: 0 };
    change({ scripts: [coffee] });
    await settle();
    assert.equal(held()!.updatedAt, LAST);
  });
  after(() => {
    kept = null;
  });

  it('saved as a file, deleted and brought back from it: it stays, here and on the server', async () => {
    const file = scriptArchiveText(script()!);
    const page = await openScript();
    await page().s.remove();
    await settle();
    assert.equal(script(), undefined);
    assert.equal(held(), null);
    await page().s.restore(readScriptArchive(file, LEAD)!);
    await settle();
    await syncSceneScriptsWithServer();
    await settle();
    assert.equal(script()?.source, SOURCE);
    assert.equal(held()?.source, SOURCE);
  });

  it('shots left out, and Undo: each is the newer one, here and on the server', async () => {
    const page = await openScript();
    const draw = () => renderToString(React.createElement(Reading, { s: page().s }));
    draw();
    const all = script()!.shots!;
    leaveOut([all[0]!.id]);
    await settle();
    assert.equal(script()!.shots?.length ?? 0, all.length - 1);
    assert.equal(held()!.shots?.length ?? 0, all.length - 1);
    draw();
    clicks['script-reimport-undo']!();
    await settle();
    assert.equal(script()!.shots!.length, all.length);
    assert.equal(held()!.shots?.length, all.length);
  });
});

it('a script renamed in another tab has its new name on this tab’s list', async () => {
  installWindow();
  change({ scripts: [seed('a', 'Act one'), seed('b', 'Other')] });
  const page = await openScript({}, true);
  const names = () =>
    [...page().html.matchAll(/data-testid="script-open-[^"]*"[^>]*>(.*?)<\/button>/g)].map(found =>
      found[1]!.match(/(?:^|>)([^<]+)/)?.[1]
    );
  assert.deepEqual(names().sort(), ['Act one', 'Other']);
  const renamed = { ...script()!, name: 'Breakfast', updatedAt: Date.now() + 1 };
  await takeScriptsFromOtherTab({ scripts: [renamed], removedAt: {} });
  assert.deepEqual(names().sort(), ['Breakfast', 'Other']);
});
