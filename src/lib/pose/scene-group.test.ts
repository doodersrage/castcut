import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { sceneNamesGroup } from './scene-group';

describe('scene names a group', () => {
  it('reads numbered, quantified and crowd groups', () => {
    for (const text of [
      'three kids in yellow vests press their palms toward it',
      'ignoring the kids’ giggles',
      'a group of children chase pigeons past her',
      'several tourists snap photos',
      'the crowd cheers as she bows',
      'her friends raise their glasses',
    ]) {
      assert.equal(sceneNamesGroup(text), true, text);
    }
  });

  it('not one person, places or things', () => {
    for (const text of [
      'a kid in yellow sniffs her thermos',
      'she leans on the mailbox, three pocket knives on her belt',
      'she walks through the crowded market',
      'two cups of coffee on the table',
      // "men" inside "menu" (Day prompt sweep, 2026-12-17).
      'standing at a food truck window ordering, looking up at the menu',
      'she reads the peoples’ almanac',
      '',
      undefined,
    ]) {
      assert.equal(sceneNamesGroup(text), false, String(text));
    }
  });
});
