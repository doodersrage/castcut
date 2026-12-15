/**
 * The Storage page's rules (storage/usage.ts): what each person is shown of a scan — another
 * account's sizes never, the whole install (free space, caches, untraced files) only to the admin
 * or with sign-in off — and the low-space warning (warn only: under 2× the estimate or 10 GB).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  emptyOwnerUsage,
  formatStorageSize,
  lowSpaceCheck,
  lowSpaceLine,
  runSpaceEstimateBytes,
  storageUsageView,
  STILL_BYTES_ESTIMATE,
  CLIP_BYTES_ESTIMATE,
  type StorageOwnerUsage,
  type StorageUsageScan,
} from './usage';

const owner = (bytes: number, name: string): StorageOwnerUsage => ({
  films: [
    { id: `film-${name}`, name: `${name}’s film`, comfy: { bytes, files: 1 }, copies: { bytes: 1, files: 1 } },
  ],
  casts: [
    { id: `cast-${name}`, name: `${name}’s lead`, comfy: { bytes, files: 1 }, copies: { bytes: 1, files: 1 } },
  ],
  notMatched: { comfy: { bytes: bytes + 7, files: 1 }, copies: { bytes: 3, files: 1 } },
  total: { comfy: { bytes: bytes * 2 + 7, files: 2 }, copies: { bytes: 4, files: 2 } },
});

function scanWith(authEnabled: boolean): StorageUsageScan {
  return {
    version: 1,
    startedAt: 1,
    finishedAt: 2,
    authEnabled,
    comfy: { via: 'disk', how: 'Read from the disk.', root: '/srv/comfy' },
    install: {
      disks: [{ id: 'data', label: 'data', freeBytes: 123e9, totalBytes: 500e9 }],
      kinds: [{ id: 'film-cache', label: 'cache', group: 'temp', size: { bytes: 99, files: 1 } }],
      untraced: { bytes: 4242, files: 3 },
      shared: { bytes: 10, files: 1 },
      copiesNoAccount: { bytes: 0, files: 0 },
    },
    owners: authEnabled
      ? { 'user-a': owner(1000, 'A'), 'user-b': owner(5000, 'B'), '': owner(77, 'shared') }
      : { '': owner(1000, 'local') },
  };
}

describe('Storage page: who is shown what', () => {
  it('user A never sees user B’s sizes, nor the whole install', () => {
    const view = storageUsageView(scanWith(true), { kind: 'user', id: 'user-a', admin: false });
    assert.equal(view.install, undefined, 'no free space, caches or untraced files for a user');
    assert.equal(view.comfy.root, undefined, 'no folder path for a user');
    const text = JSON.stringify(view);
    assert.ok(!text.includes('B’s'), 'nothing of B’s films or Cast');
    assert.ok(!text.includes('5000'), 'nothing of B’s sizes');
    assert.ok(!text.includes('4242'), 'not the untraced files');
    assert.ok(!text.includes('123000000000'), 'not the free space');
    assert.equal(view.mine.films[0]!.name, 'A’s film');
    assert.deepEqual(view.mine.notMatched.comfy, { bytes: 1007, files: 1 });
    // And the other way round.
    const b = storageUsageView(scanWith(true), { kind: 'user', id: 'user-b', admin: false });
    assert.ok(!JSON.stringify(b).includes('A’s'));
  });

  it('untraced files and whole-install figures are the admin’s only', () => {
    const admin = storageUsageView(scanWith(true), { kind: 'user', id: 'user-a', admin: true });
    assert.deepEqual(admin.install?.untraced, { bytes: 4242, files: 3 });
    assert.equal(admin.install?.disks[0]?.freeBytes, 123e9);
    assert.equal(admin.comfy.root, '/srv/comfy');
    // Still only their own films and Cast: an admin isn't shown B’s per-film sizes.
    assert.ok(!JSON.stringify(admin.mine).includes('B’s'));
    assert.ok(!JSON.stringify(admin).includes('B’s'));
    // Sign-in off's work, kept on an install that turned sign-in on: the admin's view only.
    assert.equal(admin.install?.sharedOwner?.films[0]?.name, 'shared’s film');
  });

  it('a new account with nothing scanned yet gets an empty section, not someone else’s', () => {
    const view = storageUsageView(scanWith(true), { kind: 'user', id: 'user-c', admin: false });
    assert.deepEqual(view.mine, emptyOwnerUsage());
  });

  it('a scan made with sign-in off is never handed to a signed-in user as theirs', () => {
    const view = storageUsageView(scanWith(false), { kind: 'user', id: '', admin: false });
    assert.equal(view.mine.films.length, 0);
    assert.equal(view.install, undefined);
  });

  it('sign-in off (the one local user) and the operator see the whole install', () => {
    for (const viewer of [{ kind: 'local' } as const, { kind: 'operator' } as const]) {
      const view = storageUsageView(scanWith(false), viewer);
      assert.ok(view.install);
      assert.equal(view.mine.films[0]!.name, 'local’s film');
    }
  });

  it('ComfyUI unreadable: an empty section says "couldn’t read", never 0 B', () => {
    const scan = { ...scanWith(true), comfy: { via: 'none' as const, how: 'not on this server' } };
    const view = storageUsageView(scan, { kind: 'user', id: 'user-new', admin: false });
    assert.equal(formatStorageSize(view.mine.total.comfy), 'couldn’t read');
    assert.equal(formatStorageSize(view.mine.notMatched.comfy), 'couldn’t read');
  });
});

describe('low-space warning (warn only)', () => {
  it('warns under 10 GB whatever the estimate', () => {
    const check = lowSpaceCheck({ freeBytes: 9e9, estimateBytes: 1e6 });
    assert.equal(check.level, 'low');
    assert.deepEqual(check.reasons, ['floor']);
    assert.equal(check.thresholdBytes, 10e9);
  });

  it('warns under twice the estimate, above 10 GB', () => {
    const check = lowSpaceCheck({ freeBytes: 15e9, estimateBytes: 8e9 });
    assert.equal(check.level, 'low');
    assert.deepEqual(check.reasons, ['estimate']);
    assert.equal(check.thresholdBytes, 16e9);
    const line = lowSpaceLine(check, 'This run', { diskLabel: 'the data folder’s disk' })!;
    assert.match(line, /15\.0 GB free on the data folder’s disk/);
    assert.match(line, /needs about 8\.0 GB/);
    assert.match(line, /under twice that \(16\.0 GB\)/);
    assert.match(line, /can still go ahead/);
  });

  it('enough room: no warning', () => {
    const check = lowSpaceCheck({ freeBytes: 50e9, estimateBytes: 8e9 });
    assert.equal(check.level, 'ok');
    assert.equal(lowSpaceLine(check, 'This run'), null);
  });

  it('free space not read: unknown, never "ok"', () => {
    const check = lowSpaceCheck({ freeBytes: null, estimateBytes: 8e9 });
    assert.equal(check.level, 'unknown');
  });

  it('free space withheld from a user: says the line it warns below instead', () => {
    const check = { ...lowSpaceCheck({ freeBytes: 2e9, estimateBytes: 1e9 }), freeBytes: null };
    assert.match(lowSpaceLine(check, 'This run')!, /^Under 10\.0 GB free/);
  });

  it('a run’s estimate: its takes, and a clip each when it animates', () => {
    assert.equal(runSpaceEstimateBytes({ takes: 10, animate: false }), 10 * STILL_BYTES_ESTIMATE);
    assert.equal(
      runSpaceEstimateBytes({ takes: 2, animate: true }),
      2 * (STILL_BYTES_ESTIMATE + CLIP_BYTES_ESTIMATE)
    );
    assert.equal(runSpaceEstimateBytes({ takes: -3, animate: true }), 0);
  });
});
