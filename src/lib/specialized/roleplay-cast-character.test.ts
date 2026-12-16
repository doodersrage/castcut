import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

import { castCharacterStoryBlock, STORY_CHARACTER_MAX } from '../cast/character-profile';

// Every LLM call's messages, by kind (the scenes writer, the still prompt, the facts sheet).
const replies: string[] = [];
const prompts: string[] = [];
const chatCompletion = mock.fn(async (input: { messages: Array<{ content: string }> }) => {
  prompts.push(input.messages.map(message => message.content).join('\n'));
  return replies.shift() ?? '';
});
mock.module('../llm/client', { namedExports: { chatCompletion, isLlmEnabled: () => false } });

/** Cast item 1, PR 2: Story's scene writer reads the lead's Character; nothing else does. */

const BIO = { name: 'Odile', look: 'a green raincoat', personality: 'Patient, wry.' };
const LLM = { llmEnabled: true, allowTemplateFallback: false };
const CHARACTER = {
  manner: 'slow, precise',
  sampleLines: ['Mind the step.', 'We are not in a hurry.', 'Never sent.'],
  history: 'Kept the lighthouse for thirty years.',
  wants: 'One more summer at the light.',
  never: 'Leave a lamp unlit.',
};
const BLOCK = castCharacterStoryBlock(CHARACTER);
const SCENES = JSON.stringify({
  scenes: ['Stairs', 'Lamp room', 'Harbour', 'Kitchen'].map(title => ({
    title,
    blurb: `She is in the ${title.toLowerCase()}`,
    pose: { body: 'stand', people: 1 },
  })),
});

describe('the lead’s Character in Story', () => {
  it('is a short block: manner, wants, never, history — within its cap; no sample lines', () => {
    assert.match(BLOCK, /- Talks: slow, precise/);
    assert.match(BLOCK, /- History: Kept the lighthouse/);
    // Suggest a line's only (writer test, 2026-12-15: the writers copied them word for word).
    assert.doesNotMatch(BLOCK, /Mind the step|We are not in a hurry|Never sent|don’t reuse/);
    assert.equal(castCharacterStoryBlock({}), '');
    // Too long: history first, whole.
    const long = castCharacterStoryBlock(
      { ...CHARACTER, history: 'x '.repeat(290) },
      STORY_CHARACTER_MAX
    );
    assert.ok(long.length <= STORY_CHARACTER_MAX);
    assert.doesNotMatch(long, /History:/);
    assert.match(long, /Would never: Leave a lamp unlit/);
  });

  it('goes to the scenes writer only — not the still prompt, not the facts sheet', async () => {
    const generator = await import('./roleplay-generator');
    replies.push(SCENES);
    await generator.generateRoleplayScenes({
      personaId: 'custom',
      bio: BIO,
      llm: LLM,
      story: [],
      leadCharacter: BLOCK,
    } as never);
    const scenesPrompt = prompts.at(-1)!;
    assert.ok(scenesPrompt.includes(BLOCK));

    replies.push('Odile climbs the lighthouse stairs with a lamp.');
    await generator.generateRoleplayPrompt({
      personaId: 'custom',
      bio: BIO,
      llm: LLM,
      detail: 'balanced',
      situation: { id: 's1', title: 'Stairs', blurb: 'She climbs' },
      leadCharacter: BLOCK,
    } as never);
    assert.doesNotMatch(prompts.at(-1)!, /Who they are \(from their Cast|Kept the lighthouse/);

    replies.push(JSON.stringify({ who: 'Odile: the keeper', where: 'the light', question: 'Will it close?' }));
    await generator.generateRoleplayStoryFacts({
      personaId: 'custom',
      bio: BIO,
      llm: LLM,
      story: [{ id: 'b1', title: 'Stairs', blurb: 'She climbs', at: 1 }],
      leadCharacter: BLOCK,
    } as never);
    assert.doesNotMatch(prompts.at(-1)!, /Who they are \(from their Cast|Kept the lighthouse/);
  });

  it('the page sends it with a scenes request only', async () => {
    const { buildRoleplayRequestBody } = await import('../story/roleplay-play-core');
    const lead = { characterProfile: CHARACTER, speech: { manner: 'slow, precise' } };
    const body = (action: 'scenes' | 'prompt' | 'bio') =>
      buildRoleplayRequestBody({
        action,
        shared: {} as never,
        personaId: 'custom',
        tone: 'cozy' as never,
        content: 'sfw' as never,
        hasReferenceImage: false,
        isolatedSubject: false,
        bio: BIO,
        lead,
      });
    assert.deepEqual(
      (body('scenes') as { leadCharacter?: { wants?: string } }).leadCharacter?.wants,
      CHARACTER.wants
    );
    assert.equal('leadCharacter' in body('prompt'), false);
    assert.equal('leadCharacter' in body('bio'), false);
  });
});
