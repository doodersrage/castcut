/** Whether a Short and its moments are still the ones they were (board-owner.ts). */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DayToolCache } from '../play/settings';
import { momentReplaced, ownScript } from './board-owner';

it('the saved short is theirs only by their own link', () => {
  const linked = (castId: string): Partial<DayToolCache> => ({
    shortLink: { castId, scriptId: 's', fingerprint: '', syncedAt: 1 },
  });
  assert.equal(ownScript(linked('mia'), 'mia'), 's');
  assert.equal(ownScript({ ...linked('nora'), stillsCharacterId: 'mia' }, 'mia'), undefined);
  assert.equal(ownScript({ stillsCharacterId: 'mia' }, 'mia'), undefined);
  assert.equal(ownScript(linked('mia'), ''), undefined);
});

describe('a moment replaced under the same id', () => {
  const both = { location: 'kitchen', sceneHints: 'makes tea' };
  const beat = { sceneHints: 'makes tea' };
  const cases: Array<[string, typeof beat | typeof both, object, boolean]> = [
    ['untouched', both, both, false],
    ['its beat edited', both, { ...both, sceneHints: 'reads' }, false],
    ['its place edited', both, { ...both, location: 'park' }, false],
    ['both others', both, { location: 'park', sceneHints: 'reads' }, true],
    ['both gone', both, {}, true],
    ['one gone, the other kept', both, beat, false],
    ['only a beat, a place added', beat, both, false],
    ['only a beat, another now', beat, { sceneHints: 'reads' }, false],
    ['only a beat, gone', beat, {}, true],
    ['nothing filled then', { sceneHints: ' ' }, both, false],
  ];
  for (const [name, was, now, replaced] of cases)
    it(name, () => assert.equal(momentReplaced(was, now), replaced));
});
