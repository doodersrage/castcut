import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  mirrorStickSkeleton,
  normalizePhotoPose,
  resolveSceneGuidePlan,
  synthesizeSceneStickFigures,
} from '../day/pose-guide';
import { normalizeDaySlots } from '../day/planner';
import { planDaySlotPose } from '../day/slot-pose';
import { poseLookLine } from './coaching';
import { moveJoint } from './joint-edit';
import {
  autoPickRoleplayStillTakePatch,
  beginRoleplayStillRetryPatch,
  pinRoleplayStillTakePatch,
  withRoleplayTakeChecks,
  type RoleplayStoryBeat,
} from '../story/roleplay';
import { normalizeRoleplayLibrarySnapshot } from '../story/roleplay-library';
import { betterTakeIndex, isClearlyBetterTake } from '../queue/take-scoring';
import { REALISM_COMPUTER_MADE_AT_OR_BELOW } from '../still/realism';
import { POSE_MISS_MAY_ACT } from './score';

const T = { minPose: 0.6, minFace: 0.5 };

describe('which take is better (pose misses may act)', () => {
  it('prefers fewer misses, then a clearly closer pose, never a worse review', () => {
    assert.ok(isClearlyBetterTake({ pose: 0.7 }, { pose: 0.4 }, T, true), 'miss vs no miss');
    assert.ok(!isClearlyBetterTake({ pose: 0.72 }, { pose: 0.65 }, T, true), 'both fine, small gap');
    assert.ok(isClearlyBetterTake({ pose: 0.85 }, { pose: 0.65 }, T, true), 'both fine, big gap');
    assert.ok(
      !isClearlyBetterTake({ pose: 0.9, overall: 2.5 }, { pose: 0.4, overall: 4 }, T, true),
      'worse review never wins'
    );
    assert.ok(isClearlyBetterTake({ pose: 0.7, face: 0.6 }, { pose: 0.7, face: 0.3 }, T, true), 'face');
    assert.ok(!isClearlyBetterTake({}, { pose: 0.2 }, T, true), 'unmeasured never wins');
  });

  it('picks the best earlier take, or none', () => {
    assert.equal(betterTakeIndex([{ pose: 0.8 }, { pose: 0.3 }, { pose: 0.35 }], 2, T, true), 0);
    assert.equal(betterTakeIndex([{ pose: 0.62 }, { pose: 0.9 }, { pose: 0.3 }], 2, T, true), 1);
    assert.equal(betterTakeIndex([{ pose: 0.3 }, { pose: 0.7 }], 1, T, true), null);
    assert.equal(betterTakeIndex([{ pose: 0.3 }], 0, T, true), null);
  });
});

describe('Story best take (pose misses may act)', () => {
  const match = (imageUrl: string, score: number) => ({
    imageUrl,
    score,
    expectedPeople: 1,
    detectedPeople: 1,
  });
  const beat = (patch: Partial<RoleplayStoryBeat> = {}): RoleplayStoryBeat => ({
    id: 'b',
    at: 1,
    title: 'Beat',
    blurb: 'on the pier',
    stillTakes: [
      { promptId: 'p1', imageUrl: '/a.png', stillStatus: 'completed', poseMatch: match('/a.png', 0.82) },
      { promptId: 'p2', imageUrl: '/b.png', stillStatus: 'completed' },
    ],
    stillTakeIndex: 1,
    promptId: 'p2',
    imageUrl: '/b.png',
    stillStatus: 'completed',
    ...patch,
  });

  it('records checks on the take and switches to a clearly better earlier one', () => {
    const checks = { poseMatch: match('/b.png', 0.35) };
    const checked = { ...beat(), ...checks, stillTakes: withRoleplayTakeChecks(beat(), '/b.png', checks) };
    assert.equal(checked.stillTakes[1]?.poseMatch?.score, 0.35);
    assert.equal(checked.stillTakes[0]?.poseMatch?.score, 0.82, 'earlier score kept');
    const patch = autoPickRoleplayStillTakePatch(checked, T, true);
    assert.ok(patch);
    assert.equal(patch.stillTakeIndex, 0);
    assert.equal(patch.imageUrl, '/a.png');
    assert.equal(patch.poseMatch?.score, 0.82, 'the shown take shows its own score');
    assert.equal(patch.stillTakeAutoPicked, true);
  });

  it('never overrides a take the player picked, and a retry clears the pin', () => {
    const checks = { poseMatch: match('/b.png', 0.35) };
    const pinned = {
      ...beat(),
      ...pinRoleplayStillTakePatch(beat(), 1),
      ...checks,
    } as RoleplayStoryBeat;
    pinned.stillTakes = withRoleplayTakeChecks(pinned, '/b.png', checks);
    assert.equal(pinned.stillTakePinned, true);
    assert.equal(autoPickRoleplayStillTakePatch(pinned, T, true), null);
    const retry = beginRoleplayStillRetryPatch(pinned);
    assert.equal(retry.stillTakePinned, false);
  });

  it('waits until every take has finished', () => {
    const busy = beat({
      stillTakes: [
        { promptId: 'p1', imageUrl: '/a.png', stillStatus: 'completed', poseMatch: match('/a.png', 0.9) },
        { promptId: 'p2', stillStatus: 'running' },
      ],
      promptId: 'p2',
      imageUrl: undefined,
      stillStatus: 'running',
    });
    assert.equal(autoPickRoleplayStillTakePatch(busy, T, true), null);
  });
});

