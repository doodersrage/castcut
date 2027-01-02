/**
 * Round 111: GalleryImportTools "Re-queue" and "New variation (new seed)" show the error
 * message when requeueComfyJob rejects instead of failing silently.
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
          own[index] =
            typeof next === 'function' ? (next as (prev: unknown) => unknown)(own[index]) : next;
        },
      ];
    },
  },
});

let requeueError: Error | null = null;
mock.module('@/lib/comfyui/requeue', {
  namedExports: {
    requeueComfyJob: async () => {
      if (requeueError) throw requeueError;
      return { ok: true, held: false };
    },
    requeueUpscaleFromGalleryEntry: async () => ({ ok: true, held: false }),
    requeueRefineFromGalleryEntry: async () => ({ ok: true, held: false }),
  },
});
mock.module('@/lib/gallery/comfyui-gallery-client', {
  namedExports: {
    importCompletedHostJobs: async () => ({ imported: 0, upgraded: 0, skipped: 0, hosts: 1 }),
  },
});
mock.module('@/lib/gallery/sidecar-entry', {
  namedExports: {
    galleryEntryFromSidecar: () => null,
  },
});
mock.module('@/lib/prompt/sidecar', {
  namedExports: {
    sidecarNegativePrompt: () => '',
    sidecarRequeueContext: () => ({}),
  },
});
mock.module('@/lib/comfyui/runtime', {
  namedExports: { resolveSelectedWorkflowRuntime: () => undefined },
});
mock.module('@/lib/app/toast', {
  namedExports: { toastHeldMax: () => undefined },
});
mock.module('@/components/PngMetadataImportButton', {
  namedExports: { default: () => null },
});
mock.module('@/components/gallery/GalleryUploadButton', {
  namedExports: { default: () => null },
});
mock.module('@/components/QueueOrchestrationPanel', {
  namedExports: { default: () => null },
});
mock.module('@/components/SidecarImportButton', {
  namedExports: { default: () => null },
});

type AnyProps = {
  children?: ReactNode;
  onClick?: () => void;
  onImport?: (s: { positive: string; tool: string }) => void;
};

function findButton(node: ReactNode, label: string): AnyProps | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findButton(child, label);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement<AnyProps>(node)) return null;
  if (node.props.children === label) return node.props;
  return findButton(node.props.children, label);
}

function triggerSidecarImport(node: ReactNode): void {
  if (Array.isArray(node)) {
    node.forEach(triggerSidecarImport);
    return;
  }
  if (!isValidElement<AnyProps>(node)) return;
  if (typeof node.props.onImport === 'function') {
    node.props.onImport({ positive: 'a portrait', tool: 'image' });
    return;
  }
  triggerSidecarImport(node.props.children);
}

function collectText(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(collectText).join(' ');
  if (isValidElement<AnyProps>(node)) return collectText(node.props.children);
  return '';
}

const flush = () => new Promise(resolve => setTimeout(resolve, 20));

beforeEach(() => {
  box = { slots: [], at: 0 };
  requeueError = null;
});

describe('GalleryImportTools requeue rejections', () => {
  for (const label of ['Re-queue', 'New variation (new seed)'] as const) {
    it(`${label} shows error when requeueComfyJob rejects`, async () => {
      const { default: GalleryImportTools } = await import('./GalleryImportTools');
      box.at = 0;
      triggerSidecarImport(GalleryImportTools());

      box.at = 0;
      const tree = GalleryImportTools();
      const btn = findButton(tree, label);
      assert.ok(btn?.onClick, `${label} button should be rendered`);

      requeueError = new Error(`${label} boom`);
      btn.onClick();
      await flush();

      box.at = 0;
      assert.match(collectText(GalleryImportTools()), new RegExp(`${label.replace(/[()]/g, '\\$&')} boom`));
    });
  }
});
