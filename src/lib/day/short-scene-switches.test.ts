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
  SHORT_SCENE_SWITCH_KEYS,
  shortSwitchAskLine,
  shortSwitchAsks,
  shortSwitchPick,
  shortSwitchRunNote,
  shortSwitchValues,
  splitShortSwitchPatch,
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

describe('Short’s switches follow Scene’s settings (audit B2)', () => {
  it('asks once per switch set differently on both — and only those', () => {
    assert.deepEqual(shortSwitchAsks(day, scene), [
      'identityBoost',
      'autoReviewStills',
      'redoPoseMisses',
      'notes',
    ]);
    // Equal, Scene's only, Short's only, neither: no ask.
    assert.deepEqual(shortSwitchAsks({ faceFinish: true }, { faceFinish: true }), []);
    assert.deepEqual(shortSwitchAsks({}, { checkMarks: false }), []);
    assert.deepEqual(shortSwitchAsks({ checkMarks: false }, {}), []);
    assert.deepEqual(shortSwitchAsks({}, {}), []);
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
      assert.deepEqual(shown[key], day[key as keyof typeof day], `Short shows its own ${key}`);
      assert.notDeepEqual(runReads(scene)[key], shown[key], `the run reads Scene's ${key}`);
    }
    // Not asked about: Short shows Scene's (what the run reads).
    assert.equal(shown.faceFinish, runReads(scene).faceFinish);
    assert.equal(shown.checkMarks, runReads(scene).checkMarks);
    assert.match(
      shortSwitchRunNote(shortSwitchAsks(day, scene)),
      /^Ran with Scene's Face boost, Auto-review stills, Check poses, Short notes — Short has different values, not picked yet/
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
        assert.deepEqual(shown[key], runReads(stored)[key], `${keep}: ${key}`);
      }
      for (const key of asks) {
        const expected = keep === 'short' ? day[key as keyof typeof day] : scene[key];
        assert.deepEqual(runReads(stored)[key], expected, `${keep} kept for ${key}`);
      }
    }
  });

  it('a switch changed on Short goes to Scene’s settings (and counts as chosen)', () => {
    const split = splitShortSwitchPatch({ autoReviewStills: false, slots: ['x'] }, scene);
    assert.deepEqual(split.day, { slots: ['x'] }, 'the rest stays Short’s');
    const stored = { ...scene, ...split.scene };
    assert.equal(runReads(stored).autoReviewStills, false);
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
    assert.equal(
      shortSwitchAskLine('autoReviewStills', day, scene),
      'Auto-review stills: Short off · Scene on'
    );
    assert.equal(
      shortSwitchAskLine('notes', day, scene),
      'Short notes: Short “Short notes text” · Scene “Scene notes text”'
    );
    assert.equal(
      shortSwitchAskLine('wideStills', { wideStills: false }, { wideStills: true }),
      'Frame: Short Portrait · Scene 16:9'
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
    assert.match(src('../../hooks/day-planner/useSceneRun.ts'), /shortSwitchRunNote\(/);
  });
});
