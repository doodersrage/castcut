import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { GalleryMatchableEntry } from './usage';
import {
  galleryNotUsedEntries,
  galleryRemovePlanFrom,
  galleryUsageListsUnused,
  galleryUsageStateFrom,
  type GalleryUsageState,
} from './usage-client';

/**
 * Gallery item 3 (2026-12-10): the delete warning's plan. A used file is named with every place;
 * an answer that can't be had, or may be behind, is never read as "not used".
 */

const entry = (id: string, promptId?: string): GalleryMatchableEntry => ({
  id,
  promptId,
  images: [{ filename: `${id}.png`, subfolder: '', type: 'output' }],
});

const ready = (extra: Partial<Extract<GalleryUsageState, { status: 'ready' }>> = {}) =>
  ({
    status: 'ready',
    records: [
      { kind: 'kept-take', label: 'Shot “Cafe”', href: '/scene?scene=cafe', refs: ['job-1'] },
      { kind: 'film', label: 'Film “One”', refs: ['job-1'] },
      { kind: 'cast-plate', label: 'Lead', refs: ['e2'] },
    ],
    complete: true,
    maybeBehind: false,
    at: 1,
    ...extra,
  }) as GalleryUsageState;

describe('galleryRemovePlanFrom', () => {
  it('names every place each used file is in', () => {
    const plan = galleryRemovePlanFrom([entry('e1', 'job-1'), entry('e2'), entry('e3')], ready());
    assert.equal(plan.kind, 'used');
    if (plan.kind !== 'used') return;
    assert.deepEqual(
      plan.used.map(item => [item.entry.id, item.uses.map(use => use.label)]),
      [
        ['e1', ['Shot “Cafe”', 'Film “One”']],
        ['e2', ['Lead']],
      ]
    );
    assert.equal(plan.caveat, null);
  });

  it('clear only when nothing uses them and the answer is whole', () => {
    assert.deepEqual(galleryRemovePlanFrom([entry('e3')], ready()), { kind: 'clear' });
    const incomplete = galleryRemovePlanFrom([entry('e3')], ready({ complete: false }));
    assert.equal(incomplete.kind, 'partial');
    // Its reason is the check's, not "your latest changes".
    assert.match(incomplete.kind === 'partial' ? incomplete.caveat : '', /didn’t run/);
    const behind = galleryRemovePlanFrom([entry('e3')], ready({ maybeBehind: true }));
    assert.match(behind.kind === 'partial' ? behind.caveat : '', /latest changes/);
  });

  it('couldn’t check: unknown, with the reason — never clear', () => {
    assert.deepEqual(
      galleryRemovePlanFrom([entry('e1')], { status: 'unavailable', reason: 'Off.' }),
      { kind: 'unknown', reason: 'Off.', absent: false }
    );
    assert.equal(galleryRemovePlanFrom([entry('e1')], { status: 'loading' }).kind, 'unknown');
  });
});

describe('galleryUsageStateFrom', () => {
  it('reads the route’s answers', () => {
    const okay = galleryUsageStateFrom(200, { available: true, complete: true, records: [] }, false, 5);
    assert.deepEqual(okay, { status: 'ready', records: [], complete: true, maybeBehind: false, at: 5 });
    const behind = galleryUsageStateFrom(200, { available: true, complete: false }, true, 5);
    assert.equal(behind.status === 'ready' && !behind.complete && behind.maybeBehind, true);
    assert.deepEqual(galleryUsageStateFrom(200, { available: false, reason: 'Off.' }, false), {
      status: 'unavailable',
      reason: 'Off.',
    });
  });

  it('a missing route is "absent"; a failed one is unavailable, not unused', () => {
    const absent = galleryUsageStateFrom(404, null, false);
    assert.equal(absent.status === 'unavailable' && absent.absent, true);
    const failed = galleryUsageStateFrom(500, null, false);
    assert.equal(failed.status, 'unavailable');
    assert.equal(failed.status === 'unavailable' && Boolean(failed.absent), false);
    assert.equal(galleryUsageStateFrom(401, null, false).status, 'unavailable');
  });
});

describe('galleryUsageListsUnused', () => {
  it('lists unused files only from a whole answer', () => {
    assert.equal(galleryUsageListsUnused(ready()), true);
    // Part of the check didn't run: a kept take it should have found would show as unused.
    assert.equal(galleryUsageListsUnused(ready({ complete: false })), false);
    assert.equal(galleryUsageListsUnused(ready({ maybeBehind: true })), true);
    assert.equal(galleryUsageListsUnused({ status: 'unavailable', reason: 'x' }), false);
    assert.equal(galleryUsageListsUnused({ status: 'loading' }), false);
  });
});

describe('galleryNotUsedEntries', () => {
  it('lists unused files, never a finished film, and nothing from an incomplete answer', () => {
    const film = { ...entry('film-1'), derivedKind: 'film' as const };
    const list = [entry('e1', 'job-1'), entry('e3'), film];
    assert.deepEqual(
      galleryNotUsedEntries(list, ready()).map(item => item.id),
      ['e3']
    );
    assert.deepEqual(galleryNotUsedEntries(list, ready({ complete: false })), []);
    assert.deepEqual(galleryNotUsedEntries(list, { status: 'unavailable', reason: 'x' }), []);
  });
});
