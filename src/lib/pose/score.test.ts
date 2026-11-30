import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  normalizeScenePoseSpec,
  planOpenPoseGuide,
  synthesizeSceneStickFigures,
  synthesizeStickSkeleton,
  type StickSkeleton,
} from '../day/pose-guide';
import { stickToOpenPoseKeypoints } from './guide-openpose';
import {
  bodyIsUsable,
  pickPoseLibraryEntry,
  placeLibraryPeople,
  poseLibraryKey,
  withPoseLibraryEntry,
  type NormalizedBody,
  type PoseLibraryEntry,
} from './library';
import {
  CUSTOM_POSE_MIN_LIMB_SCORE,
  DEFAULT_MIN_POSE_MATCH,
  describePoseMatch,
  isCustomPoseKey,
  limbMissWords,
  limbVerdictScore,
  parseOpenPoseJson,
  poseAllowsEitherSeat,
  poseTakeRankScore,
  scoreBodyMatch,
  scorePoseMatch,
  type DetectedPose,
} from './score';
import {
  DEFAULT_SLOT_QUALITY_POLICY,
  decideSlotQuality,
  type SlotQualityReport,
} from '../play/slot-quality';
import { buildDetectorInputs, parseComfyViewRef } from './detect-server';
import { parseRoleplayScenes } from '../story/roleplay';
import { poseGuidePromptBlock } from './guide-prompt';
import { realismRankedScore } from '../still/realism';

function figure(base: 'stand' | 'sit' | 'lie' | 'crouch' | 'walk', cx = 0.5): StickSkeleton {
  return synthesizeStickSkeleton(
    {
      base,
      armLeft: 'down',
      armRight: 'down',
      lean: 0,
      stride: 0.2,
      seed: 11,
      people: 1,
      label: base,
    },
    { centerX: cx }
  );
}

function normalized(skeleton: StickSkeleton): NormalizedBody {
  return stickToOpenPoseKeypoints(skeleton).map(p => (p ? { x: p.x / 512, y: p.y / 768 } : null));
}

function detectedFrom(bodies: NormalizedBody[]): DetectedPose {
  return { canvas: { width: 512, height: 768 }, people: bodies };
}

describe('pose-score parsing', () => {
  it('parses controlnet_aux openpose_json in pixels and in 0–1', () => {
    const body = normalized(figure('stand'));
    const flat = (scaleX: number, scaleY: number) =>
      body.flatMap(p => (p ? [p.x * scaleX, p.y * scaleY, 1] : [0, 0, 0]));
    const pixels = parseOpenPoseJson(
      JSON.stringify([
        { people: [{ pose_keypoints_2d: flat(512, 768) }], canvas_width: 512, canvas_height: 768 },
      ])
    );
    assert.equal(pixels?.people.length, 1);
    assert.ok(Math.abs(pixels!.people[0]![1]!.x - body[1]!.x) < 1e-6);
    const unit = parseOpenPoseJson({
      people: [{ pose_keypoints_2d: flat(1, 1) }],
      canvas_width: 512,
      canvas_height: 768,
    });
    assert.ok(Math.abs(unit!.people[0]![1]!.y - body[1]!.y) < 1e-6);
    assert.equal(parseOpenPoseJson('not json'), null);
  });
});

