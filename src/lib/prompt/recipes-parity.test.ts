/**
 * #134: a recipe run in the page and one run on the server give the same prompt and log. The
 * page's steps go to the real step routes (fetch stubbed to call their handlers in-process).
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { POST as lintRoute } from '../../app/api/lint/route';
import { POST as fixRoute } from '../../app/api/fix/route';
import { POST as compactRoute } from '../../app/api/compact/route';
import { runPromptRecipeSteps } from './recipes';
import { runPromptRecipeOnServer, serverRecipeSteps } from './recipes-server';

const ROUTES: Record<string, (request: Request) => Promise<Response>> = {
  '/api/lint': lintRoute,
  '/api/fix': fixRoute,
  '/api/compact': compactRoute,
};

const LONG_PROMPT = Array.from(
  { length: 120 },
  (_, index) => `a weathered brass lantern number ${index} glowing on a rain-soaked stone ledge`
).join(', ');

describe('page and server recipes agree (#134)', () => {
  const realFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const route = ROUTES[String(input)];
      if (!route) throw new Error(`unexpected fetch ${String(input)}`);
      return route(new Request(`http://castcut.test${String(input)}`, init));
    }) as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  for (const prompt of [LONG_PROMPT, 'a red door, soft light']) {
    it(`same prompt and log for lint → fix → compact (${prompt.length} chars)`, async () => {
      const steps = ['lint', 'fix', 'compact'] as const;
      const page = await runPromptRecipeSteps(prompt, [...steps], 'sdxl');
      const server = await runPromptRecipeOnServer(prompt, [...steps], 'sdxl');
      assert.equal(server.prompt, page.prompt);
      assert.deepEqual(server.log, page.log);
    });
  }

  it('the same refusal: a step given a blank prompt', async () => {
    // The page's fix step posts it to /api/fix; the server's calls fixPromptRules' route rule.
    const page = await runPromptRecipeSteps('   ', ['fix'], 'sdxl').catch((e: Error) => e.message);
    const server = await runPromptRecipeOnServer('   ', ['fix'], 'sdxl', serverRecipeSteps).catch(
      (e: Error) => e.message
    );
    assert.equal(page, 'Fix failed: Prompt is required.');
    assert.equal(server, page);
  });
});
