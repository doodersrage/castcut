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
        ...openShort(live),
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
    // As a browser stores an open Short with a script: its words are only in its Shots.
    const openShort = (cast: string) => ({
      slots: [{ id: 'morning' }],
      stills: [{ slotId: 'morning', fromTake: `${cast}-take` }],
      shortLink: { castId: cast, scriptId: `${cast}-script`, fingerprint: 'f', syncedAt: 1 },
    });
    await push(1, 'ada', 'bea');
    await push(2, 'cy', 'dee');
    const read = await PUT(
      new Request('http://x/api/storage?namespace=settings-cache', { method: 'PUT' })
    );
    const stored = (await read.json()).data.tools.day;
    assert.equal(stored.stillsCharacterId, 'cy');
    assert.deepEqual(Object.keys(stored.parkedDays).sort(), ['ada', 'bea', 'dee']);
    assert.deepEqual(stored.parkedDays.ada, { at: 0, ...openShort('ada') });
    assert.equal(stored.parkedDays.bea.slots[0].sceneHints, 'bea');
  });

  it('an older put-away copy takes the newer one, but not when it comes from a restored backup', async () => {
    const { POST, PUT } = await import('../../app/api/storage/route');
    const link = (syncedAt: number) => ({ castId: 'eve', scriptId: 'eve-script', fingerprint: 'f', syncedAt });
    const push = async (words: string, syncedAt: number, more = {}) => {
      const eve = { at: 1, slots: [{ id: 'morning', sceneHints: words }], shortLink: link(syncedAt) };
      const data = { shared: {}, tools: { day: { parkedDays: { eve } } }, updatedAt: syncedAt };
      const response = await POST(
        new Request('http://x/api/storage', {
          method: 'POST',
          body: JSON.stringify({ namespace: 'settings-cache', data, ...more }),
        })
      );
      assert.equal(response.status, 200);
      const read = await PUT(
        new Request('http://x/api/storage?namespace=settings-cache', { method: 'PUT' })
      );
      const stored = (await read.json()).data;
      assert.equal('restored' in stored, false);
      return stored.tools.day.parkedDays.eve.slots[0].sceneHints;
    };
    assert.equal(await push('newer', 200), 'newer');
    assert.equal(await push('older', 100), 'newer');
    assert.equal(await push('older', 100, { restored: 'yes' }), 'newer');
    assert.equal(await push('older', 100, { restored: true }), 'older');
  });
});