describe('pose-score matching', () => {
  it('scores the same pose near 1 and a different pose under the gate', () => {
    const aspects = { guide: 2 / 3, detected: 2 / 3 };
    const stand = normalized(figure('stand'));
    assert.ok(scoreBodyMatch(stand, stand, aspects)! > 0.99);
    // Kept the standing plate when the guide asked for a stride or lying down.
    for (const base of ['walk', 'lie'] as const) {
      const score = scoreBodyMatch(normalized(figure(base)), stand, aspects)!;
      assert.ok(score < 0.6, `${base} vs stand ${score}`);
    }
  });

  it('scores the lead, not a small bystander who happens to match the guide', () => {
    const guide = normalized(figure('walk'));
    const lead = normalized(figure('stand'));
    // Same walking pose as the guide, shrunk into a corner of the frame.
    const bystander = guide.map(p => (p ? { x: 0.85 + p.x * 0.1, y: 0.1 + p.y * 0.1 } : null));
    const leadOnly = scorePoseMatch({
      guide: [guide],
      guideAspect: 2 / 3,
      detected: { canvas: { width: 768, height: 1152 }, people: [lead] },
    });
    const withBystander = scorePoseMatch({
      guide: [guide],
      guideAspect: 2 / 3,
      detected: { canvas: { width: 768, height: 1152 }, people: [bystander, lead] },
    });
    assert.equal(withBystander.score, leadOnly.score);
    assert.deepEqual(withBystander.assignment, [1]);
  });

  it('tolerates detection jitter on the same pose', () => {
    const guide = normalized(figure('crouch'));
    const jittered = guide.map((p, i) =>
      p ? { x: p.x + Math.sin(i * 7.1) * 0.02, y: p.y + Math.cos(i * 3.3) * 0.02 } : null
    );
    assert.ok(scoreBodyMatch(guide, jittered, { guide: 2 / 3, detected: 2 / 3 })! > 0.9);
  });

  it('ignores position and scale — only limb directions count', () => {
    const guide = normalized(figure('crouch'));
    const moved = guide.map(p => (p ? { x: p.x * 0.6 + 0.3, y: p.y * 0.6 + 0.1 } : null));
    const result = scorePoseMatch({
      guide: [guide],
      guideAspect: 2 / 3,
      detected: detectedFrom([moved]),
    });
    assert.ok(result.score > 0.95);
  });

  it('a custom pose also misses on its limbs (limb score under 0.75); a planned pose does not', () => {
    const armsUp = (arms: 'up' | 'down', stride = 0.2) =>
      normalized(
        synthesizeStickSkeleton(
          {
            base: 'stand',
            armLeft: arms,
            armRight: arms,
            lean: 0,
            stride,
            seed: 11,
            people: 1,
            label: 'stand',
          },
          { centerX: 0.5 }
        )
      );
    // Arms raised in a stride; she stands feet together, arms down.
    const input = { guide: [armsUp('up', 0.6)], guideAspect: 2 / 3, detected: detectedFrom([armsUp('down', 0)]) };
    const planned = scorePoseMatch(input);
    assert.equal(planned.postureMiss, false);
    assert.ok(planned.limbScore < CUSTOM_POSE_MIN_LIMB_SCORE, `limbs ${planned.limbScore}`);
    assert.ok(planned.score >= DEFAULT_MIN_POSE_MATCH, 'the posture verdict alone passes it');
    assert.equal(planned.limbMiss, undefined);
    const custom = scorePoseMatch({ ...input, customPose: true });
    assert.equal(custom.limbMiss, true);
    assert.ok(custom.score < DEFAULT_MIN_POSE_MATCH);
    // Shown proportionally: just under the line by as much as the limbs are under the bar,
    // with the limb score, the bar and the limbs off said — not dropped into the posture band.
    assert.ok(
      Math.abs(custom.score - limbVerdictScore(custom.limbScore, true, true)) < 0.006,
      `score ${custom.score}`
    );
    assert.ok(custom.score > limbVerdictScore(custom.limbScore, true), 'above a posture miss');
    assert.match(
      describePoseMatch(custom),
      new RegExp(`limbs ${Math.round(custom.limbScore * 100)}% of the pose, 75% needed · off: `)
    );
    assert.deepEqual(limbMissWords(custom), {
      score: custom.limbScore,
      needed: CUSTOM_POSE_MIN_LIMB_SCORE,
      off: custom.offLimbs,
    });
    assert.equal(limbMissWords(planned), null);
    // The same pose held still passes.
    const held = scorePoseMatch({ ...input, detected: detectedFrom([armsUp('up', 0.6)]), customPose: true });
    assert.equal(held.limbMiss, false);
    assert.ok(held.score >= DEFAULT_MIN_POSE_MATCH);
  });

  it('knows a custom pose by its guide key', () => {
    assert.equal(isCustomPoseKey('photo:1'), true);
    assert.equal(isCustomPoseKey('photo:2'), true);
    assert.equal(isCustomPoseKey('kneel:1'), false);
    assert.equal(isCustomPoseKey(undefined), false);
  });

  it('counts a third body in a duo, but not a small bystander', () => {
    const a = normalized(figure('stand', 0.25));
    const b = normalized(figure('walk', 0.5));
    const c = normalized(figure('stand', 0.75));
    const three = scorePoseMatch({ guide: [a, b], guideAspect: 2 / 3, detected: detectedFrom([a, b, c]) });
    assert.equal(three.extraPeople, 1);
    assert.match(describePoseMatch(three), /3 people in frame, expected 2/);
    const two = scorePoseMatch({ guide: [a, b], guideAspect: 2 / 3, detected: detectedFrom([a, b]) });
    assert.equal(two.extraPeople, 0);
    const tiny = a.map(p => (p ? { x: 0.9 + p.x * 0.08, y: 0.05 + p.y * 0.08 } : null));
    const passerBy = scorePoseMatch({ guide: [a], guideAspect: 2 / 3, detected: detectedFrom([a, tiny]) });
    assert.equal(passerBy.extraPeople, 0);
    // Fewer than drawn is not acted on (a face hidden behind a body).
    assert.equal(scorePoseMatch({ guide: [a, b], guideAspect: 2 / 3, detected: detectedFrom([a]) }).extraPeople, 0);
  });

  it('matches duo people by best assignment and zeroes a missing partner', () => {
    const a = normalized(figure('stand', 0.3));
    const b = normalized(figure('walk', 0.7));
    const both = scorePoseMatch({ guide: [a, b], guideAspect: 2 / 3, detected: detectedFrom([b, a]) });
    assert.ok(both.score > 0.95);
    assert.deepEqual(both.assignment, [1, 0]);
    const solo = scorePoseMatch({ guide: [a, b], guideAspect: 2 / 3, detected: detectedFrom([a]) });
    // Limb angles score the people read (DWPose under-counts; the headcount line reports it)…
    assert.equal(solo.perPerson[1], null);
    assert.ok(solo.score >= DEFAULT_MIN_POSE_MATCH);
    // …the old joint-distance score zeroed the missing partner.
    const soloJoint = scorePoseMatch({
      guide: [a, b],
      guideAspect: 2 / 3,
      detected: detectedFrom([a]),
      method: 'joint-distance',
    });
    assert.ok(soloJoint.score < 0.55);
    assert.equal(solo.detectedPeople, 1);
    assert.match(describePoseMatch(solo), /1 of 2 people found/);
  });
});

