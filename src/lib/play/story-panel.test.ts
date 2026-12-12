import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { storyPanelItems } from './story-panel';

describe('storyPanelItems', () => {
  it('mid-story on a desk: four things pinned, five behind Story options', () => {
    const items = storyPanelItems({ surface: 'desk', phase: 'mid', sceneCount: 3, canWriteIn: true });
    assert.deepEqual(items.pinned, ['progress', 'roll', 'write-in', 'undo']);
    assert.deepEqual(items.options, ['scene-output', 'settings', 'download', 'poster', 'start-over']);
  });

  it('Start the story over is never pinned beside Undo', () => {
    for (const surface of ['desk', 'phone'] as const) {
      for (const phase of ['open', 'mid', 'finale', 'complete'] as const) {
        const items = storyPanelItems({ surface, phase, sceneCount: 2, canWriteIn: true });
        assert.ok(!(items.pinned as string[]).includes('start-over'));
        assert.ok(items.options.includes('start-over'));
      }
    }
  });

  it('phone: the same pinned four; no Download or Save poster (phone Story has neither)', () => {
    const items = storyPanelItems({ surface: 'phone', phase: 'mid', sceneCount: 3, canWriteIn: true });
    assert.deepEqual(items.pinned, ['progress', 'roll', 'write-in', 'undo']);
    assert.deepEqual(items.options, ['scene-output', 'settings', 'start-over']);
  });

  it('an empty story: nothing to undo, download or start over', () => {
    const items = storyPanelItems({ surface: 'desk', phase: 'open', sceneCount: 0, canWriteIn: true });
    assert.deepEqual(items.pinned, ['progress', 'roll', 'write-in']);
    assert.deepEqual(items.options, ['scene-output', 'settings']);
  });

  it('the start card offers the roll: the panel does not offer it twice', () => {
    const items = storyPanelItems({
      surface: 'desk',
      phase: 'open',
      sceneCount: 0,
      canWriteIn: false,
      hideRoll: true,
    });
    assert.deepEqual(items.pinned, ['progress']);
  });

  it('the write-in box waits for a bible and a clear queue', () => {
    const items = storyPanelItems({ surface: 'desk', phase: 'mid', sceneCount: 1, canWriteIn: false });
    assert.deepEqual(items.pinned, ['progress', 'roll', 'undo']);
  });

  it('the ending picked: no roll or write-in, Undo stays; options keep the export and start over', () => {
    const items = storyPanelItems({
      surface: 'desk',
      phase: 'complete',
      sceneCount: 5,
      canWriteIn: true,
    });
    assert.deepEqual(items.pinned, ['progress', 'undo']);
    assert.deepEqual(items.options, ['download', 'poster', 'start-over']);
  });
});
