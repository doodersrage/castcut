/**
 * Make Cast and the scripts' other waits (issue #807): what you change on Script while they wait
 * stays. The real hooks, rendered on the server with their state kept between renders; the LLM,
 * the server and the plate render are stand-ins that change the script while they are waited for.
 */
import assert from 'node:assert/strict';
import { before, beforeEach, describe, it, mock } from 'node:test';
import * as React from 'react';
import { renderToString } from 'react-dom/server';
import { DEFAULT_EPISODE_AUTOPILOT } from '../../lib/day/episode-autopilot';
import {
  addScriptPatch,
  createScript,
  removeScriptPatch,
  renameScriptPatch,
  SCRIPTS_PER_CAST,
  setScriptCastPatch,
  setScriptShotsPatch,
  type SavedScript,
} from '../../lib/day/scene-scripts';
import { SCENE_SCRIPTS_CHANGED_EVENT, scriptsCacheOf } from '../../lib/day/scene-script-store';
import {
  applySceneScriptsPatch,
  loadSceneScriptStore,
} from '../../lib/day/scene-script-store-client';
import { draftShots, shotsMark } from '../../lib/day/script-shots';
import { editedScript } from '../../lib/day/script-edit';
import { sceneTextOf } from '../../lib/day/episode-autopilot';
import { createBlankCharacter, loadCharacters, upsertCharacter } from '../../lib/character/os';
import { DEFAULT_FITTING_TOOL_CACHE, DEFAULT_SCENE_TOOL_CACHE } from '../../lib/play/settings';
import { loadSettingsCache, loadToolSettings, saveToolSettings } from '../../lib/settings/cache';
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
let whilePlate: () => void = () => {};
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
    queueCastLookPlate: async () => {
      saveToolSettings('fitting', {
        ...DEFAULT_FITTING_TOOL_CACHE,
        pendingOutfitPlatePromptId: 'plate-1',
      });
      return { result: 'queued', fromOriginal: false };
    },
  },
});
mock.module('@/lib/best-of-n/vision-queue', {
  namedExports: { waitForGalleryPromptIds: async () => whilePlate() },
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
      setInterval: globalThis.setInterval,
      clearInterval: globalThis.clearInterval,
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
  Reading = (await import('./SceneScriptReading')).SceneScriptReading;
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
async function openScript(over: Record<string, unknown> = {}) {
  const cells: unknown[] = [];
  const effects: Array<() => void> = [];
  let first = true;
  let out!: { s: State; settings: Settings };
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
      const s = useState_({
        castId: LEAD,
        castName: 'Nora',
        cast: [],
        cache,
        update,
        scenes: [],
        makeScene: () => null,
        openScene: () => {},
        llmBody: { llmEnabled: true },
        ...over,
      });
      out = { s, settings: settings as Settings };
    } finally {
      internals.H = real;
    }
    return null;
  }
  const page = () => {
    renderToString(React.createElement(Probe));
    first = false;
    return out;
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
  /** A new page and store within a test, once the last one's saves are answered. */
  const fresh = async () => {
    await new Promise(resolve => setTimeout(resolve, 5));
    installWindow();
    change({ scripts: [seed('a', 'Act one')] });
  };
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
          entry.id === kept()?.id ? { ...entry, source, updatedAt: Date.now() } : entry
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

    const PIER = SOURCE.replace('EXT. HARBOUR - DUSK', 'EXT. PIER - DUSK');
    const EVENING = SOURCE.replace('Morning.', 'Evening.');
    const [cafeId, harbourId] = parseScript(SOURCE).scenes.map(scene => scene.id) as [string, string];
    const pierId = parseScript(PIER).scenes[1]!.id;
    const shotsOf = (from: SavedScript | null | undefined, id: string) =>
      (from?.shots ?? []).filter(shot => shot.sceneId === id);
    const linesOf = (from: SavedScript | null, id: string) =>
      shotsOf(from, id).flatMap(shot => (shot.line ? [shot.line] : []));
    /** The text changed as the page changes it: shots move with their scenes. */
    const edit = (source: string) => {
      const was = kept()!;
      const { script: next } = editedScript(was, parseScript(was.source), source, {
        parse: parseScript,
        madeSceneIds: new Set(),
      });
      change({ scripts: stored().scripts.map(entry => (entry.id === was.id ? next : entry)) });
    };
    const mine = (id: string) => [{ ...draftShots(parseScript(SOURCE).scenes[0]!)[0]!, id: `${id}~mine`, sceneId: id, action: 'Mine' }];
    const setShots = (id: string, shots: ReturnType<typeof draftShots>) =>
      change(
        setScriptShotsPatch(stored(), kept()!.id, [
          ...(kept()!.shots ?? []).filter(shot => shot.sceneId !== id),
          ...shots,
        ])
      );
    /** The headings planned, and `run` once, while the `heading` one is. */
    let headings: string[] = [];
    const during = (heading: string, run: () => void) => {
      headings = [];
      let ready = true;
      whilePlanning = at => {
        headings.push(at.split(' ')[1]!);
        if (!ready || !at.includes(heading)) return;
        ready = false;
        run();
      };
    };
    const go = async (noCast = true) => {
      const page = await openScript(over);
      await page().s.runAutopilot(SOURCE, noCast ? { ...pilot, makeCast: false } : pilot);
      return page().s;
    };

    it('nothing changed: each scene is asked for once, in order, with no notes', async () => {
      during('nowhere', () => {});
      const s = await go();
      assert.deepEqual(headings, ['CAFE', 'HARBOUR']);
      assert.equal(started[0]!.planNotes, undefined);
      assert.match(s.autopilotNote!, /^The run has started: 0 shots, one at a time\./);
      assert.deepEqual(ran!.shots, parseScript(SOURCE).scenes.flatMap(scene => draftShots(scene)));
    });

    it('the text changed before its turn, during it and after it: planned from the text now', async () => {
      for (const [at, source, asked] of [
        ['CAFE', EDITED, ['CAFE', 'HARBOUR']],
        ['HARBOUR', EDITED, ['CAFE', 'HARBOUR', 'HARBOUR']],
        ['HARBOUR', EVENING, ['CAFE', 'HARBOUR', 'CAFE']],
      ] as const) {
        await fresh();
        during(at, () => edit(source));
        await go();
        assert.deepEqual(headings, asked);
        const parsed = parseScript(source);
        assert.deepEqual(ran!.shots, parsed.scenes.flatMap(scene => draftShots(scene)));
      }
    });

    it('a heading changed while its scene is planned, or after: the scene is planned again', async () => {
      const BAKERY = SOURCE.replace('INT. CAFE', 'INT. BAKERY');
      for (const [source, asked] of [
        [PIER, ['CAFE', 'HARBOUR', 'PIER']],
        [BAKERY, ['CAFE', 'HARBOUR', 'BAKERY']],
      ] as const) {
        await fresh();
        started.length = 0;
        during('HARBOUR', () => edit(source));
        await go();
        assert.deepEqual([...headings].sort(), [...asked].sort());
        assert.equal(started[0]!.planNotes, undefined, 'nothing left out');
        for (const scene of parseScript(source).scenes)
          assert.deepEqual(shotsOf(ran, scene.id), draftShots(scene));
      }
    });

    it('the first of two equal headings removed: its id is the other’s now, planned from its text', async () => {
      const twice = `${SOURCE}\nINT. CAFE - DAY\n\nNORA\nClosing up.\n`;
      during('HARBOUR', () => edit(twice.slice(twice.indexOf('EXT. HARBOUR'))));
      const page = await openScript(over);
      await page().s.runAutopilot(twice, { ...pilot, makeCast: false });
      assert.deepEqual(linesOf(ran, cafeId), ['Closing up.']);
    });

    it('a heading changed, planned, and put back with the old text: planned from that text', async () => {
      const BAR = EVENING.replace('INT. CAFE', 'INT. CAFE BAR');
      whilePlanning = heading => {
        headings.push(heading);
        if (heading.includes('HARBOUR')) edit(headings.length > 2 ? SOURCE : BAR);
        if (heading.includes('BAR')) edit(kept()!.source.replace('Rough', 'Really rough'));
      };
      headings = [];
      await go();
      assert.equal(kept()!.source, SOURCE);
      assert.deepEqual(linesOf(ran, cafeId), linesOf({ shots: draftShots(parseScript(SOURCE).scenes[0]!) } as SavedScript, cafeId));
    });

    it('a scene renamed, and a new one with its old heading: no planned shot is lost', async () => {
      const BAR = SOURCE.replace('INT. CAFE', 'INT. CAFE BAR');
      const cafe = parseScript(EVENING).scenes[0]!;
      const barId = parseScript(BAR).scenes[0]!.id;
      const both = `${BAR}\nINT. CAFE - DAY\n\n${EVENING.slice(EVENING.indexOf('NORA'), EVENING.indexOf('EXT.'))}`;
      // Your shots keep every id of the plan, or one of them.
      for (const yours of [draftShots(cafe), draftShots(cafe).slice(1, 2)]) {
        await fresh();
        started.length = 0;
        during('HARBOUR', () => {
          setShots(cafeId, yours.map(shot => ({ ...shot, seconds: 9 })));
          edit(BAR);
          edit(both);
        });
        await go();
        assert.equal(shotsOf(ran, barId).length, yours.length);
        assert.ok(shotsOf(ran, barId).every(shot => shot.seconds === 9));
        const plain = (shots: ReturnType<typeof draftShots>) => shots.map(shot => ({ ...shot, id: '' }));
        assert.deepEqual(plain(shotsOf(ran, cafeId)), plain(draftShots(cafe)));
        assert.equal(started[0]!.planNotes, undefined);
      }
    });

    it('a plan with other ids is still the autopilot’s: its text changed, it is planned again', async () => {
      const add = '\nINT. BARN - DAY\n\nNORA\nLater.\n\nINT. ATTIC - DAY\n\nNORA\nLast.\n';
      const barnId = parseScript(SOURCE + add).scenes[2]!.id;
      const old = draftShots(parseScript(SOURCE).scenes[1]!);
      headings = [];
      whilePlanning = heading => {
        headings.push(heading.split(' ')[1]!);
        // The barn's shots, yours, have the ids the harbour's plan would get.
        if (headings.length === 1) setShots(barnId, old.map(shot => ({ ...shot, sceneId: barnId })));
        if (heading.includes('ATTIC') && kept()!.source.includes('Rough')) edit(EDITED + add);
      };
      const page = await openScript(over);
      await page().s.runAutopilot(SOURCE + add, { ...pilot, makeCast: false });
      assert.deepEqual(headings, ['CAFE', 'HARBOUR', 'ATTIC', 'HARBOUR']);
      assert.ok(linesOf(ran, harbourId).includes('Calm out there tonight.'));
      assert.equal(shotsOf(ran, harbourId).length, old.length);
      assert.ok(shotsOf(ran, harbourId).every(shot => !old.some(one => one.id === shot.id)));
      assert.equal(shotsOf(ran, barnId).length, old.length);
    });

    it('shots you changed, then quite another heading: the run’s notes say they aren’t in it', async () => {
      for (const [shots, note] of [
        [mine(cafeId), '1 planned shot whose scene is no longer in the script. Script still lists it.'],
        [
          [...mine(cafeId), { ...mine(cafeId)[0]!, id: 'two' }],
          '2 planned shots whose scenes are no longer in the script. Script still lists them.',
        ],
      ] as const) {
        await fresh();
        started.length = 0;
        during('HARBOUR', () => {
          setShots(cafeId, [...shots]);
          edit(SOURCE.replace('INT. CAFE', 'INT. BAKERY'));
        });
        await go();
        assert.deepEqual(started[0]!.planNotes, [`Not in this run: ${note}`]);
        assert.equal(shotsOf(kept(), cafeId).length, shots.length);
      }
    });

    it('two headings that give one id: planned once, and it ends', async () => {
      const heading = `INT. CAFE - DAY - 2`;
      const same = `${SOURCE}\n${heading}\n\nNORA\nOne.\n\nINT. CAFE - DAY\n\nNORA\nTwo.\n`;
      const ids = parseScript(same).scenes.map(scene => scene.id);
      assert.equal(new Set(ids).size, ids.length - 1, 'one id twice');
      during('nowhere', () => {});
      const page = await openScript(over);
      await page().s.runAutopilot(same, { ...pilot, makeCast: false });
      assert.equal(headings.length, 3);
      assert.equal(started.length, 1);
    });

    it('text that keeps changing: it stops, and says so', async () => {
      let n = 0;
      whilePlanning = () => {
        n += 1;
        edit(SOURCE.replace('Morning.', `Morning ${n}.`));
      };
      const s = await go();
      assert.ok(n > 5 && n < 15, `${n} asked`);
      assert.equal(started.length, 0);
      assert.equal(
        s.autopilotNote,
        'The autopilot stopped: the script’s text kept changing while its shots were planned — go on by hand from here.'
      );
    });

    it('planned shots you change before, during and after their scene’s turn stay', async () => {
      for (const [at, id] of [
        ['CAFE', harbourId],
        ['HARBOUR', harbourId],
        ['HARBOUR', cafeId],
      ] as const) {
        await fresh();
        during(at, () => setShots(id, mine(id)));
        await go();
        assert.deepEqual(shotsOf(ran, id).map(shot => shot.action), ['Mine'], `${at} ${id}`);
        const other = id === cafeId ? harbourId : cafeId;
        assert.ok(shotsOf(ran, other).length > 1, 'the other scene is planned');
      }
    });

    it('planned shots you changed stay when the text changes after', async () => {
      during('HARBOUR', () => {
        setShots(cafeId, mine(cafeId));
        edit(EVENING);
      });
      await go();
      assert.deepEqual(shotsOf(ran, cafeId).map(shot => shot.action), ['Mine']);
      assert.deepEqual(headings, ['CAFE', 'HARBOUR']);
    });

    it('a scene whose shots you removed stays without, and the run’s notes name it', async () => {
      during('HARBOUR', () => setShots(cafeId, []));
      const s = await go();
      const note =
        'Not in this run: 1 of 2 scenes, with no planned shots. Plan the shots on Script, then prepare a run: INT. CAFE - DAY.';
      assert.deepEqual(started[0]!.planNotes, [note]);
      assert.ok(s.autopilotNote!.includes(note));
    });

    it('no scene with planned shots left: no run, and it says why', async () => {
      during('HARBOUR', () => {
        setShots(cafeId, []);
        edit(SOURCE.slice(0, SOURCE.indexOf('EXT. HARBOUR')));
      });
      const s = await go();
      assert.equal(started.length, 0);
      assert.match(s.autopilotNote!, /no scene in the script has planned shots/);
    });

    it('a scene the rules planned, planned again by the LLM, isn’t counted as the rules’', async () => {
      let fail = true;
      whilePlanning = heading => {
        if (heading.includes('CAFE') && fail) {
          fail = false;
          throw new Error('the model stopped');
        }
        if (heading.includes('HARBOUR')) edit(EVENING);
      };
      await go();
      assert.equal(started[0]!.planNotes, undefined);
    });

    it('the script deleted while its shots are planned: it stays deleted, no run', async () => {
      during('HARBOUR', () => change(removeScriptPatch(stored(), kept()!.id)));
      const s = await go();
      assert.equal(kept(), undefined);
      assert.equal(started.length, 0);
      assert.match(s.autopilotNote!, /was deleted or archived/);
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
      const go = async (job: Record<string, unknown> = {}, from = seed('made', 'Made there')) => {
        serverJob = {
          id: 'job',
          status: 'ready',
          stage: '',
          castId: LEAD,
          pilot: { ...pilot, makeCast: false },
          scenes: 2,
          toCast: [],
          draftedText: {},
          ...job,
        };
        serverScript = from;
        const page = await openScript(over);
        page().s.followAutopilot('job');
        await new Promise(resolve => setTimeout(resolve, 5));
        const s = page().s;
        s.goAutopilot();
        await new Promise(resolve => setTimeout(resolve, 50));
        return page().s;
      };
      const planned = (source = SOURCE) => {
        const { scenes } = parseScript(source);
        return {
          script: { ...seed('made', 'Made there', source), shots: scenes.flatMap(draftShots) },
          job: {
            draftedText: Object.fromEntries(scenes.map(scene => [scene.id, sceneTextOf(scene)])),
            plans: scenes.map(scene => shotsMark(draftShots(scene))),
          },
        };
      };

      it('changed since on the server’s copy: the text is planned again, your shots stay', async () => {
        const { script: made, job } = planned();
        const source = EDITED.replace('Morning.', 'Evening.');
        const shots = [...mine(cafeId), ...shotsOf(made, harbourId)];
        during('nowhere', () => {});
        await go(job, { ...made, source, shots });
        assert.deepEqual(headings, ['HARBOUR']);
        assert.deepEqual(shotsOf(ran, cafeId).map(shot => shot.action), ['Mine']);
        assert.ok(linesOf(ran, harbourId).includes('Calm out there tonight.'));
      });

      it('a job from before plans were marked: a changed text is planned again', async () => {
        const { script: made, job } = planned();
        during('nowhere', () => {});
        await go({ draftedText: job.draftedText }, { ...made, source: EDITED });
        assert.deepEqual(headings, ['HARBOUR']);
      });

      it('with the real server steps: a text changed while it plans, then put back, is planned', async () => {
        // Imported here: the page's own files never import them.
        const fs = await import('node:fs');
        const os = await import('node:os');
        const path = await import('node:path');
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-autopilot-page-'));
        const was = process.env.PROMPT_DATA_DIR;
        process.env.PROMPT_DATA_DIR = dir;
        const server = await import('../../lib/day/autopilot-job-server');
        const rows = await import('../../lib/sqlite/scene-scripts');
        const { closeStudioDb } = await import('../../lib/sqlite/studio-db');
        try {
          const row = () => rows.readSceneScripts('global').scripts[0]! as SavedScript;
          const write = (source: string) =>
            rows.writeSceneScript('global', { ...row(), source, updatedAt: Date.now() + 1 });
          server.setAutopilotStepsForTest({
            draft: async scene => {
              if (scene.id === harbourId) write(EDITED);
              return draftShots(scene);
            },
            read: async () => 'NO NOTES',
          });
          const { id } = server.startAutopilotJob({
            castId: LEAD,
            source: SOURCE,
            pilot: { ...pilot, makeCast: false },
            cast: [],
            inUse: [],
            llm: { llmEnabled: true },
            adult: false,
            scope: 'global',
            owner: null,
            watched: true,
          });
          while (server.getAutopilotJob(id)!.status === 'running')
            await new Promise(resolve => setTimeout(resolve, 5));
          await new Promise(resolve => setTimeout(resolve, 5));
          write(SOURCE);
          assert.equal(shotsOf(row(), harbourId).length, 0);
          during('nowhere', () => {});
          await go({ ...server.getAutopilotJob(id)! }, row());
          assert.deepEqual(headings, ['HARBOUR']);
          assert.deepEqual(shotsOf(ran, harbourId), draftShots(parseScript(SOURCE).scenes[1]!));
          assert.equal(started[0]!.planNotes, undefined);
        } finally {
          server.setAutopilotStepsForTest(null);
          server.resetAutopilotJobsForTest();
          closeStudioDb();
          if (was === undefined) delete process.env.PROMPT_DATA_DIR;
          else process.env.PROMPT_DATA_DIR = was;
          fs.rmSync(dir, { recursive: true, force: true });
        }
      });

      it('changes while it waits for the voices: the text planned again, your shots kept', async () => {
        for (const [act, asked] of [
          [() => {}, []],
          [() => edit(EDITED), ['HARBOUR']],
          [() => edit(PIER), ['PIER']],
          [() => setShots(harbourId, mine(harbourId)), []],
        ] as const) {
          await fresh();
          const tommy = createBlankCharacter('Tommy');
          upsertCharacter(tommy);
          const { script: made, job } = planned();
          during('nowhere', () => {});
          started.length = 0;
          const s = await go(
            {
              ...job,
              pilot: { ...pilot, makeCast: false, animate: 'all' },
              voices: [{ id: tommy.id, name: 'Tommy' }],
            },
            made
          );
          assert.equal(started.length, 0, 'it waits');
          act();
          s.answerGivenVoices(true);
          await new Promise(resolve => setTimeout(resolve, 50));
          assert.equal(started.length, 1);
          assert.equal(started[0]!.planNotes, undefined);
          assert.deepEqual(headings, asked);
          if (asked[0] === 'PIER') assert.ok(shotsOf(ran, pierId).length);
          if (asked[0] === 'HARBOUR')
            assert.ok(linesOf(ran, harbourId).includes('Calm out there tonight.'));
        }
        assert.deepEqual(shotsOf(ran, harbourId).map(shot => shot.action), ['Mine']);
      });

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