describe('ranking two takes', () => {
  const take = (score: number, limbScore: number, assignment = [0]) => ({
    score,
    limbScore,
    assignment,
    method: 'limb-angle' as const,
  });

  it('goes by how close the limbs are, not by a miss', () => {
    // A called miss with the closer limbs beats a pass whose limbs are further off.
    assert.ok(poseTakeRankScore(take(0.36, 0.9)) > poseTakeRankScore(take(0.8, 0.6)));
    assert.equal(poseTakeRankScore(take(0.8, 0.6)), 0.8);
  });

  it('counts a miss once misses may act, and leaves a take with nobody in it last', () => {
    assert.equal(poseTakeRankScore(take(0.36, 0.9), true), 0.36);
    assert.equal(poseTakeRankScore(take(0, 0, [-1])), 0);
  });

  it('still puts a computer-made take under any that is not', () => {
    const made = realismRankedScore(
      poseTakeRankScore(take(0.95, 0.9)),
      { rating: 1, computerMade: true },
      DEFAULT_MIN_POSE_MATCH
    );
    assert.ok(made < poseTakeRankScore(take(0.2, 0.1)));
  });
});

describe('a pose that fits standing or seated', () => {
  const canvas = { width: 512, height: 768 };
  const score = (guide: 'stand' | 'sit', still: 'stand' | 'sit' | 'lie', eitherSeat?: boolean) =>
    scorePoseMatch({
      guide: [normalized(figure(guide))],
      guideAspect: 512 / 768,
      detected: { canvas, people: [normalized(figure(still))] },
      ...(eitherSeat === undefined ? {} : { eitherSeat }),
    });

  it('passes a seated pair only when either fits', () => {
    assert.equal(score('stand', 'sit').postureMiss, true);
    assert.equal(score('stand', 'sit', false).postureMiss, true);
    const either = score('stand', 'sit', true);
    assert.equal(either.postureMiss, false);
    assert.equal(either.postureUnsure, false);
    assert.ok(either.score >= DEFAULT_MIN_POSE_MATCH);
  });

  it('still misses a lying one', () => {
    assert.equal(score('stand', 'lie').postureMiss, true);
    assert.equal(score('stand', 'lie', true).postureMiss, true);
  });

  it('is the two-person toast, unless the words state a posture', () => {
    assert.equal(poseAllowsEitherSeat('toast:2', 'clinks glasses in a toast with him'), true);
    assert.equal(poseAllowsEitherSeat('toast:2', null), true);
    assert.equal(poseAllowsEitherSeat('toast:2', 'stands at the bar and toasts with him'), false);
    assert.equal(poseAllowsEitherSeat('toast:2', 'sitting at a table, they toast'), false);
    assert.equal(poseAllowsEitherSeat('toast:1', 'raises a glass'), false);
    assert.equal(poseAllowsEitherSeat('high_five:2', 'gives him a high five'), false);
    assert.equal(poseAllowsEitherSeat(undefined, undefined), false);
  });
});

