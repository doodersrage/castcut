/**
 * Mood 5B outcome (c): the Short's pickers on desk (DayBoardSection) and phone
 * (MobileDayToolSections) ask DayMoodHints for the Intimate note (`short`); Scene's don't.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';

const read = (path: string) => fs.readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const short = /<DayMoodHints[^>]*\bshort\b[^>]*\/>/;

describe('the Short’s Intimate note: where it is asked for', () => {
  it('desk and phone Short pickers; never Scene’s', () => {
    assert.match(read('components/day-planner/DayBoardSection.tsx'), short);
    assert.match(read('components/mobile/MobileDayToolSections.tsx'), short);
    assert.doesNotMatch(read('components/day-planner/SceneToolSections.tsx'), short);
    assert.doesNotMatch(read('components/mobile/MobileSceneToolSections.tsx'), short);
  });
});
