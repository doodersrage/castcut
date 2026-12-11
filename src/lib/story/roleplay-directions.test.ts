import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MAX_ROLEPLAY_PLOT_BEATS,
  formatRoleplayDirectionRules,
  formatRoleplayStoryPosition,
  parseRoleplaySceneDirection,
  parseRoleplayScenes,
  roleplayDirectionIssue,
  roleplayDirectionLabel,
  roleplayNearEndAt,
  roleplayStoryNearEnd,
  type RoleplayStoryBeat,
} from './roleplay';

const played = (count: number): RoleplayStoryBeat[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `beat-${index + 1}`,
    title: `Scene ${index + 1}`,
    blurb: `Something happens ${index + 1}.`,
  })) as RoleplayStoryBeat[];

describe('Story directions (brief item 5)', () => {
  it('reads a direction, loosely, and drops anything else', () => {
    assert.equal(parseRoleplaySceneDirection('escalate'), 'escalate');
    assert.equal(parseRoleplaySceneDirection(' Quiet beat '), 'quiet');
    assert.equal(parseRoleplaySceneDirection('Complication'), 'complicate');
    assert.equal(parseRoleplaySceneDirection('head for the end'), 'turn');
    assert.equal(parseRoleplaySceneDirection('sideways'), undefined);
    assert.equal(parseRoleplaySceneDirection(3), undefined);
  });

  it('keeps a card direction through the scene parser', () => {
    const [scene] = parseRoleplayScenes({
      scenes: [{ title: 'Raise it', blurb: 'She calls his bluff.', direction: 'escalate' }],
    });
    assert.equal(scene?.direction, 'escalate');
    const [plain] = parseRoleplayScenes({ scenes: [{ title: 'Plain', blurb: 'No job given.' }] });
    assert.equal(plain && 'direction' in plain, false);
  });

  it('labels the cards, and the last two hands head for the ending', () => {
    assert.equal(roleplayDirectionLabel('quiet'), 'Quiet beat');
    assert.equal(roleplayDirectionLabel('turn'), 'Turn');
    assert.equal(roleplayDirectionLabel('turn', true), 'Head for the ending');
    assert.equal(roleplayDirectionLabel(undefined), '');
    assert.equal(roleplayStoryNearEnd(played(MAX_ROLEPLAY_PLOT_BEATS - 3)), false);
    assert.equal(roleplayStoryNearEnd(played(MAX_ROLEPLAY_PLOT_BEATS - 2)), true);
    assert.equal(roleplayStoryNearEnd(played(MAX_ROLEPLAY_PLOT_BEATS - 1)), true);
    assert.equal(roleplayStoryNearEnd(played(MAX_ROLEPLAY_PLOT_BEATS)), false);
    assert.equal(roleplayNearEndAt('mid', 8), true);
    assert.equal(roleplayNearEndAt('mid', 7), false);
    assert.equal(roleplayNearEndAt('finale', 10), false);
  });

  it('tells the writer where the story is', () => {
    assert.match(formatRoleplayStoryPosition([]), /scene 1 of 10/);
    assert.match(formatRoleplayStoryPosition(played(4)), /scene 5 of 10\. 5 more after this one/);
    assert.match(formatRoleplayStoryPosition(played(9)), /scene 10 of 10, the last one/);
    assert.match(formatRoleplayStoryPosition(played(10)), /These are the endings/);
  });

  it('asks for directions mid-story only', () => {
    assert.equal(formatRoleplayDirectionRules([]), '');
    assert.equal(formatRoleplayDirectionRules(played(10)), '');
    assert.match(formatRoleplayDirectionRules(played(3)), /a surprise that changes/);
    assert.match(formatRoleplayDirectionRules(played(8)), /head for the end/);
  });

  it('names a hand with a missing or shared direction', () => {
    const story = played(3);
    const four = (...directions: Array<string | undefined>) =>
      directions.map(direction => ({ direction: parseRoleplaySceneDirection(direction) }));
    assert.equal(roleplayDirectionIssue(four('escalate', 'complicate', 'quiet', 'turn'), story), '');
    assert.notEqual(roleplayDirectionIssue(four('escalate', 'escalate', 'quiet', 'turn'), story), '');
    assert.notEqual(roleplayDirectionIssue(four('escalate', undefined, 'quiet', 'turn'), story), '');
    // Openings and endings have no directions to check.
    assert.equal(roleplayDirectionIssue(four(undefined, undefined), []), '');
    assert.equal(roleplayDirectionIssue(four(undefined, undefined), played(10)), '');
  });
});

describe('Story directions are not saved yet', () => {
  it('drops the direction when a card is played', async () => {
    const { appendRoleplayStoryBeat } = await import('./roleplay');
    const story = appendRoleplayStoryBeat(played(3), {
      id: 'card',
      title: 'Raise it',
      blurb: 'She calls his bluff.',
      direction: 'escalate',
    });
    const last = story.at(-1)!;
    assert.equal(last.title, 'Raise it');
    assert.equal('direction' in last, false);
  });
});
