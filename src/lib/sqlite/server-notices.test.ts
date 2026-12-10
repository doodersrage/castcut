import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { closeStudioDb } from './studio-db';
import { addServerNotice, readServerNotices, SERVER_NOTICE_KEEP_MS } from './server-notices';
import { noticesToSay } from '../app/server-notices-client';
import { getClipJob, resetClipJobsForTest, startClipJob } from '../clip/clip-jobs-server';

const waitFor = async (check: () => boolean) => {
  const deadline = Date.now() + 2000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
};

describe('“done” notices from the server (stage 1, jobs)', () => {
  const previousDataDir = process.env.PROMPT_DATA_DIR;
  let tempDir = '';
  beforeEach(() => {
    closeStudioDb();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-server-notices-'));
    process.env.PROMPT_DATA_DIR = tempDir;
  });
  afterEach(() => {
    resetClipJobsForTest();
    closeStudioDb();
    if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = previousDataDir;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('are read after the last one seen, oldest first, once per job end', () => {
    addServerNotice({ key: 'clip:a', title: 'Lip-sync is done', tone: 'success' }, 1000);
    addServerNotice({ key: 'clip:a', title: 'Lip-sync is done', tone: 'success' }, 1001);
    addServerNotice({ key: 'film:b', title: 'Your film is ready', href: '/gallery?focus=x', tone: 'success' }, 1002);
    const first = readServerNotices({ owner: null, sinceAt: 0 });
    assert.deepEqual(
      first.notices.map(notice => [notice.key, notice.title]),
      [
        ['clip:a', 'Lip-sync is done'],
        ['film:b', 'Your film is ready'],
      ]
    );
    assert.equal(first.notices[1]?.href, '/gallery?focus=x');
    assert.deepEqual(readServerNotices({ owner: null, afterSeq: first.seq }).notices, []);
    addServerNotice({ key: 'render:c', title: 'Master is rendered', tone: 'success' }, 1003);
    const next = readServerNotices({ owner: null, afterSeq: first.seq });
    assert.deepEqual(next.notices.map(notice => notice.key), ['render:c']);
    assert.ok(next.seq > first.seq);
  });

  it('a device that never asked gets the last day’s, from when it asks', () => {
    addServerNotice({ key: 'old', title: 'Old', tone: 'success' }, 1000);
    addServerNotice({ key: 'new', title: 'New', tone: 'success' }, 5000);
    assert.deepEqual(readServerNotices({ owner: null, sinceAt: 2000 }).notices.map(n => n.key), ['new']);
  });

  it('are each owner’s own; with sign-in, a job’s with no owner is an admin’s, a system one everyone’s', () => {
    addServerNotice({ key: 'mine', owner: 'u1', title: 'Mine', tone: 'success' }, 1000);
    addServerNotice({ key: 'theirs', owner: 'u2', title: 'Theirs', tone: 'success' }, 1001);
    addServerNotice({ key: 'writer:old:3', title: '“Old” is written', tone: 'success' }, 1002);
    addServerNotice({ key: 'adult-register-unreadable:2026-12-10', title: 'Unreadable', tone: 'danger' }, 1003);
    addServerNotice({ key: 'adult-hash-rollout', title: 'Rollout', tone: 'success' }, 1004);
    const keys = (input: Parameters<typeof readServerNotices>[0]) =>
      readServerNotices(input).notices.map(n => n.key);
    const system = ['adult-register-unreadable:2026-12-10', 'adult-hash-rollout'];
    assert.deepEqual(keys({ owner: 'u1', sinceAt: 0 }), ['mine', ...system]);
    assert.deepEqual(keys({ owner: 'u1', admin: false, sinceAt: 0 }), ['mine', ...system]);
    assert.deepEqual(keys({ owner: 'boss', admin: true, sinceAt: 0 }), ['writer:old:3', ...system]);
    // Sign-in off: every notice no one owns, as before.
    assert.deepEqual(keys({ owner: null, sinceAt: 0 }), ['writer:old:3', ...system]);
    // Nothing for u1 after its last: the cursor moves past others' notices all the same.
    const seen = readServerNotices({ owner: 'u1', sinceAt: 0 }).seq;
    addServerNotice({ key: 'later', owner: 'u2', title: 'Later', tone: 'success' }, 1005);
    addServerNotice({ key: 'clip:old', title: 'Old clip', tone: 'success' }, 1006);
    const after = readServerNotices({ owner: 'u1', afterSeq: seen });
    assert.deepEqual(after.notices, []);
    assert.ok(after.seq > seen);
  });

  it('a key that only looks like a system one is a job’s: an admin’s alone', () => {
    addServerNotice({ key: 'adult-hash-rollouts-x', title: 'Rollout-ish', tone: 'success' }, 1000);
    addServerNotice({ key: 'xadult-register-unreadable:1', title: 'Not it', tone: 'success' }, 1001);
    addServerNotice({ key: 'adult-register-unreadable', title: 'No day', tone: 'success' }, 1002);
    assert.deepEqual(readServerNotices({ owner: 'u1', sinceAt: 0 }).notices, []);
    assert.equal(readServerNotices({ owner: 'boss', admin: true, sinceAt: 0 }).notices.length, 3);
  });

  it('drops notices past two weeks', () => {
    const now = 100 * SERVER_NOTICE_KEEP_MS;
    addServerNotice({ key: 'old', title: 'Old', tone: 'success' }, now - SERVER_NOTICE_KEEP_MS - 1);
    addServerNotice({ key: 'new', title: 'New', tone: 'success' }, now);
    assert.deepEqual(readServerNotices({ owner: null, sinceAt: 0 }).notices.map(n => n.key), ['new']);
  });

  it('writes nothing without server storage', () => {
    delete process.env.PROMPT_DATA_DIR;
    addServerNotice({ key: 'x', title: 'X', tone: 'success' });
    assert.deepEqual(readServerNotices({ owner: null, sinceAt: 0 }), { notices: [], seq: 0 });
  });

  it('a clip job’s end is said by the server, to its owner', async () => {
    const done = startClipJob('lip-sync', async () => '/view?filename=done.mp4', { owner: 'u1' })!;
    await waitFor(() => getClipJob(done.id)?.status === 'completed');
    const failed = startClipJob('upscale', async () => Promise.reject(new Error('VRAM')), {
      owner: 'u1',
    })!;
    await waitFor(() => getClipJob(failed.id)?.status === 'error');
    assert.deepEqual(
      readServerNotices({ owner: 'u1', sinceAt: 0 }).notices.map(({ key, title, tone }) => ({ key, title, tone })),
      [
        { key: `clip:${done.id}`, title: 'Lip-sync is done', tone: 'success' },
        { key: `clip:${failed.id}`, title: 'Upscale to 4K didn’t finish', tone: 'danger' },
      ]
    );
  });

  it('a device says each once, and leaves a clip it is keeping to its tracker', () => {
    const notices = [
      { seq: 1, key: 'clip:a', at: 1, title: 'A', tone: 'success' as const },
      { seq: 2, key: 'clip:b', at: 2, title: 'B', tone: 'success' as const },
      { seq: 3, key: 'film:c', at: 3, title: 'C', tone: 'success' as const },
    ];
    const said = new Set(['film:c']);
    assert.deepEqual(
      noticesToSay(notices, key => said.has(key), new Set(['b'])).map(notice => notice.key),
      ['clip:a']
    );
  });
});
