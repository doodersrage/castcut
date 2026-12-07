import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createScene,
  sceneFromServerRun,
  sceneRevOf,
  sceneRevised,
  sceneShotFingerprint,
  sceneWorkingBaseOf,
  sceneWorkingPatch,
  serverRunWriteBack,
  serverScenePatch,
  upsertScene,
  type SavedScene,
  type SceneToolCache,
} from './scenes';

/**
 * Scene revision design, step 4 (2026-12-07): a server run's updates. The user's rule, as for
 * every write-back: the copy ahead — keep it; the copy stale — keep the Scene; both changed —
 * show both and let me choose, never a silent pick. A take landing never looks like an edit. On
 * the server, the run's own working copy against its Scene (serverRunWriteBack); on the page,
 * the Scene the run sent against the page's copy (sceneFromServerRun / serverScenePatch), its
 * base the shot the run last sent (RunPatch.sceneBase).
 */
const CAST = 'mara';
const start: SavedScene = {
  ...createScene({
    castId: CAST,
    id: 's1',
    name: 'Kitchen',
    slot: {
      id: 'morning',
      label: 'Morning',
      location: 'kitchen',
      sceneHints: 'pours coffee',
      line: 'Coffee first.',
    } as never,
    mood: { dayMood: 'everyday' },
    now: 1000,
  }),
  rev: 3,
};
const other = createScene({
  castId: CAST,
  id: 's2',
  name: 'Window',
  slot: { id: 'evening', label: 'Evening', location: 'window', sceneHints: 'tea' } as never,
  now: 1000,
});
const withLine = (scene: SavedScene, line: string, now = 2000): SavedScene =>
  sceneRevised(scene, { ...scene, slot: { ...scene.slot, line }, updatedAt: now });
const withBeat = (scene: SavedScene, sceneHints: string, now = 2000): SavedScene =>
  sceneRevised(scene, { ...scene, slot: { ...scene.slot, sceneHints }, updatedAt: now });
const withTake = (scene: SavedScene, id: string, now = 2500): SavedScene =>
  sceneRevised(scene, {
    ...scene,
    takes: [...scene.takes, { id, promptId: id, imageUrl: `/${id}.png`, at: now }],
    keptTakeId: id,
    updatedAt: now,
  });

