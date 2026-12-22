/**
 * A script's wardrobe plan kept through (Outfit brief item 2, slice 1): this release doesn't read
 * `wardrobePlan`, and every route a script travels keeps it exactly as it came — at any size — so
 * a script saved here keeps the plan a newer release stored (design note §2.6).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { closeStudioDb } from '../sqlite/studio-db';
import {
  archivedSceneScripts,
  readSceneScript,
  readSceneScripts,
  writeSceneScript,
} from '../sqlite/scene-scripts';
import {
  mergeSceneScriptStores,
  normalizeSceneScriptStore,
  sceneScriptChanges,
  withScriptsPatch,
} from './scene-script-store';
import { restoreArchivedSceneScript } from './scene-script-store-client';
import {
  normalizeSavedScript,
  readScriptArchive,
  renameScriptPatch,
  scriptArchiveText,
  setScriptShotsPatch,
} from './scene-scripts';

/** A plan as slice 2 would store it. */
const plan = {
  v: 1,
  sceneDays: { 'int-kitchen-morning': 1 },
  cells: [{ castId: 'cast-mara', day: 1, block: 'day', outfit: { kitId: 'kit-jeans' } }],
  scenes: [{ sceneId: 'int-kitchen-morning', castId: 'cast-mara', outfit: { lookId: 'look-2' } }],
  updatedAt: 5,
};
/** Over 48 KB as JSON: kept whole, never trimmed. */
const bigPlan = {
  v: 1,
  cells: Array.from({ length: 900 }, (_, at) => ({
    castId: `cast-${at % 6}`,
    day: 1 + (at % 150),
    block: at % 2 ? 'day' : 'evening',
    outfit: { kitId: `outfit-kit-number-${at}`, words: 'her father’s long grey coat, buttoned' },
  })),
  updatedAt: 9,
};
/** One a newer release wrote with another shape: kept as it is. */
const v2Plan = { v: 2, whatever: [1, 'two', { three: null }] };

const script = (wardrobePlan: unknown, updatedAt = 10) => ({
  id: 'script-plan',
  castId: 'cast-mara',
  name: 'Three days',
  source: 'INT. KITCHEN - MORNING\n\nMara pours coffee.\n',
  createdAt: 1,
  updatedAt,
  wardrobePlan,
});
const bytes = (value: unknown) => JSON.stringify(value);
/** Through JSON, as a browser store, a request body or a database row carries it. */
const wire = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

