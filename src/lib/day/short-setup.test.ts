import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_DAY_SLOTS } from './planner';
import { shortHasMoments, shortSetupSummary } from './short-setup';

describe('shortHasMoments', () => {
  it('a new short (cards with labels only) has none', () => {
    assert.equal(shortHasMoments({ slots: DEFAULT_DAY_SLOTS }), false);
    assert.equal(shortHasMoments({ slots: DEFAULT_DAY_SLOTS, stills: [] }), false);
    assert.equal(
      shortHasMoments({ slots: [{ location: '  ', sceneHints: '', line: undefined }] }),
      false
    );
  });

  it('a written place, beat or line is a moment', () => {
    assert.equal(shortHasMoments({ slots: [{ location: 'café' }] }), true);
    assert.equal(shortHasMoments({ slots: [{ sceneHints: 'writes in her notebook' }] }), true);
    assert.equal(shortHasMoments({ slots: [{ line: 'Hello.' }] }), true);
  });

  it('a still on any card, or a script behind it, is a moment', () => {
    assert.equal(
      shortHasMoments({ slots: DEFAULT_DAY_SLOTS, stills: [{ status: 'queued' }] }),
      true
    );
    assert.equal(
      shortHasMoments({ slots: DEFAULT_DAY_SLOTS, stills: [{ imageUrl: '/a.webp' }] }),
      true
    );
    assert.equal(shortHasMoments({ slots: DEFAULT_DAY_SLOTS, scriptMoments: 3 }), true);
  });
});

describe('shortSetupSummary', () => {
  const base = {
    moments: 4,
    dayMood: 'everyday' as const,
    people: 'solo' as const,
    quality: 'balanced' as const,
    hasPlate: true,
    faceFinish: true,
  };

  it('reads the setup in the order it shows', () => {
    assert.deepEqual(
      shortSetupSummary({ ...base, withIdea: true, time: null, clothing: 'Default kit' }),
      [
        'Idea',
        '4 moments',
        'Mixed time',
        'General',
        'Everyday',
        'Solo',
        'Balanced',
        'Face plate + face finish',
        'Default kit',
      ]
    );
  });

  it('names the time, weather, people and quality picked', () => {
    assert.deepEqual(
      shortSetupSummary({
        ...base,
        moments: 1,
        time: 'evening',
        people: 'mixed',
        weather: 'rain',
        quality: 'custom',
        faceFinish: false,
      }),
      ['1 moment', 'Evening', 'General', 'Everyday', 'Mixed people', 'Rain', 'Custom quality', 'Face plate']
    );
  });

  it('leaves the wardrobe out off General, and says when there is no plate', () => {
    const suggestive = shortSetupSummary({ ...base, dayMood: 'suggestive', hasPlate: false });
    assert.deepEqual(suggestive, ['4 moments', 'Suggestive', 'Solo', 'Balanced', 'No face plate']);
  });

  it('Intimate and Intimate · Playful read as Adult, people as picked', () => {
    assert.deepEqual(shortSetupSummary({ ...base, dayMood: 'raunchy', people: 'duo' }).slice(1, 3), [
      'Adult',
      'Duo',
    ]);
    assert.equal(shortSetupSummary({ ...base, dayMood: 'intimate', fromScript: true })[1], 'Adult');
    assert.ok(
      !shortSetupSummary({ ...base, dayMood: 'intimate', fromScript: true }).includes(
        'People from the script'
      )
    );
  });

  it('a scripted short takes its people from the script on clothed ratings', () => {
    assert.ok(
      shortSetupSummary({ ...base, fromScript: true }).includes('People from the script')
    );
  });
});
