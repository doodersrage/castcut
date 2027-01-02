/**
 * #1124: Importing tool-quality-recipes before settings/cache (as /video does) used to throw
 * ReferenceError: Cannot access 'SUGGESTED_TOOL_QUALITY_RECIPES' before initialization because
 * cache.ts called mergeToolQualityRecipes(undefined) at module load time.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

describe('Video page module initialization order (#1124)', () => {
  it('imports tool-quality-recipes before settings/cache without TDZ ReferenceError', async () => {
    const recipes = await import('../app/tool-quality-recipes');
    const cache = await import('./cache');
    assert.ok(Array.isArray(recipes.SUGGESTED_TOOL_QUALITY_RECIPES));
    assert.ok(recipes.SUGGESTED_TOOL_QUALITY_RECIPES.length > 0);
    assert.ok(Array.isArray(cache.DEFAULT_SHARED_SETTINGS.toolQualityRecipes));
    assert.ok(cache.DEFAULT_SHARED_SETTINGS.toolQualityRecipes.length > 0);
  });

  it('the recipes are an ordinary field: one list, and it can be set (#1124)', async () => {
    const { DEFAULT_SHARED_SETTINGS: shared } = await import('./cache');
    assert.equal(shared.toolQualityRecipes, shared.toolQualityRecipes);
    const copy = { ...shared };
    const before = shared.toolQualityRecipes;
    Object.assign(shared, { toolQualityRecipes: [] });
    assert.deepEqual(shared.toolQualityRecipes, []);
    Object.assign(shared, copy);
    assert.equal(shared.toolQualityRecipes, before);
  });
});