describe('the server run writes back its own working copy (serverRunWriteBack)', () => {
  // The run's copy, as run-take-server puts it in: openScenePatch → sceneWorkingPatch.
  const runTool = (scene: SavedScene, extra: Partial<SceneToolCache> = {}): SceneToolCache =>
    ({
      scenes: [scene, other],
      ...sceneWorkingPatch(scene),
      ...extra,
    }) as SceneToolCache;
  const landed = (slotId: string): Partial<SceneToolCache> => ({
    stills: [
      { slotId, promptId: 'job-1', imageUrl: '/job-1.png', status: 'completed' },
    ] as SceneToolCache['stills'],
  });

  it('a take landing is not an edit: filed, the shot and its fingerprint unchanged', () => {
    const tool = runTool(start, landed('morning'));
    const after = serverRunWriteBack(tool, 3000);
    const scene = after.scenes!.find(entry => entry.id === 's1')!;
    assert.deepEqual(
      scene.takes.map(take => take.id),
      ['job-1']
    );
    assert.equal(sceneShotFingerprint(scene), sceneShotFingerprint(start));
    assert.equal(sceneRevOf(scene), 4, 'one revision on for the take');
    assert.deepEqual(after.workingBase, sceneWorkingBaseOf(scene), 'the card’s base moved on');
  });

  it('copy ahead (the take filled a beat, cleared a line): recorded, one revision on', () => {
    const tool = runTool(start, {
      ...landed('morning'),
      slots: [{ ...start.slot, sceneHints: 'pours coffee by the window', line: '' }],
    });
    const scene = serverRunWriteBack(tool, 3000).scenes!.find(entry => entry.id === 's1')!;
    assert.equal(scene.slot.sceneHints, 'pours coffee by the window');
    assert.equal(scene.takes.length, 1);
    assert.equal(sceneRevOf(scene), 4);
  });

  it('copy stale (its Scene moved on since it was put in): the Scene keeps its shot, takes filed', () => {
    const put = sceneWorkingPatch(start);
    const moved = withLine(start, 'Tea, actually.');
    const tool = { scenes: [moved, other], ...put, ...landed('morning') } as SceneToolCache;
    const after = serverRunWriteBack(tool, 3000);
    const scene = after.scenes!.find(entry => entry.id === 's1')!;
    assert.equal(scene.slot.line, 'Tea, actually.');
    assert.equal(scene.takes.length, 1);
    assert.equal(sceneSlotLine(after), 'Tea, actually.', 'the Scene’s shot back on the card');
  });

  it('both changed: nothing written over the Scene — the copy waits as its pending edit', () => {
    const put = sceneWorkingPatch(start);
    const moved = withLine(start, 'Tea, actually.');
    const tool = {
      scenes: [moved, other],
      ...put,
      slots: [{ ...start.slot, line: 'Coffee, then work.' }],
    } as SceneToolCache;
    const scene = serverRunWriteBack(tool, 3000).scenes!.find(entry => entry.id === 's1')!;
    assert.equal(scene.slot.line, 'Tea, actually.');
    assert.equal(scene.pendingEdit?.slot.line, 'Coffee, then work.');
  });

  it('old data (no base record, no revision): the copy recorded as before', () => {
    const { rev: _rev, ...old } = start;
    const { workingBase: _base, ...put } = sceneWorkingPatch(old as SavedScene);
    const tool = {
      scenes: [old, other],
      ...put,
      slots: [{ ...start.slot, line: 'Coffee, then work.' }],
    } as SceneToolCache;
    const scene = serverRunWriteBack(tool, 3000).scenes!.find(entry => entry.id === 's1')!;
    assert.equal(scene.slot.line, 'Coffee, then work.');
    assert.equal(scene.pendingEdit, undefined);
  });

  it('nothing changed: the same state back', () => {
    const tool = runTool(start);
    assert.equal(serverRunWriteBack(tool, 3000), tool);
  });
});

function sceneSlotLine(tool: Partial<SceneToolCache>): string | undefined {
  return (tool.slots?.[0] as { line?: string } | undefined)?.line;
}

