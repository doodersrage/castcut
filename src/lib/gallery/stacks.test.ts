import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { ComfyGalleryEntry } from './comfyui-gallery';
import { groupGalleryFilmRuns } from './queue-runs';
import { pageForGalleryEntryWithGroups, paginateGalleryEntriesWithGroups } from './display-rows';
import {
  buildGalleryStacks,
  withoutHiddenStackMembers,
  expandGroupsWithOpenStacks,
  galleryStackBadgeText,
  galleryStackingAllowed,
  openStackPagingUnits,
  readGalleryTakeShots,
  registerGalleryTakeShotSource,
  stackGalleryEntries,
  type GalleryTakeShot,
} from './stacks';
import {
  GALLERY_STACKS_KEY,
  loadGalleryStacksMode,
  normalizeGalleryStacksMode,
  resetGalleryStacksModeCache,
} from './stack-view';

/** Gallery item 4 (2026-12-10): stacks of a Shot's takes and of a picture's versions. */

function entry(id: string, queuedAt: number, extra: Partial<ComfyGalleryEntry> = {}): ComfyGalleryEntry {
  return {
    id,
    promptId: `p-${id}`,
    prompt: `prompt ${id}`,
    tool: 'day',
    comfyUrl: 'http://127.0.0.1:27942',
    status: 'completed',
    queuedAt,
    images: [{ filename: `${id}.png`, subfolder: '', type: 'output' }],
    ...extra,
  };
}

/** Newest first, as the Gallery's date sort. */
const newestFirst = (list: ComfyGalleryEntry[]) => [...list].sort((a, b) => b.queuedAt - a.queuedAt);

const shot = (shotId: string, kept = false, shotName = 'Cafe'): GalleryTakeShot => ({
  shotId,
  shotName,
  kept,
});

const ids = (list: readonly { id: string }[]) => list.map(item => item.id);

