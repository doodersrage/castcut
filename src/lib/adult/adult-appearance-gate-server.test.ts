import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';

// The vision model the request resolves to, and what the vision call does.
let model: string | undefined = 'vision-8b';
let call: () => Promise<string> = async () => '';
mock.module('../vision/model-auto', {
  namedExports: { resolveVisionModel: async () => model },
});
mock.module('../llm/client', {
  namedExports: { visionCompletion: () => call() },
});

const ask = async (llm: Record<string, unknown> = { llmEnabled: true }) => {
  const { askAdultAppearanceVision } = await import('./adult-appearance-gate-server');
  return askAdultAppearanceVision({ imageDataUrl: 'data:image/png;base64,AA==', llm: llm as never });
};
/** What the gate does with the answer, on the first take and on the stronger redo. */
const decided = async (result: Awaited<ReturnType<typeof ask>>) => {
  const { decideAdultGate } = await import('./adult-appearance-gate');
  return [false, true].map(strongTake =>
    decideAdultGate({
      visionAvailable: result.available,
      ...(result.why ? { unavailableWhy: result.why } : {}),
      reply: result.reply,
      strongTake,
    })
  );
};

describe('the adult check fails closed on every path it cannot check (2026-12-06)', () => {
  beforeEach(() => {
    model = 'vision-8b';
    call = async () => '{"answer":"yes","confidence":97,"youngestAge":30,"people":1}';
  });

  it('the LLM off: withheld at once, and says so', async () => {
    const result = await ask({ llmEnabled: false });
    assert.deepEqual([result.available, result.why], [false, 'the LLM is off']);
    for (const decision of await decided(result)) {
      assert.equal(decision.verdict, 'withhold');
      assert.equal(decision.cause, 'unchecked');
      assert.match(decision.reason, /could not run \(the LLM is off\)/);
    }
  });

  it('no vision model found (the model listing failed or had none): withheld at once', async () => {
    model = undefined;
    const result = await ask();
    assert.deepEqual([result.available, result.why], [false, 'no vision model found']);
    for (const decision of await decided(result)) {
      assert.equal(decision.verdict, 'withhold');
      assert.match(decision.reason, /no vision model found/);
    }
  });

  for (const [name, fail] of [
    ['the model failed to load', () => Promise.reject(new Error('LLM request failed (400): Failed to load model'))],
    ['the call timed out', () => Promise.reject(new Error('LLM request timed out after 120000ms'))],
    ['an empty reply', () => Promise.resolve('')],
    ['an unreadable reply', () => Promise.resolve('I think they look fine.')],
  ] as const) {
    it(`${name}: no answer — redone with the stronger age line, then withheld; never passed`, async () => {
      call = fail as () => Promise<string>;
      const result = await ask();
      assert.equal(result.available, true);
      assert.equal(result.reply, null);
      const [first, redo] = await decided(result);
      assert.equal(first!.verdict, 'requeue');
      assert.equal(redo!.verdict, 'withhold');
    });
  }

  it('a clear adult answer still passes', async () => {
    const [first] = await decided(await ask());
    assert.equal(first!.verdict, 'pass');
  });
});
