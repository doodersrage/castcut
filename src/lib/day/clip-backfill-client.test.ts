/**
 * The server-clip back-fill on the page (clip-backfill-client.ts): each clip filed once through
 * applyServerClipTake (its still as parent, its mark from there), recorded after each one; an
 * interrupted pass resumes without filing twice; an id in the record is never filed again, even
 * with its entry deleted; replaced clips marked; one notice with the count; the runs' re-check
 * results put on the clips' entries.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery-entry';
import { mergeGalleryPlayChecks } from '../gallery/play-checks';
import { addedEntryAdultMark } from '../gallery/picture-check';
import {
  adultParentLookup,
  isGalleryEntryAwaitingPictureCheck,
  isGalleryEntryHiddenIn,
  withPictureHoldReleased,
} from '../gallery/adult-check';
import {
  applyClipBackfillChecks,
  runClipBackfill,
  type ClipBackfillDeps,
} from './clip-backfill-client';
import {
  mergeClipBackfillRecord,
  normalizeClipBackfillRecord,
  type ClipBackfillRecord,
  type ClipBackfillRecordPatch,
  type ServerClipCandidate,
} from './clip-backfill';

const candidate = (n: number, extra: Partial<ServerClipCandidate> = {}): ServerClipCandidate => ({
  jobId: `clip-${n}`,
  runId: 'run-1',
  castId: 'cast-1',
  sceneId: `scene-${n}`,
  takeId: `take-${n}`,
  stillPromptId: `still-${n}`,
  clipUrl: `/api/comfyui/view?filename=clip-${n}.mp4&subfolder=&type=output`,
  images: [{ filename: `clip-${n}.mp4`, subfolder: '', type: 'output' }],
  at: 1000 + n,
  line: '',
  onTake: true,
  ...extra,
});

const still = (n: number, state: 'passed' | 'withheld' = 'passed'): ComfyGalleryEntry =>
  ({
    id: `entry-still-${n}`,
    promptId: `still-${n}`,
    prompt: 'a still',
    tool: 'day',
    comfyUrl: 'http://comfy.test',
    status: 'completed',
    images: [{ filename: `still-${n}.png`, subfolder: '', type: 'output' }],
    queuedAt: 1,
    adultCheck: { state, at: 1 },
  }) as ComfyGalleryEntry;

/** A Gallery and a server record, as stand-ins. `failSaveAfter`: the record's Nth save fails. */
function harness(input: {
  candidates: ServerClipCandidate[];
  gallery?: ComfyGalleryEntry[];
  record?: ClipBackfillRecord | null;
  failSaveAfter?: number;
}) {
  const gallery: ComfyGalleryEntry[] = [...(input.gallery ?? [])];
  let record: ClipBackfillRecord | null = input.record ?? null;
  const notices: string[] = [];
  const rechecks: string[][] = [];
  let saves = 0;
  const failAt = { n: input.failSaveAfter ?? Infinity };
  const deps: ClipBackfillDeps = {
    fetchCandidates: async () => ({
      record,
      // As the server lists them: none in its record.
      candidates: input.candidates.filter(item => !(record?.ids ?? []).includes(item.jobId)),
    }),
    saveRecord: async (patch: ClipBackfillRecordPatch) => {
      saves += 1;
      if (saves > failAt.n) return null;
      record = mergeClipBackfillRecord(record ?? normalizeClipBackfillRecord(null, 1), patch, 50);
      return record;
    },
    queueRechecks: async jobIds => {
      rechecks.push(jobIds);
      record = mergeClipBackfillRecord(record!, { rechecked: jobIds, watch: { 'run-1': 7 } }, 60);
      return { record };
    },
    gallery: () => gallery,
    io: {
      find: promptId => gallery.find(entry => entry.promptId === promptId),
      // As registerComfyGalleryJob → addComfyGalleryEntry: the mark it starts with.
      register: job => {
        const adultCheck = addedEntryAdultMark(job as never, gallery, {}, 5);
        gallery.unshift({
          ...(job as unknown as ComfyGalleryEntry),
          id: `entry-${job.promptId}`,
          status: 'pending',
          images: [],
          queuedAt: 5,
          ...(adultCheck ? { adultCheck } : {}),
        });
      },
      update: (promptId, patch) => {
        const entry = gallery.find(item => item.promptId === promptId);
        if (entry) Object.assign(entry, patch);
      },
      adult: (promptId, check) => {
        const entry = gallery.find(item => item.promptId === promptId);
        if (entry) entry.adultCheck = { ...check, at: 6 };
      },
      record: (promptId, checks) => {
        const entry = gallery.find(item => item.promptId === promptId);
        if (entry) entry.playChecks = mergeGalleryPlayChecks(entry.playChecks, checks, 6);
      },
      poll: () => undefined,
    },
    savedScenes: () => null,
    notify: text => void notices.push(text),
    now: () => 9,
  };
  return {
    deps,
    gallery,
    notices,
    rechecks,
    record: () => record,
    allowSaves: () => {
      failAt.n = Infinity;
    },
  };
}

