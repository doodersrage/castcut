/** The transfer scan route with a stand-in language model: what it asks for, and what it writes. */
import assert from 'node:assert/strict';
import { before, beforeEach, describe, it, mock } from 'node:test';

const KITCHEN = {
  people: [{ who: 'woman', hair: 'short black hair', clothes: { top: 'red sweater' } }],
  place: 'white kitchen',
};
const BEACH = {
  people: [{ who: 'man', looks: 'white beard', clothes: { outer: 'green rain jacket' } }],
  place: 'sandy beach',
};
const picture = (name: string) => `data:image/png;base64,${Buffer.from(name).toString('base64')}`;

let POST: (request: Request) => Promise<Response>;
let asked: Array<{ image: string; system: string }> = [];
let written = 0;
let sees: Record<string, string>;
let says: () => Promise<string>;

before(async () => {
  mock.module('server-only', { defaultExport: {}, namedExports: {} });
  process.env.LLM_ENABLED = 'true';
  process.env.LLM_VISION_MODEL = 'stand-in';
  const real = await import('../../../../lib/llm/client');
  const { default: _none, ...named } = real as typeof real & { default?: unknown };
  mock.module('../../../../lib/llm/client', {
    namedExports: {
      ...named,
      visionCompletion: async (call: { imageDataUrl: string; systemPrompt: string }) => {
        asked.push({ image: call.imageDataUrl, system: call.systemPrompt });
        return sees[call.imageDataUrl]!;
      },
      chatCompletion: async () => {
        written += 1;
        return says();
      },
    },
  });
  ({ POST } = (await import('./route')) as never);
});
beforeEach(() => {
  asked = [];
  written = 0;
  sees = {
    [picture('one')]: JSON.stringify(KITCHEN),
    [picture('two')]: `Here it is:\n${JSON.stringify(BEACH)}`,
  };
  says = async () => {
    throw new Error('no text model');
  };
});

async function scan(body: object) {
  const response = await POST(
    new Request('http://localhost/api/compose/transfer-scan', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  );
  const data = (await response.json()) as {
    prompt?: string;
    unnamed?: number[];
    parts?: unknown[];
    error?: string;
  };
  return { status: response.status, ...data };
}
const images = [
  { index: 1, image: picture('one') },
  { index: 2, image: picture('two') },
];

describe('POST /api/compose/transfer-scan', () => {
  it('asks every picture for its people, clothes and place, and names them without a text model', async () => {
    const { prompt } = await scan({ images, recipe: 'outfit-from-2' });
    assert.equal(
      prompt,
      'Keep the woman from Image 1: the same face, hair, pose and place. Replace the red sweater with the clothes from Image 2: the green rain jacket.'
    );
    assert.equal(asked.length, 2);
    for (const { system } of asked) assert.match(system, /who:[\s\S]*clothes[\s\S]*place:/);
    assert.equal(written, 0);
  });

  it('reads only what it has not been told, and completes the person’s words', async () => {
    const { parts } = await scan({ images, recipe: 'outfit-from-2' });
    asked = [];
    const again = await scan({
      images: [],
      known: parts,
      instruction: 'Put her on the beach from Image 2.',
    });
    assert.equal(asked.length, 0);
    assert.equal(
      again.prompt,
      'Put her on the beach from Image 2. Replace the white kitchen with the place from Image 2: the sandy beach. The man from Image 2 is not in the photo.'
    );
  });

  it('asks the text model only for words it does not know; no answer is reported, not guessed', async () => {
    const instruction = 'Make her look like Image 2';
    const failed = await scan({ images, instruction });
    assert.equal(failed.prompt, instruction);
    assert.deepEqual(failed.unnamed, [2]);
    says = async () => '{"2":["clothes"]}';
    const answered = await scan({ images, instruction });
    assert.deepEqual(answered.unnamed, []);
    assert.match(answered.prompt!, /^Make her look like Image 2\. Replace the red sweater with/);
  });

  it('refuses a picture over the size limit, and asks nothing', async () => {
    const large = { index: 2, image: `data:image/png;base64,${'A'.repeat(12_000_000)}` };
    const { status, error } = await scan({ images: [images[0], large], recipe: 'outfit-from-2' });
    assert.deepEqual([status, error], [400, 'Image payload is too large.']);
    assert.equal(asked.length, 0);
  });

  it('tries a picture once more, then says which one it could not read', async () => {
    sees[picture('two')] = 'I see a beach.';
    const { status, error } = await scan({ images, recipe: 'outfit-from-2' });
    assert.equal(status, 400);
    assert.match(error!, /Image 2/);
    assert.equal(asked.filter(entry => entry.image === picture('two')).length, 2);
  });
});
