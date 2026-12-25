import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { sceneNamesPlace, storyFactsPlace, withStoryPlaceLead } from './place-lead';

const FACTS =
  'Who: Ida Quill: the florist.\nWhere: Outside, near a fallen fence being mended by boys in red caps, with a bush where the frisbee landed.\nOpen question: What next?';

describe('Story place lead', () => {
  it('reads the place from the facts, without the people', () => {
    assert.equal(storyFactsPlace(FACTS), 'outside, with a bush where the frisbee landed');
    assert.equal(storyFactsPlace('Who: her.'), '');
    assert.equal(storyFactsPlace(undefined), '');
  });

  it('leads a scene that names no place (white wall, live 2026-12-17)', () => {
    const prompt =
      'OUTFIT (mandatory): she wears the outfit in Image 1.\nReplace the scene with Ida Quill kneels beside a dented bicycle she just knocked over, her sneakers scuffed from street racing.';
    assert.equal(
      withStoryPlaceLead(prompt, FACTS),
      'OUTFIT (mandatory): she wears the outfit in Image 1.\nReplace the scene with the place: outside, with a bush where the frisbee landed — Ida Quill kneels beside a dented bicycle she just knocked over, her sneakers scuffed from street racing.'
    );
    assert.equal(
      withStoryPlaceLead('She pours her lemonade into a bucket.', FACTS),
      'The place: outside, with a bush where the frisbee landed.\nShe pours her lemonade into a bucket.'
    );
  });

  it('leaves a scene that says where it is, or facts with no place', () => {
    for (const scene of [
      'She leans against a moss-stained stone wall behind a guttering lantern.',
      'Ida Quill stands in the same street-turned-market',
      'She crouches beside a leafy bush.',
      'She waits outside, phone in hand.',
      'She stretches in the kitchen.',
    ]) {
      assert.equal(sceneNamesPlace(scene), true, scene);
      assert.equal(withStoryPlaceLead(scene, FACTS), scene);
    }
    assert.equal(withStoryPlaceLead('She kneels by a bicycle.', 'Who: her.'), 'She kneels by a bicycle.');
  });

  it('a re-queue keeps one place lead, even for a place the noun list lacks', () => {
    const facts = 'Where: A laundromat, kids everywhere.';
    const once = withStoryPlaceLead('Replace the scene with she folds a towel.', facts);
    assert.equal(once, 'Replace the scene with the place: a laundromat — she folds a towel.');
    assert.equal(withStoryPlaceLead(once, facts), once);
  });
});
