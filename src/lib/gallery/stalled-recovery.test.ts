import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';
import {
  galleryJobOutcome,
  LANDED_RECOVERY_MAX,
  landedTakeIds,
  recoverStalledGalleryJobs,
  stalledRecoveryCandidates,
  STALLED_RECOVERY_MAX,
  STALLED_RECOVERY_WINDOW_MS,
  type StalledRecoveryDeps,
} from './stalled-recovery';

const now = Date.now();
const entry = (promptId: string, extra: Partial<ComfyGalleryEntry> = {}): ComfyGalleryEntry => ({
  id: `id-${promptId}`,
  promptId,
  prompt: 'x',
  comfyUrl: 'http://127.0.0.1:8188',
  status: 'error',
  queuedAt: now - 60_000,
  images: [],
  ...extra,
});
const TIMED_OUT =
  'Timed out waiting for ComfyUI — open Queue to claim orphans or import history, or run Heal & ready if the host restarted.';

/** The Gallery, the engine and the poll, faked (no module mocks: they differ across Node versions). */
function fakes(gallery: ComfyGalleryEntry[], answers: Map<string, unknown>) {
  const marked: string[] = [];
  const polled: string[] = [];
  const deps: StalledRecoveryDeps = {
    ready: async () => {},
    gallery: () => gallery,
    fetchStatus: async item => {
      const answer = answers.get(item.promptId);
      if (answer instanceof Error) throw answer;
      return (answer as Awaited<ReturnType<StalledRecoveryDeps['fetchStatus']>>) ?? null;
    },
    markRunning: promptId => void marked.push(promptId),
    poll: promptId => void polled.push(promptId),
  };
  return { deps, marked, polled };
}

