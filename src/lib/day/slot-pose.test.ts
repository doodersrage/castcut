import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { storyPoseSceneText, dayClothedGuideContradictsBeat, daySlotPoseLayout, planDaySlotPose, plannedDaySlotPoseKey, plannedSlotPosture } from './slot-pose';

describe('plannedDaySlotPoseKey', () => {
  it('names the layout the slot plan draws, without drawing it', () => {
    const plan = (sceneHints: string, poseLayout?: string) =>
      planDaySlotPose({
        slot: { id: 'morning', sceneHints, ...(poseLayout ? { poseLayout } : {}) },
        dayMood: 'everyday',
        model: 'qwen-rapid-aio-edit',
      });
    assert.equal(plannedDaySlotPoseKey(plan('kneeling in the garden planting herbs'), 'morning'), 'kneel:1');
    // A picked pose wins over the beat.
    assert.equal(plannedDaySlotPoseKey(plan('walking to the cafe', 'cook'), 'morning'), 'cook:1');
  });
});

describe('dayClothedGuideContradictsBeat', () => {
  const contradicts = (sceneHints: string, dayMood = 'suggestive', poseLayout?: string) =>
    dayClothedGuideContradictsBeat({
      slot: { id: 'evening', sceneHints, ...(poseLayout ? { poseLayout } : {}) },
      dayMood,
      intimateMix: 'duo',
      allowCompanions: true,
      model: 'qwen-image-edit-2511',
    });

  it('leaves out a clothed drawing that says something else than the beat', () => {
    // Live 2026-10-06: drawn as a standing hands-on-hips pair / two people sitting.
    assert.equal(
      contradicts(
        'lying face to face on the rumpled bed with her partner, both in sleepwear — his hand on her hip, noses almost touching, morning light'
      ),
      true
    );
    assert.equal(
      contradicts(
        'sitting on the bed edge in lingerie under an open robe with her partner kneeling in front of her, both clothed — he kisses her knee, her hand in his hair'
      ),
      true
    );
    assert.equal(
      contradicts(
        'lying on top of her partner on the bed, both still in evening clothes — he lies on his back across the mattress, she lies stretched out on his chest laughing, his hands on her waist'
      ),
      true
    );
    assert.equal(
      contradicts(
        "sitting sideways on her partner's lap on the couch in a silk robe over a slip — his arm around her waist, her legs draped over his"
      ),
      true
    );
    // Solo: a kneel drawn as a standing look-back.
    assert.equal(
      contradicts('kneeling upright on the rug in a slip dress pouring two glasses of wine, back arched, looking up with a slow smile'),
      true
    );
  });

  it('keeps drawings that match, and every other mood', () => {
    assert.equal(
      contradicts('lying on her side on the hotel bed in lingerie — propped on one elbow, knees drawn up, charged quiet, never nude'),
      false
    );
    // The word reader calls "on her back" lying and "on a pier" standing — not acted on here.
    assert.equal(
      contradicts(
        'slow-dancing close with her partner on a dim rooftop in an evening dress — her cheek on his chest, his hand low on her back'
      ),
      false
    );
    assert.equal(
      contradicts('RELAXING on a pier bench watching the sunset — evening dress, shoes kicked off, golden water below, quiet pause', 'vacation'),
      false
    );
    assert.equal(
      contradicts('PEDALING a rental bike along the promenade — sundress, basket on the handlebars, morning sea breeze', 'vacation'),
      false
    );
    // Everyday draws lying and kneeling as written.
    assert.equal(contradicts('lying face to face on the rumpled bed with her partner', 'everyday'), false);
    // A pose the player picked is always drawn.
    assert.equal(
      contradicts('lying face to face on the rumpled bed with her partner, both in sleepwear', 'suggestive', 'hug'),
      false
    );
  });
});

describe('storyPoseSceneText', () => {
  it('uses the still description when it states a posture', () => {
    assert.equal(
      storyPoseSceneText(
        'Light and weather flip. Lena is still living with quiet victory pose.',
        'Carry out this change on Image 1: Replace the scene with Lena stands frozen mid-victory pose in a pawn shop, arms thrown skyward.\nWardrobe: …'
      ),
      'Lena stands frozen mid-victory pose in a pawn shop, arms thrown skyward.'
    );
  });

  it('keeps the blurb when the description states no posture or is missing', () => {
    assert.equal(storyPoseSceneText('Lena sits on the bench.', 'Rain on the window.'), 'Lena sits on the bench.');
    assert.equal(storyPoseSceneText('Lena sits on the bench.', undefined), 'Lena sits on the bench.');
  });
});

