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
});