describe('the back-fill pass', () => {
  it('files every clip once, as a run’s clip, its still as parent, and says so once', async () => {
    const h = harness({
      candidates: [candidate(1), candidate(2, { onTake: false })],
      gallery: [still(1), still(2)],
    });
    const outcome = await runClipBackfill(h.deps);
    assert.equal(outcome.filed, 2);
    const clip1 = h.gallery.find(entry => entry.promptId === 'clip-1')!;
    assert.equal(clip1.parentGalleryEntryId, 'entry-still-1');
    assert.equal(clip1.derivedKind, 'i2v');
    assert.equal(clip1.tool, 'video');
    assert.equal(clip1.prompt, '');
    assert.equal(clip1.workflowJson, undefined);
    assert.equal(clip1.characterId, 'cast-1');
    assert.equal(clip1.status, 'completed');
    assert.deepEqual(clip1.images, candidate(1).images);
    assert.equal(clip1.queuedAt, 1001, 'filed where it was made');
    assert.equal(clip1.completedAt, 1001);
    assert.deepEqual(clip1.filedFromRun, { runId: 'run-1', at: 9 });
    assert.deepEqual(
      clip1.playChecks?.unchecked?.map(item => item.check),
      ['drift', 'hearing']
    );
    // The replaced clip: filed too, marked so.
    const clip2 = h.gallery.find(entry => entry.promptId === 'clip-2')!;
    assert.deepEqual(clip2.filedFromRun, { runId: 'run-1', at: 9, replaced: true });
    assert.equal(clip2.parentGalleryEntryId, 'entry-still-2');
    const record = h.record()!;
    assert.deepEqual(record.ids, ['clip-1', 'clip-2']);
    assert.deepEqual(record.entryIds, ['entry-clip-1', 'entry-clip-2']);
    assert.deepEqual(record.replaced, ['clip-2']);
    assert.ok(record.done);
    assert.deepEqual(h.rechecks, [['clip-1', 'clip-2']]);
    assert.deepEqual(h.notices, [
      'Filed 2 clips from server runs in the Gallery (1 on a take, 1 replaced by a newer clip); their checks will run when the model is free.',
    ]);
    // Opened again: nothing filed, nothing said.
    const again = await runClipBackfill(h.deps);
    assert.equal(again.filed, 0);
    assert.equal(h.gallery.filter(entry => entry.promptId.startsWith('clip-')).length, 2);
    assert.equal(h.notices.length, 1);
    assert.equal(h.rechecks.length, 1, 'queued once');
  });

  it('copies the checks the run kept; only what wasn’t kept is not checked', async () => {
    const h = harness({
      candidates: [candidate(1, { checks: { clipTalks: true, clipTalksAt: 2.5 } })],
      gallery: [still(1)],
    });
    await runClipBackfill(h.deps);
    const checks = h.gallery.find(entry => entry.promptId === 'clip-1')!.playChecks!;
    assert.equal(checks.clipTalks, true);
    assert.equal(checks.clipTalksAt, 2.5);
    assert.deepEqual(
      checks.unchecked?.map(item => item.check),
      ['drift']
    );
  });

  it('resumes after an interruption without filing a clip twice', async () => {
    const h = harness({
      candidates: [candidate(1), candidate(2), candidate(3)],
      gallery: [still(1), still(2), still(3)],
      // The first clip recorded; the second filed but its record not saved (the tab closed).
      failSaveAfter: 1,
    });
    const first = await runClipBackfill(h.deps);
    assert.equal(first.filed, 2);
    assert.deepEqual(h.record()!.ids, ['clip-1']);
    assert.equal(h.record()!.done, undefined);
    assert.deepEqual(h.notices, []);
    h.allowSaves();
    const second = await runClipBackfill(h.deps);
    assert.equal(second.filed, 1, 'only the third is new');
    assert.deepEqual(h.record()!.ids, ['clip-1', 'clip-2', 'clip-3']);
    assert.deepEqual(h.record()!.entryIds, ['entry-clip-1', 'entry-clip-2', 'entry-clip-3']);
    assert.equal(
      h.gallery.filter(entry => entry.promptId === 'clip-2').length,
      1,
      'the second recorded, not filed again'
    );
    assert.equal(h.notices.length, 1);
    assert.match(h.notices[0]!, /^Filed 3 clips/);
  });

  it('never files an id in the record again, even after its entry was deleted', async () => {
    const record = mergeClipBackfillRecord(
      normalizeClipBackfillRecord(null, 1),
      { filed: [{ jobId: 'clip-1', entryId: 'entry-clip-1' }] },
      2
    );
    const h = harness({ candidates: [candidate(1), candidate(2)], gallery: [still(1), still(2)], record });
    // The server lists every candidate here (as if it hadn't filtered): the page still skips it.
    h.deps.fetchCandidates = async () => ({ record, candidates: [candidate(1), candidate(2)] });
    await runClipBackfill(h.deps);
    assert.equal(h.gallery.some(entry => entry.promptId === 'clip-1'), false);
    assert.equal(h.gallery.some(entry => entry.promptId === 'clip-2'), true);
  });

  it('leaves a clip filed another way alone (by job id or by its file)', async () => {
    const other = {
      ...still(9),
      id: 'entry-page-clip',
      promptId: 'some-other-job',
      images: [{ filename: 'clip-1.mp4', subfolder: '', type: 'output' }],
    } as ComfyGalleryEntry;
    const h = harness({ candidates: [candidate(1)], gallery: [still(1), other] });
    const outcome = await runClipBackfill(h.deps);
    assert.equal(outcome.filed, 0);
    assert.deepEqual(h.record()!.ids, []);
    assert.ok(h.record()!.done);
    assert.deepEqual(h.notices, [], 'N = 0: no notice');
  });

  it('waits for its still’s entry when the server has it and this browser not yet', async () => {
    const h = harness({
      candidates: [candidate(1, { stillEntryId: 'entry-still-1' })],
      gallery: [],
    });
    const outcome = await runClipBackfill(h.deps);
    assert.equal(outcome.filed, 0);
    assert.equal(outcome.waiting, 1);
    assert.equal(h.record()?.done, undefined);
    h.gallery.push(still(1));
    assert.equal((await runClipBackfill(h.deps)).filed, 1);
  });

  it('says how many clips wait for their still, once per count, then the usual notice when all are filed', async () => {
    // Clip 1's still is here; clips 2 and 3 wait for theirs (on the server, not in this browser).
    const h = harness({
      candidates: [
        candidate(1),
        candidate(2, { stillEntryId: 'entry-still-2' }),
        candidate(3, { stillEntryId: 'entry-still-3' }),
      ],
      gallery: [still(1)],
    });
    const first = await runClipBackfill(h.deps);
    assert.equal(first.filed, 1);
    assert.equal(first.waiting, 2);
    assert.equal(first.waitingForStill, 2);
    assert.deepEqual(h.notices, [
      'Filed 1 clip from server runs in the Gallery; 2 more wait for their still to reach this browser and are filed on a later open.',
    ]);
    assert.equal(h.record()!.waitingSaid, 2);

    // Opened again, nothing changed: not said twice.
    await runClipBackfill(h.deps);
    assert.equal(h.notices.length, 1);

    // One still arrives: the new count is said.
    h.gallery.push(still(2));
    await runClipBackfill(h.deps);
    assert.equal(
      h.notices[1],
      'Filed 2 clips from server runs in the Gallery; 1 more waits for its still to reach this browser and is filed on a later open.'
    );

    // The last one arrives: every clip filed, the usual notice.
    h.gallery.push(still(3));
    await runClipBackfill(h.deps);
    assert.equal(h.notices.length, 3);
    assert.match(h.notices[2]!, /^Filed 3 clips from server runs in the Gallery/);
    assert.ok(h.record()!.done);
  });

  it('nothing filed yet, every clip waiting: said too', async () => {
    const h = harness({
      candidates: [candidate(1, { stillEntryId: 'entry-still-1' })],
      gallery: [],
    });
    await runClipBackfill(h.deps);
    assert.deepEqual(h.notices, [
      '1 clip from server runs waits for its still to reach this browser; it is filed in the Gallery on a later open.',
    ]);
  });

  it('a clip of a passed still is read before it can leave (its own picture check), then follows its still', async () => {
    const h = harness({
      candidates: [candidate(1), candidate(2, { onTake: false })],
      gallery: [still(1), still(2)],
    });
    await runClipBackfill(h.deps);
    // Filed held for its own read: an inherited pass alone never lets it out unread.
    for (const job of ['clip-1', 'clip-2']) {
      const clip = h.gallery.find(entry => entry.promptId === job)!;
      assert.equal(isGalleryEntryAwaitingPictureCheck(clip), true, `${job}: held for its read`);
      assert.equal(isGalleryEntryHiddenIn(clip, adultParentLookup(h.gallery)), true);
    }
    // Read clean (the page's picture check): the hold comes off; its still's pass shows it.
    let entries = h.gallery;
    for (const job of ['clip-1', 'clip-2']) {
      const id = entries.find(entry => entry.promptId === job)!.id;
      entries = withPictureHoldReleased(entries, id, 30) ?? entries;
    }
    const clip1 = entries.find(entry => entry.promptId === 'clip-1')!;
    const clip2 = entries.find(entry => entry.promptId === 'clip-2')!;
    assert.equal(isGalleryEntryHiddenIn(clip1, adultParentLookup(entries)), false);
    assert.equal(isGalleryEntryHiddenIn(clip2, adultParentLookup(entries)), false, 'a replaced clip too');
    // The still withheld later: its clips are hidden with it (the Gallery reads up the chain).
    entries.find(entry => entry.id === 'entry-still-2')!.adultCheck = { state: 'withheld', at: 20 };
    const parentOf = adultParentLookup(entries);
    assert.equal(isGalleryEntryHiddenIn(clip2, parentOf), true);
    assert.equal(isGalleryEntryHiddenIn(clip1, parentOf), false);
  });

  it('a clip with no still entry anywhere is filed held for its picture check', async () => {
    const h = harness({ candidates: [candidate(1)], gallery: [] });
    await runClipBackfill(h.deps);
    const clip = h.gallery.find(entry => entry.promptId === 'clip-1')!;
    assert.equal(clip.parentGalleryEntryId, undefined);
    assert.ok(clip.adultCheck, 'held until its picture is read');
    assert.notEqual(clip.adultCheck?.state, 'passed');
  });
});

