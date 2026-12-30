/** The question on the Cast page when two browsers changed one Cast (#644): its exact words. */
import assert from 'node:assert/strict';
import { before, describe, it, mock } from 'node:test';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import type { CharacterRecord } from '../../lib/character/os';
import type { MergeClash } from '../../lib/storage/record-three-way';

let state: { clashes: Record<string, MergeClash[]>; newer: Set<string> };
mock.module('../../lib/character/cast-sync-bases', {
  namedExports: {
    answerCastClash: () => undefined,
    castSyncState: () => state,
    serverCastSyncState: () => state,
    subscribeCastSyncState: () => () => undefined,
  },
});

let Notice: typeof import('./CastTwoBrowsersNotice').default;
before(async () => {
  Notice = (await import('./CastTwoBrowsersNotice')).default;
});

const character: CharacterRecord = {
  id: 'wren',
  name: 'Wren',
  version: 1,
  updatedAt: 1,
  bio: { name: 'Wren', look: 'coat', personality: 'shy' },
  looks: [{ id: 'l1', name: 'Summer', createdAt: 1, reference: { originalUrl: '/a.png' } }],
};
/** The words, one line per paragraph or button. */
function words(clashes: MergeClash[], newer: string[] = []): string[] {
  state = { clashes: { wren: clashes }, newer: new Set(newer) };
  return renderToString(createElement(Notice, { character }))
    .replaceAll('<!-- -->', '')
    .replaceAll('&quot;', '"')
    .replaceAll('&#x27;', "'")
    .split(/<[^>]+>/)
    .map(text => text.trim())
    .filter(Boolean);
}

describe('Changed in two browsers', () => {
  it('quotes both texts and offers both', () => {
    assert.deepEqual(words([{ path: ['bio', 'personality'], value: 'warm' }]), [
      'Changed in two browsers',
      'Personality was changed here and in another browser. Which one do you want to keep?',
      'This browser: "shy"',
      'The other browser: "warm"',
      "Keep this browser's",
      'Use the other one',
      "Until you choose, the server keeps the other browser's.",
    ]);
  });
  it('says (empty) for a cleared text', () => {
    const lines = words([{ path: ['bio', 'personality'] }]);
    assert.deepEqual(lines.slice(2, 4), ['This browser: "shy"', 'The other browser: (empty)']);
  });
  it('names a thing that isn’t text, and says when one side has none', () => {
    const plate = { reference: { originalUrl: '/b.png' } };
    const lines = words([{ path: ['looks', 'l1', 'plate'], value: plate }]);
    assert.equal(
      lines[1],
      'Look "Summer" was changed here and in another browser. Which one do you want to keep?'
    );
    assert.equal(lines[2], "Keep this browser's");
    assert.deepEqual(words([{ path: ['looks', 'l1'] }]).slice(2, 4), [
      'This browser: Look "Summer"',
      'The other browser: (empty)',
    ]);
  });
  it('says there are newer changes, and nothing when there are none', () => {
    assert.deepEqual(words([], ['wren']), [
      'This Cast has newer changes from another browser.',
      'Reload to see them',
    ]);
    assert.deepEqual(words([], ['rook']), []);
  });
});
