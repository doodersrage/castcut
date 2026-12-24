/**
 * #446: a card's menu removes an unused file without a question, unless Recently deleted is full:
 * the older item it pushes out can't be brought back, so it asks first (the delete rule).
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';
import type { ComfyGalleryEntry } from '@/lib/gallery/comfyui-gallery-entry';

let inTrash = 0;
let answer = false;
const asked: Array<{ title: string; body?: unknown }> = [];

mock.module('@/components/ui/ConfirmDialog', {
  namedExports: {
    confirmAction: async (input: { title: string; body?: unknown }) => {
      asked.push(input);
      return answer;
    },
  },
});
mock.module('@/lib/gallery/trash', {
  namedExports: { TRASH_LIMIT: 200, loadTrash: () => Array.from({ length: inTrash }) },
});
mock.module('@/lib/gallery/usage-client', {
  namedExports: {
    GALLERY_USAGE_UNTRACED_NOTE: '',
    refreshGalleryUsage: async () => ({}),
    galleryRemovePlanFrom: () => ({ kind: 'clear' }),
  },
});

const entry = { id: 'a', prompt: 'a render' } as ComfyGalleryEntry;
const remove = async () => {
  const { confirmGalleryRemove } = await import('./galleryRemoveCheck');
  return confirmGalleryRemove([entry], null);
};

describe('Remove from a card’s menu with Recently deleted full (#446)', () => {
  beforeEach(() => {
    inTrash = 200;
    answer = false;
    asked.length = 0;
  });

  it('asks first, naming the older item that goes', async () => {
    assert.equal(await remove(), false);
    assert.equal(asked.length, 1);
    assert.equal(asked[0]!.body, "Recently deleted keeps only the newest 200 items, so 1 older item can't be restored.");
    answer = true;
    assert.equal(await remove(), true);
  });

  it('with room left: no question', async () => {
    inTrash = 199;
    assert.equal(await remove(), true);
    assert.equal(asked.length, 0);
  });
});
