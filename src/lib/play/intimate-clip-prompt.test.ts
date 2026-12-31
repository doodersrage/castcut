import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildIntimateClipPrompt, clipFromNudeStill } from './intimate-clip-prompt';

describe('buildIntimateClipPrompt', () => {
  it('locks the camera, keeps the pose and drops the gag and the laugh', () => {
    const prompt = buildIntimateClipPrompt(
      'bent over the foot of the bed from behind when a partner slips and face-plants laughing — partner still in frame mid-doggy'
    );
    assert.match(prompt, /locked-off static tripod shot/);
    assert.match(prompt, /keep the exact pose and position of the first frame/);
    assert.match(prompt, /he thrusts slowly from behind/);
    assert.doesNotMatch(prompt, /slips|face-plants|doggy/i);
    assert.doesNotMatch(prompt.split('Faces calm')[0]!, /laugh/i);
  });

  it('keeps the act and drops the interruption for a chair lap beat', () => {
    const prompt = buildIntimateClipPrompt(
      'sitting on his lap facing him mid-sex on the office chair when it tips back — partner and Cast both fully visible'
    );
    assert.match(prompt, /sitting on his lap facing him mid-sex on the office chair/);
    assert.doesNotMatch(prompt, /tips back/);
    assert.match(prompt, /rocks her hips/);
  });

  it('animates the pose the still draws (rapid-duo-recipe.ts), not a different one', () => {
    const motion = (beat: string, options?: Parameters<typeof buildIntimateClipPrompt>[2]) =>
      buildIntimateClipPrompt(beat, 4, options).split('Motion: ')[1] ?? '';
    assert.match(motion('standing sex in the shower'), /both stay standing/);
    assert.doesNotMatch(motion('standing sex in the shower'), /bent/);
    // Wall: face to face with her back to the wall, unless the beat or a window says from behind.
    assert.match(motion('fucking against the wall'), /chest to chest, her back against the wall/);
    assert.doesNotMatch(motion('fucking against the wall'), /from behind|bent/);
    assert.match(motion('against the wall from behind'), /from behind.*facing the wall/);
    assert.match(motion('fucking against the hotel window'), /from behind/);
    // Face-sit and 69 are drawn as seated oral: the clip animates oral, and the Scene line
    // doesn't ask for a 69 or face-sitting.
    for (const beat of ['facesitting in the loft', 'sixty-nine on the bed']) {
      assert.match(motion(beat), /motion of the head at the hips/, beat);
      assert.doesNotMatch(buildIntimateClipPrompt(beat), /sixty-nine|facesit/i, beat);
    }
    assert.match(motion('afterglow in tangled sheets'), /no thrusting/);
    assert.doesNotMatch(motion('half-undressed, skin and erotic heat'), /rhythmic motion of the hips/);
    assert.match(motion('lifted up while fucking'), /legs stay wrapped/);
    // Couple scissors renders as seated scissoring (rapid-duo-recipe.ts).
    assert.match(motion('scissoring on the floor'), /sit facing each other with legs interlocked/);
    assert.doesNotMatch(buildIntimateClipPrompt('scissoring on the floor'), /scissor/i);
    assert.match(motion('alone on the bed with a silicone dildo'), /hands move the toy slowly/);
    assert.match(motion('scissoring on the bed', { twoWomen: true }), /lying side by side/);
    // Two women: their recipes draw a hand, not hips from behind.
    for (const beat of ['spooning in bed', 'lying face-down on the bed mid-sex', 'against the wall from behind']) {
      assert.match(motion(beat, { twoWomen: true }), /hand moves slowly between her thighs|hand between her thighs/, beat);
    }
    // Two men: scissors kneels them face to face (their recipe).
    assert.match(motion('scissoring on the bed', { twoMen: true }), /kneeling upright face to face/);
  });

  it('speaks about one body for solo beats', () => {
    const prompt = buildIntimateClipPrompt(
      'alone pressed to the hallway wall fully nude one leg hiked — both hands between her thighs fingering, laughing mid-act, Cast alone'
    );
    assert.match(prompt, /Her body keeps the exact pose/);
    assert.doesNotMatch(prompt, /Both bodies/);
  });

  it('drops stale garment clauses and keeps frame 1 nude when nude: true', () => {
    // Live 2026-12-23 (0784d87f -> b2b66908, 2c3f5c84 -> 50d39a1a): H3 added corset/garter on nude stills.
    const prompt = buildIntimateClipPrompt(
      'Malinda arches her back, crimson corset straining, gold garter glinting, eyes locked on his',
      4,
      { nude: true }
    );
    assert.doesNotMatch(prompt, /corset|garter/i);
    assert.match(prompt, /Both stay completely nude as in the first frame\./);
  });

  it('strips inline "in the dark suit" phrases on nude duo clips without losing the subject', () => {
    const prompt = buildIntimateClipPrompt(
      'The man in the dark suit leans into the frame from behind her, hand brushing her shoulder',
      4,
      { nude: true }
    );
    assert.doesNotMatch(prompt, /dark suit|\bsuit\b/i);
    assert.match(prompt, /Scene: The man leans into the frame from behind her, hand brushing her shoulder\./);
  });

  it('keeps clauses using tie, suit, or coat as verbs, and drops them as nouns', () => {
    for (const verbClause of [
      'his hands tie her hair back',
      'the light suits her',
      'sweat coats her skin',
      'he moves to suit her',
      'oil to coat her skin',
    ]) {
      const prompt = buildIntimateClipPrompt(`eyes locked on his, ${verbClause}`, 4, { nude: true });
      assert.match(prompt, new RegExp(verbClause), `expected to keep verb clause: ${verbClause}`);
    }

    for (const nounClause of ['wearing a tie', 'he stands in a suit', 'his coat slips off']) {
      const prompt = buildIntimateClipPrompt(`eyes locked on his, ${nounClause}`, 4, { nude: true });
      assert.doesNotMatch(
        prompt,
        /\b(?:tie|suit|coat)\b/i,
        `expected to drop noun clause: ${nounClause}`
      );
    }
  });

  it('avoids doubled or broken trailing punctuation in Scene line', () => {
    assert.match(
      buildIntimateClipPrompt('candlelight catching the oil on her inner thighs.'),
      /Scene: candlelight catching the oil on her inner thighs\. /
    );
    assert.match(
      buildIntimateClipPrompt('breath caught, ‘You’re not supposed to be here.’'),
      /Scene: breath caught, ‘You’re not supposed to be here\.’ /
    );
  });

  it('softens big pose-flip transitions so 4s I2V clips stay anchored to frame 1', () => {
    const prompt = buildIntimateClipPrompt(
      'The man flips her over in one fluid motion, pinning her wrists'
    );
    assert.doesNotMatch(prompt, /flips her over|one fluid motion/i);
    assert.match(prompt, /holds close in place/);
  });
});

