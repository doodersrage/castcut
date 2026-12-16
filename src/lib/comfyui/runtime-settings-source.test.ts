/**
 * A server run's custom workflow (settings-parity audit B5): with System workflows off, a take's
 * mapped or picked workflow file is read from the settings and files given (the run's bundle),
 * never from this process's browser stores — empty on the server, where the take used to queue
 * with no workflow JSON.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { resolveRuntimeForModel } from './runtime-for-model';
import { loadComfyUiSettings } from './settings';
import { DEFAULT_SHARED_SETTINGS } from '../settings/cache';
import { buildWorkflowScaffoldForModel } from '../workflow/scaffold';

const MODEL = 'qwen-image-2512';
const MARK = 'B5 the user’s own workflow';

function userWorkflow() {
  const graph = JSON.parse(buildWorkflowScaffoldForModel(MODEL).json) as Record<string, unknown>;
  graph['9999'] = { class_type: 'Note', inputs: { text: MARK } };
  return { id: 'user-wf', name: 'Mine', workflowJson: JSON.stringify(graph), createdAt: 1 };
}

function source(shared: Record<string, unknown>) {
  return {
    shared: { ...DEFAULT_SHARED_SETTINGS, useSystemWorkflows: false, model: MODEL, ...shared },
    workflowFiles: [userWorkflow()],
    comfyUi: loadComfyUiSettings(),
  } as never;
}

describe('a server run uses the user’s own workflow file (audit B5)', () => {
  it('no window: the store is empty', () => {
    assert.equal(typeof (globalThis as { window?: unknown }).window, 'undefined');
  });

  it('mapped to the model in Settings', () => {
    const runtime = resolveRuntimeForModel(MODEL, 'day', {
      settings: source({ modelWorkflowMap: { [MODEL]: 'user-wf' } }),
      inventory: null,
    });
    assert.ok(runtime.workflowJson?.includes(MARK), 'the mapped file’s graph');
  });

  it('the picked workflow', () => {
    const runtime = resolveRuntimeForModel(MODEL, 'day', {
      settings: source({ selectedWorkflowFileId: 'user-wf', modelWorkflowMap: {} }),
      inventory: null,
    });
    assert.ok(runtime.workflowJson?.includes(MARK), 'the picked file’s graph');
  });

  it('a mapped or picked workflow that isn’t there: the take still renders and is marked (page and run)', async () => {
    const { stripEmptyComfyUiRuntime } = await import('./config');
    const { workflowNotFoundNote } = await import('./workflow-not-found');
    for (const shared of [{ modelWorkflowMap: { [MODEL]: 'gone-wf' } }, { selectedWorkflowFileId: 'gone-wf', modelWorkflowMap: {} }]) {
      const runtime = resolveRuntimeForModel(MODEL, 'day', {
        settings: source(shared),
        inventory: null,
      });
      assert.equal(runtime.workflowNotFound, 'gone-wf', JSON.stringify(shared));
      // Through the queue route as the page sends it, too.
      assert.equal(stripEmptyComfyUiRuntime(runtime)?.workflowNotFound, 'gone-wf');
    }
    assert.equal(
      workflowNotFoundNote('gone-wf'),
      "Your workflow gone-wf wasn't found, so the system workflow was used."
    );
    // Found: no mark.
    const found = resolveRuntimeForModel(MODEL, 'day', {
      settings: source({ modelWorkflowMap: { [MODEL]: 'user-wf' } }),
      inventory: null,
    });
    assert.equal(found.workflowNotFound, undefined);
    // The server's queue says it on the take (client.ts), before its other notes.
    const client = (await import('node:fs')).readFileSync(new URL('./client.ts', import.meta.url), 'utf8');
    assert.match(client, /missingWorkflow \? workflowNotFoundNote\(missingWorkflow\)/);
  });

  it('the page reads its browser’s files: a mapped file that isn’t there is marked too', async () => {
    const storage = new Map<string, string>();
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        localStorage: {
          getItem: (key: string) => storage.get(key) ?? null,
          setItem: (key: string, value: string) => void storage.set(key, value),
          removeItem: (key: string) => void storage.delete(key),
        },
        dispatchEvent: () => true,
      },
    });
    try {
      const { resetBrowserStorageCache } = await import('../storage/browser-storage');
      resetBrowserStorageCache();
      const { saveSharedSettings, loadSettingsCache } = await import('../settings/cache');
      saveSharedSettings({
        ...DEFAULT_SHARED_SETTINGS,
        ...loadSettingsCache().shared,
        useSystemWorkflows: false,
        model: MODEL,
        modelWorkflowMap: { [MODEL]: 'gone-wf' },
      });
      const runtime = resolveRuntimeForModel(MODEL, 'day', { inventory: null });
      assert.equal(runtime.workflowNotFound, 'gone-wf');
    } finally {
      delete (globalThis as { window?: unknown }).window;
    }
  });
});
