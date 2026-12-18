/**
 * The delivery check's reading of a shot's writing when the vision model can't load
 * (delivery-check-server.ts shotTextReader): tried again only after ComfyUI was really freed.
 */
import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
const LLM = { llmEnabled: true, llmVisionModel: 'a-vision-model' } as never;

async function reader(freed: boolean[]) {
  const { shotTextReader } = await import('./delivery-check-server');
  const did: string[] = [];
  const read = await shotTextReader(LLM, {
    vision: (async () => {
      did.push('ask');
      throw new Error('Failed to load model');
    }) as never,
    free: async () => {
      did.push('free');
      return freed.shift() ?? false;
    },
    wait: async ms => void did.push(`wait ${ms}`),
  });
  assert.ok(read);
  return { read: () => read('data:image/jpeg;base64,AA=='), did };
}

describe('a shot’s writing when the vision model can’t load', () => {
  it('ComfyUI freed: waits for it, asks once more, and never frees again', async () => {
    const { read, did } = await reader([true]);
    assert.equal(await read(), null);
    assert.deepEqual(did, ['ask', 'free', 'wait 4000', 'ask']);
    assert.equal(await read(), null);
    assert.deepEqual(did.slice(4), ['ask']);
  });

  it('not freed: left unread at once, and the next shot may ask for it again', async () => {
    const { read, did } = await reader([false, true]);
    assert.equal(await read(), null);
    assert.deepEqual(did, ['ask', 'free']);
    assert.equal(await read(), null);
    assert.deepEqual(did.slice(2), ['ask', 'free', 'wait 4000', 'ask']);
  });
});
