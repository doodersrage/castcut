/**
 * Round 118: GalleryPanelChrome Upload images explains why it is disabled while uploading.
 */
import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import { isValidElement, type ReactNode } from 'react';

mock.module('@/components/gallery/GalleryModeSwitch', {
  namedExports: { default: () => null },
});
mock.module('@/lib/gallery/manage-mode', {
  namedExports: {
    useGalleryManageMode: () => false,
    setGalleryManageMode: () => undefined,
  },
});

type AnyProps = {
  children?: ReactNode;
  label?: string;
  disabledReason?: string | null;
};

function findAction(node: ReactNode, label: string): AnyProps | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findAction(child, label);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement<AnyProps>(node)) return null;
  if (node.props.label === label) return node.props;
  return findAction(node.props.children, label);
}

describe('GalleryPanelChrome Upload images disabled reason', () => {
  it('explains why Upload images is disabled while uploading', async () => {
    const { GalleryPanelHeader } = await import('./GalleryPanelChrome');
    const tree = GalleryPanelHeader({
      uploading: true,
      onUpload: () => undefined,
      onRefreshPending: () => undefined,
      activeJobs: 0,
    } as never);
    assert.equal(findAction(tree, 'Uploading…')?.disabledReason, 'Wait for the upload to finish.');
  });
});
