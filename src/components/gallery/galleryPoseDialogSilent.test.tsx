/**
 * Round 111: GalleryPoseDialog "Save" shows the error text when savePhotoPoseToLibrary throws
 * instead of leaving an unhandled rejection.
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';
import * as React from 'react';
import { isValidElement, type ReactNode } from 'react';

type StateBox = { slots: unknown[]; at: number; effects: Array<() => void> };
let hostBox: StateBox = { slots: [], at: 0, effects: [] };
let dialogBox: StateBox = { slots: [], at: 0, effects: [] };
let activeBox = hostBox;

mock.module('react', {
  namedExports: {
    ...React,
    useState(initial: unknown) {
      const own = activeBox.slots;
      const index = activeBox.at++;
      if (!(index in own)) {
        own[index] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
      }
      return [
        own[index],
        (next: unknown) => {
          own[index] =
            typeof next === 'function' ? (next as (prev: unknown) => unknown)(own[index]) : next;
        },
      ];
    },
    useId: () => 'pose-dialog',
    useEffect: (fn: () => void) => {
      activeBox.effects.push(fn);
    },
  },
});

mock.module('next/link', {
  namedExports: { default: ({ children }: { children?: ReactNode }) => children ?? null },
});
mock.module('@/components/pose/PoseBodiesSvg', {
  namedExports: { default: () => null },
});
mock.module('@/components/ui/Dialog', {
  namedExports: { default: ({ children }: { children?: ReactNode }) => children ?? null },
});
mock.module('@/lib/gallery/comfyui-gallery', {
  namedExports: {
    getGalleryEntryById: () => ({ id: 'e1' }),
    galleryEntryPrimaryViewUrl: () => '/api/e1.png',
  },
});
mock.module('@/lib/pose/targets', {
  namedExports: {
    poseTargetGroups: () => [],
  },
});
mock.module('@/lib/pose/import-layouts', {
  namedExports: {
    POSE_IMPORT_GROUPS: [{ label: 'Basic', ids: ['stand'] }],
  },
});
mock.module('@/lib/pose/layout-labels', {
  namedExports: {
    poseLayoutLabel: () => 'Standing',
  },
});
mock.module('@/lib/pose/library-import', {
  namedExports: {
    readPoseFromImageUrl: async () => ({ width: 100, height: 100, people: [] }),
    savePhotoPoseToLibrary: () => {
      throw new Error('pose save boom');
    },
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

function collectText(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(collectText).join(' ');
  if (isValidElement<AnyProps>(node)) return collectText(node.props.children);
  return '';
}

const flush = () => new Promise(resolve => setTimeout(resolve, 20));

let listener: ((event: Event) => void) | null = null;
beforeEach(() => {
  hostBox = { slots: [], at: 0, effects: [] };
  dialogBox = { slots: [], at: 0, effects: [] };
  activeBox = hostBox;
  listener = null;
  globalThis.window = {
    addEventListener: (_name: string, fn: (event: Event) => void) => {
      listener = fn;
    },
    removeEventListener: () => undefined,
  } as unknown as Window & typeof globalThis;
});

describe('GalleryPoseDialog Save rejection', () => {
  it('shows error text when savePhotoPoseToLibrary throws', async () => {
    const { default: GalleryPoseDialogHost } = await import('./GalleryPoseDialog');
    activeBox = hostBox;
    hostBox.at = 0;
    hostBox.effects = [];
    GalleryPoseDialogHost();
    for (const eff of hostBox.effects) eff();
    assert.ok(listener);
    listener({ detail: 'e1' } as unknown as Event);

    activeBox = hostBox;
    hostBox.at = 0;
    const dialogElement = GalleryPoseDialogHost();
    assert.ok(isValidElement(dialogElement) && typeof dialogElement.type === 'function');
    const DialogFn = dialogElement.type as (p: unknown) => ReactNode;

    activeBox = dialogBox;
    dialogBox.at = 0;
    dialogBox.effects = [];
    DialogFn(dialogElement.props);
    for (const eff of dialogBox.effects) eff();
    await flush();

    dialogBox.at = 0;
    const loaded = DialogFn(dialogElement.props);
    const saveBtn = findByTestId(loaded, 'gallery-pose-save');
    assert.ok(saveBtn?.onClick, 'gallery-pose-save should be rendered');

    saveBtn.onClick();
    await flush();

    dialogBox.at = 0;
    const after = DialogFn(dialogElement.props);
    assert.match(collectText(after), /pose save boom/);
  });
});
