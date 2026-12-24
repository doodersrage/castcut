import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { POST } from '../../app/api/roleplay/route';
import { buildCastBiblePicturePrompt } from '../character/bible-picture';
import { COMFY_IMAGE_MODELS, formatPromptForModel } from '../comfy-models';

const LOOK = 'a red coat, gold-rim glasses, a satchel';

/** Story's own request, with the language model off. */
async function still(body: Record<string, unknown>): Promise<string> {
  const response = await POST(
    new Request('http://localhost/api/roleplay', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'prompt',
        detail: 'balanced',
        tone: 'cozy',
        content: 'clean',
        bio: { name: 'Wren', look: LOOK, personality: 'dry' },
        situation: { id: 's', title: 'The harbour', blurb: 'Wren leans on a railing.' },
        story: [],
        llmEnabled: false,
        ...body,
      }),
    }) as never
  );
  assert.equal(response.status, 200);
  return ((await response.json()) as { prompt: string }).prompt;
}

describe('the built-in still prompt, with no language model (#651)', () => {
  it('keeps a short look and the scene on every model', async () => {
    for (const { id } of COMFY_IMAGE_MODELS) {
      const prompt = await still({ model: id });
      for (const words of ['red coat', 'gold-rim glasses', 'satchel', 'leans on a railing']) {
        assert.ok(prompt.includes(words), `${id}: ${words} in "${prompt}"`);
      }
      const withPhoto = await still({ model: id, hasReferenceImage: true });
      assert.ok(withPhoto.includes('leans on a railing'), `${id}, photo: "${withPhoto}"`);
    }
  });

  it("the Cast page's bible picture keeps the look on every model", () => {
    const picture = buildCastBiblePicturePrompt({ name: 'Wren', bibleLook: LOOK, adult: false });
    for (const { id } of COMFY_IMAGE_MODELS) {
      const prompt = formatPromptForModel(picture, id, '', 'positive');
      assert.ok(prompt.includes('red coat'), `${id}: "${prompt}"`);
    }
  });
});
