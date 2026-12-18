import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

const replies: string[] = [];
const chatCompletion = mock.fn(async () => replies.shift() ?? '');
mock.module('../llm/client', { namedExports: { chatCompletion, isLlmEnabled: () => false } });

const llm = { llmEnabled: true, allowTemplateFallback: true };

describe('Story bible writer', () => {
  it('a complete answer is the LLM bible', async () => {
    const { generateRoleplayBio } = await import('./roleplay-generator');
    replies.push(
      JSON.stringify({ name: 'Wren', look: 'ink coat', personality: 'Dry and loyal.' })
    );
    const result = await generateRoleplayBio({ characterName: 'Wren', llm } as never);
    assert.equal(result.provider, 'llm');
    assert.equal(result.bio.look, 'ink coat');
  });

  it('an answer missing a field is the built-in bible, and says so', async () => {
    const { generateRoleplayBio } = await import('./roleplay-generator');
    // The local writer often drops a field: the built-in text came back labelled as the LLM's,
    // so the Cast page saved the same template bible on every rewrite.
    replies.push(JSON.stringify({ name: 'Wren', look: 'ink coat' }));
    const result = await generateRoleplayBio({ characterName: 'Wren', llm } as never);
    assert.equal(result.provider, 'template');
  });
});