describe('a script shot at a table is drawn seated (2026-11-11 live run)', () => {
  const layoutOf = (sceneHints: string) =>
    daySlotPoseLayout({
      slot: { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints },
      dayMood: 'everyday',
      intimateMix: 'mixed',
      allowCompanions: true,
      model: 'qwen-image-edit-2511',
      retryVariant: 0,
    } as Parameters<typeof daySlotPoseLayout>[0]).layout;

  it('sits for "across the table", not a lean for a spoon "against the mug"', () => {
    // 9 of the kitchen's 10 shots missed the pose: drawn leaning, rendered seated.
    assert.equal(
      layoutOf('Oriel stirs her coffee, the spoon clinking against the mug. She stares across the table. Partner says: “You like art.”'),
      'sit'
    );
    assert.equal(layoutOf('Oriel sits at a table set for two, hands wrapped around a glass of red wine.'), 'sit');
    // 13 shots of an earlier run: drawn as a standing lean.
    assert.equal(
      layoutOf('Oriel leans forward in her chair, coffee cup lifted mid-gesture — steam curling from its rim as she speaks.'),
      'sit'
    );
  });

  it('still leans against a wall or a counter; rain against the glass is no lean', () => {
    assert.match(layoutOf('she leans against the wall, arms folded') ?? '', /^lean/);
    assert.match(layoutOf('her back against the kitchen counter, waiting') ?? '', /^lean/);
    assert.notEqual(layoutOf('she watches rain drum against the glass'), 'lean');
  });
});


describe('plannedSlotPosture', () => {
  const planned = (
    sceneHints: string,
    options: { poseLayout?: string; dayMood?: string; headcount?: number; posePhoto?: unknown } = {}
  ) =>
    plannedSlotPosture({
      slot: {
        sceneHints,
        ...(options.poseLayout ? { poseLayout: options.poseLayout } : {}),
        ...(options.posePhoto ? { posePhoto: options.posePhoto as never } : {}),
      },
      dayMood: options.dayMood ?? 'everyday',
      headcount: options.headcount ?? 1,
    });

  it('reads a beat with or without who it is about', () => {
    assert.equal(planned('sits cross-legged on the rug with a mug'), 'sitting');
    assert.equal(planned('She sits cross-legged on the rug with a mug'), 'sitting');
    assert.equal(planned('He kneels on the grass'), 'kneeling');
    assert.equal(planned('kneels on the grass'), 'kneeling');
    assert.equal(planned('lies on her stomach on the bed'), 'lying-back');
    assert.equal(planned('walks down the street carrying a tote bag'), 'standing');
    assert.equal(planned('crouches low on the plaza, knees deeply bent'), 'crouching');
    assert.equal(planned('walks in and sits down at the bar'), 'sitting');
  });

  it('says nothing when the words don’t, or name a posture the pose isn’t in', () => {
    assert.equal(planned(''), null);
    assert.equal(planned('reads a book, curled up in an armchair'), null);
    assert.equal(planned('practises a handstand against the wall'), null);
  });

  it('takes the picked posture, unless the words say another', () => {
    assert.equal(planned('enjoys the sun', { poseLayout: 'sit' }), 'sitting');
    assert.equal(planned('enjoys the sun', { poseLayout: 'run' }), 'standing');
    assert.equal(planned('lies back on the grass', { poseLayout: 'stand' }), null);
    // Seated and low count as one posture for the check: the pick stands.
    assert.equal(planned('kneels on the grass', { poseLayout: 'sit' }), 'sitting');
    assert.equal(planned('stands by the door', { poseLayout: 'lean' }), null);
  });

  it('is for one clothed person in a pose the app planned', () => {
    const beat = 'sits on the sofa';
    assert.equal(planned(beat, { dayMood: 'suggestive' }), 'sitting');
    assert.equal(planned(beat, { dayMood: 'intimate' }), null);
    assert.equal(planned(beat, { headcount: 2 }), null);
    assert.equal(planned(beat, { posePhoto: { aspect: 1, people: [[]] } }), null);
  });
});

describe("a shot of her alone in a scene with someone (screen-sides.ts)", () => {
  it('turned toward the edge the scene keeps them past', () => {
    const plan = planDaySlotPose({
      slot: { id: 'evening', sceneHints: 'standing at the counter', poseLook: 'partner', poseLookSide: 'left' },
      dayMood: 'everyday',
      model: 'qwen-image-2.1-edit-turbo-8',
    });
    assert.equal(plan.options.look, 'partner');
    assert.equal(plan.options.lookSide, 'left');
  });
});
