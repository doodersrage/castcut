/** Importing a Cast bundle says which of its ComfyUI pictures were not written here, and why. */
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { importCastBundle } from './bundle-client';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const importWith = async (counts: { notOwned?: number; notChecked?: number; leftOutAtExport?: string; missingCountAtExport?: number; missingAtExport?: string[]; errors?: string[] }) => {
  const castData = JSON.stringify({
    kind: 'castcut-cast-bundle',
    version: 1,
    character: { id: 'c1', name: 'Made Up', version: 1, updatedAt: 1 },
  });
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    if (init?.method === 'PUT') return Response.json({ received: 3 });
    const { action } = JSON.parse(String(init?.body ?? '{}')) as { action?: string };
    return Response.json(
      action === 'start' ? { id: 'r1' } : { state: 'done', errors: counts.errors ?? [], castData, ...counts }
    );
  }) as typeof fetch;
  return importCastBundle(new File(['tar'], 'cast.tar'), () => undefined);
};

it('every picture written: nothing is said', async () => {
  assert.equal((await importWith({})).note, '');
});

it('left alone or not checked: both are said', async () => {
  const { note } = await importWith({ notOwned: 1, notChecked: 2 });
  assert.match(note, /^ 1 ComfyUI picture was left alone: /);
  assert.match(note, / 2 ComfyUI pictures could not be checked, so they were not restored: /);
});

it('bundle with manifest counts uses leftOutAtExport and does not double-count missingAtExport (#1013)', async () => {
  const missingAtExport = Array.from({ length: 200 }, (_, i) => `pic-${i}.png`);
  const leftOutAtExport =
    '250 ComfyUI pictures are not in this backup: they were not found in ComfyUI for this account, empty, or couldn’t be read when the backup was made.';
  const result = await importWith({ leftOutAtExport, missingCountAtExport: 250, missingAtExport, errors: ['bad.png: disk full'] });
  assert.match(result.note, /250 ComfyUI pictures are not in this backup/);
  assert.deepEqual(result.missing, ['bad.png']);
});

it('older bundle without manifest counts keeps missingAtExport and notes when the 200-name list may be higher (#1013)', async () => {
  const missingAtExport = Array.from({ length: 200 }, (_, i) => `pic-${i}.png`);
  const result = await importWith({ missingAtExport });
  assert.equal(result.missing.length, 200);
  assert.match(result.note, /may be higher/i);
});

it('keeps missingAtExport and may-be-higher note when leftOutAtExport has no comfyMissing count (#1013)', async () => {
  const leftOutAtExport = '1 unknown file was left out when this backup was made.';
  const three = await importWith({
    leftOutAtExport,
    missingAtExport: ['a.png', 'b.png', 'c.png'],
  });
  assert.match(three.note, /1 unknown file was left out/);
  assert.deepEqual(three.missing, ['a.png', 'b.png', 'c.png']);

  const twoHundred = await importWith({
    leftOutAtExport,
    missingAtExport: Array.from({ length: 200 }, (_, i) => `pic-${i}.png`),
  });
  assert.equal(twoHundred.missing.length, 200);
  assert.match(twoHundred.note, /may be higher/i);
});