describe('pose library', () => {
  const body = normalized(figure('sit'));
  const entry = (id: string, score: number, createdAt: number): PoseLibraryEntry => ({
    id,
    key: 'sit:1',
    aspect: 2 / 3,
    people: [body],
    score,
    createdAt,
  });

  it('keys by layout and headcount', () => {
    assert.equal(poseLibraryKey({ base: 'sit', people: 1 }), 'sit:1');
    assert.equal(poseLibraryKey({ intimate: 'bent', base: 'crouch', people: 2 }), 'bent:2');
  });

  it('keeps the best poses per key', () => {
    let list: PoseLibraryEntry[] = [];
    for (let i = 0; i < 15; i += 1) {
      list = withPoseLibraryEntry(list, entry(`e${i}`, 0.8 + i / 100, i));
    }
    assert.equal(list.length, 12);
    assert.ok(!list.some(e => e.id === 'e0'), 'lowest score dropped');
  });

  it('only sometimes swaps in a library pose, and always on odd rerolls', () => {
    const list = [entry('a', 0.9, 1)];
    assert.equal(pickPoseLibraryEntry(list, 'stand:1', 5, 1), null);
    assert.equal(pickPoseLibraryEntry(list, 'sit:1', 0, 1)?.id, 'a');
    assert.equal(pickPoseLibraryEntry(list, 'sit:1', 0, 0), null);
    assert.equal(pickPoseLibraryEntry(list, 'sit:1', 2, 0)?.id, 'a');
  });

  it('places a library pose without stretching and validates bodies', () => {
    const [person] = placeLibraryPeople(entry('a', 0.9, 1), 768, 768);
    const neck = person!.body[1]!;
    assert.ok(Math.abs(neck.x - (body[1]!.x * (2 / 3) * 768 + 128)) < 1e-6);
    assert.equal(bodyIsUsable(body), true);
    assert.equal(bodyIsUsable(body.map((p, i) => (i < 8 ? null : p))), false);
  });
});