describe('the runs’ re-check results', () => {
  it('puts only the back-filled clips’ results on their entries, and stops at the end', async () => {
    let record = mergeClipBackfillRecord(
      normalizeClipBackfillRecord(null, 1),
      { filed: [{ jobId: 'clip-1', entryId: 'e1' }], watch: { 'run-1': 3 } },
      2
    );
    const applied: string[] = [];
    const asked: Array<[string, number]> = [];
    const patches = [
      {
        seq: 4,
        patch: {
          run: { id: 'run-1', castId: 'cast-1', state: 'done', recheck: { state: 'checking' } },
          takes: [
            { promptId: 'clip-1', kind: 'clip', sceneId: 's', status: 'completed', playChecks: {} },
            { promptId: 'clip-9', kind: 'clip', sceneId: 's', status: 'completed', playChecks: {} },
            { promptId: 'still-1', sceneId: 's', status: 'completed', playChecks: {} },
          ],
        },
      },
    ];
    const deps = {
      fetchPatches: async (runId: string, after: number) => {
        asked.push([runId, after]);
        return { patches: patches.filter(row => row.seq > after) };
      },
      applyTakes: async (takes: Array<{ promptId: string }>) =>
        void applied.push(...takes.map(take => take.promptId)),
      saveRecord: async (patch: ClipBackfillRecordPatch) => {
        record = mergeClipBackfillRecord(record, patch, 3);
        return record;
      },
    };
    const base = {
      id: 'run-1',
      castId: 'cast-1',
      label: 'Run',
      items: [],
      maxTakes: 1,
      maxMinutes: 1,
      skipKept: true,
      position: 0,
      log: [],
      createdAt: 1,
      updatedAt: 1,
    };
    patches[0]!.patch.run = { ...base, state: 'done', recheck: { state: 'checking', total: 2, cleared: 0, flagged: 0, at: 1 } } as never;
    record = await applyClipBackfillChecks(record, deps as never);
    assert.deepEqual(applied, ['clip-1']);
    assert.deepEqual(record.watch, { 'run-1': 4 });
    patches.push({
      seq: 5,
      patch: {
        run: { ...base, state: 'done', recheck: { state: 'done', total: 2, cleared: 2, flagged: 0, at: 2 } },
        takes: [],
      } as never,
    });
    record = await applyClipBackfillChecks(record, deps as never);
    assert.deepEqual(asked, [
      ['run-1', 3],
      ['run-1', 4],
    ]);
    assert.equal(record.watch, undefined, 'its re-check is over: no longer watched');
  });
});