describe('a script’s wardrobe plan, kept through (slice 1)', () => {
  it('normalise keeps it byte for byte, of any shape and size, and adds none', () => {
    assert.ok(bytes(bigPlan).length > 48 * 1024);
    for (const value of [plan, bigPlan, v2Plan, 'odd', 0, null]) {
      const read = normalizeSavedScript(wire(script(value)));
      assert.equal(bytes(read?.wardrobePlan), bytes(value));
      // Read again (a second load): still the same.
      assert.equal(bytes(normalizeSavedScript(wire(read))?.wardrobePlan), bytes(value));
    }
    // A script with no plan gets none (byte for byte as before).
    const { wardrobePlan: _none, ...old } = script(undefined);
    const read = normalizeSavedScript(old)!;
    assert.equal('wardrobePlan' in read, false);
  });

  it('kept through edits made here (a rename, new shots)', () => {
    const cache = { scripts: [normalizeSavedScript(wire(script(bigPlan)))!] };
    const renamed = renameScriptPatch(cache, 'script-plan', 'Renamed', 20)!;
    assert.equal(bytes(renamed.scripts![0]!.wardrobePlan), bytes(bigPlan));
    const shot = renameScriptPatch(
      { scripts: renamed.scripts },
      'script-plan',
      'Again',
      21
    )!;
    const withShots = setScriptShotsPatch({ scripts: shot.scripts }, 'script-plan', [], 22)!;
    assert.equal(bytes(withShots.scripts![0]!.wardrobePlan), bytes(bigPlan));
  });

  describe('on the server', () => {
    const previousDataDir = process.env.PROMPT_DATA_DIR;
    let tempDir = '';
    beforeEach(() => {
      closeStudioDb();
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-wardrobe-keep-'));
      process.env.PROMPT_DATA_DIR = tempDir;
    });
    afterEach(() => {
      mock.restoreAll();
      closeStudioDb();
      if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
      else process.env.PROMPT_DATA_DIR = previousDataDir;
      fs.rmSync(tempDir, { recursive: true, force: true });
    });

    it('page store → server → reload: an edit sent, kept by the server, read back', () => {
      // The page's store, as the browser keeps it, with the plan a newer release wrote.
      const before = normalizeSceneScriptStore(wire({ scripts: [script(bigPlan)], removedAt: {} }));
      const after = withScriptsPatch(
        before,
        renameScriptPatch({ scripts: before.scripts }, 'script-plan', 'Renamed', 30)!
      );
      const { put } = sceneScriptChanges(before, after);
      assert.equal(put.length, 1);
      // The request body, as the server reads it.
      const answer = writeSceneScript('global', wire({ script: put[0] }).script);
      assert.ok(answer && 'script' in answer);
      // Another page load pulls the server's list (the GET answer) into its store.
      const reloaded = normalizeSceneScriptStore(wire(readSceneScripts('global')));
      assert.equal(reloaded.scripts[0]!.name, 'Renamed');
      assert.equal(bytes(reloaded.scripts[0]!.wardrobePlan), bytes(bigPlan));
    });

    it('archive → restore: kept on the server off the list, and back whole', async () => {
      const kept = normalizeSavedScript(wire(script(plan)))!;
      // What Archive sends (scene-script-store-client.ts archiveSceneScript).
      writeSceneScript('global', wire({ ...kept, archivedAt: 40, updatedAt: 40 }));
      assert.equal(readSceneScripts('global').scripts.length, 0);
      assert.equal(archivedSceneScripts('global').length, 1);
      // Restore reads it whole from the server (GET ?id=).
      mock.method(globalThis, 'fetch', async () =>
        Response.json({ script: wire(readSceneScript('global', 'script-plan')) })
      );
      const restored = await restoreArchivedSceneScript('script-plan', 50);
      assert.ok(restored);
      assert.equal(restored.archivedAt, undefined);
      assert.equal(bytes(restored.wardrobePlan), bytes(plan));
    });
  });

  it('export → import: Save as a file, then Import a script', () => {
    const kept = normalizeSavedScript(wire(script(v2Plan)))!;
    const back = readScriptArchive(scriptArchiveText(kept), 'cast-mara', 60);
    assert.ok(back);
    assert.equal(bytes(back.wardrobePlan), bytes(v2Plan));
    // Imported to another Cast: still kept.
    assert.equal(
      bytes(readScriptArchive(scriptArchiveText(kept), 'cast-other', 60)?.wardrobePlan),
      bytes(v2Plan)
    );
  });

  it('the cross-device merge: the newer copy wins with its plan; an older copy with none loses', () => {
    const withPlan = normalizeSceneScriptStore(wire({ scripts: [script(bigPlan, 20)] }));
    const { wardrobePlan: _none, ...plain } = script(undefined, 10);
    const older = normalizeSceneScriptStore(wire({ scripts: [plain] }));
    for (const merged of [
      mergeSceneScriptStores(withPlan, older),
      mergeSceneScriptStores(older, withPlan),
    ]) {
      assert.equal(bytes(merged.scripts[0]!.wardrobePlan), bytes(bigPlan));
    }
    // An edit on the other device (newer, made from a copy that had the plan) keeps it too.
    const edited = withScriptsPatch(
      withPlan,
      renameScriptPatch({ scripts: withPlan.scripts }, 'script-plan', 'There', 30)!
    );
    const merged = mergeSceneScriptStores(withPlan, wire(edited));
    assert.equal(merged.scripts[0]!.name, 'There');
    assert.equal(bytes(merged.scripts[0]!.wardrobePlan), bytes(bigPlan));
  });
});
