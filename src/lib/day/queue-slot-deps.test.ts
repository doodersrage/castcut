import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

/**
 * Guard: every `shared.*` and `toolSettings.*` property read by `runDayTake` must be listed in
 * `queueSlot`'s useCallback dependency array, without pulling in the whole objects (which would
 * re-run the redo/quality/adult-gate effects on unrelated settings changes).
 */
describe('queueSlot dependency array covers runDayTake reads', () => {
  const core = readFileSync('src/hooks/day-planner/useDayPlannerToolOrchestrationCore.ts', 'utf8');
  const take = readFileSync('src/hooks/day-planner/day-take-run.ts', 'utf8');

  const start = core.indexOf('  const queueSlot = useCallback(');
  assert.ok(start !== -1, 'queueSlot useCallback not found');
  const end = core.indexOf('    ]\n  );', start);
  assert.ok(end !== -1, 'queueSlot closing not found');
  const block = core.slice(start, end + 6);
  const depsStart = block.lastIndexOf('    [');
  assert.ok(depsStart !== -1, 'queueSlot deps array not found');
  const depsText = block.slice(depsStart);

  it('includes every shared.* field read by day-take-run.ts', () => {
    const used = [...new Set([...take.matchAll(/\bshared\.([a-zA-Z0-9_]+)/g)].map(m => m[1]))].sort();
    const deps = new Set([...depsText.matchAll(/\bshared\.([a-zA-Z0-9_]+)/g)].map(m => m[1]));
    const missing = used.filter(name => !deps.has(name));
    assert.deepEqual(missing, []);
  });

  it('includes every toolSettings.* field read by day-take-run.ts (including stillsAreWide)', () => {
    const used = new Set([...take.matchAll(/\btoolSettings\.([a-zA-Z0-9_]+)/g)].map(m => m[1]));
    if (take.includes('stillsAreWide(toolSettings)')) used.add('wideStills');
    const deps = new Set([...depsText.matchAll(/\btoolSettings\.([a-zA-Z0-9_]+)/g)].map(m => m[1]));
    const missing = [...used].sort().filter(name => !deps.has(name));
    assert.deepEqual(missing, []);
  });
});
