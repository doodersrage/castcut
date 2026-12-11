/**
 * Prompt recipes on the server (#134, option B): /api/recipes/run and the CLI run lint, fix and
 * compact with no page. The route lives in src/app; its tests live here so the unit runner (which
 * reads src/lib only) runs them.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { featureForPath } from '../auth/features';
import { compactPromptToLimit } from './compact-prompt';
import { fixPromptRules } from './fix';
import { RecipeStepError } from './recipe-steps';
import {
  RECIPE_QUEUE_NOT_ON_SERVER,
  runPromptRecipeOnServer,
  serverRecipeSteps,
} from './recipes-server';
import { POST } from '../../app/api/recipes/run/route';

const LONG_PROMPT = Array.from(
  { length: 120 },
  (_, index) => `a weathered brass lantern number ${index} glowing on a rain-soaked stone ledge`
).join(', ');

function post(body: unknown): Promise<Response> {
  return POST(
    new Request('http://castcut.test/api/recipes/run', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    })
  );
}

describe('runPromptRecipeOnServer', () => {
  it('runs lint, fix and compact with no fetch, as their routes would answer', async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new Error('a server recipe must not fetch');
    }) as typeof fetch;
    try {
      const result = await runPromptRecipeOnServer(LONG_PROMPT, ['lint', 'fix', 'compact'], 'sdxl');
      const fixed = fixPromptRules({ prompt: LONG_PROMPT }).prompt ?? LONG_PROMPT;
      const compacted = compactPromptToLimit(fixed, 'sdxl' as never).prompt;
      assert.equal(result.prompt, compacted);
      assert.equal(result.log.length, 3);
      assert.match(result.log[0]!, /^Lint (passed|found \d+ issues?)$/);
      assert.match(result.log[1]!, /^(Applied rule fixes|Fix: nothing to change)$/);
      assert.equal(result.log[2], 'Compacted prompt');
      assert.deepEqual(result.queued, []);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it('a step refused mid-recipe stops it with the reason and what was done before', async () => {
    await assert.rejects(
      runPromptRecipeOnServer('a red door', ['lint', 'fix', 'compact'], 'sdxl', {
        ...serverRecipeSteps,
        // A real refusal from the fix step's own function: it gets a blank prompt.
        fix: () => serverRecipeSteps.fix('   ', 'sdxl'),
      }),
      (error: unknown) => {
        assert.ok(error instanceof RecipeStepError);
        assert.equal(error.message, 'Fix failed: Prompt is required.');
        assert.equal(error.prompt, 'a red door');
        assert.equal(error.log.length, 1);
        return true;
      }
    );
  });

  it('the queue step is refused on the server and says why', async () => {
    await assert.rejects(
      runPromptRecipeOnServer('a red door', ['queue'], 'sdxl'),
      (error: unknown) =>
        error instanceof RecipeStepError &&
        error.message === `Queue failed: ${RECIPE_QUEUE_NOT_ON_SERVER}`
    );
  });

  it('an unknown model is normalised, never passed on as given', async () => {
    let seen = '';
    await runPromptRecipeOnServer('a red door', ['compact'], 'http://evil.invalid/ckpt', {
      ...serverRecipeSteps,
      compact: async (prompt, model) => ((seen = model), { prompt }),
    });
    assert.notEqual(seen, 'http://evil.invalid/ckpt');
    assert.ok(seen.length > 0);
  });

  it('never imports the page recipe code (browser storage, the Gallery poller, the page queue)', () => {
    const source = fs.readFileSync(path.join(process.cwd(), 'src/lib/prompt/recipes-server.ts'), 'utf8');
    assert.doesNotMatch(source, /from '\.\/recipes'/);
    assert.doesNotMatch(source, /browser-storage|comfyui-gallery|queue-request/);
  });
});

describe('POST /api/recipes/run', () => {
  it('runs lint → fix → compact and answers 200 with the prompt and log', async () => {
    const response = await post({ prompt: LONG_PROMPT, steps: ['lint', 'fix', 'compact'], model: 'sdxl' });
    assert.equal(response.status, 200);
    const body = (await response.json()) as { prompt: string; log: string[]; queued: unknown[] };
    assert.equal(body.log.length, 3);
    assert.equal(body.log[2], 'Compacted prompt');
    assert.ok(body.prompt.length < LONG_PROMPT.length);
    assert.deepEqual(body.queued, []);
  });

  it("takes the CLI's old { id } steps", async () => {
    const response = await post({ prompt: 'a red door', steps: [{ id: 'lint' }] });
    assert.equal(response.status, 200);
  });

  it('refuses a bad body with 400 and the reason, before any step runs', async () => {
    for (const [body, reason] of [
      ['not json', /JSON body/],
      [{ steps: ['lint'] }, /prompt is required/],
      [{ prompt: '   ', steps: ['lint'] }, /prompt is required/],
      [{ prompt: 'x'.repeat(20_001), steps: ['lint'] }, /too long/],
      [{ prompt: 'a red door' }, /steps must be/],
      [{ prompt: 'a red door', steps: ['lint', 'format'] }, /Unknown recipe step "format"/],
    ] as const) {
      const response = await post(body);
      assert.equal(response.status, 400, JSON.stringify(body).slice(0, 60));
      assert.match(((await response.json()) as { error: string }).error, reason);
    }
  });

  it('a recipe with a queue step is refused (501) before any step runs', async () => {
    const response = await post({ prompt: 'a red door', steps: ['lint', 'queue'] });
    assert.equal(response.status, 501);
    const body = (await response.json()) as { error: string; log?: unknown };
    assert.equal(body.error, RECIPE_QUEUE_NOT_ON_SERVER);
    assert.equal(body.log, undefined);
  });

  it('is gated by the llm-api feature, like lint, fix and compact', () => {
    assert.equal(featureForPath('/api/recipes/run'), 'llm-api');
    assert.equal(featureForPath('/api/recipes/run'), featureForPath('/api/fix'));
  });
});
