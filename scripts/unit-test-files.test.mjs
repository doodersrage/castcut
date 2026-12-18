import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  collectUnitTestFiles,
  findUncollectedTestFiles,
  isUnitTestFile,
} from './unit-test-files.mjs';

const ROOT = new URL('..', import.meta.url).pathname;

describe('unit test collection (issue #338)', () => {
  it('runs a test wherever it sits, in any script flavour', () => {
    for (const path of [
      'src/lib/day/scenes.test.ts',
      'src/hooks/useAuth.test.ts',
      'src/components/Thing.test.tsx',
      'src/app/api/x/route.test.ts',
      'scripts/e2e-comfyui-guard.test.mjs',
      'scripts/tool.test.mts',
      'desktop/scripts/targets.test.mjs',
      'e2e/helpers/read-retry.unit.ts',
    ]) {
      assert.equal(isUnitTestFile(path), true, path);
    }
  });

  it("leaves Playwright's specs under e2e/ to Playwright, and plain files alone", () => {
    for (const path of [
      'e2e/scene.spec.ts',
      'e2e/sub/thing.test.ts',
      'src/lib/film/test-film.ts',
      'src/lib/comfyui/upload-kind-test-helper.ts',
      'e2e/helpers/spec-time-reporter.ts',
    ]) {
      assert.equal(isUnitTestFile(path), false, path);
    }
  });

  it('flags a file named like a test that nothing would run', () => {
    const files = ['src/lib/a.test.ts', 'src/hooks/b.spec.ts', 'e2e/c.spec.ts', 'src/lib/d.ts'];
    assert.deepEqual(collectUnitTestFiles(ROOT, files), ['src/lib/a.test.ts']);
    assert.deepEqual(findUncollectedTestFiles(ROOT, files), ['src/hooks/b.spec.ts']);
  });

  it('leaves no test file in this repository out', () => {
    assert.deepEqual(findUncollectedTestFiles(ROOT), []);
  });

  it('runs the tests outside src/lib that used to be skipped', () => {
    const collected = new Set(collectUnitTestFiles(ROOT));
    for (const path of [
      'src/hooks/useAuth.test.ts',
      'src/hooks/useGalleryDisplayPlan.test.ts',
      'src/hooks/gallery/useGalleryGridKeys.test.ts',
      'src/hooks/prompt-result/queue-single-params.test.ts',
      'src/hooks/prompt-result/queue-single-inputs.test.ts',
      'scripts/unit-test-files.test.mjs',
    ]) {
      assert.ok(collected.has(path), path);
    }
  });
});
