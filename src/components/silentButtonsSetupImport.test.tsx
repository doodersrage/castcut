/**
 * Round 104: Heal & ready (FirstQueueSetupModal, SetupReadinessBanner) and imported-output
 * actions (GalleryImportTools: Upscale Final, Upscale Max, Refine) catch rejections, clear busy
 * state where applicable, and show the error message instead of failing silently.
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';
import * as React from 'react';
import { isValidElement, type ReactNode } from 'react';

type StateBox = { slots: unknown[]; at: number; effects: Array<() => void> };
let box: StateBox = { slots: [], at: 0, effects: [] };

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
    useCallback: <T,>(fn: T) => fn,
    useEffect: (fn: () => void) => {
      box.effects.push(fn);
    },
  },
});

const flush = () => new Promise(resolve => setTimeout(resolve, 20));

let healError: Error | null = null;
mock.module('@/lib/app/first-run-setup', {
  namedExports: {
    runHealAndReady: async () => {
      if (healError) throw healError;
      return { comfyOk: true, systemWorkflowsEnabled: true, message: 'Ready' };
    },
  },
});

mock.module('@/lib/comfyui/comfy-setup-intent', {
  namedExports: {
    COMFY_QUEUE_INTENT_EVENT: 'intent',
    hasComfyQueueIntent: () => true,
  },
});

mock.module('@/lib/settings/cache', {
  namedExports: {
    SETTINGS_CACHE_UPDATED_EVENT: 'settings',
    loadSettingsCache: () => ({ shared: { inferenceEngine: 'local', useSystemWorkflows: false } }),
  },
});

mock.module('@/lib/engine/capabilities', {
  namedExports: {
    cloudEngineOption: () => ({ label: 'Cloud' }),
    engineDisplayName: () => 'Cloud',
    isCloudEngine: () => false,
    normalizeEngineId: (id: unknown) => String(id ?? 'local'),
  },
});

mock.module('@/lib/storage/browser-storage', {
  namedExports: {
    whenBrowserStorageReady: async () => undefined,
  },
});

mock.module('@/lib/batch/schedule-after-commit', {
  namedExports: {
    scheduleAfterCommit: (fn: () => void) => fn(),
  },
});

mock.module('@/lib/app/onboarding-store', {
  namedExports: {
    ONBOARDING_UPDATED_EVENT: 'onboarding',
    loadOnboardingState: () => ({}),
  },
});

mock.module('@/lib/app/first-queue-setup', {
  namedExports: {
    dismissFirstQueueSetupModal: () => undefined,
  },
});

mock.module('@/lib/app/first-run-dismiss', {
  namedExports: {
    FIRST_QUEUE_SETUP_RESET_EVENT: 'reset',
    FIRST_RUN_SETUP_DISMISSED_EVENT: 'dismiss',
    dismissFirstRunSetupSurfaces: () => undefined,
    isFirstRunSetupDismissed: () => false,
  },
});

mock.module('@/lib/server/local-observability', {
  namedExports: {
    noteFirstQueueSetupBlockedStep: () => undefined,
    noteFirstQueueSetupCompletedMetric: () => undefined,
    noteFirstQueueSetupDismissedMetric: () => undefined,
    noteFirstQueueSetupShownMetric: () => undefined,
  },
});

mock.module('@/lib/engine/render-backend-status', {
  namedExports: {
    useRenderBackend: () => ({ state: 'online' }),
  },
});

mock.module('@/hooks/useWorkspaceMode', {
  namedExports: {
    useWorkspaceMode: () => 'studio',
  },
});

mock.module('@/lib/settings/comfyui-nav', {
  namedExports: {
    settingsComfyUiSectionHref: () => '/settings',
  },
});

mock.module('@/components/BrandBars', {
  namedExports: { default: () => null },
});
mock.module('@/components/BrandMark', {
  namedExports: { default: () => null },
});
mock.module('next/link', {
  namedExports: { default: ({ children }: { children?: ReactNode }) => children ?? null },
});

let upscaleError: Error | null = null;
let refineError: Error | null = null;
mock.module('@/lib/comfyui/requeue', {
  namedExports: {
    requeueComfyJob: async () => ({ ok: true, held: false }),
    requeueUpscaleFromGalleryEntry: async () => {
      if (upscaleError) throw upscaleError;
      return { ok: true, held: false };
    },
    requeueRefineFromGalleryEntry: async () => {
      if (refineError) throw refineError;
      return { ok: true, held: false };
    },
  },
});

mock.module('@/lib/gallery/comfyui-gallery-client', {
  namedExports: {
    importCompletedHostJobs: async () => ({ imported: 0, upgraded: 0, skipped: 0, hosts: 1 }),
  },
});

mock.module('@/lib/gallery/sidecar-entry', {
  namedExports: {
    galleryEntryFromSidecar: () => ({ id: 'entry-1', outputImageUrl: '/api/out.png' }),
  },
});

mock.module('@/lib/prompt/sidecar', {
  namedExports: {
    sidecarNegativePrompt: () => '',
    sidecarRequeueContext: () => ({}),
  },
});

mock.module('@/lib/comfyui/runtime', {
  namedExports: {
    resolveSelectedWorkflowRuntime: () => undefined,
  },
});

mock.module('@/lib/app/toast', {
  namedExports: {
    toastHeldMax: () => undefined,
  },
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

let triggerImport: ((sidecar: { positive: string; tool: string }) => void) | null = null;
mock.module('@/components/SidecarImportButton', {
  namedExports: {
    default: ({ onImport }: { onImport: (s: { positive: string; tool: string }) => void }) => {
      triggerImport = onImport;
      return null;
    },
  },
});

type AnyProps = {
  children?: ReactNode;
  onClick?: () => void;
  loading?: boolean;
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

function collectText(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(collectText).join(' ');
  if (isValidElement<AnyProps>(node)) return collectText(node.props.children);
  return '';
}

function render<T>(fn: () => T): T {
  box.at = 0;
  box.effects = [];
  return fn();
}

beforeEach(() => {
  box = { slots: [], at: 0, effects: [] };
  healError = null;
  upscaleError = null;
  refineError = null;
  triggerImport = null;
  globalThis.window = {
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    setTimeout: () => 0,
  } as unknown as Window & typeof globalThis;
  globalThis.fetch = (async () => ({
    json: async () => ({ comfyui: { ok: false } }),
  })) as unknown as typeof fetch;
});

describe('silent buttons show error on rejection', () => {
  it('FirstQueueSetupModal Heal & ready clears busy and shows error', async () => {
    const { default: FirstQueueSetupModal } = await import('./FirstQueueSetupModal');
    const { HEAL_READY_LABEL } = await import('@/lib/app/setup-copy');
    render(() => FirstQueueSetupModal());
    for (const effect of box.effects) effect();
    await flush();

    const opened = render(() => FirstQueueSetupModal());
    const button = findButton(opened, HEAL_READY_LABEL);
    assert.ok(button?.onClick, 'Heal & ready button should be rendered');

    healError = new Error('heal boom modal');
    button.onClick();
    await flush();

    const after = render(() => FirstQueueSetupModal());
    const afterButton = findButton(after, HEAL_READY_LABEL);
    assert.equal(afterButton?.loading, false);
    assert.match(collectText(after), /heal boom modal/);
  });

  it('SetupReadinessBanner Heal & ready clears busy and shows error', async () => {
    const { default: SetupReadinessBanner } = await import('./SetupReadinessBanner');
    const { HEAL_READY_LABEL } = await import('@/lib/app/setup-copy');
    render(() => SetupReadinessBanner({ deferUntilQueueIntent: false }));
    for (const effect of box.effects) effect();
    await flush();

    const opened = render(() => SetupReadinessBanner({ deferUntilQueueIntent: false }));
    const button = findButton(opened, HEAL_READY_LABEL);
    assert.ok(button?.onClick, 'Heal & ready button should be rendered');

    healError = new Error('heal boom banner');
    button.onClick();
    await flush();

    const after = render(() => SetupReadinessBanner({ deferUntilQueueIntent: false }));
    const afterButton = findButton(after, HEAL_READY_LABEL);
    assert.equal(afterButton?.loading, false);
    assert.match(collectText(after), /heal boom banner/);
  });

  for (const [label, kind] of [
    ['Upscale (Final)', 'upscale'],
    ['Upscale (Max)', 'upscale'],
    ['Refine (low denoise)', 'refine'],
  ] as const) {
    it(`GalleryImportTools ${label} shows error when rejected`, async () => {
      const { default: GalleryImportTools } = await import('./GalleryImportTools');
      let tree = render(() => GalleryImportTools());
      const sidecarNode = (function findSidecar(node: ReactNode): AnyProps | null {
        if (Array.isArray(node)) {
          for (const child of node) {
            const found = findSidecar(child);
            if (found) return found;
          }
          return null;
        }
        if (!isValidElement<Record<string, unknown>>(node)) return null;
        if (typeof node.props.onImport === 'function') {
          (node.props.onImport as (s: { positive: string; tool: string }) => void)({
            positive: 'a portrait',
            tool: 'image',
          });
          return node.props as AnyProps;
        }
        return findSidecar(node.props.children as ReactNode);
      })(tree);
      assert.ok(sidecarNode || triggerImport);

      tree = render(() => GalleryImportTools());
      const button = findButton(tree, label);
      assert.ok(button?.onClick, `${label} button should be rendered`);

      if (kind === 'upscale') {
        upscaleError = new Error(`${label} failed boom`);
      } else {
        refineError = new Error(`${label} failed boom`);
      }
      button.onClick();
      await flush();

      const after = render(() => GalleryImportTools());
      assert.match(collectText(after), new RegExp(`${label.replace(/[()]/g, '\\$&')} failed boom`));
    });
  }
});
