/**
 * Settings → Storage → Clear caches (storage/cache-clear.ts): what gets picked, and who may clear.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  normalizeCacheIds,
  selectPieceCacheFiles,
  selectStaleWork,
  STALE_PIECE_TMP_MS,
  STALE_WORK_MIN_AGE_MS,
  storageClearAllowed,
  type WorkEntry,
} from './cache-clear';

const NOW = Date.UTC(2026, 11, 10, 12);
const DAY = 24 * 60 * 60 * 1000;
const HEX = 'a'.repeat(64);

const entry = (name: string, ageMs: number, extra: Partial<WorkEntry> = {}): WorkEntry => ({
  name,
  bytes: 100,
  files: 2,
  newestMs: NOW - ageMs,
  held: false,
  ...extra,
});

describe('selectStaleWork', () => {
  it('picks folders untouched for a day; keeps the recent ones', () => {
    const { selected, kept } = selectStaleWork(
      [entry('old', 2 * DAY), entry('edge', STALE_WORK_MIN_AGE_MS), entry('new', DAY - 1000)],
      { now: NOW, busy: null }
    );
    assert.deepEqual(
      selected.map(item => item.name),
      ['old', 'edge']
    );
    assert.deepEqual(kept, [{ reason: 'recent', items: 1, bytes: 100 }]);
  });

  it('never picks a folder a running encode holds, however old', () => {
    const { selected, kept } = selectStaleWork([entry('encoding', 30 * DAY, { held: true })], {
      now: NOW,
      busy: null,
    });
    assert.deepEqual(selected, []);
    assert.deepEqual(kept, [{ reason: 'in-use', items: 1, bytes: 100 }]);
  });

  it('picks nothing while a job runs, or when that could not be checked', () => {
    for (const busy of ['a clip job is running', 'couldn’t check whether a job is running']) {
      const { selected, kept } = selectStaleWork([entry('a', 5 * DAY), entry('b', 9 * DAY)], {
        now: NOW,
        busy,
      });
      assert.deepEqual(selected, []);
      assert.deepEqual(kept, [{ reason: 'job-running', items: 2, bytes: 200 }]);
    }
  });

  it('a change time in the future (a clock change) reads as recent', () => {
    const { selected } = selectStaleWork([entry('future', -DAY)], { now: NOW, busy: null });
    assert.deepEqual(selected, []);
    const unread = selectStaleWork([{ ...entry('x', 0), newestMs: Number.POSITIVE_INFINITY }], {
      now: NOW,
      busy: null,
    });
    assert.deepEqual(unread.selected, []);
  });
});

describe('selectPieceCacheFiles', () => {
  it('picks finished pieces and stale half-written copies; leaves any other file alone', () => {
    const { selected, kept } = selectPieceCacheFiles(
      [
        { name: `${HEX}.mp4`, bytes: 10, mtimeMs: NOW },
        { name: `${'b'.repeat(64)}.mov`, bytes: 20, mtimeMs: NOW },
        { name: `${HEX}.mp4.123.tmp`, bytes: 5, mtimeMs: NOW - STALE_PIECE_TMP_MS - 1 },
        { name: `${HEX}.mp4.456.tmp`, bytes: 7, mtimeMs: NOW - 1000 },
        { name: 'notes.txt', bytes: 99, mtimeMs: 0 },
        { name: `${HEX}.png`, bytes: 99, mtimeMs: 0 },
        { name: 'piece-1.mp4', bytes: 99, mtimeMs: 0 },
      ],
      NOW
    );
    assert.deepEqual(
      selected.map(file => file.name),
      [`${HEX}.mp4`, `${'b'.repeat(64)}.mov`, `${HEX}.mp4.123.tmp`]
    );
    assert.deepEqual(kept, [{ reason: 'in-use', items: 1, bytes: 7 }]);
  });
});

describe('storageClearAllowed', () => {
  it('the local user (sign-in off) and an admin; no one else', () => {
    assert.equal(storageClearAllowed({ kind: 'local' }), true);
    assert.equal(storageClearAllowed({ kind: 'user', id: 'a', admin: true }), true);
    assert.equal(storageClearAllowed({ kind: 'user', id: 'b', admin: false }), false);
    assert.equal(storageClearAllowed({ kind: 'operator' }), false);
    assert.equal(storageClearAllowed(null), false);
  });
});

describe('normalizeCacheIds', () => {
  it('keeps known caches only, once each, in order', () => {
    assert.deepEqual(
      normalizeCacheIds(['film-temp', 'gallery-media', 'film-cache', 'film-cache', '../x', 3]),
      ['film-cache', 'film-temp']
    );
    assert.deepEqual(normalizeCacheIds('film-cache'), []);
  });
});