describe('buildGalleryStacks', () => {
  const t1 = entry('t1', 100);
  const t2 = entry('t2', 200);
  const t3 = entry('t3', 300);
  const loose = entry('loose', 250);

  it("puts a Shot's takes in one stack, the kept take on top", () => {
    const takeShots = new Map([
      ['p-t1', shot('s1')],
      ['p-t2', shot('s1', true)],
      ['p-t3', shot('s1')],
    ]);
    const sorted = newestFirst([t1, t2, t3, loose]);
    const stacks = buildGalleryStacks(sorted, sorted, takeShots);
    assert.equal(stacks.size, 1);
    const stack = stacks.get('shot:s1')!;
    assert.equal(stack.kind, 'shot');
    assert.equal(stack.label, 'Cafe');
    assert.equal(stack.top.id, 't2');
    assert.deepEqual(ids(stack.members), ['t2', 't3', 't1']);
  });

  it('with no kept take, the newest finished take is the top', () => {
    const takeShots = new Map([
      ['p-t1', shot('s1')],
      ['p-t2', shot('s1')],
    ]);
    const sorted = newestFirst([t1, t2]);
    assert.equal(buildGalleryStacks(sorted, sorted, takeShots).get('shot:s1')!.top.id, 't2');
  });

  it('a running or failed take never hides the finished ones', () => {
    const running = entry('run', 900, { status: 'running', images: [] });
    const failed = entry('err', 800, { status: 'error', images: [] });
    const takeShots = new Map([
      ['p-t1', shot('s1')],
      ['p-run', shot('s1')],
      ['p-err', shot('s1')],
    ]);
    const sorted = newestFirst([t1, running, failed]);
    const stack = buildGalleryStacks(sorted, sorted, takeShots).get('shot:s1')!;
    assert.equal(stack.top.id, 't1');
    assert.equal(stack.members.length, 3);
  });

  it("a kept take's still and clip: the newer of the two is the top", () => {
    const still = entry('still', 100, { promptId: 'take-k' });
    const clip = entry('clip', 400, { promptId: 'clip-k' });
    const other = entry('other', 500);
    const takeShots = new Map([
      ['take-k', shot('s1', true)],
      ['clip-k', shot('s1', true)],
      ['p-other', shot('s1')],
    ]);
    const sorted = newestFirst([still, clip, other]);
    assert.equal(buildGalleryStacks(sorted, sorted, takeShots).get('shot:s1')!.top.id, 'clip');
  });

  it("a version made from a take joins its Shot's stack, but is not the kept take", () => {
    const upscale = entry('up', 900, { parentGalleryEntryId: 't2', derivedKind: 'upscale' });
    const takeShots = new Map([
      ['p-t1', shot('s1')],
      ['p-t2', shot('s1', true)],
    ]);
    const sorted = newestFirst([t1, t2, upscale]);
    const stack = buildGalleryStacks(sorted, sorted, takeShots).get('shot:s1')!;
    assert.deepEqual(ids(stack.members).sort(), ['t1', 't2', 'up']);
    assert.equal(stack.top.id, 't2');
  });

  it('versions stack by lineage across generations, the newest on top', () => {
    const root = entry('root', 100, { tool: 'generate' });
    const refine = entry('refine', 200, { parentGalleryEntryId: 'root', derivedKind: 'refine' });
    const upscale = entry('up', 300, { parentGalleryEntryId: 'refine', derivedKind: 'upscale' });
    const sorted = newestFirst([root, refine, upscale, loose]);
    const stacks = buildGalleryStacks(sorted, sorted, new Map());
    assert.equal(stacks.size, 1);
    const stack = stacks.get('lineage:root')!;
    assert.equal(stack.kind, 'lineage');
    assert.equal(stack.label, 'Versions');
    assert.equal(stack.top.id, 'up');
    assert.equal(stack.members.length, 3);
  });

  it('versions whose original is filtered out still stack together', () => {
    const root = entry('root', 100);
    const a = entry('a', 200, { parentGalleryEntryId: 'root' });
    const b = entry('b', 300, { parentGalleryEntryId: 'root' });
    const sorted = newestFirst([a, b]);
    const stack = buildGalleryStacks(sorted, [root, a, b], new Map()).get('lineage:root')!;
    assert.deepEqual(ids(stack.members), ['b', 'a']);
  });

  it('a loop in the parent chain ends the walk', () => {
    const a = entry('a', 100, { parentGalleryEntryId: 'b' });
    const b = entry('b', 200, { parentGalleryEntryId: 'a' });
    const c = entry('c', 300, { parentGalleryEntryId: 'b' });
    const all = newestFirst([a, b, c]);
    const stacks = buildGalleryStacks(all, all, new Map());
    // The walk ends; the loop and the chain into it share one key (the loop's smallest id).
    assert.equal(stacks.size, 1);
    assert.deepEqual(ids(stacks.get('lineage:a')!.members), ['c', 'b', 'a']);
  });

  it('hidden stack members leave the selection, whatever hid them', () => {
    const hidden = new Map([['m1', 'shot:s1']]);
    assert.deepEqual(withoutHiddenStackMembers(['top', 'm1', 'loose'], hidden), ['top', 'loose']);
    const unchanged = ['top', 'loose'];
    assert.equal(withoutHiddenStackMembers(unchanged, hidden), unchanged);
    assert.equal(withoutHiddenStackMembers(unchanged, new Map()), unchanged);
  });

  it('a single member forms no stack; filtered-out takes are not counted', () => {
    const takeShots = new Map([
      ['p-t1', shot('s1')],
      ['p-t2', shot('s1')],
    ]);
    // The filter left only t1.
    assert.equal(buildGalleryStacks([t1], [t1, t2], takeShots).size, 0);
  });

  it('with no source registered, nothing is a take (lineage only)', () => {
    registerGalleryTakeShotSource(null);
    assert.equal(readGalleryTakeShots()?.size, 0);
  });

  it('a source that throws reads as null (the caller says so)', () => {
    registerGalleryTakeShotSource(() => {
      throw new Error('bad');
    });
    assert.equal(readGalleryTakeShots(), null);
    registerGalleryTakeShotSource(null);
  });
});

describe('stackGalleryEntries', () => {
  const t1 = entry('t1', 100);
  const t2 = entry('t2', 200);
  const t3 = entry('t3', 300);
  const loose = entry('loose', 250);
  const takeShots = new Map([
    ['p-t1', shot('s1')],
    ['p-t2', shot('s1', true)],
    ['p-t3', shot('s1')],
  ]);
  const sorted = newestFirst([t1, t2, t3, loose]); // t3, loose, t2, t1
  const stacks = buildGalleryStacks(sorted, sorted, takeShots);

  it('closed: only the top shows, at its own place in the sort, with a count', () => {
    const stacked = stackGalleryEntries(sorted, stacks, new Set());
    assert.deepEqual(ids(stacked.list), ['loose', 't2']);
    assert.deepEqual(ids(stacked.tops), ['loose', 't2']);
    assert.equal(stacked.hiddenCount, 2);
    assert.equal(stacked.closedCount, 1);
    assert.equal(stacked.hiddenStackOf.get('t3'), 'shot:s1');
    const info = stacked.infoById.get('t2')!;
    assert.equal(info.count, 3);
    assert.equal(info.isTop, true);
    assert.equal(galleryStackBadgeText(info), 'Stack · 3');
    assert.equal(stacked.infoById.has('loose'), false);
  });

  it('open: every member shows right after the top', () => {
    const stacked = stackGalleryEntries(sorted, stacks, new Set(['shot:s1']));
    assert.deepEqual(ids(stacked.list), ['loose', 't2', 't3', 't1']);
    assert.deepEqual(ids(stacked.tops), ['loose', 't2']);
    assert.deepEqual(ids(stacked.openMembersByTop.get('t2')!), ['t3', 't1']);
    assert.equal(stacked.hiddenCount, 0);
    assert.equal(galleryStackBadgeText(stacked.infoById.get('t1')!), 'Stack · 3 of 3');
  });
});

