/**
 * Short's quality switches live in Scene's settings (settings-parity B2, the reviewer's decision
 * 2026-12-16): what Short shows is what a run reads, once chosen; set differently on both, Short
 * asks once and nothing changes until you pick; Short's own copy is never rewritten.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { DEFAULT_DAY_TOOL_CACHE, DEFAULT_SCENE_TOOL_CACHE } from '../play/settings';
import {
  keptOutfitNotesPatch,
  lookNotesPatch,
  SHORT_SCENE_SWITCH_KEYS,
  SHORT_SWITCH_RUN_NOTE_PREFIX,
  shortSwitchAskLine,
  shortSwitchAsks,
  shortSwitchUsed,
  shortSwitchValueText,
  shortSwitchPick,
  shortSwitchRunNote,
  shortSwitchValues,
  splitShortSwitchPatch,
  type DaySwitches,
  type SceneSwitches,
} from './short-scene-switches';

/** The four switches the owner's data has set differently (dry run 2026-12-16). */
const day = {
  identityBoost: true,
  autoReviewStills: false,
  redoPoseMisses: true,
  notes: 'Short notes text',
  faceFinish: true,
  isolateSubject: true,
  slots: [],
};
const scene: SceneSwitches = {
  identityBoost: false,
  autoReviewStills: true,
  redoPoseMisses: false,
  notes: 'Scene notes text',
  faceFinish: true,
  isolateSubject: true,
};

/** What a run reads: the stored Scene settings (bundle page.sceneTool → state.sceneTool). */
const runReads = (stored: SceneSwitches) => stored;

/** What `tools.day` holds after a save. */
const saved = (board: DaySwitches, patch: object): DaySwitches => ({ ...board, ...patch });
const LOOK = 'mood: overcast\nlighting: flat grey light';
const TYPED: SceneSwitches = { notes: 'typed on Short', shortSwitchesChosen: ['notes'] };