describe('a replaced clip is never a take’s clip or in a film', () => {
  it('the pass leaves the Scenes alone; Shot and Cut read the take’s own clip', async () => {
    const { normalizeSavedScenes, sceneCutShots } = await import('./scenes');
    const scenes = normalizeSavedScenes([
      {
        id: 'scene-2',
        castId: 'cast-1',
        name: 'Shot 2',
        slot: { id: 'slot-2', label: 'Evening', location: 'a kitchen' },
        takes: [
          {
            id: 'take-2',
            promptId: 'still-2',
            imageUrl: '/still-2.png',
            // Made again: the take holds the newer clip.
            clipPromptId: 'clip-new',
            clipUrl: '/api/comfyui/view?filename=clip-new.mp4&subfolder=&type=output',
            at: 1,
          },
        ],
        keptTakeId: 'take-2',
        createdAt: 1,
        updatedAt: 1,
      },
    ]);
    const before = JSON.stringify(scenes);
    const h = harness({ candidates: [candidate(2, { onTake: false })], gallery: [still(2)] });
    h.deps.savedScenes = () => scenes;
    await runClipBackfill(h.deps);
    assert.equal(JSON.stringify(scenes), before, 'no Scene written');
    const replaced = h.gallery.find(entry => entry.promptId === 'clip-2')!;
    assert.equal(replaced.filedFromRun?.replaced, true);
    // The take as Shot and Make it move show it, and the film Cut makes: the newer clip only.
    const take = scenes[0]!.takes[0]!;
    assert.equal(take.clipPromptId, 'clip-new');
    const shots = sceneCutShots(scenes, 'cast-1');
    assert.equal(shots.length, 1);
    assert.equal(shots[0]!.entryId, 'clip-new');
    assert.match(shots[0]!.url, /clip-new\.mp4/);
    assert.ok(shots.every(shot => !shot.url.includes('clip-2')));
  });
});
