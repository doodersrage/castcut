import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { nextToCheck, runIsOpen, runRendersInTab, runScriptHref, shotRunStatus } from './run-links';

/** The run on Script (Script brief item 6, 2026-12-03). */
const run = {
  id: 'r1',
  castId: 'mara',
  scriptId: 'script-1',
  label: 'Closing Time',
  state: 'running' as const,
  items: [
    { sceneId: 'a', include: true },
    { sceneId: 'b', include: true },
    { sceneId: 'c', include: true },
    { sceneId: 'd', include: true },
    { sceneId: 'x', include: false },
  ],
  current: { sceneId: 'c', at: 1 },
  outcomes: { a: 'landed' as const, b: 'failed' as const, d: 'landed' as const },
  flagged: { a: 'her outfit changed', d: 'two of her' },
};

describe('where the run is', () => {
  it('on Script, its script open, at its panel', () => {
    assert.equal(runScriptHref(run), '/script?character=mara&script=script-1#run');
    assert.equal(runScriptHref({ castId: 'mara' }, 'mateo'), '/script?character=mateo#run');
  });
  it('a run from before, rendering in a tab; a run open (going, paused, ready)', () => {
    assert.equal(runRendersInTab({ state: 'running' }), true);
    assert.equal(runRendersInTab({ state: 'running', onServer: true }), false);
    assert.equal(runRendersInTab({ state: 'paused' }), false);
    assert.equal(runIsOpen({ state: 'prepared' }), true);
    assert.equal(runIsOpen({ state: 'done' }), false);
  });
});

describe('a shot in the run', () => {
  it('its status: to check, rendering, done, failed, waiting — none when not in it', () => {
    assert.deepEqual(shotRunStatus(run, 'a'), { text: 'To check — her outfit changed', toCheck: true });
    assert.equal(shotRunStatus(run, 'b')?.text, 'Failed in the run');
    assert.equal(shotRunStatus(run, 'c')?.text, 'Rendering now in the run');
    assert.equal(shotRunStatus({ ...run, current: undefined }, 'c')?.text, 'Waiting its turn in the run');
    assert.equal(shotRunStatus(run, 'x'), null);
    assert.equal(shotRunStatus(run, 'zz'), null);
    assert.equal(shotRunStatus({ ...run, state: 'paused' as never, current: undefined }, 'c')?.text, 'In the run (paused)');
  });
  it('Next to check: the next flagged shot in the run’s order, round to the start', () => {
    assert.equal(nextToCheck(run, 'a'), 'd');
    assert.equal(nextToCheck(run, 'd'), 'a');
    assert.equal(nextToCheck({ ...run, flagged: { a: 'x' } }, 'a'), null);
    assert.equal(nextToCheck({ ...run, flagged: undefined }, 'a'), null);
  });
});
