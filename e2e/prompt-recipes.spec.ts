import { test, expect, type Request } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { gotoStable, pageMain } from './helpers/navigation';

test.beforeEach(async ({ page }) => {
  await ensureAuthenticated(page);
});

// #134: the Run button runs a recipe's steps in the page (page-relative /api URLs, the page's
// ComfyUI client). /api/recipes/run runs lint, fix and compact on the server (tested below).
/** Save a lint → fix → compact recipe in Settings → Advanced (no ComfyUI step). */
async function saveTidyRecipe(page: import('@playwright/test').Page) {
  await gotoStable(page, '/settings?tab=advanced');
  const main = pageMain(page);
  // The recipe name box is the panel's own; its chips and list sit beside it.
  const section = main
    .locator('section')
    .filter({ has: page.getByPlaceholder('Recipe name') })
    .last();
  await expect(section.getByPlaceholder('Recipe name')).toBeVisible({ timeout: 60_000 });

  // Lint → fix → compact only: no ComfyUI here.
  await section.getByRole('button', { name: /^queue$/i }).click();
  await section.getByRole('button', { name: /^compact$/i }).click();
  // Typed before hydration, the name is wiped: fill until Save takes it.
  const save = section.getByRole('button', { name: 'Save recipe' });
  await expect(async () => {
    await section.getByPlaceholder('Recipe name').fill('Tidy e2e');
    await expect(save).toBeEnabled({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await save.click();
  await expect(section.getByText('Saved recipe “Tidy e2e”.')).toBeVisible();
  return section;
}

function watchRecipeRoute(page: import('@playwright/test').Page): Request[] {
  const recipeRuns: Request[] = [];
  page.on('request', request => {
    if (request.url().includes('/api/recipes/run')) recipeRuns.push(request);
  });
  return recipeRuns;
}

function stepsAnswered(page: import('@playwright/test').Page) {
  return Promise.all(
    ['/api/lint', '/api/fix', '/api/compact'].map(route =>
      page.waitForResponse(response => response.url().endsWith(route) && response.ok())
    )
  );
}

test('settings: a prompt recipe runs its steps from the page', async ({ page }) => {
  const recipeRuns = watchRecipeRoute(page);
  const section = await saveTidyRecipe(page);

  await section.getByPlaceholder('Sample prompt to test a recipe…').fill(
    'a woman standing in a sunlit kitchen, soft light, 35mm photo'
  );
  const steps = stepsAnswered(page);
  const row = section.getByRole('listitem').filter({ hasText: 'Tidy e2e' });
  await row.getByRole('button', { name: 'Run' }).click();
  await steps;
  const status = section.getByRole('status').filter({ hasText: /Lint/ });
  await expect(status).toContainText(/Lint (passed|found \d+ issues?)/, { timeout: 30_000 });
  await expect(status).toContainText(/Applied rule fixes|Fix: nothing to change/);
  await expect(status).toContainText(/Compacted prompt|Compact: already short enough/);
  expect(recipeRuns).toHaveLength(0);
});

// The recipe buttons under a prompt result (Recipes & shootout) are shown only in the classic
// Prompt Studio layout: in Castcut the workspace is never 'full', so the result's actions stay
// compact and the panel isn't on the page. Those buttons are held to the same in-page run by the
// source check in src/lib/prompt/recipes.test.ts.

// #134 option B: the server runs lint → fix → compact (the CLI's recipes-run posts here). A
// recipe with a queue step is refused before any step runs: the queue step is page-only for now.
test('server: /api/recipes/run runs lint, fix and compact, and refuses a queue step', async ({
  page,
}) => {
  const run = await page.request.post('/api/recipes/run', {
    data: {
      prompt: 'a woman standing in a sunlit kitchen, soft light, 35mm photo',
      steps: ['lint', 'fix', 'compact'],
      model: 'sdxl',
    },
  });
  expect(run.status()).toBe(200);
  const body = (await run.json()) as { prompt: string; log: string[]; queued: unknown[] };
  expect(body.prompt.length).toBeGreaterThan(0);
  expect(body.log).toHaveLength(3);
  expect(body.log[0]).toMatch(/^Lint (passed|found \d+ issues?)$/);
  expect(body.log[1]).toMatch(/^(Applied rule fixes|Fix: nothing to change)$/);
  expect(body.log[2]).toMatch(/^(Compacted prompt|Compact: already short enough)$/);
  expect(body.queued).toEqual([]);

  const queue = await page.request.post('/api/recipes/run', {
    data: { prompt: 'a red door', steps: ['lint', 'queue'] },
  });
  expect(queue.status()).toBe(501);
  expect(((await queue.json()) as { error: string }).error).toMatch(/queue step is not available/);

  const bad = await page.request.post('/api/recipes/run', {
    data: { prompt: 'a red door', steps: ['format'] },
  });
  expect(bad.status()).toBe(400);
});
