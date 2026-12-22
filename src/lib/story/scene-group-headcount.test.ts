import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolveStoryScenePose } from '@/hooks/roleplay/story-scene-pose';
import { stripStillPromptForClip } from '../clip/prompt-from-still';
import { POSE_GUIDE_BACKGROUND_GROUP_LINE } from '../pose/scene-group';
import {
  storyClothedCoupleFits,
  storyPoseForcePeople,
  storyPoseMapFailedLine,
} from './scene-people';
import { withRoleplayPoseGuidePrompt } from '@/lib/story/roleplay';
import { storyTwoPeopleLine } from './two-people';

const GROUP = 'She waves to two boys in red caps beside the bicycle rack.';

describe('Story groups and headcounts (review 2026-12-22)', () => {
  const force = { adult: false, solo: false, playerPosed: false, companions: true };

  it('a group or "him" is a minimum of two, never a cap on the writer’s card', () => {
    assert.equal(storyPoseForcePeople({ ...force, text: GROUP }), 2);
    assert.equal(storyPoseForcePeople({ ...force, text: GROUP, cardPeople: 1 }), 2);
    assert.equal(storyPoseForcePeople({ ...force, text: GROUP, cardPeople: 3 }), undefined);
    const him = 'she turns to face him, one hand on the railing';
    assert.equal(storyPoseForcePeople({ ...force, text: him, cardPeople: 1 }), 2);
    assert.equal(storyPoseForcePeople({ ...force, text: him, cardPeople: 3 }), undefined);
    // The counter reads a crowd as three on its own.
    assert.equal(
      storyPoseForcePeople({ ...force, text: 'She juggles in front of a crowd.' }),
      undefined
    );
    // A man and a group: the group's card stands here too.
    assert.equal(
      storyPoseForcePeople({
        ...force,
        text: 'A man in a vest helps her herd two boys home.',
        cardPeople: 3,
      }),
      undefined
    );
  });

  it('draws three bodies for her and two boys when the card says three', () => {
    const draw = (people: number) =>
      resolveStoryScenePose({
        scene: { title: 'Bicycle rack', blurb: GROUP, pose: { body: 'stand', people } },
        storyIndex: 0,
        adult: false,
        companions: true,
        model: 'qwen-image-2.1-turbo',
      } as Parameters<typeof resolveStoryScenePose>[0])?.bodies.length;
    assert.equal(draw(3), 3);
    assert.equal(draw(1), 2);
  });

  it('a group never gets the couple recipe', () => {
    const fits = { people: 2, companions: true };
    assert.equal(storyClothedCoupleFits({ ...fits, scene: GROUP }), false);
    assert.equal(storyClothedCoupleFits({ ...fits, scene: 'she turns to face him' }), true);
    assert.equal(storyClothedCoupleFits({ ...fits, people: 1, scene: 'she reads' }), false);
    assert.equal(
      storyClothedCoupleFits({ ...fits, people: undefined, scene: 'she turns to face him' }),
      false
    );
    // Other ratings keep the count's own answer.
    assert.equal(storyClothedCoupleFits({ people: 2, companions: false, scene: GROUP }), true);
  });

  it('the still’s people lines never reach a clip prompt', () => {
    for (const outfitFromImage1 of [true, false]) {
      const line = storyTwoPeopleLine('She turns to face him on the pier.', 2, {
        rating: 'pg13',
        seedKey: 'story',
        outfitFromImage1,
      });
      assert.match(line, /^TWO PEOPLE/);
      const clip = stripStillPromptForClip(
        `${line}\nShe turns to face him on the pier. ${POSE_GUIDE_BACKGROUND_GROUP_LINE} Wind lifts her hair.`
      );
      assert.equal(clip, 'She turns to face him on the pier. Wind lifts her hair.');
    }
  });

  it('a failed pose-map upload keeps the planned headcount and is said in the tray', () => {
    assert.equal(
      storyPoseMapFailedLine('Pier at dusk'),
      "Pier at dusk: the pose map couldn't be sent. If the pose looks wrong, render it again."
    );
    const hook = readFileSync(
      new URL('../../hooks/roleplay/useRoleplayBeatQueueCore.ts', import.meta.url),
      'utf8'
    );
    const count = (needle: string) => hook.split(needle).length - 1;
    // Both queue paths read the count that is told before the upload.
    assert.ok(
      hook.indexOf('options?.onPlanned?.(poseBuild.figureCount)') <
        hook.indexOf('const uploaded = await resolveQueueInputImage')
    );
    assert.equal(count('const people = poseGuide?.prompt.headcount ?? plannedPeople;'), 2);
    assert.equal(count('dressForRating(promptSource, people)'), 2);
    assert.match(hook, /storyTwoPeopleLine\(promptSource, people,/);
    assert.match(hook, /people \?\? \(wordsOnly \? lastExpect/);
    // No filename and a thrown upload both say so.
    assert.equal(count('text: storyPoseMapFailedLine(beat.title)'), 2);
  });

  it('a re-queue keeps the two-people line though its stored prompt holds the pose lock', () => {
    const scene = 'She stands at a market stall, handing a paper bag of apples to him.';
    const options = { rating: 'pg13', seedKey: 'story', outfitFromImage1: true };
    const first = storyTwoPeopleLine(scene, 2, options);
    const stored = withRoleplayPoseGuidePrompt(scene, true, undefined, 'qwen-image-2.1-turbo', {
      headcount: 2,
    } as Parameters<typeof withRoleplayPoseGuidePrompt>[4]);
    assert.match(stored, /\bpeople\b/);
    assert.match(first, /^TWO PEOPLE/);
    assert.equal(storyTwoPeopleLine(stored, 2, { ...options, scene }), first);
    // A group still gets none, and a prompt that has the line gets no second one.
    assert.equal(storyTwoPeopleLine(stored, 2, { ...options, scene: GROUP }), '');
    assert.equal(storyTwoPeopleLine(`${first}\n${stored}`, 2, { ...options, scene }), '');
    const hook = readFileSync(
      new URL('../../hooks/roleplay/useRoleplayBeatQueueCore.ts', import.meta.url),
      'utf8'
    );
    assert.match(hook, /scene: latest\.stillBrief\?\.trim\(\) \|\| roleplayStillBrief\(promptSource\)/);
  });
});
