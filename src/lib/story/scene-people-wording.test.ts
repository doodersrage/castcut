import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { stripStillPromptForClip } from '../clip/prompt-from-still';
import { POSE_GUIDE_BACKGROUND_GROUP_LINE, sceneNamesGroup } from '../pose/scene-group';
import { storyPoseForcePeople } from './scene-people';
import { storyTwoPeopleLine } from './two-people';

const line = (scene: string) =>
  storyTwoPeopleLine(scene, 2, { rating: 'pg13', seedKey: 'story', outfitFromImage1: true });

describe('Story people wording (review round 3, 2026-12-22)', () => {
  it('never calls a partner "the child": child words beside "him", a partner or romance write no line', () => {
    for (const scene of [
      'She wears a baby-blue dress and leans in to kiss him.',
      'The birthday girl kisses him on the cheek.',
      'She grins like a kid as he kisses her, and she pulls him close.',
      'She holds a baby on her hip and smiles at him.',
      'In a baby-pink dress she dances with her husband.',
      'The birthday girl shares a romantic dinner by candlelight.',
      'She laughs like a child as he spins her around.',
    ]) {
      assert.equal(line(scene), '', scene);
    }
  });

  it('still names a child, and a man, in a plain scene', () => {
    assert.match(
      line('She holds out her lemonade to a boy in a red cap.'),
      /and the child from the scene — in their own different clothes/
    );
    assert.match(line('She leans in to kiss him.'), /and the man from the scene — /);
  });

  it('a group that is absent, pictured or remembered is no group', () => {
    for (const scene of [
      'She waits alone, no other people around.',
      'She stands at the empty pier, the crowd gone.',
      'She stands on the stage after the crowd has left.',
      'She studies a photo of three children.',
      'She remembers her friends on the beach.',
      'She walks the shore without her friends.',
      'She is waiting for her friends by the gate.',
      'She texts her friends from the bench.',
    ]) {
      assert.equal(sceneNamesGroup(scene), false, scene);
      assert.equal(
        storyPoseForcePeople({
          text: scene,
          adult: false,
          solo: false,
          playerPosed: false,
          companions: true,
          cardPeople: 1,
        }),
        undefined,
        scene
      );
    }
    for (const scene of [
      'She waves to two boys beside the bicycle rack.',
      'She studies a photo, two boys leaning over her shoulder.',
      'The crowd cheers as she bows.',
      'She poses for a photo with her friends.',
    ]) {
      assert.equal(sceneNamesGroup(scene), true, scene);
    }
  });

  it('the different-faces line goes from a clip prompt as sent (a comma after it) and as stored', () => {
    // The sent prompt of the 2026-12-22 run: the engine's tail follows the line after a comma.
    const sent = `She throws a disc. ${POSE_GUIDE_BACKGROUND_GROUP_LINE.replace(/\.$/, ',')} clean continuous tones, even gradients.`;
    for (const prompt of [sent, `She throws a disc. ${POSE_GUIDE_BACKGROUND_GROUP_LINE}`]) {
      const clip = stripStillPromptForClip(prompt);
      assert.doesNotMatch(clip, /different face|copies of one person/);
      assert.match(clip, /^She throws a disc\./);
      assert.doesNotMatch(clip, /\s,|\.\s*,/);
    }
  });

  it('a whole stored two-person still leaves only its scene (with the rules of #541)', () => {
    const clip = stripStillPromptForClip(
      [
        line('She turns to face him on the pier.'),
        'POSE FIRST: she is standing, her left arm raised overhead.',
        `Replace the scene with a stone pier: she turns to face him. ${POSE_GUIDE_BACKGROUND_GROUP_LINE}`,
      ].join('\n')
    );
    assert.match(clip, /she turns to face him/);
    assert.doesNotMatch(clip, /TWO PEOPLE|POSE FIRST|Replace the scene|different face/);
  });
});
