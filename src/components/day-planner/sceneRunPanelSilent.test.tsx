/**
 * Round 111: SceneRunPanel "Discard run" pushes a danger toast when confirmLoss rejects instead
 * of failing silently.
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';
import * as React from 'react';
import { isValidElement, type ReactNode } from 'react';

mock.module('react', {
  namedExports: {
    ...React,
    useMemo: <T,>(fn: () => T) => fn(),
  },
});

const toasts: Array<{ tone?: string; text: string }> = [];

mock.module('@/lib/app/toast', {
  namedExports: {
    pushAppToast: (input: { tone?: string; text: string }) => {
      toasts.push(input);
    },
  },
});

mock.module('@/components/ui/confirm-loss', {
  namedExports: {
    confirmLoss: async () => {
      throw new Error('discard confirm boom');
    },
  },
});

mock.module('@/hooks/useComfyInventoryWatch', {
  namedExports: {
    useComfyInventoryWatch: () => ({ state: { kind: 'idle' }, retry: () => undefined }),
  },
});

mock.module('@/hooks/useNsfwGeneratorEnabled', {
  namedExports: {
    useNsfwGeneratorStatus: () => ({ enabled: false }),
  },
});

mock.module('@/lib/gallery/comfyui-gallery', {
  namedExports: {
    loadComfyGallery: () => [],
  },
});

mock.module('@/lib/model/picker', {
  namedExports: {
    installedComfyModels: () => [],
  },
});

mock.module('@/lib/day/scene-run', {
  namedExports: {
    animatePreviewsRun: (r: unknown) => r,
    animateKeptRun: (r: unknown) => r,
    previewsToAnimate: () => 0,
    flaggedByScene: () => [],
    keptTakesWithoutClip: () => 0,
    RUN_DEFAULT_MAX_MINUTES: 60,
    RUN_DEFAULT_MAX_TAKES: 20,
    RUN_MAX_TAKES: 100,
    runQueue: () => ({ queued: [], left: [], gone: [], minutes: 0 }),
    runTakesPerShot: () => 1,
    runShotsToChoose: () => [],
    sceneKeptForRun: () => false,
  },
});

mock.module('@/lib/day/run-tier', {
  namedExports: {
    FAST_FINAL_ENGINE: 'fibo',
    FAST_FINAL_LICENCE_NOTE: '',
    runTierEngine: () => undefined,
    sceneHeldFromFinals: () => false,
    withRunTier: (r: unknown) => r,
  },
});

type AnyProps = {
  children?: ReactNode;
  onClick?: () => void;
  testId?: string;
  'data-testid'?: string;
};

function findDiscard(node: ReactNode): AnyProps | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findDiscard(child);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement<AnyProps>(node)) return null;
  if (node.props.testId === 'scene-run-discard' || node.props['data-testid'] === 'scene-run-discard') {
    return node.props;
  }
  return findDiscard(node.props.children);
}

const flush = () => new Promise(resolve => setTimeout(resolve, 20));

beforeEach(() => {
  toasts.length = 0;
});

describe('SceneRunPanel Discard run rejection', () => {
  it('pushes danger toast when confirmLoss rejects', async () => {
    const { default: SceneRunPanel } = await import('./SceneRunPanel');
    const tree = SceneRunPanel({
      run: {
        id: 'r1',
        state: 'paused',
        items: [{ sceneId: 's1', state: 'pending' }],
        log: [],
        tier: 'final',
      } as never,
      scenes: [],
      onChange: () => undefined,
    });
    const btn = findDiscard(tree);
    assert.ok(btn?.onClick, 'scene-run-discard should be rendered');

    btn.onClick();
    await flush();

    assert.deepEqual(toasts, [{ tone: 'danger', text: 'discard confirm boom' }]);
  });
});
