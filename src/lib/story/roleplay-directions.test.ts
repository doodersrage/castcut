import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MAX_ROLEPLAY_PLOT_BEATS,
  formatRoleplayDirectionRules,
  formatRoleplayStoryDigest,
  formatRoleplayStoryPosition,
  parseRoleplaySceneDirection,
  parseRoleplayScenes,
  roleplayDirectionIssue,
  roleplayNearEndAt,
  roleplayStoryNearEnd,
  type RoleplayStoryBeat,
} from './roleplay';

const played = (count: number): RoleplayStoryBeat[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `beat-${index + 1}`,
    title: `Scene ${index + 1}`,
    blurb: `Something happens ${index + 1}.`,
    at: index + 1,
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

  it('knows the last two hands before the endings', () => {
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

  it('gives the writer the five rules for a mid-story hand', () => {
    const mid = formatRoleplayDirectionRules(played(3));
    assert.match(mid, /different thing that could happen next/);
    assert.match(mid, /no option may depend on another/);
    assert.match(mid, /Do not mention clothes or the time of day/);
    assert.match(mid, /Never reuse a title/);
    assert.doesNotMatch(mid, /The ending is close/);
    const late = formatRoleplayDirectionRules(played(8));
    assert.match(late, /resolving the story's main question — no new person, object or mystery/);
    assert.match(late, /The ending is close/);
  });

  it('shows the scene writer the whole story, not the last 8', () => {
    const story = played(9);
    assert.match(formatRoleplayStoryDigest(story, { whole: true }), /^1\. Scene 1 —/m);
    assert.doesNotMatch(formatRoleplayStoryDigest(story), /^1\. Scene 1 —/m);
    assert.doesNotMatch(formatRoleplayStoryDigest(played(4), { whole: true }), /later hour/);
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

describe('Story facts section (Story item 5)', () => {
  it('reads saved facts, and drops a malformed or missing one', async () => {
    const { normalizeRoleplayStoryFacts } = await import('./roleplay');
    assert.deepEqual(normalizeRoleplayStoryFacts({ text: ' Who: Mara. ', throughAt: 5 }), {
      text: 'Who: Mara.',
      throughAt: 5,
    });
    assert.equal(normalizeRoleplayStoryFacts(undefined), undefined);
    assert.equal(normalizeRoleplayStoryFacts({ text: '', throughAt: 5 }), undefined);
    assert.equal(normalizeRoleplayStoryFacts({ text: 'x', throughAt: 'soon' }), undefined);
    assert.equal(normalizeRoleplayStoryFacts('Who: Mara'), undefined);
  });

  it('uses the facts only while the story still ends where they were written', async () => {
    const { roleplayStoryFactsFor } = await import('./roleplay');
    const story = played(3);
    const facts = { text: 'Open question: where is he?', throughAt: story.at(-1)!.at };
    assert.equal(roleplayStoryFactsFor(facts, story), facts.text);
    // Taken back: the story ends one scene earlier, so these facts are not used.
    assert.equal(roleplayStoryFactsFor(facts, story.slice(0, -1)), '');
    assert.equal(roleplayStoryFactsFor(undefined, story), '');
  });

  it('turns the writer answer into the section text', async () => {
    const { formatRoleplayStoryFactsAnswer } = await import('./roleplay');
    assert.equal(
      formatRoleplayStoryFactsAnswer({
        who: 'Mara: the lead. His brother: the accountant’s brother.',
        where: 'The ledger is in the harbour office.',
        question: 'Where is the brother?',
      }),
      'Who: Mara: the lead. His brother: the accountant’s brother.\nWhere: The ledger is in the harbour office.\nOpen question: Where is the brother?'
    );
    assert.equal(formatRoleplayStoryFactsAnswer('nonsense'), '');
  });

  it('keeps the facts with a saved session, and old sessions load without them', async () => {
    const { normalizeRoleplayLibrarySnapshot } = await import('./roleplay-library');
    const bio = { name: 'Mara', look: 'a grey raincoat', personality: 'stubborn' };
    const story = [{ id: 'b1', title: 'A client', blurb: 'An envelope of cash.', at: 7 }];
    const withFacts = normalizeRoleplayLibrarySnapshot({
      bio,
      story,
      storyFacts: { text: 'Who: Mara.', throughAt: 7 },
    });
    assert.deepEqual(withFacts?.storyFacts, { text: 'Who: Mara.', throughAt: 7 });
    const old = normalizeRoleplayLibrarySnapshot({ bio, story });
    assert.equal(old?.storyFacts, undefined);
    assert.equal(old?.story?.length, 1);
    const broken = normalizeRoleplayLibrarySnapshot({ bio, story, storyFacts: { text: 42 } });
    assert.equal(broken?.storyFacts, undefined);
  });

  it('names the open question in the last two hands when there are facts', () => {
    assert.match(
      formatRoleplayDirectionRules(played(8), { hasFacts: true }),
      /the open question in the story facts/
    );
    assert.match(formatRoleplayDirectionRules(played(8)), /the story's main question/);
  });

  it('sends the facts with a scene request only while they are current', async () => {
    const { buildRoleplayRequestBody } = await import('./roleplay-play-core');
    const story = played(3);
    const base = {
      action: 'scenes' as const,
      shared: {} as never,
      personaId: 'noir',
      tone: 'noir' as never,
      content: 'pg13' as never,
      hasReferenceImage: false,
      isolatedSubject: false,
      story,
    };
    const current = { text: 'Who: Mara.', throughAt: story.at(-1)!.at };
    assert.equal(buildRoleplayRequestBody({ ...base, storyFacts: current }).storyFacts, 'Who: Mara.');
    assert.equal(
      buildRoleplayRequestBody({ ...base, storyFacts: { ...current, throughAt: 1 } }).storyFacts,
      undefined
    );
    assert.equal(
      buildRoleplayRequestBody({ ...base, action: 'prompt', storyFacts: current }).storyFacts,
      undefined
    );
  });
});
