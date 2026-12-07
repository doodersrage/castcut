import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

// The LLM server's model list: failing, then answering.
let listing: () => Promise<unknown> = async () => ({ ok: false, entries: [] });
let listed = 0;
mock.module('../llm/models', {
  namedExports: {
    listRemoteLlmModels: () => {
      listed += 1;
      return listing();
    },
  },
});

describe('detectVisionModel', () => {
  it('never remembers "none found": the next ask lists again (the adult gate, 2026-12-06)', async () => {
    const { detectVisionModel, clearVisionModelCacheForTests } = await import('./model-auto');
    clearVisionModelCacheForTests();
    listing = () => Promise.reject(new Error('ECONNREFUSED'));
    assert.equal(await detectVisionModel(), undefined);
    listing = async () => ({ ok: false, entries: [] });
    assert.equal(await detectVisionModel(), undefined);
    assert.equal(listed, 2, 'asked again, not cached');
    // The server answers now: found at once, then kept a while.
    listing = async () => ({ ok: true, entries: [{ id: 'qwen3-vl-8b', kind: 'vision' }] });
    assert.equal(await detectVisionModel(), 'qwen3-vl-8b');
    assert.equal(await detectVisionModel(), 'qwen3-vl-8b');
    assert.equal(listed, 3, 'a found model is cached');
  });
});