describe('the page applies the Scene a run sent (sceneFromServerRun)', () => {
  // The run started from `start`; it sent nothing of it yet: its base is `start`'s shot.
  const base = sceneWorkingBaseOf(start);

  it('a take landing is not an edit: the page’s copy unchanged in shot, the take lands', () => {
    const server = withTake(start, 'job-1');
    const merged = sceneFromServerRun(start, server, base);
    assert.equal(merged.decision, 'none');
    assert.deepEqual(merged.scene, server);
  });

  it('copy ahead (you changed the line while it rendered): your line stays, the take lands', () => {
    const page = withLine(start, 'Tea, actually.');
    const server = withTake(start, 'job-1');
    const merged = sceneFromServerRun(page, server, base);
    assert.equal(merged.decision, 'record');
    assert.equal(merged.scene.slot.line, 'Tea, actually.');
    assert.equal(merged.scene.keptTakeId, 'job-1');
    assert.equal(merged.scene.pendingEdit, undefined);
    const saved = upsertScene([page], merged.scene)[0]!;
    assert.ok(sceneRevOf(saved) > sceneRevOf(page), 'one revision on the page');
  });

  it('copy stale (only the run changed the shot): the run’s shot is taken', () => {
    const server = withTake(withBeat(start, 'pours coffee by the window'), 'job-1');
    const merged = sceneFromServerRun(start, server, base);
    assert.equal(merged.decision, 'stale');
    assert.equal(merged.scene.slot.sceneHints, 'pours coffee by the window');
  });

  it('both changed: the run’s shot saved, yours waits for the chooser — never a silent pick', () => {
    const page = withLine(start, 'Tea, actually.');
    const server = withTake(withLine(start, ''), 'job-1');
    const merged = sceneFromServerRun(page, server, base, { from: 'script', now: 4000 });
    assert.equal(merged.decision, 'conflict');
    assert.equal(merged.scene.slot.line ?? "", "");
    assert.equal(merged.scene.keptTakeId, 'job-1', 'the take still lands');
    assert.equal(merged.scene.pendingEdit?.slot.line, 'Tea, actually.');
    assert.equal(merged.scene.pendingEdit?.from, 'script');
    assert.equal(merged.scene.pendingEdit?.baseRev, sceneRevOf(start));
  });

  it('the base moves on with what was sent: your edit after a run’s change is ahead, not a clash', () => {
    const first = withTake(withBeat(start, 'pours coffee by the window'), 'job-1');
    const page = sceneFromServerRun(start, first, base).scene;
    const edited = withLine(page, 'Tea, actually.');
    const second = withTake(first, 'job-2');
    const merged = sceneFromServerRun(edited, second, sceneWorkingBaseOf(first));
    assert.equal(merged.decision, 'record');
    assert.equal(merged.scene.slot.line, 'Tea, actually.');
    assert.equal(merged.scene.slot.sceneHints, 'pours coffee by the window');
    assert.equal(merged.scene.keptTakeId, 'job-2');
  });

  it('the page’s pending edit is its own: the run’s copy never brings one back or drops it', () => {
    const waiting = {
      slot: { ...start.slot, line: 'Mine.' },
      baseRev: 3,
      at: 1500,
      from: 'shot' as const,
    };
    const server = withTake({ ...start, pendingEdit: waiting }, 'job-1');
    assert.equal(sceneFromServerRun(start, server, base).scene.pendingEdit, undefined);
    const page = { ...start, pendingEdit: waiting };
    assert.deepEqual(
      sceneFromServerRun(page, withTake(start, 'job-1'), base).scene.pendingEdit,
      waiting
    );
  });

  it('both changed while another edit already waits: yours kept as a shot beside it', () => {
    const waiting = {
      slot: { ...start.slot, line: 'From the Short.' },
      baseRev: 3,
      at: 1500,
      from: 'short' as const,
    };
    const page = { ...withLine(start, 'Tea, actually.'), pendingEdit: waiting };
    const server = withTake(withLine(start, ''), 'job-1');
    const merged = sceneFromServerRun(page, server, base, { now: 4000 });
    assert.equal(merged.decision, 'conflict');
    assert.deepEqual(merged.scene.pendingEdit, waiting);
    assert.equal(merged.extra?.slot.line, 'Tea, actually.');
    assert.match(merged.extra?.name ?? '', /other version/);
  });

  it('old data: a patch with no base (sent before revisions) takes the run’s Scene, as before', () => {
    const page = withLine(start, 'Tea, actually.');
    const server = withTake(start, 'job-1');
    const merged = sceneFromServerRun(page, server, undefined);
    assert.equal(merged.decision, 'unknown');
    assert.equal(merged.scene.slot.line, 'Coffee first.');
  });

  it('old data: Scenes with no revision read the same way (revision 0)', () => {
    const { rev: _rev, ...old } = start;
    const page = withLine(old as SavedScene, 'Tea, actually.');
    const server = withTake(old as SavedScene, 'job-1');
    const merged = sceneFromServerRun(page, server, sceneWorkingBaseOf(old as SavedScene));
    assert.equal(merged.decision, 'record');
    assert.equal(merged.scene.slot.line, 'Tea, actually.');
  });

  it('a Scene the page doesn’t have: the run’s, as it is', () => {
    const server = withTake(start, 'job-1');
    assert.equal(sceneFromServerRun(undefined, server, base).scene, server);
  });
});

