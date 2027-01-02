/**
 * Round 106: GalleryCardHoverActions and GalleryCardMenuQueueSection "Lock" face actions push a
 * danger toast when applyGalleryFaceToSession rejects instead of failing silently.
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';
import { isValidElement, type ReactNode } from 'react';

const toasts: Array<{ tone?: string; text: string }> = [];
let faceError: Error | null = null;

mock.module('next/navigation', {
  namedExports: {
    useRouter: () => ({ push: () => undefined }),
  },
});

mock.module('@/lib/app/toast', {
  namedExports: {
    pushAppToast: (input: { tone?: string; text: string }) => {
      toasts.push(input);
    },
  },
});

mock.module('@/lib/gallery/identity-lock', {
  namedExports: {
    galleryEntryCanLockFace: () => true,
    applyGalleryFaceToSession: async () => {
      if (faceError) throw faceError;
      return { ok: true };
    },
  },
});

mock.module('@/lib/gallery/stack-restore', {
  namedExports: {
    applyGalleryPromptAndStackToSession: () => undefined,
    applyGalleryStackToSession: () => undefined,
    galleryEntryCanSaveLook: () => false,
    galleryEntryHasRestorableStack: () => false,
    saveGalleryLookFromEntry: () => undefined,
  },
});

mock.module('@/lib/gallery/tool-href', {
  namedExports: {
    galleryToolHrefForEntry: () => '/image',
    galleryToolLabel: () => 'Image',
  },
});

mock.module('@/lib/gallery/comfyui-gallery', {
  namedExports: {
    hasLocalStoredWorkflow: () => false,
  },
});

mock.module('@/lib/gallery/comfyui-gallery-export', {
  namedExports: {
    downloadGalleryImage: async () => undefined,
  },
});

mock.module('@/lib/edit/improve-output', {
  namedExports: {
    startImproveFromGalleryEntry: () => undefined,
    startInpaintFromGalleryEntry: () => undefined,
  },
});

mock.module('@/lib/engine/settings', {
  namedExports: {
    loadEngineSettings: () => ({ engine: 'local' }),
  },
});

mock.module('@/lib/engine/capabilities', {
  namedExports: {
    isCloudEngine: () => false,
  },
});

mock.module('@/components/gallery/GalleryExperimentToolsContext', {
  namedExports: {
    useGalleryExperimentToolsHidden: () => false,
  },
});

type AnyProps = {
  children?: ReactNode;
  onClick?: () => void;
  'data-testid'?: string;
};

function findByTestId(node: ReactNode, testId: string): AnyProps | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findByTestId(child, testId);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement<AnyProps>(node)) return null;
  if (node.props['data-testid'] === testId) return node.props;
  return findByTestId(node.props.children, testId);
}

const flush = () => new Promise(resolve => setTimeout(resolve, 20));

beforeEach(() => {
  toasts.length = 0;
  faceError = null;
});

describe('gallery lock face rejection handling', () => {
  it('GalleryCardHoverActions shows danger toast when applyGalleryFaceToSession rejects', async () => {
    const { GalleryCardHoverActions } = await import('./GalleryCardHoverActions');
    const tree = GalleryCardHoverActions({
      entry: { id: 'e1', status: 'completed', tool: 'image' },
      layout: 'grid',
      playbackIndex: 0,
      isVideoHero: false,
      leanHoverActions: false,
      onOpenImage: () => undefined,
      onRequeue: () => undefined,
      onDownloadError: () => undefined,
    } as never);
    const btn = findByTestId(tree, 'gallery-lock-face');
    assert.ok(btn?.onClick, 'gallery-lock-face should be rendered');

    faceError = new Error('hover face boom');
    btn.onClick();
    await flush();

    assert.deepEqual(toasts, [{ tone: 'danger', text: 'hover face boom' }]);
  });

  it('GalleryCardMenuQueueSection shows danger toast when applyGalleryFaceToSession rejects', async () => {
    const { GalleryQueueSection } = await import('./GalleryCardMenuQueueSection');
    const tree = GalleryQueueSection({
      entry: { id: 'e1', status: 'completed', tool: 'image' },
      comfyHostLabel: null,
      onCancel: () => undefined,
      onRequeue: () => undefined,
      onRestoreExactGraph: () => undefined,
      router: { push: () => undefined },
      setMenuOpen: () => undefined,
    } as never);
    const btn = findByTestId(tree, 'gallery-lock-face-menu');
    assert.ok(btn?.onClick, 'gallery-lock-face-menu should be rendered');

    faceError = new Error('menu face boom');
    btn.onClick();
    await flush();

    assert.deepEqual(toasts, [{ tone: 'danger', text: 'menu face boom' }]);
  });
});