describe('guide planning', () => {
  it('draws at the Image 1 aspect and reports normalized keypoints', () => {
    const { intent, figures } = synthesizeSceneStickFigures('sitting on a bench', 0, {
      allowIntimate: false,
      forcePeople: 1,
    });
    const plan = planOpenPoseGuide({
      intent,
      figures,
      sceneText: 'sitting on a bench',
      aspect: { width: 1024, height: 1024 },
    });
    assert.deepEqual(plan.canvas, { width: 768, height: 768 });
    assert.equal(plan.keypoints.length, 1);
    assert.ok(plan.keypoints[0]!.every(p => !p || (p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1)));
    assert.equal(plan.poseKey.endsWith(':1'), true);
  });

  it('frames a pair for a script close-up: both heads in, legs out (2026-11-11)', () => {
    const text = 'two friends talking in a kitchen';
    const { intent, figures } = synthesizeSceneStickFigures(text, 0, {
      allowIntimate: false,
      forcePeople: 2,
    });
    assert.equal(figures.length, 2);
    const size = { width: 1536, height: 864 };
    const wide = planOpenPoseGuide({ intent, figures, sceneText: text, aspect: size });
    const close = planOpenPoseGuide({
      intent,
      figures,
      sceneText: text,
      aspect: size,
      framing: 'close-up',
    });
    const ANKLES = [10, 13];
    const NOSE = 0;
    const NECK = 1;
    // Wide: both whole, small. Close-up: both heads and necks kept, no ankles, and bigger.
    assert.ok(wide.keypoints.every(body => ANKLES.some(i => body[i])));
    assert.equal(close.keypoints.length, 2);
    for (const body of close.keypoints) {
      assert.ok(body[NOSE] && body[NECK]);
      assert.ok(ANKLES.every(i => !body[i]));
    }
    const headToNeck = (bodies: typeof wide.keypoints) =>
      Math.abs(bodies[0]![NECK]!.y - bodies[0]![NOSE]!.y);
    assert.ok(headToNeck(close.keypoints) > headToNeck(wide.keypoints) * 2);
  });

  it('uses a library pose for the same layout on an odd reroll', () => {
    const { intent, figures } = synthesizeSceneStickFigures('sitting on a bench', 0, {
      allowIntimate: false,
      forcePeople: 1,
    });
    const key = poseLibraryKey({ ...intent, people: 1 });
    const library: PoseLibraryEntry[] = [
      { id: 'lib', key, aspect: 2 / 3, people: [normalized(figure('sit'))], score: 0.9, createdAt: 1 },
    ];
    const plan = planOpenPoseGuide({ intent, figures, library, variant: 1 });
    assert.equal(plan.libraryEntryId, 'lib');
  });

  it('mirrors odd variants so a reroll tries a different arrangement', () => {
    const base = synthesizeSceneStickFigures('missionary on the bed', 0, { forcePeople: 2 });
    const flipped = synthesizeSceneStickFigures('missionary on the bed', 0, {
      forcePeople: 2,
      variant: 1,
    });
    assert.equal(flipped.intent.intimate, 'missionary');
    assert.ok(Math.abs(flipped.figures[0]!.head.x - (1 - base.figures[0]!.head.x)) < 0.05);
  });
});

describe('scene pose spec (LLM)', () => {
  it('keeps only known values', () => {
    assert.deepEqual(normalizeScenePoseSpec({ body: 'Sit', people: 2, act: 'none' }), {
      body: 'sit',
      people: 2,
      act: 'none',
    });
    assert.deepEqual(normalizeScenePoseSpec({ act: 'reverse straddle' }), {
      act: 'reverse_straddle',
    });
    assert.equal(normalizeScenePoseSpec({ body: 'backflip', people: 9 }), undefined);
    assert.equal(normalizeScenePoseSpec('sit'), undefined);
  });

  it('outranks the text read', () => {
    const text = 'leaning on the balcony rail at dusk';
    const fromText = synthesizeSceneStickFigures(text, 0);
    const fromSpec = synthesizeSceneStickFigures(text, 0, { pose: { body: 'sit', act: 'none' } });
    assert.notEqual(fromText.intent.base, 'sit');
    assert.equal(fromSpec.intent.base, 'sit');
    const act = synthesizeSceneStickFigures('in the hotel room', 0, {
      pose: { act: 'wall', people: 2 },
    });
    assert.equal(act.intent.intimate, 'wall');
    assert.equal(act.figures.length, 2);
    const blocked = synthesizeSceneStickFigures('in the hotel room', 0, {
      pose: { act: 'wall' },
      allowIntimate: false,
    });
    assert.equal(blocked.intent.intimate ?? null, null);
  });

  it('parses the pose object off Story scenes', () => {
    const [scene] = parseRoleplayScenes({
      scenes: [{ title: 'Rooftop', blurb: 'She sits on the ledge', pose: { body: 'sit', people: 1 } }],
    });
    assert.deepEqual(scene!.pose, { body: 'sit', people: 1 });
  });
});

describe('pose match in the Day quality gate', () => {
  const clean: SlotQualityReport = {
    faceIntegrity: 5,
    outfitMatch: 5,
    anatomy: 5,
    flags: [],
    note: '',
  };

  it('a pose miss is advisory: kept with a warning, recorded as a miss (Phase 4)', () => {
    // T5: 18 of 40 pose findings right (44%), under the 70% bar for a check that rerolls.
    const miss = decideSlotQuality(clean, 0, undefined, { poseMatch: 0.4 });
    assert.equal(miss.action, 'keep');
    assert.equal(miss.poseMiss, true);
    assert.deepEqual(miss.reasons, []);
    assert.match(miss.warnings[0]!, /pose match 40%/);
  });

  it('with the opt-in, rerolls a still that ignored its guide and keeps one that followed it', () => {
    const policy = { ...DEFAULT_SLOT_QUALITY_POLICY, poseRerolls: true };
    const miss = decideSlotQuality(clean, 0, policy, { poseMatch: 0.4 });
    assert.equal(miss.action, 'reroll');
    assert.equal(miss.poseMiss, true);
    assert.match(miss.reasons[0]!, /pose match 40%/);
    assert.equal(decideSlotQuality(clean, 0, policy, { poseMatch: 0.85 }).action, 'keep');
    assert.equal(decideSlotQuality(clean, 0, policy).action, 'keep');
    assert.equal(decideSlotQuality(clean, 2, policy, { poseMatch: 0.2 }).action, 'flag');
  });
});

