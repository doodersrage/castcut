/**
 * The server-clip back-fill, its pure part (clip-backfill.ts): which clips a run made (not its
 * starting snapshot's), already filed ones skipped, on a take or replaced; the record (ids only
 * added); the checks as filed (kept ones copied, the rest marked not checked); the notice.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CLIP_BACKFILL_UNCHECKED_DETAIL,
  backfillClipTake,
  backfillPlayChecks,
  backfillRecheckKinds,
  backfillUncheckedKinds,
  clipBackfillNotice,
  clipBackfillAdultUndo,
  clipBackfillReadSince,
  clipBackfillUndoPlan,
  clipOutputFromUrl,
  mergeClipBackfillRecord,
  normalizeClipBackfillRecord,
  withClipBackfillLinks,
  serverClipCandidates,
  type BackfillRunSource,
} from './clip-backfill';

const view = (name: string) =>
  `/api/comfyui/view?filename=${name}.mp4&subfolder=&type=output&comfyUrl=http%3A%2F%2Fcomfy.test`;

const take = (id: string, clip?: string, extra: Record<string, unknown> = {}) => ({
  id: `take-${id}`,
  promptId: `still-${id}`,
  imageUrl: `/still-${id}.png`,
  ...(clip ? { clipPromptId: clip, clipUrl: view(clip) } : {}),
  at: 1,
  ...extra,
});

const scene = (id: string, takes: unknown[], line = '') => ({
  id,
  name: `Shot ${id}`,
  slot: { id: `slot-${id}`, line },
  takes,
});

/** A run that started with clip-old on scene a, and made clip-a1, clip-b1 (then clip-b2). */
function runSource(): BackfillRunSource {
  return {
    runId: 'run-1',
    bundle: {
      page: { sceneTool: { scenes: [scene('a', [take('a', 'clip-old')])] } },
    },
    patches: [
      { at: 100, patch: { run: {}, scene: scene('a', [take('a', 'clip-a1')], 'Hello there.') } },
      { at: 200, patch: { run: {}, scene: scene('b', [take('b', 'clip-b1')]) } },
      { at: 300, patch: { run: {}, scene: scene('b', [take('b', 'clip-b2')]) } },
    ],
    state: {
      sceneTool: {
        run: { id: 'run-1', castId: 'cast-1', updatedAt: 400 },
        scenes: [scene('a', [take('a', 'clip-a1')], 'Hello there.'), scene('b', [take('b', 'clip-b2')])],
      },
      checks: { 'clip-b1': { clipTalks: true, clipTalksAt: 1.5, at: 7 } },
    },
  };
}

