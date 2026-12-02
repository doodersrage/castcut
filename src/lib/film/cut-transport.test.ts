import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { PreviewItem } from './cut-preview';
import {
  cutClipPoint,
  cutShotItem,
  cutShotRange,
  cutSplitPoint,
  cutStepKey,
  type CutTransportCut,
} from './cut-transport';

function item(over: Partial<PreviewItem> & Pick<PreviewItem, 'kind' | 'shot'>): PreviewItem {
  return {
    stillIndex: 0,
    startSec: 0,
    durSec: 3,
    fromSec: 0,
    caption: '',
    inSec: 0,
    transition: 'cut',
    ...over,
  } as PreviewItem;
}

// A title card, a still, a clip trimmed to start 1 s in, and a clip at double speed.
const cut: CutTransportCut = {
  keys: ['still', 'clip', 'fast'],
  timeline: {
    items: [
      item({ kind: 'title', shot: -1, startSec: 0, durSec: 2 }),
      item({ kind: 'still', shot: 0, startSec: 2, durSec: 3 }),
      item({ kind: 'clip', shot: 1, startSec: 5, durSec: 4, fromSec: 1 }),
      item({ kind: 'clip', shot: 2, startSec: 9, durSec: 2, fromSec: 0.5, speed: 2 }),
    ],
  },
};

describe('cutShotItem / cutShotRange', () => {
  it('finds a shot by its key, as a loop range', () => {
    assert.equal(cutShotItem(cut, 'clip')?.startSec, 5);
    assert.deepEqual(cutShotRange(cut, 'still'), { from: 2, to: 5 });
  });
  it('an unknown key is nothing, not the title card', () => {
    assert.equal(cutShotItem(cut, 'gone'), undefined);
    assert.equal(cutShotRange(cut, 'gone'), null);
  });
});

describe('cutSplitPoint', () => {
  it('is where the playhead is in the clip file, and where the clip stops', () => {
    assert.deepEqual(cutSplitPoint(cut, 'clip', 6.5), { key: 'clip', fileSec: 2.5, endFileSec: 5 });
  });
  it('counts file seconds at the clip’s speed', () => {
    assert.deepEqual(cutSplitPoint(cut, 'fast', 10), { key: 'fast', fileSec: 2.5, endFileSec: 4.5 });
  });
  it('is nothing within 0.4 s of either end, or on a still', () => {
    assert.equal(cutSplitPoint(cut, 'clip', 5.3), null);
    assert.equal(cutSplitPoint(cut, 'clip', 8.7), null);
    assert.equal(cutSplitPoint(cut, 'still', 3), null);
  });
});

describe('cutClipPoint', () => {
  it('is where the playhead is in the clip file, ends included', () => {
    assert.deepEqual(cutClipPoint(cut, 'clip', 5), { key: 'clip', fileSec: 1 });
    assert.deepEqual(cutClipPoint(cut, 'clip', 8.9), { key: 'clip', fileSec: 4.9 });
    assert.deepEqual(cutClipPoint(cut, 'fast', 9.5), { key: 'fast', fileSec: 1.5 });
  });
  it('is held at the clip’s start, and nothing on a still', () => {
    assert.deepEqual(cutClipPoint(cut, 'clip', 4.9), { key: 'clip', fileSec: 1 });
    assert.equal(cutClipPoint(cut, 'still', 3), null);
  });
});

describe('cutStepKey', () => {
  const keys = [null, 'a', 'b', null, 'c'];
  it('steps over gaps and holds at the first and last shot', () => {
    assert.equal(cutStepKey(keys, 'a', 1), 'b');
    assert.equal(cutStepKey(keys, 'b', 1), 'c');
    assert.equal(cutStepKey(keys, 'c', 1), 'c');
    assert.equal(cutStepKey(keys, 'a', -1), 'a');
  });
  it('with no shot under the playhead goes to the first; with no shots, nowhere', () => {
    assert.equal(cutStepKey(keys, null, 1), 'a');
    assert.equal(cutStepKey(keys, null, -1), 'a');
    assert.equal(cutStepKey([], 'a', 1), undefined);
  });
});
