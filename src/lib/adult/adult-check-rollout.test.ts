/**
 * The one-time pass over adult marks from before the server's record (a data change, its own
 * release): what it plans for each kind of mark, the dry run that writes nothing, the pass, and
 * the way back.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { planAdultCheckRollout, type RolloutOwnerInput } from './adult-check-rollout';
import { closeStudioDb, getStudioDb } from '../sqlite/studio-db';
import { upsertGalleryEntries } from '../sqlite/gallery';
import { writeKv } from '../sqlite/kv';
import * as held from '../sqlite/adult-held';
import * as records from '../sqlite/adult-check-records';
import * as store from '../sqlite/adult-check-rollout-store';
import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery-entry';

const SHA = 'a'.repeat(64);
const file = (name: string) => [{ filename: name, subfolder: '', type: 'output' }];
const passed = (id: string, extra: Record<string, unknown> = {}) =>
  ({
    id,
    promptId: `p-${id}`,
    prompt: 'a portrait',
    comfyUrl: '',
    status: 'completed',
    queuedAt: 1,
    images: file(`${id}.png`),
    adultCheck: { state: 'passed', at: 10, ...extra },
  }) as ComfyGalleryEntry;

describe('the rollout plan', () => {
  const owner: RolloutOwnerInput = {
    owner: 'global',
    entries: [
      passed('sealed', { sha256: SHA }),
      passed('changed'),
      passed('unsealed'),
      passed('missing'),
      { id: 'plain', images: file('plain.png') },
    ],
    register: {
      wait: { s: 'pending', k: [], t: 5 },
      gone: { s: 'withheld', k: [], t: 5 },
      'clip:f:0123456789abcdef': { s: 'pending', k: [], t: 5 },
    },
    seals: {
      sealed: { c: 'sealed', h: SHA },
      changed: { c: 'changed', h: 'b'.repeat(64) },
      missing: { c: 'missing' },
    },
  };

  it('keeps sealed unchanged passes; holds and re-checks changed, unsealed and missing ones', () => {
    const { counts, actions } = planAdultCheckRollout([owner]);
    assert.equal(counts.keptPasses, 1);
    assert.equal(counts.recheckChanged, 1);
    assert.equal(counts.recheckUnsealed, 1);
    assert.equal(counts.recheckMissing, 1);
    assert.equal(counts.heldQueued, 1);
    assert.equal(counts.heldNoAddress, 1);
    assert.equal(counts.withheldKept, 1);
    assert.equal(counts.serverDecided, 1);
    assert.equal(counts.unmarked, 1);
    assert.deepEqual(
      actions.filter(action => action.kind === 'keep-pass').map(action => action.entryId),
      ['sealed']
    );
  });

  it('"Re-check page-reported passes too" (off by default) re-checks the sealed ones as well', () => {
    assert.equal(planAdultCheckRollout([owner]).counts.recheckBySetting, 0);
    const { counts } = planAdultCheckRollout([owner], { recheckPagePasses: true });
    assert.equal(counts.keptPasses, 0);
    assert.equal(counts.recheckBySetting, 1);
  });

  it('a second run looks only at marks newer than the last one', () => {
    const { counts } = planAdultCheckRollout([owner], { since: 20 });
    assert.equal(counts.keptPasses + counts.recheckChanged + counts.heldQueued, 0);
    assert.equal(counts.skippedOld, 7);
  });
});

describe('the pass on a database', () => {
  const previousDataDir = process.env.PROMPT_DATA_DIR;
  let tempDir = '';
  beforeEach(() => {
    closeStudioDb();
    held.resetAdultHeldRegisterCache();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-adult-rollout-'));
    process.env.PROMPT_DATA_DIR = tempDir;
    upsertGalleryEntries('', [passed('sealed', { sha256: SHA }), passed('unsealed')]);
    writeKv('global', 'adult-seals', { v: 1, entries: { sealed: { c: 'sealed', h: SHA, t: 1 } }, missing: {} });
  });
  afterEach(() => {
    closeStudioDb();
    held.resetAdultHeldRegisterCache();
    if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = previousDataDir;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('the dry run, on a read-only copy, writes nothing', () => {
    getStudioDb();
    closeStudioDb();
    const before = fs.readFileSync(path.join(tempDir, 'studio.sqlite'));
    const db = new DatabaseSync(path.join(tempDir, 'studio.sqlite'), { readOnly: true });
    try {
      const plan = store.planRolloutFor(db);
      assert.equal(plan.counts.keptPasses, 1);
      assert.equal(plan.counts.recheckUnsealed, 1);
      assert.equal(plan.recheckPagePasses, false);
    } finally {
      db.close();
    }
    assert.deepEqual(fs.readFileSync(path.join(tempDir, 'studio.sqlite')), before);
  });

  it('the pass holds what it re-checks and queues it; the way back removes exactly its holds', () => {
    // A hold the page made, which the way back must not touch.
    upsertGalleryEntries('', [{ ...passed('other'), adultCheck: { state: 'pending', sweep: true, at: 1 } }]);
    const counts = store.applyAdultCheckRollout({ now: 100 });
    assert.equal(counts.keptPasses, 1);
    const index = held.adultHeldIndexForUser('');
    assert.equal(index.state({ url: '/api/comfyui/view?filename=unsealed.png&subfolder=&type=output' }), 'pending');
    assert.equal(index.state({ url: '/api/comfyui/view?filename=sealed.png&subfolder=&type=output' }), null);
    const kept = records.readAdultCheckRow(SHA)!;
    assert.equal(kept.age?.verdict, 'pass');
    assert.equal(kept.age?.source, 'page-reported');
    assert.equal(kept.age?.by.instance, 'rollout');
    assert.ok(records.readAdultCheckQueue().some(item => item.entryId === 'unsealed'));
    assert.equal(store.readAdultCheckRolloutState()?.done, true);
    const { removed } = store.undoAdultCheckRollout();
    assert.equal(removed, 1);
    held.resetAdultHeldRegisterCache();
    const after = held.adultHeldIndexForUser('');
    assert.equal(after.state({ url: '/api/comfyui/view?filename=unsealed.png&subfolder=&type=output' }), null);
    assert.equal(after.state({ entryId: 'other' }), 'pending');
    assert.equal(store.readAdultCheckRolloutState(), null);
  });

  it('a kept pass never overwrites the server’s own result for that content', () => {
    records.recordAdultAge(SHA, { verdict: 'withhold', reason: 'not clearly adult' });
    store.applyAdultCheckRollout({ now: 100 });
    assert.equal(records.readAdultCheckRow(SHA)?.age?.verdict, 'withhold');
  });
});
