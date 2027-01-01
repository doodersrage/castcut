/**
 * Round 108: GalleryUploadButton catches runGalleryImageImport rejections, reports the error
 * via onImported, and clears busy state.
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';
import * as React from 'react';
import { isValidElement, type ReactNode } from 'react';

type StateBox = { slots: unknown[]; at: number };
let box: StateBox = { slots: [], at: 0 };

mock.module('react', {
  namedExports: {
    ...React,
    useState(initial: unknown) {
      const own = box.slots;
      const index = box.at++;
      if (!(index in own)) {
        own[index] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
      }
      return [
        own[index],
        (next: unknown) => {
          own[index] = typeof next === 'function' ? (next as (prev: unknown) => unknown)(own[index]) : next;
        },
      ];
    },
    useRef: (initial: unknown) => (box.slots[box.at++] ??= { current: initial }),
  },
});

let uploadError: Error | null = null;
mock.module('@/lib/gallery/local-import', {
  namedExports: {
    importLocalImagesToGallery: async () => {
      if (uploadError) throw uploadError;
      return { imported: 1, failed: 0, errors: [] };
    },
  },
});

mock.module('@/lib/app/toast', {
  namedExports: {
    pushAppToast: () => undefined,
  },
});

type AnyProps = {
  children?: ReactNode;
  type?: string;
  onChange?: (event: { target: { files: File[]; value: string } }) => void;
};

function findInput(node: ReactNode): AnyProps | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findInput(child);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement<AnyProps>(node)) return null;
  if (node.props.type === 'file') return node.props;
  return findInput(node.props.children);
}

const flush = () => new Promise(resolve => setTimeout(resolve, 20));

beforeEach(() => {
  box = { slots: [], at: 0 };
  uploadError = null;
});

describe('GalleryUploadButton rejection handling', () => {
  it('passes rejection error to onImported instead of failing silently', async () => {
    const { default: GalleryUploadButton } = await import('./GalleryUploadButton');
    const reports: Array<{ imported: number; failed: number; errors: string[] }> = [];
    box.at = 0;
    const tree = GalleryUploadButton({
      onImported: result => reports.push(result),
    });
    const input = findInput(tree);
    assert.ok(input?.onChange, 'file input should be rendered');

    uploadError = new Error('upload boom');
    input.onChange({ target: { files: [{} as File], value: 'a.png' } });
    await flush();

    assert.deepEqual(reports, [{ imported: 0, failed: 1, errors: ['upload boom'] }]);
  });
});