describe('which take is better (pose misses only advise)', () => {
  it('a pose miss or a closer pose changes nothing', () => {
    assert.equal(POSE_MISS_MAY_ACT, false, 'the app runs this way');
    assert.ok(!isClearlyBetterTake({ pose: 0.9 }, { pose: 0.1 }, T), 'miss vs no miss');
    assert.ok(!isClearlyBetterTake({ pose: 1, face: 0.7 }, { pose: 0.6, face: 0.7 }, T));
    assert.equal(betterTakeIndex([{ pose: 0.9 }, { pose: 0.1 }], 1, T), null);
  });

  it('a face miss still counts, whatever the pose, but never on a worse review', () => {
    const good = { pose: 0.1, face: 0.7 };
    const bad = { pose: 0.9, face: 0.3 };
    assert.ok(isClearlyBetterTake(good, bad, T));
    assert.ok(!isClearlyBetterTake(bad, good, T));
    assert.ok(!isClearlyBetterTake({ ...good, overall: 2 }, { ...bad, overall: 4 }, T));
    assert.ok(isClearlyBetterTake({ ...good, overall: 4 }, { ...bad, overall: 4 }, T));
  });

  it('a check only one take had decides nothing', () => {
    assert.ok(!isClearlyBetterTake({ pose: 0.9 }, { pose: 0.9, face: 0.3 }, T), 'face unmeasured');
    assert.ok(
      !isClearlyBetterTake({ face: 0.7 }, { pose: 0.9, face: 0.7, wrong: true }, T),
      'people unchecked'
    );
  });

  it('extra people or a computer-made look still count', () => {
    const right = { pose: 0.1, wrong: false };
    assert.ok(isClearlyBetterTake(right, { pose: 0.9, wrong: true }, T));
    assert.ok(!isClearlyBetterTake({ pose: 0.9, wrong: true }, right, T));
  });

  it('between equals, the better review; never one with more misses', () => {
    const now = { face: 0.2, wrong: true, overall: 2 };
    const one = { face: 0.7, wrong: false, overall: 3 };
    const two = { ...one, overall: 4 };
    assert.equal(betterTakeIndex([one, two, now], 2, T), 1);
    assert.equal(betterTakeIndex([two, one, now], 2, T), 0);
    assert.equal(betterTakeIndex([one, { ...two, wrong: true }, now], 2, T), 0);
  });
});

describe('Story best take (pose misses only advise)', () => {
  type Take = NonNullable<RoleplayStoryBeat['stillTakes']>[number];
  const take = (id: string, score: number, patch: Partial<Take> = {}, extraPeople = 0): Take => ({
    promptId: id,
    imageUrl: `/${id}.png`,
    stillStatus: 'completed',
    poseMatch: {
      imageUrl: `/${id}.png`,
      score,
      expectedPeople: 1,
      detectedPeople: 1,
      ...(extraPeople ? { extraPeople } : {}),
    },
    ...patch,
  });
  const pick = (earlier: Take, newest: Take) =>
    autoPickRoleplayStillTakePatch(
      {
        id: 'b',
        at: 1,
        title: 'Beat',
        blurb: 'on the pier',
        ...newest,
        stillTakes: [earlier, newest],
        stillTakeIndex: 1,
      },
      T
    )?.stillTakeIndex ?? null;
  const face = (id: string, similarity: number) => ({
    faceMatch: { imageUrl: `/${id}.png`, similarity },
  });
  const look = (id: string, rating: number) => ({ realism: { imageUrl: `/${id}.png`, rating } });

  it('keeps the newest take over a pose miss', () => {
    assert.equal(pick(take('a', 0.9), take('b', 0.1)), null);
  });

  it('switches for the face, extra people or a computer-made look', () => {
    assert.equal(pick(take('a', 0.1, face('a', 0.7)), take('b', 0.9, face('b', 0.2))), 0);
    assert.equal(pick(take('a', 0.1), take('b', 0.9, {}, 1)), 0);
    assert.equal(
      pick(take('a', 0.1), take('b', 0.9, look('b', REALISM_COMPUTER_MADE_AT_OR_BELOW))),
      0
    );
  });

  it('never switches to a take with someone extra', () => {
    assert.equal(pick(take('a', 0.9, {}, 1), take('b', 0.1)), null);
  });
});