describe('pose detect server helpers', () => {
  it('reads ComfyUI view refs from proxy URLs', () => {
    assert.deepEqual(
      parseComfyViewRef('/api/comfyui/view?filename=a.png&subfolder=day&type=output'),
      { filename: 'a.png', subfolder: 'day', type: 'output' }
    );
    assert.equal(parseComfyViewRef('/gallery/a.png'), null);
  });

  it('fills detector widgets from object_info and pins body + hand detection', () => {
    const inputs = buildDetectorInputs(
      {
        input: {
          required: {
            image: ['IMAGE'],
            detect_hand: [['enable', 'disable'], { default: 'enable' }],
            detect_body: [['enable', 'disable'], { default: 'enable' }],
            detect_face: [['enable', 'disable'], { default: 'enable' }],
            resolution: ['INT', { default: 512 }],
            bbox_detector: [['yolox_l.onnx', 'None']],
          },
        },
      },
      ['1', 0]
    );
    assert.deepEqual(inputs, {
      image: ['1', 0],
      detect_hand: 'enable',
      detect_body: 'enable',
      detect_face: 'disable',
      resolution: 512,
      bbox_detector: 'yolox_l.onnx',
    });
  });

  it('sends the detection flags when DWPose lists them as optional inputs (current pack)', () => {
    const inputs = buildDetectorInputs(
      {
        input: {
          required: { image: ['IMAGE'] },
          optional: {
            detect_hand: [['enable', 'disable'], { default: 'enable' }],
            detect_body: [['enable', 'disable'], { default: 'enable' }],
            detect_face: ['COMBO', { options: ['enable', 'disable'], default: 'enable' }],
            resolution: ['INT', { default: 512 }],
          },
        },
      },
      ['1', 0]
    );
    // Optional widgets not overridden stay unset (the node's own defaults apply).
    assert.deepEqual(inputs, {
      image: ['1', 0],
      detect_hand: 'enable',
      detect_body: 'enable',
      detect_face: 'disable',
    });
  });

  it('reads DWPose hand keypoints per person, aligned with the bodies', () => {
    const body = Array.from({ length: 18 }, (_, i) => [100 + i, 200 + i, 1]).flat();
    const hand = Array.from({ length: 21 }, (_, i) => [300 + i, 400, 1]).flat();
    const parsed = parseOpenPoseJson({
      canvas_width: 1000,
      canvas_height: 1000,
      people: [
        { pose_keypoints_2d: Array(54).fill(0), hand_left_keypoints_2d: hand },
        { pose_keypoints_2d: body, hand_left_keypoints_2d: hand, hand_right_keypoints_2d: null },
      ],
    });
    assert.ok(parsed);
    assert.equal(parsed.people.length, 1);
    assert.equal(parsed.hands?.length, 1);
    assert.equal(parsed.hands?.[0]?.left?.length, 21);
    assert.equal(parsed.hands?.[0]?.right, null);
    assert.deepEqual(parsed.hands?.[0]?.left?.[0], { x: 0.3, y: 0.4 });
    // Body-only reads carry no hands at all.
    const bodyOnly = parseOpenPoseJson({
      canvas_width: 1000,
      canvas_height: 1000,
      people: [{ pose_keypoints_2d: body }],
    });
    assert.equal(bodyOnly?.hands, undefined);
  });
});

describe('hands prompt cue', () => {
  it('adds the hand line only for OpenPose + hands', () => {
    assert.match(
      poseGuidePromptBlock('realistic', { headcount: 1, style: 'openpose-hands' }),
      /hand keypoints/i
    );
    assert.doesNotMatch(poseGuidePromptBlock('realistic', { headcount: 1 }), /hand keypoints/i);
  });
});
