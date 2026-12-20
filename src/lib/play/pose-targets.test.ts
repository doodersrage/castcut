import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

describe("the pose picker names Story's choices scenes", () => {
  it('Use for a Story scene (was beat)', async () => {
    const { PLAY_POSE_TARGET_GROUPS } = await import('./pose-targets');
    const story = PLAY_POSE_TARGET_GROUPS.find(group => group.id === 'story');
    assert.equal(story?.heading, 'Use for a Story scene');
    assert.equal(story?.pickerLabel, 'Story scene');
    assert.equal(story?.doneText, "The scene's next queue or retry draws this pose.");
  });
});
