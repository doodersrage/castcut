/**
 * #446: Recently deleted keeps the newest 200 items. A bigger delete pushes the oldest out, and Undo then
 * brought back fewer than were deleted, without a word. It now says how many came back, and why
 * the rest didn't.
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

const GONE = (n: number) =>
  ` ${n} had already left Recently deleted, which keeps only the newest 200, so they can't be restored.`;
const FAILED = (n: number) =>
  ` ${n} couldn't be restored because of an error; look for them in Recently deleted.`;

/** Undo with a scripted restore: the outcome, the toasts and the warnings. */
async function undo(ids: string[], restore: (id: string) => Promise<unknown>) {
  const toasts: Array<{ text: string; tone?: string }> = [];
  const warnings: string[] = [];
  const result = await undoGalleryDeletes(ids, {
    restore,
    toast: input => toasts.push(input),
    warn: (...args) => warnings.push(args.join(' ')),
  });
  return { result, toasts, warnings };
}

/** Delete `count` entries, then Undo: only what Recently deleted kept comes back. */
async function deleteThenUndo(count: number) {
  const now = Date.now();
  const deleted = Array.from({ length: count }, (_, n) =>
    galleryEntryTrashItem(entry(n), { now: now - n })
  );
  const kept = new Set(normalizeTrash(deleted, now).map(item => item.id));
  return undo(
    deleted.map(item => item.id),
    async id => (kept.has(id) ? { id } : null)
  );
}

const ids = (n: number) => Array.from({ length: n }, (_, i) => `t${i}`);

describe('Undo after a Gallery delete (#446)', () => {
  it('205 deleted, then Undo: 200 of 205 brought back, and it says so', async () => {
    assert.equal(TRASH_LIMIT, 200);
    const { result, toasts, warnings } = await deleteThenUndo(205);
    assert.deepEqual(result, { asked: 205, broughtBack: 200, gone: 5, failed: 0 });
    assert.deepEqual(toasts, [{ text: `Brought back 200 of 205.${GONE(5)}`, tone: 'warning' }]);
    assert.deepEqual(warnings, []);
  });

  it('50 deleted, then Undo: every one back, no toast', async () => {
    const { result, toasts } = await deleteThenUndo(50);
    assert.deepEqual(result, { asked: 50, broughtBack: 50, gone: 0, failed: 0 });
    assert.deepEqual(toasts, []);
  });

  it('all gone: none brought back', async () => {
    const { toasts } = await undo(ids(4), async () => null);
    assert.deepEqual(toasts, [{ text: `Brought back 0 of 4.${GONE(4)}`, tone: 'warning' }]);
  });

  it('one throws: counted apart from the gone ones, and the error is logged once', async () => {
    const { result, toasts, warnings } = await undo(ids(3), async id => {
      if (id === 't1') throw new Error('storage full');
      return { id };
    });
    assert.deepEqual(result, { asked: 3, broughtBack: 2, gone: 0, failed: 1 });
    assert.deepEqual(toasts, [{ text: `Brought back 2 of 3.${FAILED(1)}`, tone: 'warning' }]);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0]!, /1 restore\(s\) failed; first error: storage full/);
  });

  it('a mix: some back, some gone, some failed', async () => {
    const { result, toasts, warnings } = await undo(ids(6), async id => {
      if (id === 't0' || id === 't1') return { id };
      if (id === 't2' || id === 't3' || id === 't4') return null;
      throw new Error(`boom ${id}`);
    });
    assert.deepEqual(result, { asked: 6, broughtBack: 2, gone: 3, failed: 1 });
    assert.deepEqual(toasts, [
      { text: `Brought back 2 of 6.${GONE(3)}${FAILED(1)}`, tone: 'warning' },
    ]);
    assert.equal(warnings.length, 1);
  });

  it('two throw: one warning, with the count and the first message', async () => {
    const { warnings, toasts } = await undo(ids(2), async id => {
      throw new Error(`boom ${id}`);
    });
    assert.deepEqual(warnings, ['[gallery undo] 2 restore(s) failed; first error: boom t0']);
    assert.equal(toasts[0]?.text, `Brought back 0 of 2.${FAILED(2)}`);
  });

  it('the line: only when some are missing', () => {
    assert.equal(undoBroughtBackText({ asked: 3, broughtBack: 3, gone: 0, failed: 0 }), null);
    assert.equal(undoBroughtBackText({ asked: 0, broughtBack: 0, gone: 0, failed: 0 }), null);
    assert.doesNotMatch(
      undoBroughtBackText({ asked: 2, broughtBack: 1, gone: 1, failed: 0 }) ?? '',
      /Trash/
    );
  });

  it('the Gallery Undo goes through it (not a bare restore per id)', async () => {
    const { readFile } = await import('node:fs/promises');
    const hook = await readFile(new URL('../../hooks/useComfyUiGallery.ts', import.meta.url), 'utf8');
    assert.match(hook, /undoGalleryDeletes\(trashIds,/);
    assert.doesNotMatch(hook, /for \(const id of trashIds\) void restoreGalleryTrashItem\(id\)/);
  });
});
