/**
 * #446: a card's menu removes an unused file without a question, and the notice after it says
 * when an older item left a full Recently deleted. With notices off there is nowhere to say it,
 * so it asks first.
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';
import type { ComfyGalleryEntry } from '@/lib/gallery/comfyui-gallery-entry';

let inTrash = 0;
let noticesOn = true;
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
mock.module('@/lib/app/toast', {
  namedExports: { loadToastPreferenceEnabled: () => noticesOn },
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
    noticesOn = true;
    answer = false;
    asked.length = 0;
  });

  it('notices off: asks first, naming the older item that goes', async () => {
    noticesOn = false;
    assert.equal(await remove(), false);
    assert.equal(asked.length, 1);
    assert.equal(asked[0]!.body, 'Trash keeps 200 items, so 1 older item leaves Trash.');
    answer = true;
    assert.equal(await remove(), true);
  });

  it('notices on: no question, the notice says it', async () => {
    assert.equal(await remove(), true);
    assert.equal(asked.length, 0);
  });

  it('notices off with room left: no question', async () => {
    noticesOn = false;
    inTrash = 199;
    assert.equal(await remove(), true);
    assert.equal(asked.length, 0);
  });
});