describe('jobs given up on (R8)', () => {
  it('tells a cancel, a lost job and a timeout apart from a real failure', () => {
    assert.equal(galleryJobOutcome({ status: 'error', statusMessage: 'Cancelled' }), 'cancelled');
    assert.equal(galleryJobOutcome({ status: 'error', statusMessage: TIMED_OUT }), 'timed-out');
    assert.equal(
      galleryJobOutcome({ status: 'error', statusMessage: 'Job not found (engine restarted).' }),
      'lost'
    );
    assert.equal(
      galleryJobOutcome({ status: 'error', statusMessage: 'KSampler: CUDA out of memory' }),
      'failed'
    );
    assert.equal(galleryJobOutcome({ status: 'error' }), 'failed');
    assert.equal(galleryJobOutcome({ status: 'running' }), 'running');
  });

  it('asks about an older “Job not found” only when its Shot has the take, after the recent ones (#750)', () => {
    const old = now - 30 * STALLED_RECOVERY_WINDOW_MS;
    const LOST = 'Job not found — ComfyUI no longer has it';
    const list = [
      entry('recent', { statusMessage: LOST }),
      entry('landed', { statusMessage: LOST, queuedAt: old }),
      entry('no-take', { statusMessage: LOST, queuedAt: old }),
      entry('failed', { statusMessage: 'KSampler: CUDA out of memory', queuedAt: old }),
      entry('no-model', { statusMessage: 'Model not found: a.safetensors', queuedAt: old }),
      entry('cancelled', { statusMessage: 'Cancelled', queuedAt: old }),
      entry('has-picture', { statusMessage: LOST, queuedAt: old, images: [{}] as never }),
    ];
    const landed = new Set(list.map(item => item.promptId).filter(id => !['no-take', 'recent'].includes(id)));
    assert.deepEqual(
      stalledRecoveryCandidates(list, { now, landed }).map(item => item.promptId),
      ['recent', 'landed']
    );
    assert.deepEqual(
      stalledRecoveryCandidates(list, { now }).map(item => item.promptId),
      ['recent']
    );
  });

  it('older ones never keep a recent one waiting, and each gets its turn over the visits', () => {
    const LOST = 'Job not found — ComfyUI no longer has it';
    const old = now - 30 * STALLED_RECOVERY_WINDOW_MS;
    const older = Array.from({ length: 300 }, (_, i) =>
      entry(`old-${i}`, { statusMessage: LOST, queuedAt: old - i })
    );
    const landed = new Set(older.map(item => item.promptId));
    const list = [...older, entry('just-now', { statusMessage: TIMED_OUT, queuedAt: now - 1000 })];
    const visit = (start: number) =>
      stalledRecoveryCandidates(list, { now, landed, start }).map(item => item.promptId);
    const first = visit(0.1);
    const second = visit(0.98);
    assert.equal(first[0], 'just-now');
    assert.equal(second[0], 'just-now');
    assert.equal(first.length, 1 + LANDED_RECOVERY_MAX);
    assert.equal(first[1], 'old-30');
    // Another place, and round past the end.
    assert.equal(second[1], 'old-294');
    assert.ok(second.includes('old-0'));
    assert.equal(first.filter(id => second.includes(id)).length, 1);
    // The next look in the same visit goes on from there.
    const next = stalledRecoveryCandidates(list, { now, landed, start: 0.1, asked: new Set(first) });
    assert.equal(next[0]?.promptId, 'old-50');
    // Every one is asked about from some start.
    const reached = new Set(Array.from({ length: 100 }, (_, i) => visit(i / 100)).flat());
    assert.equal(reached.size, 301);
  });

  it('reads the landed takes off the saved Shots: those with a picture', () => {
    const scenes = [
      { takes: [{ promptId: 'a', imageUrl: '/a.png' }, { promptId: 'b' }, { imageUrl: '/c.png' }] },
      {},
      null,
    ];
    assert.deepEqual([...landedTakeIds(scenes)], ['a']);
    assert.equal(landedTakeIds(undefined).size, 0);
  });

  it('asks about recent timed-out and lost jobs only, newest first, bounded', () => {
    const list = [
      entry('old', { statusMessage: TIMED_OUT, queuedAt: now - STALLED_RECOVERY_WINDOW_MS - 1 }),
      entry('broken', { statusMessage: 'Node error' }),
      entry('cancelled', { statusMessage: 'Cancelled' }),
      entry('lost', { statusMessage: 'Job not found (engine restarted).', queuedAt: now - 5_000 }),
      entry('timeout', { statusMessage: TIMED_OUT, queuedAt: now - 9_000 }),
      entry('done', { status: 'completed' }),
    ];
    assert.deepEqual(
      stalledRecoveryCandidates(list, { now }).map(e => e.promptId),
      ['lost', 'timeout']
    );
    assert.deepEqual(
      stalledRecoveryCandidates(list, { now, asked: new Set(['lost']) }).map(e => e.promptId),
      ['timeout']
    );
    const many = Array.from({ length: STALLED_RECOVERY_MAX + 5 }, (_, i) =>
      entry(`t${i}`, { statusMessage: TIMED_OUT, queuedAt: now - i })
    );
    assert.equal(stalledRecoveryCandidates(many, { now }).length, STALLED_RECOVERY_MAX);
  });

  it('hands a job ComfyUI finished (or still runs) back to the poll; leaves the rest', async () => {
    const gallery = [
      entry('finished', { statusMessage: TIMED_OUT }),
      entry('still-running', { statusMessage: 'Job not found (engine restarted).' }),
      entry('really-gone', { statusMessage: TIMED_OUT }),
      entry('no-pictures', { statusMessage: TIMED_OUT }),
      entry('unreachable', { statusMessage: TIMED_OUT }),
    ];
    const answers = new Map<string, unknown>([
      ['finished', { status: 'completed', images: [{ filename: 'a.png' }] }],
      ['still-running', { status: 'running' }],
      ['really-gone', { status: 'error' }],
      ['no-pictures', { status: 'completed', images: [] }],
      ['unreachable', new Error('ECONNREFUSED')],
    ]);
    const first = fakes(gallery, answers);
    const result = await recoverStalledGalleryJobs(first.deps);
    assert.equal(result.found, 2);
    assert.deepEqual(first.marked.sort(), ['finished', 'still-running']);
    assert.deepEqual(first.polled.sort(), ['finished', 'still-running']);

    // Asked once a session — except the one the engine couldn't be reached for.
    answers.set('unreachable', { status: 'completed', images: [{ filename: 'b.png' }] });
    const second = fakes(gallery, answers);
    const again = await recoverStalledGalleryJobs(second.deps);
    assert.equal(again.asked, 1);
    assert.deepEqual(second.polled, ['unreachable']);
  });
});
