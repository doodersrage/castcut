/**
 * Working out which rows wait reads the stored answers that aren't clear once, however many rows
 * there are, inside a transaction after a write too; and what a transaction read that was then
 * undone is not kept. Made-up rows and answers.
 */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { setUpExits, view } from './copies-of-held-harness';

setUpExits();

const load = async () => ({
  studio: await import('../sqlite/studio-db'),
  gallery: await import('../sqlite/gallery'),
  held: await import('../sqlite/adult-held'),
  heldServer: await import('../gallery/adult-held-server'),
  owners: await import('../sqlite/comfy-file-owners'),
  verdicts: await import('./server-verdict-server'),
});
let m: Awaited<ReturnType<typeof load>>;
beforeEach(async () => {
  m = await load();
});

const fileOf = (at: number) => ({ filename: `take-${at}.png`, subfolder: '', type: 'output' });
const shaOf = (at: number) => at.toString(16).padStart(64, '0');
/** Takes a page passed: every other one is confirmed by the server, the rest are not. */
function takes(count: number): void {
  const at = Date.now();
  m.gallery.upsertGalleryEntries(
    '',
    Array.from({ length: count }, (_, n) => ({
      ...{ id: `take-${n}`, promptId: `job-${n}`, prompt: 'A garden.', status: 'completed' },
      ...{ queuedAt: at, completedAt: at, comfyUrl: 'http://127.0.0.1:8188', images: [fileOf(n)] },
      adultCheck: { state: 'passed', at },
    })) as never
  );
  for (let n = 0; n < count; n += 2) m.verdicts.markEntryConfirmed(null, `take-${n}`, shaOf(n));
}
const waits = (at: number) =>
  m.owners.writeComfyFileCheck(
    `gate:f:output//take-${at}.png`,
    shaOf(at),
    'pending',
    `asked=age,bare|${m.verdicts.GATE_AGE_UNSETTLED_WHY}`
  );

/** How often the answers that aren't clear were read as a whole while this ran. */
function readsOf(work: () => unknown): number {
  const db = m.studio.getStudioDb();
  const prepare = db.prepare.bind(db);
  let reads = 0;
  db.prepare = (sql: string) => {
    if (/FROM comfy_file_checks\s+WHERE state <> 'clear'\s*$/.test(sql)) reads += 1;
    return prepare(sql);
  };
  try {
    work();
  } finally {
    db.prepare = prepare;
  }
  return reads;
}
/** In a transaction, after a write in it. */
const afterAWrite = (work: () => unknown) =>
  readsOf(() =>
    m.studio.withStudioTransaction(() => {
      waits(900);
      m.held.noteGalleryRowsChanged();
      work();
    })
  );
const holds = (at: number) =>
  m.heldServer.adultHeldIndexFor('').held({ entryId: `take-${at}`, url: view(fileOf(at).filename) });

describe('the answers that aren’t clear, read for a list of rows', () => {
  it('in a transaction after a write: once, not once a row', () => {
    takes(40);
    assert.equal(
      afterAWrite(() => m.held.adultUnconfirmedPassRegisterFor('')),
      1
    );
  });

  it('the whole held list: as often for many rows as for few', () => {
    takes(4);
    const few = afterAWrite(() => m.heldServer.adultHeldIndexFor(''));
    takes(40);
    assert.equal(
      afterAWrite(() => m.heldServer.adultHeldIndexFor('')),
      few
    );
  });

  it('an answer written in the transaction counts at once, and not once it is undone', () => {
    takes(4);
    assert.equal(holds(2), false);
    assert.throws(() =>
      m.studio.withStudioTransaction(() => {
        waits(2);
        assert.equal(holds(2), true, 'written');
        throw new Error('undone');
      })
    );
    assert.equal(holds(2), false, 'undone');
    waits(2);
    assert.equal(holds(2), true, 'written for good');
  });

  it('an answer undone inside the transaction is not kept either', () => {
    takes(4);
    m.studio.withStudioTransaction(() => {
      assert.throws(() =>
        m.studio.inStudioWrite(() => {
          waits(2);
          assert.equal(holds(2), true, 'written');
          throw new Error('undone');
        })
      );
      assert.equal(holds(2), false, 'undone');
    });
    assert.equal(holds(2), false);
  });
});
