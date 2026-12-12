import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { storyMainAction, storyRenderBusy, type StoryMainActionInput } from './story-main-action';

const base: StoryMainActionInput = { hasCast: true, phase: 'mid', busy: false };

describe('Story picks one main action by state', () => {
  it('while the story grows: the roll', () => {
    for (const phase of ['open', 'mid', 'finale'] as const) {
      assert.equal(storyMainAction({ ...base, phase }), 'roll-scenes');
    }
  });
  it("an empty story with today's short ready: its offer, in the roll's place", () => {
    assert.equal(storyMainAction({ ...base, phase: 'open', dayOpening: true }), 'start-from-short');
    // Once a scene is in, the offer is gone and the roll is back.
    assert.equal(storyMainAction({ ...base, phase: 'mid', dayOpening: true }), 'roll-scenes');
  });
  it('once the ending is picked: Open Cut', () => {
    assert.equal(storyMainAction({ ...base, phase: 'complete' }), 'open-cut');
  });
  it("right after the first cut: the card's own button", () => {
    assert.equal(storyMainAction({ ...base, phase: 'complete', firstCut: true }), 'first-cut');
    assert.equal(storyMainAction({ ...base, firstCut: true }), 'first-cut');
  });
  it('no Cast lead: Open Film', () => {
    assert.equal(storyMainAction({ ...base, hasCast: false }), 'open-film');
    assert.equal(storyMainAction({ ...base, hasCast: false, busy: true }), 'open-film');
  });
  it('while anything is written, renders or is cut: none is solid', () => {
    for (const phase of ['open', 'mid', 'finale', 'complete'] as const) {
      assert.equal(storyMainAction({ ...base, phase, busy: true }), null);
      assert.equal(storyMainAction({ ...base, phase, busy: true, firstCut: true }), null);
      assert.equal(storyMainAction({ ...base, phase, busy: true, dayOpening: true }), null);
    }
  });
});

describe('a Story render going', () => {
  it('a still or a clip written, queued or running', () => {
    assert.equal(storyRenderBusy([]), false);
    assert.equal(storyRenderBusy(undefined), false);
    assert.equal(storyRenderBusy([{ stillStatus: 'completed', clipStatus: 'completed' }]), false);
    assert.equal(storyRenderBusy([{ stillStatus: 'error' }]), false);
    for (const status of ['writing', 'queued', 'running'] as const) {
      assert.equal(storyRenderBusy([{ stillStatus: 'completed' }, { stillStatus: status }]), true);
      assert.equal(storyRenderBusy([{ stillStatus: 'completed', clipStatus: status }]), true);
    }
  });
});
