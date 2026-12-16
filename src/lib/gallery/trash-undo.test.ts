/**
 * #446: Trash keeps the newest 200 items. A bigger delete pushes the oldest out, and Undo then
 * brought back fewer than were deleted, without a word. It now says how many came back.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';
import { TRASH_LIMIT, galleryEntryTrashItem, normalizeTrash } from './trash';
import { undoBroughtBackText, undoGalleryDeletes } from './trash-undo';

const entry = (n: number): ComfyGalleryEntry =>
  ({
    id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    promptId: `p-${n}`,
    prompt: `render ${n}`,
    comfyUrl: '',
    status: 'completed',
    queuedAt: n,
    images: [],
  }) as ComfyGalleryEntry;

/** Delete `count` entries, then Undo: the toasts Undo shows. */
async function deleteThenUndo(count: number) {
  const now = Date.now();
  const deleted = Array.from({ length: count }, (_, n) =>
    galleryEntryTrashItem(entry(n), { now: now - n })
  );
  // What Trash keeps of them.
  const kept = new Set(normalizeTrash(deleted, now).map(item => item.id));
  const toasts: Array<{ text: string; tone?: string }> = [];
  const result = await undoGalleryDeletes(
    deleted.map(item => item.id),
    {
      restore: async id => (kept.has(id) ? { id } : null),
      toast: input => toasts.push(input),
    }
  );
  return { result, toasts };
}

describe('Undo after a Gallery delete (#446)', () => {
  it('205 deleted, then Undo: 200 of 205 brought back, and it says so', async () => {
    assert.equal(TRASH_LIMIT, 200);
    const { result, toasts } = await deleteThenUndo(205);
    assert.deepEqual(result, { broughtBack: 200, asked: 205 });
    assert.deepEqual(toasts, [
      {
        text: "Brought back 200 of 205. The other 5 had already left Trash, which keeps only the newest 200, so they can't be restored.",
        tone: 'warning',
      },
    ]);
  });

  it('50 deleted, then Undo: every one back, no warning', async () => {
    const { result, toasts } = await deleteThenUndo(50);
    assert.deepEqual(result, { broughtBack: 50, asked: 50 });
    assert.deepEqual(toasts, []);
  });

  it('a restore that throws counts as not brought back', async () => {
    const toasts: Array<{ text: string }> = [];
    await undoGalleryDeletes(['a', 'b', 'c'], {
      restore: async id => {
        if (id === 'b') throw new Error('storage full');
        return id === 'c' ? null : { id };
      },
      toast: input => toasts.push(input),
    });
    assert.match(toasts[0]?.text ?? '', /^Brought back 1 of 3\. The other 2 /);
  });

  it('the line: only when some are missing', () => {
    assert.equal(undoBroughtBackText(3, 3), null);
    assert.equal(undoBroughtBackText(0, 0), null);
  });

  it('the Gallery Undo goes through it (not a bare restore per id)', async () => {
    const { readFile } = await import('node:fs/promises');
    const hook = await readFile(new URL('../../hooks/useComfyUiGallery.ts', import.meta.url), 'utf8');
    assert.match(hook, /undoGalleryDeletes\(trashIds,/);
    assert.doesNotMatch(hook, /for \(const id of trashIds\) void restoreGalleryTrashItem\(id\)/);
  });
});
