import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { finalizePromptRules } from '../prompt/finalize';
import { fixPromptRules } from '../prompt/fix';
import { withRoleplayPoseGuidePrompt } from './roleplay';
import { storyCompanionRating, storyPoseForcePeople } from './scene-people';
import { storyTwoPeopleLine, stripStoryTwoPeopleLine } from './two-people';

const options = { rating: 'pg13', seedKey: 'beat-1', outfitFromImage1: true };

describe('Story two-people line', () => {
  it('names the man she faces and keeps her outfit (live 2026-12-17)', () => {
    const line = storyTwoPeopleLine('Ida Quill turns to face him with lips parted', 2, options);
    assert.match(
      line,
      /^TWO PEOPLE in this photo: she \(in her outfit from Image 1, unchanged\) and the man from the scene — .+, in his own different clothes — are both fully in frame, together\.$/
    );
  });

  it('the same look for the same story, and no outfit image named without the plate', () => {
    const text = 'She hands him the ticket.';
    assert.equal(storyTwoPeopleLine(text, 2, options), storyTwoPeopleLine(text, 2, options));
    assert.match(
      storyTwoPeopleLine(text, 2, { ...options, outfitFromImage1: false }),
      /^TWO PEOPLE in this photo: she and the man/
    );
  });

  it('a child gets no grown-up look; anyone else gets their own clothes', () => {
    assert.equal(
      storyTwoPeopleLine('She holds out her lemonade to a boy in a red cap.', 2, options),
      'TWO PEOPLE in this photo: she (in her outfit from Image 1, unchanged) and the child from the scene — in their own different clothes — are both fully in frame, together.'
    );
    assert.match(
      storyTwoPeopleLine('She sits across from her sister.', 2, options),
      /and the woman from the scene — .+, in her own different clothes/
    );
  });

  it('nothing for one or three figures, a line already there, or a man lead', () => {
    assert.equal(storyTwoPeopleLine('She turns to face him.', 1, options), '');
    assert.equal(storyTwoPeopleLine('She turns to face him.', 3, options), '');
    assert.equal(storyTwoPeopleLine('TWO PEOPLE in this photo: …', 2, options), '');
    assert.equal(storyTwoPeopleLine('He hands his friend the ticket.', 2, options), '');
  });

  it('a re-queue drops the stored line and writes it fresh, first, once', () => {
    const scene = 'Replace the scene with Ida Quill turns to face him.';
    const queue = (source: string, outfitFromImage1: boolean) =>
      [
        storyTwoPeopleLine(source, 2, { rating: 'clean', seedKey: 'story', outfitFromImage1 }),
        'OUTFIT (mandatory): she wears the outfit in Image 1, unchanged, fully dressed.',
        source,
      ]
        .filter(Boolean)
        .join('\n');
    const stored = queue(scene, true);
    const source = stripStoryTwoPeopleLine(stored.replace(/^OUTFIT[^\n]*\n/m, ''));
    assert.equal(source, scene);
    const again = queue(source, false);
    assert.equal(again.match(/TWO PEOPLE/g)?.length, 1);
    assert.match(again, /^TWO PEOPLE in this photo: she and the man/);
    assert.equal(stripStoryTwoPeopleLine('TWO PEOPLE in this photo: Day line.'), 'TWO PEOPLE in this photo: Day line.');
  });

  it('a group scene gets no TWO PEOPLE line (its different-faces line speaks for it)', () => {
    assert.equal(
      storyTwoPeopleLine('She gestures to two boys in red caps by the bicycle.', 2, options),
      ''
    );
  });

  it('the stored line still strips after the queue finalizes the prompt (review 2026-12-17)', () => {
    const scene = 'Replace the scene with Ida Quill turns to face him, holding the ticket.';
    const queued = [
      storyTwoPeopleLine(scene, 2, options),
      'OUTFIT (mandatory): she wears exactly the outfit and the shoes she has on in Image 1 — unchanged, fully dressed.',
      scene,
    ].join('\n');
    for (const stored of [
      fixPromptRules({ hints: 'Ticket Booth Rush', prompt: queued }).prompt,
      finalizePromptRules(queued, { hints: 'Ticket Booth Rush', autoFixRules: true }),
    ]) {
      assert.match(stored, /TWO PEOPLE/);
      assert.doesNotMatch(stripStoryTwoPeopleLine(stored), /TWO PEOPLE/);
    }
  });
});

describe('Story companion lines: clean and PG-13 only', () => {
  const RATINGS = ['clean', 'pg13', 'suggestive', 'sultry', 'explicit', 'raunchy'] as const;
  const scenes = [
    'She holds out her lemonade to a boy in a red cap.',
    'She gestures to two boys in red caps by the bicycle.',
    'She turns to face him.',
    'She hands him the ticket.',
  ];

  it('only clean and PG-13 are companion ratings; unknown ratings are not', () => {
    assert.deepEqual(
      RATINGS.filter(rating => storyCompanionRating(rating)),
      ['clean', 'pg13']
    );
    for (const rating of [undefined, null, '', 'PG13', 'teen']) {
      assert.equal(storyCompanionRating(rating), false, String(rating));
    }
  });

  it('a two-figure still gets the two-people line only on clean and PG-13', () => {
    for (const rating of RATINGS) {
      const line = storyTwoPeopleLine('She holds out her lemonade to a boy in a red cap.', 2, {
        ...options,
        rating,
      });
      if (storyCompanionRating(rating)) assert.match(line, /the child from the scene/, rating);
      // Two figures can come from the scene's own count too: still no line, no child named.
      else assert.equal(line, '', rating);
      const him = storyTwoPeopleLine('She turns to face him.', 2, { ...options, rating });
      assert.equal(him === '', !storyCompanionRating(rating), rating);
    }
    assert.equal(storyTwoPeopleLine('She turns to face him.', 2, { ...options, rating: undefined }), '');
  });

  it('"him" or a group forces a second figure only on clean and PG-13', () => {
    for (const rating of RATINGS) {
      for (const text of scenes.slice(1)) {
        const forced = storyPoseForcePeople({
          text,
          adult: rating === 'sultry' || rating === 'explicit' || rating === 'raunchy',
          solo: false,
          playerPosed: false,
          companions: storyCompanionRating(rating),
        });
        assert.equal(forced, storyCompanionRating(rating) ? 2 : undefined, `${rating}: ${text}`);
      }
    }
    // A caller that doesn't say: no forced figure.
    assert.equal(
      storyPoseForcePeople({ text: 'She turns to face him.', adult: false, solo: false, playerPosed: false }),
      undefined
    );
  });

  it('the group different-faces line only when asked for (clean and PG-13)', () => {
    const scene = 'She leans on a dented lamppost as two boys in red caps stretch their hands toward it.';
    const guide = { style: 'openpose' as const, headcount: 2, leadPosition: 'leftmost' };
    for (const rating of RATINGS) {
      const adult = rating === 'sultry' || rating === 'explicit' || rating === 'raunchy';
      const prompt = withRoleplayPoseGuidePrompt(
        scene,
        true,
        'realistic',
        null,
        { ...guide, groupFaces: storyCompanionRating(rating) },
        adult
      );
      if (storyCompanionRating(rating)) assert.match(prompt, /never copies of one person/, rating);
      else assert.doesNotMatch(prompt, /never copies of one person/, rating);
    }
    assert.doesNotMatch(
      withRoleplayPoseGuidePrompt(scene, true, 'realistic', null, guide, false),
      /never copies of one person/
    );
  });
});