describe('A Look’s notes on Short', () => {
  it('before Short notes was chosen: saved as before, asked about if Scene’s differ, no marker', () => {
    const board = saved({ notes: 'older' }, lookNotesPatch(LOOK, { notes: 'older' }, {}));
    assert.deepEqual(board, { notes: LOOK });
    assert.deepEqual(shortSwitchAsks(board, {}), ['notes']);
    assert.equal(shortSwitchValues(board, {}).notes, LOOK);
  });

  it('after: asked again; Short’s takes use the Look’s, runs Scene’s, and the run says so', () => {
    const board = saved({ notes: '' }, lookNotesPatch(LOOK, { notes: '' }, TYPED));
    assert.deepEqual(board, { notes: LOOK, lookNotesWaiting: true });
    assert.deepEqual(shortSwitchAsks(board, TYPED), ['notes']);
    assert.equal(shortSwitchValues(board, TYPED).notes, LOOK);
    assert.equal(shortSwitchUsed('notes', runReads(TYPED)), 'typed on Short');
    assert.match(shortSwitchRunNote(shortSwitchAsks(board, TYPED)), /^Used Scene's setting for Short notes\./);
    // The same link opened again before a pick: still asked.
    assert.deepEqual(saved(board, lookNotesPatch(LOOK, board, TYPED)), board);
  });

  it('after the pick, either way, a reload of the same link asks no more', () => {
    for (const keep of ['short', 'scene'] as const) {
      const asked = saved({ notes: '' }, lookNotesPatch(LOOK, { notes: '' }, TYPED));
      const stored = { ...TYPED, ...shortSwitchPick(['notes'], keep, asked, TYPED) };
      const picked = saved(asked, { lookNotesWaiting: undefined });
      const again = saved(picked, lookNotesPatch(LOOK, picked, stored));
      assert.deepEqual(shortSwitchAsks(again, stored), [], keep);
      assert.equal(shortSwitchValues(again, stored).notes, keep === 'short' ? LOOK : TYPED.notes);
    }
  });

  it('no marker for the notes in use, nor for the app’s own text, which clears one', () => {
    assert.deepEqual(lookNotesPatch('typed on Short', { notes: '' }, TYPED), {
      notes: 'typed on Short',
    });
    const app = 'Same look · new short — queue fresh stills, then Cut film.';
    const board = saved({ notes: LOOK, lookNotesWaiting: true }, lookNotesPatch(app, {}, TYPED));
    assert.equal(board.lookNotesWaiting, undefined);
    assert.deepEqual(shortSwitchAsks(board, TYPED), []);
  });

  it('ignores the starter Look text regardless of URL params, and keeps another Look’s notes (#1007)', () => {
    const starter = 'Starter day — Look & Outfit skipped. Queue stills (or use demo stills), then Cut film.';
    const starterLook = [
      'a quiet day-in-the-life film for one Cast lead',
      'natural candid framing, subject clear, environment readable',
      'mood: warm natural light, soft everyday documentary feel',
      'lighting: soft morning window light · golden-hour rim at dusk',
      'palette: warm neutrals, denim, soft contrast',
      'style: candid stills, shallow depth, filmic color',
      'location: lived-in city day — café, commute, home, night street',
    ].join('\n');
    // Reload with from=look and no starter param still keeps the starter note.
    assert.deepEqual(lookNotesPatch(starterLook, { notes: starter }, {}), {});
    // Another Look brings its notes even if starter=1 was in the URL.
    assert.deepEqual(lookNotesPatch(LOOK, { notes: starter }, {}), { notes: LOOK });
  });

  it('a Look with no notes saves none', () => {
    assert.deepEqual(lookNotesPatch('', { notes: 'older' }, TYPED), {});
    assert.deepEqual(lookNotesPatch(' \n', { notes: 'older' }, {}), {});
  });
});

describe('Outfit’s Keep fills Short’s notes only when there are none', () => {
  /** Keep, then its own link to Short (from=look) with the same Look. */
  const keepThenOpen = (board: DaySwitches, stored: SceneSwitches, outfit?: string) => {
    const kept = saved(board, keptOutfitNotesPatch([outfit, LOOK], board, stored));
    return { kept, opened: saved(kept, lookNotesPatch(LOOK, kept, stored)) };
  };

  it('notes typed on Short: Keep leaves them, its link asks, Short’s takes use the Look’s', () => {
    const { kept, opened } = keepThenOpen({ notes: '' }, TYPED);
    assert.deepEqual(kept, { notes: '' });
    assert.deepEqual(shortSwitchAsks(opened, TYPED), ['notes']);
    assert.equal(shortSwitchValues(opened, TYPED).notes, LOOK);
  });

  it('notes not chosen: as before — Short’s own, else Outfit’s, else the Look’s', () => {
    for (const stored of [{}, { notes: 'Scene notes text' }]) {
      assert.deepEqual(keptOutfitNotesPatch(['outfit', LOOK], { notes: 'mine' }, stored), {});
      assert.deepEqual(keptOutfitNotesPatch([' outfit ', LOOK], { notes: ' ' }, stored), {
        notes: 'outfit',
      });
      assert.deepEqual(keptOutfitNotesPatch(['', LOOK], {}, stored), { notes: LOOK });
      assert.deepEqual(keptOutfitNotesPatch([undefined, ''], {}, stored), {});
    }
  });

  it('notes chosen and left empty: filled in the same order, and asked about', () => {
    const empty: SceneSwitches = { notes: '', shortSwitchesChosen: ['notes'] };
    for (const [outfit, expected] of [
      ['outfit', 'outfit'],
      [undefined, LOOK],
    ] as const) {
      const { kept, opened } = keepThenOpen({ notes: '' }, empty, outfit);
      assert.deepEqual(kept, { notes: expected, lookNotesWaiting: true });
      assert.deepEqual(shortSwitchAsks(kept, empty), ['notes']);
      assert.deepEqual(shortSwitchAsks(opened, empty), ['notes']);
      assert.equal(shortSwitchValues(opened, empty).notes, LOOK);
    }
  });
});

describe('Short’s switches follow Scene’s settings (audit B2)', () => {
  it('asks about each switch whose used values differ — whichever side set it', () => {
    assert.deepEqual(shortSwitchAsks(day, scene), [
      'identityBoost',
      'autoReviewStills',
      'redoPoseMisses',
      'notes',
    ]);
    // Equal, or neither set: no ask.
    assert.deepEqual(shortSwitchAsks({ faceFinish: true }, { faceFinish: true }), []);
    assert.deepEqual(shortSwitchAsks({}, {}), []);
    // One side set, the other's default the same value: no ask.
    assert.deepEqual(shortSwitchAsks({ checkMarks: true }, {}), []);
    assert.deepEqual(shortSwitchAsks({}, { faceFinish: true }), [], 'Face finish defaults on');
    // One side set, the other unset and used differently (its default): asked.
    assert.deepEqual(shortSwitchAsks({ checkMarks: false }, {}), ['checkMarks']);
    assert.deepEqual(shortSwitchAsks({}, { faceFinish: false }), ['faceFinish']);
    assert.deepEqual(shortSwitchAsks({ identityBoost: true }, {}), ['identityBoost']);
    // Unset read as where it's read: Frame unset is 16:9, Two takes unset is off.
    assert.deepEqual(shortSwitchAsks({ wideStills: true }, {}), []);
    assert.deepEqual(shortSwitchAsks({ twoTakesIntimate: false }, {}), []);
    // Not a switch (a Day's own field): never asked about.
    assert.deepEqual(shortSwitchAsks({ dayMood: 'a' } as never, { dayMood: 'b' } as never), []);
  });

  it('a switch set on neither side reads the same default on both (no ask)', () => {
    for (const key of SHORT_SCENE_SWITCH_KEYS) {
      assert.deepEqual(
        (DEFAULT_DAY_TOOL_CACHE as Record<string, unknown>)[key],
        (DEFAULT_SCENE_TOOL_CACHE as Record<string, unknown>)[key],
        key
      );
    }
  });

  it('until you pick: Short’s takes keep Short’s value, runs keep Scene’s', () => {
    const shown = shortSwitchValues(day, scene);
    for (const key of shortSwitchAsks(day, scene)) {
      assert.deepEqual(shown[key], shortSwitchUsed(key, day), `Short shows its own ${key}`);
      assert.notDeepEqual(shortSwitchUsed(key, runReads(scene)), shown[key], `the run reads Scene's ${key}`);
    }
    // Not asked about: Short shows Scene's (what the run reads).
    assert.equal(shown.faceFinish, shortSwitchUsed('faceFinish', runReads(scene)));
    assert.equal(shown.checkMarks, shortSwitchUsed('checkMarks', runReads(scene)));
    const note = shortSwitchRunNote(shortSwitchAsks(day, scene));
    assert.equal(
      note,
      "Used Scene's setting for Face boost, Auto-review stills, Check poses, Short notes. Short has different values and asks which to keep."
    );
    assert.ok(note.startsWith(SHORT_SWITCH_RUN_NOTE_PREFIX));
    assert.equal(
      shortSwitchRunNote(['notes']),
      "Used Scene's setting for Short notes. Short has a different value and asks which to keep."
    );
    assert.equal(shortSwitchRunNote([]), '');
  });

  it('after a pick — either way, one or all — the run reads what Short shows', () => {
    for (const keep of ['short', 'scene'] as const) {
      const asks = shortSwitchAsks(day, scene);
      // One at a time, then the rest with "all".
      let stored: SceneSwitches = { ...scene };
      stored = { ...stored, ...shortSwitchPick([asks[0]!], keep, day, stored) };
      assert.deepEqual(shortSwitchAsks(day, stored), asks.slice(1), 'that one asked no more');
      stored = { ...stored, ...shortSwitchPick(shortSwitchAsks(day, stored), keep, day, stored) };
      assert.deepEqual(shortSwitchAsks(day, stored), [], 'none left');
      const shown = shortSwitchValues(day, stored);
      for (const key of SHORT_SCENE_SWITCH_KEYS) {
        assert.deepEqual(shown[key], shortSwitchUsed(key, runReads(stored)), `${keep}: ${key}`);
      }
      for (const key of asks) {
        const expected = shortSwitchUsed(key, keep === 'short' ? day : scene);
        assert.deepEqual(shortSwitchUsed(key, runReads(stored)), expected, `${keep} kept for ${key}`);
      }
    }
  });

  it('a switch changed on Short goes to Scene’s settings (and counts as chosen)', () => {
    const split = splitShortSwitchPatch({ autoReviewStills: false, slots: ['x'] }, scene);
    assert.deepEqual(split.day, { slots: ['x'] }, 'the rest stays Short’s');
    const stored = { ...scene, ...split.scene };
    assert.equal(shortSwitchUsed('autoReviewStills', runReads(stored)), false);
    assert.equal(shortSwitchValues(day, stored).autoReviewStills, false);
    assert.ok(!shortSwitchAsks(day, stored).includes('autoReviewStills'));
    assert.deepEqual(splitShortSwitchPatch({ slots: [] }, scene), {
      scene: null,
      day: { slots: [] },
    });
  });

  it('Short’s own copy is never rewritten', () => {
    const before = JSON.stringify(day);
    shortSwitchValues(day, scene);
    const picked = shortSwitchPick(shortSwitchAsks(day, scene), 'short', day, scene);
    const split = splitShortSwitchPatch({ ...day }, scene);
    assert.equal(JSON.stringify(day), before, 'byte-identical');
    assert.ok(
      SHORT_SCENE_SWITCH_KEYS.every(key => !(key in split.day)),
      'no switch is written to Short’s copy'
    );
    assert.ok(!('slots' in picked), 'a pick writes only Scene’s switches');
  });

  it('the ask names the menus’ settings and both values', () => {
    const long = `Golden hour, warm light — ${'and the notebook open on the table '.repeat(4).trim()}`;
    assert.equal(shortSwitchValueText('notes', long), `“${long}”`, 'the notes in full, never cut');
    assert.equal(
      shortSwitchAskLine('autoReviewStills', day, scene),
      'Auto-review stills: Short off, Scene on'
    );
    assert.equal(
      shortSwitchAskLine('notes', day, scene),
      'Short notes: Short “Short notes text”, Scene “Scene notes text”'
    );
    assert.equal(
      shortSwitchAskLine('wideStills', { wideStills: false }, {}),
      'Frame: Short Portrait, Scene 16:9'
    );
  });

  it('the run reads Scene’s settings as stored; Short writes its switches there at once', () => {
    const src = (file: string) => readFileSync(path.join(import.meta.dirname, file), 'utf8');
    // Make the short renders with the Scene engine: its bundle carries Scene's stored settings.
    assert.match(
      src('../../components/day-planner/ShortRun.tsx'),
      /useDayPlannerToolOrchestration\('scene'\)/
    );
    const core = src('../../hooks/day-planner/useDayPlannerToolOrchestrationCore.ts');
    assert.match(core, /sceneTool: storedToolSettings as unknown as Record<string, unknown>/);
    // Short's write is stored and announced, so that copy re-reads it before a run starts.
    assert.match(
      core,
      /saveToolSettings\('scene', patch as SceneToolCache, \{ notify: false \}\);\n\s+notifySettingsCacheUpdated\(\);/
    );
    const run = src('../../hooks/day-planner/useSceneRun.ts');
    assert.match(run, /shortSwitchRunNote\(/);
    assert.match(run, /startsWith\(SHORT_SWITCH_RUN_NOTE_PREFIX\)/, 'its old note replaced');
  });

  it('Scene’s stored settings keep shortSwitchesChosen; without it, nothing changes', async () => {
    const store = new Map<string, string>();
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        localStorage: {
          getItem: (key: string) => store.get(key) ?? null,
          setItem: (key: string, value: string) => void store.set(key, value),
          removeItem: (key: string) => void store.delete(key),
        },
        sessionStorage: {
          getItem: () => null,
          setItem: () => undefined,
          removeItem: () => undefined,
        },
        dispatchEvent: () => true,
      },
    });
    const { resetBrowserStorageCache } = await import('../storage/browser-storage');
    const { loadToolSettings, saveToolSettings } = await import('../settings/cache');
    try {
      resetBrowserStorageCache();
      saveToolSettings('scene', { ...scene, scenes: [] } as never, { notify: false });
      const without = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
      assert.equal('shortSwitchesChosen' in without, false, 'absent before');
      assert.deepEqual(shortSwitchAsks(day, without), shortSwitchAsks(day, scene));
      saveToolSettings(
        'scene',
        { ...without, ...shortSwitchPick(['notes'], 'scene', day, without) } as never,
        { notify: false }
      );
      const withIt = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
      assert.deepEqual(withIt.shortSwitchesChosen, ['notes'], 'kept through a save and a load');
      assert.ok(!shortSwitchAsks(day, withIt).includes('notes'), 'asked no more');
      assert.equal(withIt.notes, scene.notes, 'Use Scene’s left the value');
      // Short's marker for a Look's notes: absent, then kept through a save and a load.
      saveToolSettings('day', { notes: 'older' }, { notify: false });
      assert.equal('lookNotesWaiting' in loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE), false);
      saveToolSettings('day', lookNotesPatch(LOOK, { notes: 'older' }, withIt), { notify: false });
      const board = loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE);
      assert.equal(board.lookNotesWaiting, true);
      assert.ok(shortSwitchAsks(board, withIt).includes('notes'), 'asked again');
      // Anything but true (a damaged save) is no marker.
      assert.ok(!shortSwitchAsks({ ...board, lookNotesWaiting: 'yes' }, withIt).includes('notes'));
    } finally {
      Reflect.deleteProperty(globalThis, 'window');
      resetBrowserStorageCache();
    }
  });
});

describe('Short notes while you type', () => {
  it('are shown as stored, a space at the end too; the ask still compares them trimmed', () => {
    const chosen: SceneSwitches = { notes: 'rain ', shortSwitchesChosen: ['notes'] };
    assert.equal(shortSwitchValues({}, chosen).notes, 'rain ');
    // Still asked about: Short's own, as stored.
    assert.equal(shortSwitchValues({ notes: 'dusk ' }, { notes: 'rain' }).notes, 'dusk ');
    assert.deepEqual(shortSwitchAsks({ notes: 'rain ' }, { notes: 'rain' }), []);
    assert.equal(shortSwitchValues({}, {}).notes, '');
  });

  it('a space around a note in use is no difference: a Look with the same text is not asked about', () => {
    const chosen: SceneSwitches = { notes: `${LOOK} `, shortSwitchesChosen: ['notes'] };
    assert.deepEqual(lookNotesPatch(LOOK, {}, chosen), { notes: LOOK });
  });
});
