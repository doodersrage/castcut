/**
 * The Shot page vs a run, for each Shot's mood (settings-parity audit A4, 2026-12-14): a run opens
 * every Shot over its working copy (openScenePatch, as run-take-server does) and renders it with
 * that Shot's own mood fields. What the page says of a Shot — its row in the run list, the take
 * estimate, the mood with no Shot open — must be that, never the mood of the Shot open before.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createScene,
  deleteScenePatch,
  openScenePatch,
  sceneWorkingPatch,
  swapSceneForCast,
  type SavedScene,
  type SceneToolCache,
} from './scenes';
import { runTakesPerShot } from './scene-run';
import { dayTwoTakesApplies } from './two-takes';
import { isDayAdultMood } from './planner';
import {
  SHOT_ADULT_CHECKING_LINE,
  SHOT_ADULT_OFF_LINE,
  SHOT_ADULT_UNKNOWN_LINE,
  shotMoodLine,
} from './shot-mood-line';
import {
  DAY_ADULT_STATUS_CHECKING_MESSAGE,
  DAY_ADULT_STATUS_UNKNOWN_MESSAGE,
  dayAdultQueueBlocked,
  dayAdultStatusBlocked,
} from './still-prompt';
import { dayMoodFlavor } from './mood-flavor';

const slot = { id: 'evening' as const, label: 'Evening', location: 'small kitchen' };
const shot = (id: string, mood: Record<string, unknown>, castId = 'lead'): SavedScene =>
  createScene({ castId, name: id, id, slot, mood, now: 1 });

const intimate = shot('intimate', {
  dayMood: 'intimate',
  intimatePlayful: true,
  intimateMix: 'duo',
  dayWeather: 'rain',
  allowCompanions: true,
});
const suggestive = shot('suggestive', { dayMood: 'suggestive', dayWeather: 'snow', allowCompanions: true });
const plain = shot('plain', {});

/** The page with `open` open: its working copy holds that Shot's mood. */
const pageWith = (open: SavedScene, scenes: SavedScene[]): SceneToolCache =>
  ({ scenes, ...sceneWorkingPatch(open) }) as SceneToolCache;

/** The working copy a run's take reads for `id` (run-take-server: openScenePatch over it). */
const asTheRunOpens = (cache: SceneToolCache, id: string) => ({ ...cache, ...openScenePatch(cache, id, 5) });

describe('each Shot’s mood: the page vs the run', () => {
  const all = [intimate, suggestive, plain];

  for (const enabled of [true, false]) {
    it(`the run list says each Shot's own mood, as the run opens it (Adult ${enabled ? 'on' : 'off'})`, () => {
      // Whichever Shot is open on the page.
      for (const open of all) {
        const page = pageWith(open, all);
        for (const scene of all) {
          const run = asTheRunOpens(page, scene.id);
          assert.equal(shotMoodLine(scene, enabled), shotMoodLine(run, enabled), `${scene.id} with ${open.id} open`);
        }
      }
    });
  }

  for (const enabled of [true, false]) {
    it(`a Shot the run won't render says so, and only that one (Adult ${enabled ? 'on' : 'off'})`, () => {
      for (const open of all) {
        const page = pageWith(open, all);
        for (const scene of all) {
          // What run-take-server checks before it queues: the flavor of the opened working copy.
          const run = asTheRunOpens(page, scene.id);
          const blocked = dayAdultQueueBlocked(dayMoodFlavor(run), enabled) !== null;
          assert.equal(
            shotMoodLine(scene, enabled) === SHOT_ADULT_OFF_LINE,
            blocked,
            `${scene.id} with ${open.id} open`
          );
        }
      }
      // Adult off: the intimate Shot is the one refused.
      assert.equal(shotMoodLine(intimate, enabled) === SHOT_ADULT_OFF_LINE, !enabled);
    });
  }

  it('before Adult’s answer is in: an adult Shot is "still checking", never "Adult is off"', () => {
    // useNsfwGeneratorStatus: enabled is false until /api/health answers.
    const checking = { enabled: false, ready: false, checked: false };
    const unread = { enabled: false, ready: true, checked: false };
    for (const scene of all) {
      const adult = isDayAdultMood(dayMoodFlavor(scene));
      for (const [status, line, message] of [
        [checking, SHOT_ADULT_CHECKING_LINE, DAY_ADULT_STATUS_CHECKING_MESSAGE],
        [unread, SHOT_ADULT_UNKNOWN_LINE, DAY_ADULT_STATUS_UNKNOWN_MESSAGE],
      ] as const) {
        const said = shotMoodLine(scene, status);
        assert.notEqual(said, SHOT_ADULT_OFF_LINE, scene.id);
        // The page's own rule for a take asked for meanwhile says the same.
        assert.equal(said === line, adult, scene.id);
        assert.equal(dayAdultStatusBlocked(dayMoodFlavor(scene), status) === message, adult, scene.id);
        // A Shot that isn't adult reads as it will once the answer is in.
        if (!adult) assert.equal(said, shotMoodLine(scene, false), scene.id);
      }
    }
    // Once the answer is in: off says so.
    assert.equal(shotMoodLine(intimate, { enabled: false, ready: true, checked: true }), SHOT_ADULT_OFF_LINE);
  });

  it('the words are the plan bar’s', () => {
    assert.equal(shotMoodLine(intimate, true), 'Adult · Playful · Duo · Rain');
    assert.equal(shotMoodLine(intimate, false), SHOT_ADULT_OFF_LINE);
    assert.equal(shotMoodLine(suggestive, true), 'Suggestive · Mixed · Snow');
    assert.equal(shotMoodLine(plain, true), 'Everyday · Solo');
  });

  it('the Two takes estimate counts a Shot as the run renders it, whatever Shot is open', () => {
    for (const open of all) {
      const page = pageWith(open, all);
      // What the page and the run's limit check hand it: the switch, Adult, and (until A4) the
      // open Shot's mood as a fallback — an extra field the estimate must not read.
      const estimate = runTakesPerShot({
        twoTakesIntimate: true,
        intimateEnabled: true,
        ...({ toolMood: page.dayMood } as object),
      });
      for (const scene of all) {
        const run = asTheRunOpens(page, scene.id);
        const runPairs = dayTwoTakesApplies({
          enabled: true,
          intimateStill: isDayAdultMood(run.dayMood) && true,
          sameSeed: false,
          keepsATake: false,
        });
        assert.equal(estimate(scene) === 2, runPairs, `${scene.id} with ${open.id} open`);
      }
    }
  });
});

describe('no Shot open: no mood on the page', () => {
  const fields = ['dayMood', 'intimatePlayful', 'intimateMix', 'allowCompanions', 'dayWeather', 'partnerCharacterId'] as const;

  it('after the last Shot is deleted', () => {
    const page = pageWith(intimate, [intimate]);
    const after = { ...page, ...deleteScenePatch(page, 'intimate', 9) };
    assert.equal(after.activeSceneId, undefined);
    for (const field of fields) assert.equal(after[field], undefined, field);
  });

  it('after a Cast change to a Cast with no Shot', () => {
    const page = pageWith(intimate, [intimate]);
    const after = { ...page, ...swapSceneForCast(page, 'another', 9) };
    assert.equal(after.activeSceneId, undefined);
    for (const field of fields) assert.equal(after[field], undefined, field);
  });
});
