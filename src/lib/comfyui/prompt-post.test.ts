import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildComfyPromptPostBody } from './client';

describe('buildComfyPromptPostBody', () => {
  const prompt = { '1': { class_type: 'SaveImage', inputs: {} } };

  it('embeds the graph in extra_pnginfo for PNG replay', () => {
    const body = buildComfyPromptPostBody({ prompt, clientId: 'client-1' });
    assert.equal(body.client_id, 'client-1');
    assert.equal(body.prompt, prompt);
    assert.equal(body.extra_data.extra_pnginfo.workflow, prompt);
    assert.equal(body.front, undefined);
  });

  it('sets front only when requested', () => {
    const body = buildComfyPromptPostBody({ prompt, clientId: 'client-1', front: true });
    assert.equal(body.front, true);
  });

  it('carries the id the app gives the job, and none when it gives none', () => {
    const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
    assert.equal(buildComfyPromptPostBody({ prompt, clientId: 'c', promptId: id }).prompt_id, id);
    assert.equal('prompt_id' in buildComfyPromptPostBody({ prompt, clientId: 'c' }), false);
  });
});
