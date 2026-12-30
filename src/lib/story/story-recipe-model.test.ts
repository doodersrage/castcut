import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { storyOnePersonGuideStopsDuo, storyRecipeModel } from './story-recipe-model';

const QWEN_21 = 'qwen-image-2.1-dev';
const RAPID = 'qwen-rapid-aio';

describe('Story recipe target model (PR #1066)', () => {
  it('(a) keeps Qwen-Image 2.1 for two-person recipes when queueModel differs', () => {
    assert.equal(storyRecipeModel(QWEN_21, RAPID), QWEN_21);
    assert.equal(storyRecipeModel(RAPID, 'flux-klein'), 'flux-klein');
    assert.equal(storyRecipeModel(undefined, RAPID), RAPID);
  });

  it('(b) keeps Qwen-Image 2.1 for solo recipes when queueModel differs', () => {
    assert.equal(storyRecipeModel(QWEN_21, RAPID), QWEN_21);
    assert.equal(storyRecipeModel(QWEN_21, 'qwen-image-edit'), QWEN_21);
  });

  it('(c) allows a partner beat with a one-skeleton guide on Qwen-Image 2.1', () => {
    assert.equal(
      storyOnePersonGuideStopsDuo({
        guidePeople: 1,
        recipeModel: QWEN_21,
        beatHasPartner: true,
      }),
      false
    );
  });

  it('(d) still stops a partner beat with a one-skeleton guide on another model', () => {
    assert.equal(
      storyOnePersonGuideStopsDuo({
        guidePeople: 1,
        recipeModel: RAPID,
        beatHasPartner: true,
      }),
      true
    );
    // And still stops a non-partner beat with a one-skeleton guide even on Qwen-Image 2.1.
    assert.equal(
      storyOnePersonGuideStopsDuo({
        guidePeople: 1,
        recipeModel: QWEN_21,
        beatHasPartner: false,
      }),
      true
    );
    // Two-skeleton guide is never stopped.
    assert.equal(
      storyOnePersonGuideStopsDuo({
        guidePeople: 2,
        recipeModel: RAPID,
        beatHasPartner: true,
      }),
      false
    );
  });
});