describe('server clip candidates', () => {
  it('lists the clips the run made, not those in its starting snapshot, oldest first', () => {
    const list = serverClipCandidates({
      runs: [runSource()],
      filedJobIds: new Set(),
      savedScenes: null,
    });
    assert.deepEqual(
      list.map(item => item.jobId),
      ['clip-a1', 'clip-b1', 'clip-b2']
    );
    const first = list[0]!;
    assert.equal(first.runId, 'run-1');
    assert.equal(first.castId, 'cast-1');
    assert.equal(first.stillPromptId, 'still-a');
    assert.equal(first.at, 100, 'when it landed: the patch that first held it');
    assert.equal(first.line, 'Hello there.');
    assert.deepEqual(first.images, [{ filename: 'clip-a1.mp4', subfolder: '', type: 'output' }]);
    assert.equal(first.comfyUrl, 'http://comfy.test');
    assert.equal(first.onTake, null, 'no saved Scenes to read');
    assert.deepEqual(list[1]!.checks, { clipTalks: true, clipTalksAt: 1.5 });
  });

  it('skips clips already in the Gallery (or in the record) by job id', () => {
    const list = serverClipCandidates({
      runs: [runSource()],
      filedJobIds: new Set(['clip-a1', 'clip-b2']),
      savedScenes: null,
    });
    assert.deepEqual(
      list.map(item => item.jobId),
      ['clip-b1']
    );
  });

  it('says which are still a take’s clip and which were replaced, from the saved Scenes', () => {
    const list = serverClipCandidates({
      runs: [runSource()],
      filedJobIds: new Set(),
      stillEntryIdOf: id => (id === 'still-b' ? 'entry-still-b' : undefined),
      savedScenes: [scene('a', [take('a', 'clip-a1')]), scene('b', [take('b', 'clip-b2')])],
    });
    const byId = Object.fromEntries(list.map(item => [item.jobId, item]));
    assert.equal(byId['clip-a1']!.onTake, true);
    assert.equal(byId['clip-b1']!.onTake, false, 'its take holds clip-b2 now');
    assert.equal(byId['clip-b2']!.onTake, true);
    assert.equal(byId['clip-b1']!.stillEntryId, 'entry-still-b');
  });

  it('reads one run only once per job id, and a clip set aside on its take too', () => {
    const source = runSource();
    const other: BackfillRunSource = {
      runId: 'run-2',
      bundle: null,
      patches: [],
      state: {
        sceneTool: {
          scenes: [
            scene('c', [
              take('c', undefined, {
                rejectedClip: { clipUrl: view('clip-c1'), clipPromptId: 'clip-c1', reason: 'talked' },
              }),
              take('a', 'clip-a1'),
            ]),
          ],
        },
      },
      updatedAt: 50,
    };
    const list = serverClipCandidates({
      runs: [source, other],
      filedJobIds: new Set(),
      savedScenes: null,
    });
    assert.deepEqual(
      list.map(item => `${item.runId}:${item.jobId}`),
      ['run-2:clip-c1', 'run-1:clip-a1', 'run-1:clip-b1', 'run-1:clip-b2']
    );
  });

  it('leaves out a clip whose address names no file', () => {
    assert.equal(clipOutputFromUrl('/api/comfyui/view?subfolder=x'), null);
    assert.equal(clipOutputFromUrl('/api/comfyui/view?filename=../a.mp4'), null);
  });
});

describe('the back-fill record', () => {
  it('reads an empty, malformed or older record', () => {
    assert.deepEqual(normalizeClipBackfillRecord(null, 5), { v: 1, at: 5, ids: [], entryIds: [] });
    assert.deepEqual(
      normalizeClipBackfillRecord(
        { v: 1, at: 2, ids: ['a', 'a', 3, ''], entryIds: 'x', watch: { r: -1, s: 4.7 }, done: 'y' },
        5
      ),
      { v: 1, at: 2, ids: ['a'], entryIds: [], watch: { s: 4 } }
    );
  });

  it('only adds ids; watch seqs only move on; null stops watching', () => {
    let record = normalizeClipBackfillRecord(null, 1);
    record = mergeClipBackfillRecord(
      record,
      { filed: [{ jobId: 'j1', entryId: 'e1' }, { jobId: 'j2', entryId: 'e2', replaced: true }] },
      2
    );
    record = mergeClipBackfillRecord(record, { filed: [{ jobId: 'j1', entryId: 'e1' }] }, 3);
    assert.deepEqual(record.ids, ['j1', 'j2']);
    assert.deepEqual(record.entryIds, ['e1', 'e2']);
    assert.deepEqual(record.replaced, ['j2']);
    record = mergeClipBackfillRecord(record, { watch: { r1: 10, r2: 4 }, rechecked: ['j1'] }, 4);
    record = mergeClipBackfillRecord(record, { watch: { r1: 8, r2: null } }, 5);
    assert.deepEqual(record.watch, { r1: 10 });
    assert.deepEqual(record.rechecked, ['j1']);
    record = mergeClipBackfillRecord(record, { done: true, notified: true }, 6);
    record = mergeClipBackfillRecord(record, { done: true }, 7);
    assert.equal(record.done, 6, 'done once');
    assert.equal(record.notified, 6);
  });
});

