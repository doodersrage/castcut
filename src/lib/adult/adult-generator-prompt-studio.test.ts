/**
 * Prompt Studio is built from this code and keeps its Adult generator (docs/architecture-
 * boundaries.md): built as that app, the links, the batch's target and the route are all there.
 */
import assert from 'node:assert/strict';
import { it, mock } from 'node:test';

process.env.NEXT_PUBLIC_APP_PROFILE = 'classic';
process.env.PROMPT_NSFW_GENERATOR_ENABLED = 'true';
mock.module('server-only', { defaultExport: {}, namedExports: {} });
mock.module('../specialized/nsfw-generator', {
  namedExports: { generateNsfwPrompt: async () => ({ prompt: 'A woman by the window.' }) },
});

it('Prompt Studio still has the Adult generator', async () => {
  const nav = await import('./nsfw-generator-nav');
  const { NSFW_GENERATOR_MANIFEST } = await import('./nsfw-generator-plugin');
  const { navLinksFromInstalledPlugins } = await import('../plugin/manifest');
  const batch = await import('../batch/scheduled-batch');
  const { recipesForTool, mergeToolQualityRecipes } = await import('../app/tool-quality-recipes');
  const { POST } = await import('@/app/api/nsfw-generate/route');
  assert.deepEqual(nav.nsfwGeneratorNavLinks(true), [nav.NSFW_GENERATOR_NAV_LINK]);
  assert.deepEqual(nav.nsfwGeneratorNavLinks(false), []);
  assert.equal(navLinksFromInstalledPlugins([NSFW_GENERATOR_MANIFEST]).length, 1);
  assert.equal(batch.scheduledBatchTargets().at(-1)?.id, 'nsfw-generator');
  assert.equal(batch.isRemovedBatchTarget('nsfw-generator'), false);
  const recipes = mergeToolQualityRecipes(undefined);
  assert.equal(recipesForTool(recipes).length, recipes.length);
  const response = await POST(
    new Request('http://localhost/api/nsfw-generate', { method: 'POST', body: '{}' })
  );
  assert.deepEqual(await response.json(), { prompt: 'A woman by the window.' });
});
