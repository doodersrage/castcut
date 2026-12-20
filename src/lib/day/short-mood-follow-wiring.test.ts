/**
 * Mood plan step 3b: only the Short page's own setters make its Shots follow (and ask the
 * question) — never the Shot page, and never a sync (dayAsShort, shortScenesWithBoard, Make the
 * short). Read from the sources, as ui-labels tests read theirs.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), 'utf8');

describe('who makes a Short’s Shots follow (3b)', () => {
  it('the mood setters, on the Short page only', () => {
    const hook = read('src/hooks/day-planner/useDayPlannerToolOrchestrationCore.ts');
    assert.match(hook, /if \(!sceneMode\) followOnShots\(partial\);/);
    assert.equal(hook.match(/followOnShots\(/g)?.length, 1, 'called once');
    assert.match(hook, /shortFollow: sceneMode \? null : shortFollow/);
  });

  it('no sync path calls it', () => {
    for (const file of [
      'src/lib/day/day-as-short.ts',
      'src/lib/day/short-render.ts',
      'src/lib/day/scenes.ts',
    ]) {
      assert.doesNotMatch(read(file), /followShortMood|shortFollowScenes|short-mood-follow/, file);
    }
    const links = read('src/lib/day/scene-links.ts');
    // Defined there, and not called by the sync (saveDayAsShort) beside it.
    assert.equal(links.match(/followShortMood\(/g)?.length, 1);
  });

  it('the Short page shows it on desk and phone', () => {
    for (const file of [
      'src/components/day-planner/DayBoardSection.tsx',
      'src/components/mobile/MobileDayToolSections.tsx',
    ]) {
      assert.match(read(file), /<ShortFollowNote/, file);
    }
  });
});