describe('a filed clip’s checks', () => {
  it('copies what the run kept and marks hearing and drift not checked', () => {
    const none = backfillPlayChecks(undefined, 9);
    assert.deepEqual(none, {
      unchecked: [
        { check: 'drift', reason: 'other', detail: CLIP_BACKFILL_UNCHECKED_DETAIL, at: 9 },
        { check: 'hearing', reason: 'other', detail: CLIP_BACKFILL_UNCHECKED_DETAIL, at: 9 },
      ],
      at: 9,
    });
    // Heard talking (kept by the run): only its drift is not checked.
    const heard = backfillPlayChecks({ clipTalks: true, clipTalksAt: 1.5 }, 9);
    assert.equal(heard.clipTalks, true);
    assert.equal(heard.clipTalksAt, 1.5);
    assert.deepEqual(
      heard.unchecked?.map(item => item.check),
      ['drift']
    );
    assert.deepEqual(backfillUncheckedKinds({ clipDrift: '', clipLineEnd: 2 }), []);
    // The run's own "not checked" (the LLM busy) stays as the run said it, and is queued.
    const busy = backfillPlayChecks(
      { clipTalks: false, unchecked: [{ check: 'drift', reason: 'busy', at: 1 }] },
      9
    );
    assert.deepEqual(busy.unchecked, [{ check: 'drift', reason: 'busy', at: 1 }]);
    assert.deepEqual(backfillRecheckKinds({ unchecked: [{ check: 'drift', reason: 'busy', at: 1 }] }), [
      'drift',
      'hearing',
    ]);
  });

  it('is filed as a run’s clip take: no words, its still as parent, finished with its file', () => {
    const [candidate] = serverClipCandidates({
      runs: [runSource()],
      filedJobIds: new Set(['clip-b1', 'clip-b2']),
      savedScenes: null,
    });
    const filed = backfillClipTake(candidate!, 9);
    assert.equal(filed.kind, 'clip');
    assert.equal(filed.prompt, '');
    assert.equal(filed.status, 'completed');
    assert.equal(filed.stillPromptId, 'still-a');
    assert.deepEqual(filed.images, candidate!.images);
    assert.equal(filed.comfyUrl, 'http://comfy.test');
    assert.equal(filed.playChecks?.unchecked?.length, 2);
  });
});

describe('the notice', () => {
  it('says how many were filed, split on a take and replaced; nothing for none', () => {
    const base = normalizeClipBackfillRecord(null, 1);
    assert.equal(clipBackfillNotice(base), null);
    assert.equal(
      clipBackfillNotice({ ...base, ids: ['a'] }),
      'Filed 1 clip from server runs in the Gallery; their checks will run when the model is free.'
    );
    assert.equal(
      clipBackfillNotice({ ...base, ids: ['a', 'b', 'c'], replaced: ['c'] }),
      'Filed 3 clips from server runs in the Gallery (2 on a take, 1 replaced by a newer clip); their checks will run when the model is free.'
    );
  });
});

describe('the way back', () => {
  it('removes exactly the entries the back-fill filed, nothing else with that id', () => {
    const record = mergeClipBackfillRecord(
      normalizeClipBackfillRecord(null, 1),
      {
        filed: [
          { jobId: 'clip-1', entryId: 'e-1' },
          { jobId: 'clip-2', entryId: 'e-2', replaced: true },
          { jobId: 'clip-3', entryId: 'e-3' },
          { jobId: 'clip-4', entryId: 'e-4' },
        ],
      },
      2
    );
    const unread = { state: 'pending' as const, classify: true, at: 1 };
    const plan = clipBackfillUndoPlan(record, [
      { id: 'e-1', promptId: 'clip-1', adultCheck: unread },
      // A held stub keeps its job id, nothing else.
      { id: 'e-2', promptId: 'clip-2', adultCheck: unread },
      // An entry id reused by something else: left alone.
      { id: 'e-3', promptId: 'a-page-still' },
      { id: 'e-other', promptId: 'clip-9', filedFromRun: { runId: 'r', at: 1 } },
    ]);
    assert.deepEqual(plan, { remove: ['e-1', 'e-2'], missing: ['e-4'], kept: [] });
    // Read since it was filed (no longer held for its read): left, with its result.
    const read = clipBackfillUndoPlan(record, [
      { id: 'e-1', promptId: 'clip-1', adultCheck: { state: 'withheld', at: 5 } },
      { id: 'e-2', promptId: 'clip-2', adultCheck: { state: 'pending', classify: true, at: 1 } },
    ]);
    assert.deepEqual(read, { remove: ['e-2'], missing: ['e-3', 'e-4'], kept: ['e-1'] });
    // The record keeps its ids after the way back (never filed again).
    assert.equal(normalizeClipBackfillRecord({ ...record, undone: 9 }).undone, 9);
  });
});

