import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { closeStudioDb } from './studio-db';

/** Two browsers saving their settings to the real route and database (#690). */
describe('Shorts put away in two browsers, saved on the server', () => {
  const previousDataDir = process.env.PROMPT_DATA_DIR;
  let tempDir = '';
  before(() => {
    closeStudioDb();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-parked-'));
    process.env.PROMPT_DATA_DIR = tempDir;
  });
  after(() => {
    closeStudioDb();
    if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = previousDataDir;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('each keeps the other’s', async () => {
    const { POST, PUT } = await import('../../app/api/storage/route');
    const push = async (updatedAt: number, live: string, away: string) => {
      const day = {
        stillsCharacterId: live,
        parkedDays: { [away]: { at: updatedAt, slots: [{ id: 'morning', sceneHints: away }] } },
      };
      const response = await POST(
        new Request('http://x/api/storage', {
          method: 'POST',
          body: JSON.stringify({
            namespace: 'settings-cache',
            data: { shared: {}, tools: { day }, updatedAt },
          }),
        })
      );
      assert.equal(response.status, 200);
    };
    await push(1, 'ada', 'bea');
    await push(2, 'cy', 'dee');
    const read = await PUT(
      new Request('http://x/api/storage?namespace=settings-cache', { method: 'PUT' })
    );
    const stored = (await read.json()).data.tools.day;
    assert.equal(stored.stillsCharacterId, 'cy');
    assert.deepEqual(Object.keys(stored.parkedDays).sort(), ['bea', 'dee']);
    assert.equal(stored.parkedDays.bea.slots[0].sceneHints, 'bea');
  });
});