describe('clipFromNudeStill', () => {
  const nude = 'A woman on a bed, completely nude.';

  it('an adult story: the still said so', () => {
    assert.equal(clipFromNudeStill(nude, true), true);
    assert.equal(clipFromNudeStill('A woman in a red dress.', true), false);
  });

  it('any other rating keeps its clothes in words', () => {
    assert.equal(clipFromNudeStill(nude, false), false);
  });

  it('"not completely nude", and a still that was asked to cover up, count as clothed', () => {
    assert.equal(clipFromNudeStill('She is not completely nude.', true), false);
    assert.equal(clipFromNudeStill('She is never fully nude here.', true), false);
    assert.equal(clipFromNudeStill('She isn’t fully nude.', true), false);
    assert.equal(
      clipFromNudeStill('Fully nude. Implied nudity only: a sheet covers her.', true),
      false
    );
  });
});

describe('buildIntimateClipPrompt solo override', () => {
  it('keeps solo wording when solo is forced even if the beat says "straddles"', () => {
    const prompt = buildIntimateClipPrompt(
      'She straddles the edge of the bed, back arched, pulling the belt taut.',
      4,
      { nude: true, solo: true }
    );
    assert.doesNotMatch(prompt, /rocks her hips slowly on him|he stays under her/i);
    assert.doesNotMatch(prompt, /Both stay completely nude|Both bodies keep/i);
    assert.match(prompt, /She stays completely nude as in the first frame\./);
    assert.match(prompt, /Her body keeps the exact pose/);
  });
});
