/**
 * Restore from Recently deleted (and the Remove undo, which restores) is not a new take: the
 * entry comes back with the adult mark it had — none if it had none — never a fresh hold for the
 * picture check (CI e2e, 2026-12-07: a restored render stayed hidden).
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';

const added: Array<{ entry: unknown; options: unknown }> = [];
let addFails = false;
const trashed = {
  id: 't1',
  entry: {
    id: 'old',
    promptId: 'p',
    prompt: 'e2e gallery fixture',
    comfyUrl: '',
    status: 'completed',
    queuedAt: 1,
    images: [{ filename: 'a.png', subfolder: '', type: 'output' }],
  },
};
mock.module('./comfyui-gallery', {
  namedExports: {
    loadComfyGallery: () => added.map(({ entry }) => entry),
    addComfyGalleryEntry: (entry: unknown, options: unknown) => {
      if (addFails) throw new Error('storage full');
      added.push({ entry, options });
      return entry;
    },
  },
});
/** Recently deleted, as the module keeps it. */
let inTrash: Array<typeof trashed> = [];
mock.module('./trash', {
  namedExports: {
    loadTrash: () => inTrash,
    takeFromTrash: (id: string) => {
      const item = inTrash.find(entry => entry.id === id);
      inTrash = inTrash.filter(entry => entry.id !== id);
      return item;
    },
    addToTrash: (items: Array<typeof trashed>) => {
      inTrash = [...items, ...inTrash];
    },
    restoredGalleryEntry: (entry: ComfyGalleryEntry, id: string) => ({ ...entry, id }),
  },
});

const original = globalThis.fetch;
beforeEach(() => {
  added.length = 0;
  addFails = false;
  inTrash = [trashed];
});
afterEach(() => {
  globalThis.fetch = original;
});

describe('Restore from Recently deleted', () => {
  it('re-adds the entry as restored (its own mark), not as a new take', async () => {
    globalThis.fetch = (async () => new Response(JSON.stringify({ copied: true }))) as typeof fetch;
    const { restoreGalleryTrashItem } = await import('./trash-restore');
    await restoreGalleryTrashItem('t1');
    assert.deepEqual(added[0]!.options, { restored: true });
    assert.deepEqual(inTrash, [], 'restored: no longer in Recently deleted');
  });

  it('stays in Recently deleted when putting it back fails (#446)', async () => {
    globalThis.fetch = (async () => new Response('{}')) as typeof fetch;
    addFails = true;
    const { restoreGalleryTrashItem } = await import('./trash-restore');
    await assert.rejects(restoreGalleryTrashItem('t1'), /storage full/);
    assert.deepEqual(inTrash, [trashed]);
  });

  it('is still in Recently deleted while its files are copied: closing the page loses nothing (#446)', async () => {
    let during = -1;
    globalThis.fetch = (async () => {
      during = inTrash.length;
      return new Response('{}');
    }) as typeof fetch;
    const { restoreGalleryTrashItem } = await import('./trash-restore');
    await restoreGalleryTrashItem('t1');
    assert.equal(during, 1);
  });

  it('asked twice at once (Undo and Restore): it comes back once (#446)', async () => {
    globalThis.fetch = (async () => new Response('{}')) as typeof fetch;
    const { restoreGalleryTrashItem } = await import('./trash-restore');
    const [first, second] = await Promise.all([
      restoreGalleryTrashItem('t1'),
      restoreGalleryTrashItem('t1'),
    ]);
    assert.equal(added.length, 1);
    assert.equal(first?.id, second?.id);
  });

  it('a restored entry keeps its mark; with none it gets none — a new take is held to be read', async () => {
    const { addedEntryAdultMark, setPictureCheckOff } = await import('./picture-check');
    setPictureCheckOff(false);
    assert.equal(addedEntryAdultMark({}, [], { restored: true }), undefined);
    const passed = { state: 'passed' as const, at: 1 };
    assert.equal(addedEntryAdultMark({ adultCheck: passed }, [], { restored: true }), passed);
    // Made from a held take: restored, it still takes that take's mark.
    const parent = { id: 'w', adultCheck: { state: 'withheld' as const, at: 1 } };
    assert.equal(
      addedEntryAdultMark({ parentGalleryEntryId: 'w' }, [parent], { restored: true })?.state,
      'withheld'
    );
    assert.equal(addedEntryAdultMark({}, [])?.classify, true, 'a new take is held to be read');
  });
});
