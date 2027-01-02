/**
 * Round 112: OutfitLookbookButton closes the sheet and pushes a danger toast when opening
 * the lookbook fails.
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';
import { isValidElement, type ReactNode } from 'react';

const toasts: Array<{ tone?: string; text: string }> = [];
let closed = false;

mock.module('@/lib/app/toast', {
  namedExports: {
    pushAppToast: (input: { tone?: string; text: string }) => {
      toasts.push(input);
    },
  },
});
mock.module('@/lib/print/print-sheets-client', {
  namedExports: {
    openPrintSheetLater: () => ({
      show: () => undefined,
      close: () => {
        closed = true;
      },
    }),
  },
});
mock.module('@/lib/fitting/saved-garments', {
  namedExports: { loadSavedFittingGarments: () => [] },
});
mock.module('@/lib/wardrobe/footwear-saved', {
  namedExports: { loadSavedFootwear: () => [] },
});
mock.module('@/lib/print/print-held', {
  namedExports: {
    heldPrintPictures: async () => {
      throw new Error('lookbook boom');
    },
  },
});

const flush = () => new Promise(resolve => setTimeout(resolve, 20));

beforeEach(() => {
  toasts.length = 0;
  closed = false;
});

describe('OutfitLookbookButton rejection', () => {
  it('closes the sheet and pushes a danger toast when heldPrintPictures rejects', async () => {
    const { default: OutfitLookbookButton } = await import('./OutfitLookbookButton');
    const tree = OutfitLookbookButton({});
    assert.ok(isValidElement<{ onClick?: () => void }>(tree));
    assert.ok(tree.props.onClick);

    tree.props.onClick();
    await flush();

    assert.equal(closed, true);
    assert.deepEqual(toasts, [{ tone: 'danger', text: 'lookbook boom' }]);
  });
});