describe('Look', () => {
  const text = 'walking hand in hand with a friend along the pier';

  it('turns the two of them toward each other; away turns the lead off frame', () => {
    // Both faces, since 2026-11-16: the flagship's two-shots talked to the lens.
    const [lead, partner] = synthesizeSceneStickFigures(text, 0, {
      forcePeople: 2,
      look: 'partner',
    }).figures;
    assert.equal(lead!.gaze, partner!.pelvis.x > lead!.pelvis.x ? 'right' : 'left');
    assert.equal(partner!.gaze, partner!.pelvis.x > lead!.pelvis.x ? 'left' : 'right');
    const plain = synthesizeSceneStickFigures(text, 0, { forcePeople: 2 }).figures[0]!;
    assert.equal(lead!.neck.y, plain.neck.y, 'same place and height');

    const solo = synthesizeSceneStickFigures('standing on the corner', 0, {
      forcePeople: 1,
      look: 'away',
    }).figures[0]!;
    assert.ok(solo.gaze === 'left' || solo.gaze === 'right');
    assert.equal(mirrorStickSkeleton({ ...solo, gaze: 'left' }).gaze, 'right');
  });

  it('moves the face keypoints: a turned nose sits to the side, a lowered one drops', () => {
    const nose = (look?: 'camera' | 'down' | 'away') => {
      const plan = resolveSceneGuidePlan('standing on the corner', 0, {
        forcePeople: 1,
        ...(look ? { look } : {}),
      });
      const body = plan.openPose.keypoints[0]!;
      return { nose: body[0]!, neck: body[1]!, lead: plan.figures[0]! };
    };
    const front = nose('camera');
    const down = nose('down');
    assert.ok(down.nose.y > front.nose.y + 0.005, 'down lowers the nose');
    const away = nose('away');
    const dir = away.lead.gaze === 'left' ? -1 : 1;
    assert.ok((away.nose.x - away.neck.x) * dir > 0.005, 'turned nose sits to that side');
  });

  it('says it in the prompt (partner alone: toward the one just off frame)', () => {
    assert.match(poseLookLine('camera'), /camera lens/);
    assert.match(poseLookLine('partner', 2), /turned toward each other/);
    // Alone, partner is the one they're talking to just off frame — not just away (2026-11-16).
    assert.match(poseLookLine('partner', 1), /toward the person they are talking to/);
    assert.equal(poseLookLine(undefined), '');
  });

  it('keeps Look through slot and beat normalization', () => {
    const [slot] = normalizeDaySlots([
      { id: 'morning', label: 'Morning', poseLook: 'down' },
      { id: 'night', label: 'Night', poseLook: 'sideways' as never },
    ]);
    assert.equal(slot?.poseLook, 'down');
    assert.equal(planDaySlotPose({ slot: slot!, dayMood: 'everyday' }).options.look, 'down');
    const beat = normalizeRoleplayLibrarySnapshot({
      story: [{ id: 'b', at: 1, title: 'Beat', blurb: 'x', poseLook: 'partner' }],
    })?.story?.[0];
    assert.equal(beat?.poseLook, 'partner');
  });
});

describe('joint editor', () => {
  const body = () =>
    Array.from({ length: 18 }, (_, i) => ({ x: 0.5, y: 0.1 + i * 0.03 }));

  it('moves one joint, carries the face with the head, and clamps to the canvas', () => {
    const bodies = [body(), body()];
    const moved = moveJoint(bodies, 0, 0, { x: 0.6, y: 0.1 });
    assert.deepEqual(moved[0]![0], { x: 0.6, y: 0.1 });
    assert.ok(Math.abs(moved[0]![14]!.x - 0.6) < 1e-9, 'eye follows the nose');
    assert.deepEqual(moved[0]![4], bodies[0]![4], 'wrist untouched');
    assert.deepEqual(moved[1], bodies[1], 'other person untouched');
    const clamped = moveJoint(bodies, 0, 4, { x: 1.4, y: -0.2 });
    assert.deepEqual(clamped[0]![4], { x: 0.99, y: 0.01 });
    const handMoved = moveJoint(bodies, 0, 4, { x: 0.3, y: 0.3 });
    assert.deepEqual(handMoved[0]![14], bodies[0]![14], 'face stays when a hand moves');
  });

  it('an edited pose is drawn exactly and survives normalization', () => {
    const pose = { aspect: 0.75, people: [body()], source: 'edited' as const };
    assert.equal(normalizePhotoPose(pose)?.source, 'edited');
    assert.equal(normalizePhotoPose({ ...pose, source: undefined })?.source, undefined);
    const plan = resolveSceneGuidePlan('standing on the corner', 0, { photoPose: pose });
    assert.equal(plan.openPose.poseKey, 'photo:1');
  });
});
