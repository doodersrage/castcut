/**
 * A Story still's prompt as its writer makes it, up to the graph that is sent: do its words say that
 * nudity was asked for (adult/clothed-words.ts)?
 */
import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

import { asksForNudity } from '../adult/clothed-words';

/** The language model's answer; null: it doesn't answer. */
let reply: string | null = null;
mock.module('../llm/client', {
  namedExports: {
    chatCompletion: async () => {
      if (reply === null) throw new Error('no answer');
      return reply;
    },
    isLlmEnabled: () => true,
  },
});

const ENGINES = ['qwen-rapid-aio-edit', 'qwen-image-edit-2511-lightning-8', 'qwen-image-2.1-edit'];
const SITUATION = {
  id: 's1',
  title: 'Heat at the door',
  blurb: 'Two adults in a doorway, jackets coming off, close enough to kiss.',
};
async function sentGraphText(content: string, engine: string) {
  const { generateRoleplayPrompt } = await import('../specialized/roleplay-generator');
  const { storyStillPromptSource } = await import('./roleplay');
  const { withStoryAdultAges } = await import('./adult-ages');
  const { prepareQueuePrompts } = await import('../queue/prompt-prep');
  const { adultGraphPositiveText } = await import('../adult/adult-check-needed');
  const written = await generateRoleplayPrompt({
    personaId: 'custom',
    bio: { name: 'Pemble', look: 'dark hair', personality: 'Quiet.', catchphrase: 'Steep first.' },
    model: engine,
    content,
    hasReferenceImage: true,
    detail: 'balanced',
    llm: { llmEnabled: true, allowTemplateFallback: true },
    situation: SITUATION,
  } as never);
  const source = storyStillPromptSource({
    llmPrompt: written.prompt,
    blurb: SITUATION.blurb,
    title: SITUATION.title,
    adult: true,
  });
  const { positive } = await prepareQueuePrompts({
    model: engine,
    positive: withStoryAdultAges(source, { content: content as never, manLead: false, people: 2 }),
    tool: 'roleplay',
  });
  return adultGraphPositiveText({
    '1': { class_type: 'CLIPTextEncode', inputs: { text: positive } },
    '2': { class_type: 'CLIPTextEncode', inputs: { text: 'blurry' } },
    '3': {
      class_type: 'KSampler',
      inputs: { positive: ['1', 0], negative: ['2', 0], latent_image: ['4', 0], seed: 1 },
    },
  });
}

const CLOSING = {
  sultry: 'erotic undress, bare skin, sultry low-key lighting, sexual pose',
  raunchy: 'crude sexual gag, explicit wardrobe fail, raunchy comedy lighting',
} as const;

describe('a sultry or raunchy still, in the graph that is sent', () => {
  for (const content of ['sultry', 'raunchy'] as const) {
    for (const engine of ENGINES) {
      it(`${content} on ${engine}, the app writes it: its closing words arrive and count`, async () => {
        reply = null;
        const text = await sentGraphText(content, engine);
        assert.ok(text.includes(CLOSING[content]), text);
        assert.equal(asksForNudity(text), true);
      });
      it(`${content} on ${engine}, the language model writes it: its own words count`, async () => {
        // Its prompt is sent as it wrote it, without the closing words.
        reply = 'Pemble sits on the bed, her bare vulva in warm lamp light, a sultry look at the door.';
        const named = await sentGraphText(content, engine);
        assert.equal(named.includes(CLOSING[content]), false);
        assert.equal(asksForNudity(named), true);
        reply = 'Pemble leans in the doorway in black lingerie, a sultry look, her jacket off one shoulder.';
        const clothed = await sentGraphText(content, engine);
        assert.match(clothed, /lingerie/);
        assert.equal(asksForNudity(clothed), false);
      });
    }
  }
});