describe('the open Scene’s card (serverScenePatch)', () => {
  const base = sceneWorkingBaseOf(start);
  const card = (scene: SavedScene, extra: Partial<SceneToolCache> = {}): Partial<SceneToolCache> => ({
    ...sceneWorkingPatch(scene),
    ...extra,
  });

  it('a take landing on the open Scene: the card shows it, its shot as it was', () => {
    const server = withTake(start, 'job-1');
    const applied = serverScenePatch(card(start), [start, other], server, base);
    assert.equal(applied.decision, 'none');
    assert.equal(applied.working?.stills?.[0]?.promptId, 'job-1');
    assert.equal(sceneSlotLine(applied.working!), 'Coffee first.');
    const saved = applied.scenes.find(scene => scene.id === 's1')!;
    assert.deepEqual(applied.working?.workingBase, sceneWorkingBaseOf(saved));
  });

  it('the run changed the shot and the card is not being edited: the card takes it', () => {
    const server = withTake(withBeat(start, 'pours coffee by the window'), 'job-1');
    const applied = serverScenePatch(card(start), [start], server, base);
    assert.equal(applied.decision, 'stale');
    assert.equal(
      (applied.working?.slots?.[0] as { sceneHints?: string }).sceneHints,
      'pours coffee by the window'
    );
  });

  it('a line being edited on the card (not yet written back) is never replaced; the take lands', () => {
    const server = withTake(withLine(start, ''), 'job-1');
    const editing = card(start, { slots: [{ ...start.slot, line: 'Tea, act' } as never] });
    const applied = serverScenePatch(editing, [start], server, base);
    assert.equal(applied.working?.slots, undefined, 'the card keeps its shot');
    assert.equal(applied.working?.workingBase, undefined, 'and its base, for the next write-back');
    assert.equal(applied.working?.stills?.[0]?.promptId, 'job-1');
  });

  it('a clash: the card stays yours, the chooser has both', () => {
    const page = withLine(start, 'Tea, actually.');
    const server = withTake(withLine(start, ''), 'job-1');
    const applied = serverScenePatch(card(page), [page], server, sceneWorkingBaseOf(start));
    assert.equal(applied.decision, 'conflict');
    assert.equal(applied.working?.slots, undefined);
    assert.equal(applied.working?.dayMood, undefined);
    const saved = applied.scenes[0]!;
    assert.equal(saved.pendingEdit?.slot.line, 'Tea, actually.');
    assert.equal(saved.keptTakeId, 'job-1');
  });

  it('another Scene than the open one: no card fields', () => {
    const server = withTake(other, 'job-1');
    const applied = serverScenePatch(card(start), [start, other], server, sceneWorkingBaseOf(other));
    assert.equal(applied.working, null);
    assert.equal(applied.scenes.find(scene => scene.id === 's2')?.keptTakeId, 'job-1');
  });

  it('old data: a card with no base record takes the run’s shot, as before', () => {
    const server = withTake(withLine(start, ''), 'job-1');
    const { workingBase: _base, ...noBase } = card(start, {
      slots: [{ ...start.slot, line: 'Tea, act' } as never],
    });
    const applied = serverScenePatch(noBase, [start], server, undefined);
    assert.equal(applied.decision, 'unknown');
    assert.equal(sceneSlotLine(applied.working!) ?? "", "");
  });
});

describe('a default filled in is no edit (sceneShotFingerprint)', () => {
  it('no intimate mix recorded reads as Mixed: a run that fills it in changed nothing', () => {
    const filled = { ...start, intimateMix: 'mixed' as const };
    assert.equal(sceneShotFingerprint(filled), sceneShotFingerprint(start));
    assert.notEqual(
      sceneShotFingerprint({ ...start, intimateMix: 'solo' as const }),
      sceneShotFingerprint(start)
    );
    const page = withLine(start, 'Tea, actually.');
    const server = withTake(filled, 'job-1');
    assert.equal(sceneFromServerRun(page, server, sceneWorkingBaseOf(start)).decision, 'record');
  });
});
