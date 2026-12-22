import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { newShotMood, shortMoodOfScript } from './new-shot-mood';
import { createScene, sceneWorkingPatch } from './scenes';
import type { DayToolCache } from '../play/settings';

/** The open Shot as the page holds it: everything a new Shot used to copy (audit A5). */
const openShot = {
  dayMood: 'suggestive',
  intimatePlayful: true,
  intimateMix: 'duo',
  dayWeather: 'rain',
  allowCompanions: true,
  partnerCharacterId: 'cast-other',
} as const;

const link = (castId: string, scriptId: string) => ({ castId, scriptId, fingerprint: '', syncedAt: 1 });

describe('a new Shot’s mood (audit A5)', () => {
  it('no script: the defaults, whatever Shot is open', () => {
    const scene = createScene({ castId: 'lead', name: 'Shot 2', mood: newShotMood() });
    for (const field of Object.keys(openShot)) assert.equal(field in scene, false, field);
    // As the page and a run open it: Everyday, alone, any weather.
    const opened = sceneWorkingPatch(scene);
    assert.equal(opened.dayMood, undefined);
    assert.equal(opened.dayWeather, undefined);
    assert.equal(opened.allowCompanions, undefined);
    assert.equal(opened.intimateMix, undefined);
  });

  it('a written script: its mood and its people, the rest the defaults', () => {
    const scene = createScene({
      castId: 'lead',
      name: 'Kitchen',
      mood: newShotMood({ scriptMood: 'sport', people: { othersInFrame: false } }),
    });
    assert.equal(scene.dayMood, 'sport');
    assert.equal(scene.dayWeather, undefined);
    assert.equal(scene.intimatePlayful, undefined);
    assert.equal(scene.intimateMix, undefined);
    assert.equal(scene.allowCompanions, undefined);
    assert.equal(scene.partnerCharacterId, undefined);
  });

  it('a Short’s script: the Short’s mood fields; the script’s people win', () => {
    const short = {
      dayMood: 'everyday',
      dayWeather: 'snow',
      allowCompanions: true,
      intimateMix: 'solo',
    } as const;
    const alone = newShotMood({ scriptMood: 'everyday', short, people: { othersInFrame: false } });
    assert.equal(alone.dayWeather, 'snow');
    assert.equal(alone.intimateMix, 'solo');
    assert.equal(alone.allowCompanions, false);
    // The script doesn't say who else is there: the Short's Companions.
    assert.equal(newShotMood({ short, people: {} }).allowCompanions, true);
    // Its partner, in frame.
    const duo = newShotMood({
      short,
      people: { partnerCharacterId: 'cast-partner', partnerInFrame: true },
    });
    assert.equal(duo.partnerCharacterId, 'cast-partner');
    assert.equal(duo.allowCompanions, true);
  });
});

describe('a Short’s Mood is not copied (5B decides which moments are intimate)', () => {
  it('an Intimate Short, a script with no mood of its own: no Mood on the new Shot', () => {
    const short = { dayMood: 'intimate', intimatePlayful: true, intimateMix: 'duo', dayWeather: 'rain' } as const;
    const mood = newShotMood({ short, people: {} });
    assert.equal('dayMood' in mood, false);
    assert.equal(mood.dayWeather, 'rain');
    assert.equal(mood.intimateMix, 'duo');
    assert.equal(mood.intimatePlayful, true);
    assert.equal(createScene({ castId: 'lead', name: 'Shot', mood }).dayMood, undefined);
  });
  it('the script’s own Mood still goes on', () => {
    const short = { dayMood: 'intimate', dayWeather: 'snow' } as const;
    assert.equal(newShotMood({ scriptMood: 'sport', short }).dayMood, 'sport');
  });
});

describe('the Short a script is', () => {
  const day = {
    dayMood: 'intimate',
    dayWeather: 'summer',
    shortLink: link('lead', 'script-live'),
    parkedDays: {
      other: { at: 1, dayMood: 'sport', dayWeather: 'autumn', shortLink: link('other', 'script-parked') },
    },
  } as unknown as DayToolCache;

  it('the live board when it is linked to the script for that Cast', () => {
    assert.equal(shortMoodOfScript(day, 'lead', 'script-live')?.dayWeather, 'summer');
  });
  it('the board parked under the Cast when that one is', () => {
    assert.equal(shortMoodOfScript(day, 'other', 'script-parked')?.dayWeather, 'autumn');
  });
  it('none for another script, another Cast, or no script', () => {
    assert.equal(shortMoodOfScript(day, 'lead', 'script-parked'), null);
    assert.equal(shortMoodOfScript(day, 'other', 'script-live'), null);
    assert.equal(shortMoodOfScript(day, 'lead', undefined), null);
  });
});

it('the open Shot never reaches a new Shot (none of its fields is read)', () => {
  const mood = newShotMood({ scriptMood: undefined, short: null, people: {} });
  for (const [field, value] of Object.entries(openShot)) assert.notEqual(mood[field], value, field);
});
