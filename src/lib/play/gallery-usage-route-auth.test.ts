/**
 * GET /api/gallery/usage with sign-in on (Gallery item 3): who is asking comes from the session,
 * never from the page; nobody signed in gets 401; a user gets only their own saved work's places.
 * Kept apart from gallery-usage-server.test.ts: the signed-in user is a stand-in here.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

let asking: string | null = null;
let GET: typeof import('../../app/api/gallery/usage/route').GET;
let closeStudioDb: typeof import('../sqlite/studio-db').closeStudioDb;
let writeNamespaceStorage: typeof import('../sqlite/namespace-storage').writeNamespaceStorage;
const previousDataDir = process.env.PROMPT_DATA_DIR;
let dataDir = '';

before(async () => {
  const store = await import('../auth/store');
  const storageUser = await import('../storage/storage-user');
  mock.module('../auth/store', { namedExports: { ...store, isAuthEnabled: () => true } });
  mock.module('../storage/storage-user', {
    namedExports: { ...storageUser, resolveStorageUser: () => asking },
  });
  ({ GET } = await import('../../app/api/gallery/usage/route'));
  ({ closeStudioDb } = await import('../sqlite/studio-db'));
  ({ writeNamespaceStorage } = await import('../sqlite/namespace-storage'));
});
after(() => mock.reset());

const sceneWith = (takeId: string) => ({
  tools: {
    scene: {
      scenes: [
        {
          id: `scene-${takeId}`,
          castId: 'c',
          name: takeId,
          slot: { id: 'evening', label: 'Evening' },
          takes: [{ id: takeId, promptId: takeId, imageUrl: '/x.png', at: 1 }],
          keptTakeId: takeId,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    },
  },
});

describe('GET /api/gallery/usage, signed in', () => {
  beforeEach(() => {
    closeStudioDb();
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-usage-auth-'));
    process.env.PROMPT_DATA_DIR = dataDir;
    writeNamespaceStorage('settings-cache', sceneWith('job-of-a'), 'user-a');
    writeNamespaceStorage('settings-cache', sceneWith('job-of-b'), 'user-b');
  });
  afterEach(() => {
    closeStudioDb();
    if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = previousDataDir;
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('nobody signed in: 401', async () => {
    asking = null;
    const response = await GET(new Request('http://app/api/gallery/usage'));
    assert.equal(response.status, 401);
  });

  it('a user gets only their own places', async () => {
    asking = 'user-a';
    const response = await GET(new Request('http://app/api/gallery/usage'));
    assert.equal(response.status, 200);
    const body = (await response.json()) as { records: Array<{ refs: string[] }> };
    const refs = body.records.flatMap(record => record.refs);
    assert.ok(refs.includes('job-of-a'));
    assert.ok(!refs.includes('job-of-b'));
  });
});
