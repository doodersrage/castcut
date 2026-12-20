import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, beforeEach, afterEach } from 'node:test';
import { getCollabRoom, resetCollabRoomsForTests, updateCollabRoom } from './collab-store';
import { closeStudioDb } from '../sqlite/studio-db';
import { loadCollabRoom, saveCollabRoom } from '../sqlite/tables';

describe('collab-store', () => {
  const previousDataDir = process.env.PROMPT_DATA_DIR;
  let tempDir = '';

  beforeEach(() => {
    closeStudioDb();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-collab-'));
    process.env.PROMPT_DATA_DIR = tempDir;
    resetCollabRoomsForTests();
  });

  afterEach(() => {
    closeStudioDb();
    if (previousDataDir) {
      process.env.PROMPT_DATA_DIR = previousDataDir;
    } else {
      delete process.env.PROMPT_DATA_DIR;
    }
    if (tempDir) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('keeps rooms in memory and never writes them to studio.sqlite (2026-12-10)', async () => {
    await updateCollabRoom('user:a', current => ({
      ...current,
      draft: {
        projectId: 'default',
        peerId: 'peer-1',
        draft: 'hello world',
        updatedAt: Date.now(),
      },
    }));

    const room = await getCollabRoom('user:a');
    assert.equal(room.draft?.draft, 'hello world');
    // Not written: a draft's text stays off disk, and the old page-keyed rows are never read.
    assert.equal(loadCollabRoom('user:a'), null);
    assert.equal((await getCollabRoom('user:b')).draft, undefined);
  });

  it('never reads an old page-keyed room row (the shared "default" room)', async () => {
    saveCollabRoom('default', {
      peers: [],
      draft: { projectId: 'default', peerId: 'old', draft: 'old shared draft', updatedAt: 1 },
    });
    resetCollabRoomsForTests();
    assert.equal((await getCollabRoom('default')).draft, undefined);
    assert.equal((await getCollabRoom('user:local')).draft, undefined);
  });
});
