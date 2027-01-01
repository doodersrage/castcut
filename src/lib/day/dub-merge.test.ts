/**
 * Part of #862: merging finished Dub results onto the latest Short moments preserves words typed
 * in any moment while Dub was running.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mergeDubbedSlots } from './dub-merge';
import type { DaySlot } from './planner';

describe('mergeDubbedSlots (Part of #862)', () => {
  const morning: DaySlot = {
    id: 'morning',
    label: 'Morning',
    location: 'kitchen',
    sceneHints: 'Original morning beat.',
    line: 'Hello.',
  };
  const afternoon: DaySlot = {
    id: 'afternoon',
    label: 'Afternoon',
    location: 'cafe',
    sceneHints: 'Original afternoon beat.',
    line: 'Coffee?',
  };
  const dubbedMorning: DaySlot = {
    ...morning,
    line: 'Bonjour.',
    lineLanguage: 'French',
    lineOriginal: 'Hello.',
  };
  const dubbedAfternoon: DaySlot = {
    ...afternoon,
    line: 'Café ?',
    lineLanguage: 'French',
    lineOriginal: 'Coffee?',
  };

  it('keeps beats and lines typed while Dub was running', () => {
    const latest: DaySlot[] = [
      { ...morning, sceneHints: 'Typed morning beat.' },
      { ...afternoon, line: 'Espresso instead?' },
    ];
    const merged = mergeDubbedSlots(latest, [morning, afternoon], [dubbedMorning, dubbedAfternoon]);
    assert.equal(merged[0]?.sceneHints, 'Typed morning beat.');
    assert.equal(merged[0]?.line, 'Bonjour.');
    assert.equal(merged[0]?.lineLanguage, 'French');
    assert.equal(merged[1]?.line, 'Espresso instead?');
    assert.equal(merged[1]?.lineLanguage, undefined);
  });

  it('keeps an untouched moment that was not in the dub batch', () => {
    const night: DaySlot = {
      id: 'night',
      label: 'Night',
      location: 'bedroom',
      sceneHints: 'Typed while dubbing.',
    };
    const merged = mergeDubbedSlots([morning, night], [morning], [dubbedMorning]);
    assert.equal(merged[0]?.line, 'Bonjour.');
    assert.equal(merged[1], night);
  });
});
