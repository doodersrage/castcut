import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

// The compact step's own function, stubbed to refuse: a step that fails mid-recipe on the server.
mock.module('./compact-prompt', {
  namedExports: {
    compactPromptToLimit: () => {
      throw new Error('the model has no length limit');
    },
  },
});

// #134: /api/recipes/run answers a failed step with 422, the step's reason, and what was done.
describe('POST /api/recipes/run: a step fails part-way', async () => {
  const { POST } = await import('../../app/api/recipes/run/route');

  it('answers 422 with the step, its reason, and the prompt and log before it', async () => {
    const response = await POST(
      new Request('http://castcut.test/api/recipes/run', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: 'a red door', steps: ['lint', 'compact', 'fix'] }),
      })
    );
    assert.equal(response.status, 422);
    const body = (await response.json()) as {
      error: string;
      step: string;
      prompt: string;
      log: string[];
    };
    assert.equal(body.error, 'Compact failed: the model has no length limit');
    assert.equal(body.step, 'compact');
    assert.equal(body.prompt, 'a red door');
    assert.equal(body.log.length, 1);
    assert.match(body.log[0]!, /^Lint /);
  });
});
