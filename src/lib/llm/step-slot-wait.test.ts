import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import { LLM_STEP_SLOT_WAIT_MS, acquireLlmSlot, acquireLlmSlotWaiting } from './backpressure';

// The writing and planning steps wait for a free LLM slot instead of falling back as busy at once
// (2026-12-06): each passes LLM_STEP_SLOT_WAIT_MS to chatCompletion.
const waits: Array<number | undefined> = [];
mock.module('./client', {
  namedExports: {
    chatCompletion: async (request: { waitForSlotMs?: number }) => {
      waits.push(request.waitForSlotMs);
      return '';
    },
  },
});

const llm = { llmEnabled: true } as never;

describe('LLM steps wait for a free slot', () => {
  it('shot plans', async () => {
    const { writeShotDraft, sceneForShotDraft } = await import('../day/script-shots-server');
    waits.length = 0;
    const scene = sceneForShotDraft({
      id: 'int-cafe-day-1',
      heading: 'INT. CAFE - DAY',
      elements: [{ kind: 'action', text: 'Nora wipes the counter.' }],
    });
    await writeShotDraft(scene!, llm).catch(() => undefined);
    assert.deepEqual(waits, [LLM_STEP_SLOT_WAIT_MS]);
  });

  it('line suggestions and narration', async () => {
    const { suggestSpokenLine } = await import('../audio/spoken-line-server');
    waits.length = 0;
    await suggestSpokenLine({ kind: 'line', scene: 'Nora wipes the counter.' } as never, llm).catch(
      () => undefined
    );
    assert.ok(waits.length > 0);
    assert.ok(waits.every(wait => wait === LLM_STEP_SLOT_WAIT_MS));
  });

  it('line delivery', async () => {
    const { writeLineDeliveries } = await import('../film/line-delivery-server');
    waits.length = 0;
    await writeLineDeliveries([{ id: 'a', speaker: 'Nora', text: 'Morning.' }], llm).catch(
      () => undefined
    );
    assert.deepEqual(waits, [LLM_STEP_SLOT_WAIT_MS]);
  });

  it("the writer's steps (one call shared by outline, scenes, checks, notes, bible, read-through, casting)", async () => {
    const { scriptEpisodeStep } = await import('../day/script-episode-server');
    waits.length = 0;
    await scriptEpisodeStep({
      step: 'outline',
      premise: 'A cafe owner finds a letter.',
      lead: 'Nora',
      minutes: 10,
      llm: { llmEnabled: true },
    }).catch(() => undefined);
    assert.ok(waits.length > 0);
    assert.ok(waits.every(wait => wait === LLM_STEP_SLOT_WAIT_MS));
  });
});

describe('a waiting caller gets the slot when one frees', () => {
  it('waits while both slots are taken, and goes on when one is released', async () => {
    const first = acquireLlmSlot();
    const second = acquireLlmSlot();
    assert.throws(() => acquireLlmSlot(), /busy/);
    setTimeout(first, 300);
    const started = Date.now();
    const third = await acquireLlmSlotWaiting(5000);
    assert.ok(Date.now() - started >= 250);
    third();
    second();
  });
});