describe('the links a back-fill wrote, and their way back', () => {
  const before = { k: ['f:aaaaaaaaaaaaaaaa'], src: ['p:other'], t: 1 };
  it('are kept in the record: an earlier pass keeps what the link was before it', () => {
    let record = normalizeClipBackfillRecord({ ids: ['clip-1'], entryIds: ['e-1'] }, 1);
    record = withClipBackfillLinks(record, {
      'file:f:aaaaaaaaaaaaaaaa': { job: 'clip-1', t: 5, before },
      'file:f:bbbbbbbbbbbbbbbb': { job: 'clip-1', t: 5 },
    });
    record = withClipBackfillLinks(record, {
      'file:f:aaaaaaaaaaaaaaaa': { job: 'clip-1', t: 7, before: { ...before, t: 5 } },
    });
    assert.deepEqual(normalizeClipBackfillRecord(JSON.parse(JSON.stringify(record))).links, {
      'file:f:aaaaaaaaaaaaaaaa': { job: 'clip-1', t: 7, before },
      'file:f:bbbbbbbbbbbbbbbb': { job: 'clip-1', t: 5 },
    });
    // A page can't name links: a record patch has no such field.
    const merged = mergeClipBackfillRecord(record, { links: { x: 1 } } as never, 9);
    assert.deepEqual(merged.links, record.links);
  });

  it('a clip counts as read since only with a result of its own', () => {
    const at = 1;
    assert.equal(clipBackfillReadSince(undefined), true, 'read clean: no mark left');
    assert.equal(clipBackfillReadSince({ state: 'passed', at }), true);
    assert.equal(clipBackfillReadSince({ state: 'withheld', at }), true);
    assert.equal(
      clipBackfillReadSince({ state: 'pending', sweep: true, picture: { flag: 'adult' }, at }),
      true,
      'flagged by its read'
    );
    assert.equal(clipBackfillReadSince({ state: 'pending', classify: true, at }), false, 'unread');
    assert.equal(
      clipBackfillReadSince({ state: 'pending', sweep: true, picture: { flag: 'unknown' }, at }),
      false,
      'its read could not run'
    );
    assert.equal(
      clipBackfillReadSince({ state: 'withheld', inherited: true, at }),
      false,
      'only following its still'
    );
  });

  it('a link that was there already is put back as it was; one the back-fill added goes', () => {
    const record = normalizeClipBackfillRecord(
      {
        ids: ['clip-1'],
        entryIds: ['e-1'],
        links: {
          'file:f:aaaaaaaaaaaaaaaa': { job: 'clip-1', t: 5, before },
          'file:f:bbbbbbbbbbbbbbbb': { job: 'clip-1', t: 5 },
        },
      },
      1
    );
    const { links, counts } = clipBackfillAdultUndo({
      record,
      removed: [{ id: 'e-1', promptId: 'clip-1' }],
      gallery: [],
      register: { v: 1, entries: {} },
      links: {
        v: 1,
        links: {
          'file:f:aaaaaaaaaaaaaaaa': { k: before.k, src: ['p:other', 'p:still-1'], t: 5 },
          'file:f:bbbbbbbbbbbbbbbb': { k: ['f:bbbbbbbbbbbbbbbb'], src: ['p:still-1'], t: 5 },
          'film:x': { k: ['e:x'], src: ['p:clip-9'], t: 2 },
        },
      },
    });
    assert.deepEqual(links.links, {
      'file:f:aaaaaaaaaaaaaaaa': before,
      'film:x': { k: ['e:x'], src: ['p:clip-9'], t: 2 },
    });
    assert.deepEqual([counts.linksRestored, counts.linksRemoved], [1, 1]);
  });
});
