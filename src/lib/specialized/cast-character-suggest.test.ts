import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

const prompts: string[] = [];
const chatCompletion = mock.fn(async (input: { messages: Array<{ content: string }> }) => {
  prompts.push(input.messages.map(message => message.content).join('\n'));
  return JSON.stringify({ personality: 'Warm and loud.', wants: 'A quiet year.' });
});
mock.module('../llm/client', { namedExports: { chatCompletion, isLlmEnabled: () => false } });

const OPTIONS = {
  characterName: 'Wren',
  model: 'any-model',
  detail: 'balanced' as const,
  llm: { llmEnabled: true, allowTemplateFallback: false },
};

/** Who they are, Suggest: a Cast with no bible has nowhere to keep a personality. */
describe('generateCastCharacter: the personality', () => {
  it('is asked for by default, and not asked for or returned with no bible', async () => {
    const { generateCastCharacter } = await import('./roleplay-generator');
    const withBible = await generateCastCharacter(OPTIONS);
    assert.match(prompts.at(-1)!, /\{"personality":"","sampleLines"/);
    assert.match(prompts.at(-1)!, /- personality: two or three/);
    assert.equal(withBible.character.personality, 'Warm and loud.');

    const without = await generateCastCharacter({ ...OPTIONS, askPersonality: false });
    assert.doesNotMatch(prompts.at(-1)!, /personality/i);
    assert.match(prompts.at(-1)!, /\{"sampleLines"/);
    assert.deepEqual(without, { character: { wants: 'A quiet year.' }, provider: 'llm' });
  });
});