describe('stacks with blocks and pages', () => {
  // A Cast lead's session: the takes sit in a film run; an upscale made later sits outside it.
  const takes = [1, 2, 3, 4].map(n =>
    entry(`t${n}`, n * 60_000, { characterId: 'cast-a', promptId: `take-${n}` })
  );
  const upscale = entry('up', 90 * 60_000, {
    parentGalleryEntryId: 't2',
    derivedKind: 'upscale',
    tool: 'upscale',
  });
  const others = [5, 6, 7].map(n => entry(`o${n}`, n * 60_000, { characterId: 'cast-a' }));
  const takeShots = new Map(
    [1, 2, 3, 4].map(n => [`take-${n}`, shot('s1', n === 2)] as const)
  );
  const sorted = newestFirst([...takes, upscale, ...others]);
  const stacks = buildGalleryStacks(sorted, sorted, takeShots);

  it('only the top joins the film run; an open stack is drawn right after it, in the run', () => {
    const open = stackGalleryEntries(sorted, stacks, new Set(['shot:s1']));
    const runs = groupGalleryFilmRuns(open.tops);
    const expanded = expandGroupsWithOpenStacks(runs, open.openMembersByTop);
    const run = expanded.find(group => group.entries.some(item => item.id === 't2'))!;
    const at = ids(run.entries).indexOf('t2');
    // The upscale (outside the session by time) is still with its stack, after the top.
    assert.deepEqual(ids(run.entries).slice(at, at + 5), ['t2', 'up', 't4', 't3', 't1']);
  });

  it('an open stack outside any block pages as one unit, and its top stays findable', () => {
    const loose = [1, 2, 3, 4, 5].map(n => entry(`l${n}`, 10_000 + n));
    const lineage = [
      entry('r', 1),
      entry('v1', 2, { parentGalleryEntryId: 'r' }),
      entry('v2', 3, { parentGalleryEntryId: 'r' }),
    ];
    const list = newestFirst([...loose, ...lineage]);
    const lineageStacks = buildGalleryStacks(list, list, new Map());
    const open = stackGalleryEntries(list, lineageStacks, new Set(['lineage:r']));
    assert.deepEqual(ids(open.list).slice(-3), ['v2', 'v1', 'r']);
    const units = openStackPagingUnits([], open);
    assert.equal(units.length, 1);
    // Page size 6: the 3-file stack doesn't fit after 5 loose files, so it moves whole to page 2.
    const page1 = paginateGalleryEntriesWithGroups(open.list, units, 1, 6);
    assert.deepEqual(ids(page1.items), ['l5', 'l4', 'l3', 'l2', 'l1']);
    const page2 = paginateGalleryEntriesWithGroups(open.list, units, 2, 6);
    assert.deepEqual(ids(page2.items), ['v2', 'v1', 'r']);
    assert.equal(pageForGalleryEntryWithGroups(open.list, units, 'v2', 6), 2);
  });
});

describe('galleryStackingAllowed', () => {
  it('is off while a filter pins one file, one kind or a clean-up list', () => {
    assert.equal(galleryStackingAllowed({}), true);
    assert.equal(galleryStackingAllowed({ focusEntryId: 'x' }), false);
    assert.equal(galleryStackingAllowed({ derivativeOfEntryId: 'x' }), false);
    assert.equal(galleryStackingAllowed({ derivedKind: 'upscale' }), false);
    assert.equal(galleryStackingAllowed({ duplicatesOnly: true }), false);
    assert.equal(galleryStackingAllowed({ atRiskOnly: true }), false);
    assert.equal(galleryStackingAllowed({ needsVisionReview: true }), false);
  });
});

describe('the stacks view choice', () => {
  afterEach(() => resetGalleryStacksModeCache());

  it('reads anything but "flat" as stacked', () => {
    assert.equal(normalizeGalleryStacksMode('flat'), 'flat');
    assert.equal(normalizeGalleryStacksMode('stacked'), 'stacked');
    assert.equal(normalizeGalleryStacksMode(null), 'stacked');
    assert.equal(normalizeGalleryStacksMode(42), 'stacked');
    assert.equal(GALLERY_STACKS_KEY, 'gallery-stacks-v1');
  });

  it('is stacked with no window (server render)', () => {
    assert.equal(loadGalleryStacksMode(), 'stacked');
  });
});
