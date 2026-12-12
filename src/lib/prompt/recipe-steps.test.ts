import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  MAX_RECIPE_STEPS,
  normalizeRecipeSteps,
  RecipeStepError,
  runRecipeSteps,
  type RecipeStepRunners,
} from './recipe-steps';

function runners(overrides: Partial<RecipeStepRunners> = {}): RecipeStepRunners {
  return {
    lint: async () => ({ issues: [] }),
    fix: async () => ({}),
    compact: async () => ({}),
    queue: async () => ({ promptId: 'p-1' }),
    ...overrides,
  };
}

// #134: the page and the server share one step loop, so a recipe reads the same either way.
describe('runRecipeSteps (shared by page and server)', () => {
  it('threads the prompt through each step and logs each one', async () => {
    const seen: string[] = [];
    const result = await runRecipeSteps(
      'start',
      ['lint', 'fix', 'compact', 'queue'],
      'sdxl',
      runners({
        lint: async prompt => (seen.push(`lint:${prompt}`), { issues: [{}] }),
        fix: async prompt => (seen.push(`fix:${prompt}`), { prompt: 'fixed' }),
        compact: async prompt => (seen.push(`compact:${prompt}`), { prompt: 'fixed' }),
        queue: async prompt => (seen.push(`queue:${prompt}`), { promptId: 'job-9' }),
      })
    );
    assert.deepEqual(seen, ['lint:start', 'fix:start', 'compact:fixed', 'queue:fixed']);
    assert.deepEqual(result, {
      prompt: 'fixed',
      log: ['Lint found 1 issue', 'Applied rule fixes', 'Compact: already short enough', 'Queued to ComfyUI'],
      queued: [{ promptId: 'job-9' }],
    });
  });

  it('a held queue step is logged, not counted as queued', async () => {
    const result = await runRecipeSteps('x', ['queue'], 'sdxl', runners({ queue: async () => ({ held: true }) }));
    assert.deepEqual(result.log, ['Held Best until ComfyUI queue is idle']);
    assert.deepEqual(result.queued, []);
  });

  it('a failed step stops the recipe, names the step, and keeps what was done before it', async () => {
    let compacted = false;
    await assert.rejects(
      runRecipeSteps(
        'start',
        ['fix', 'lint', 'compact'],
        'sdxl',
        runners({
          fix: async () => ({ prompt: 'fixed' }),
          lint: async () => {
            throw new Error('the checker is down');
          },
          compact: async () => ((compacted = true), {}),
        })
      ),
      (error: unknown) => {
        assert.ok(error instanceof RecipeStepError);
        assert.equal(error.message, 'Lint failed: the checker is down');
        assert.equal(error.step, 'lint');
        assert.equal(error.prompt, 'fixed');
        assert.deepEqual(error.log, ['Applied rule fixes']);
        return true;
      }
    );
    assert.equal(compacted, false);
  });

  it("a queue step that fails is 'Queue failed: <reason>', never 'Queued'", async () => {
    await assert.rejects(
      runRecipeSteps('x', ['queue'], 'sdxl', runners({ queue: async () => { throw new Error('ComfyUI is not reachable'); } })),
      /Queue failed: ComfyUI is not reachable$/
    );
  });

  it("'generate' (stored type only) stops the recipe instead of being skipped", async () => {
    await assert.rejects(
      runRecipeSteps('x', ['generate'], 'sdxl', runners()),
      /Generate is not a step recipes can run/
    );
  });
});

describe('normalizeRecipeSteps (untrusted JSON)', () => {
  it('takes names or { id } objects (what the CLI sent before #134)', () => {
    assert.deepEqual(normalizeRecipeSteps(['lint', { id: 'Fix' }, ' compact ']), {
      ok: true,
      steps: ['lint', 'fix', 'compact'],
    });
  });

  it('refuses an empty list, an unknown step, generate, and too many steps', () => {
    assert.equal(normalizeRecipeSteps([]).ok, false);
    assert.equal(normalizeRecipeSteps('lint').ok, false);
    const unknown = normalizeRecipeSteps(['lint', 'format']);
    assert.ok(!unknown.ok && /Unknown recipe step "format"/.test(unknown.error));
    assert.equal(normalizeRecipeSteps(['generate']).ok, false);
    assert.equal(normalizeRecipeSteps([{ id: 3 }]).ok, false);
    assert.equal(normalizeRecipeSteps(Array(MAX_RECIPE_STEPS + 1).fill('lint')).ok, false);
    assert.equal(normalizeRecipeSteps(Array(MAX_RECIPE_STEPS).fill('lint')).ok, true);
  });
});
