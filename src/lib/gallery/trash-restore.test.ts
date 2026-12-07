/**
 * Restore from Recently deleted (and the Remove undo, which restores) is not a new take: the
 * entry comes back with the adult mark it had — none if it had none — never a fresh hold for the
 * picture check (CI e2e, 2026-12-07: a restored render stayed hidden).
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';

const added: Array<{ entry: unknown; options: unknown }> = [];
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
    addComfyGalleryEntry: (entry: unknown, options: unknown) => {
      added.push({ entry, options });
      return entry;
    },
  },
});
mock.module('./trash', {
  namedExports: {
    takeFromTrash: () => trashed,
    addToTrash: () => undefined,
    restoredGalleryEntry: (entry: ComfyGalleryEntry, id: string) => ({ ...entry, id }),
  },
});

const original = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = original;
});

describe('Restore from Recently deleted', () => {
  it('re-adds the entry as restored (its own mark), not as a new take', async () => {
    globalThis.fetch = (async () => new Response(JSON.stringify({ copied: true }))) as typeof fetch;
    const { restoreGalleryTrashItem } = await import('./trash-restore');
    await restoreGalleryTrashItem('t1');
    assert.deepEqual(added[0]!.options, { restored: true });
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
