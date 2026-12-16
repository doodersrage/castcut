import { comfyUiSettingsToRuntime, loadComfyUiSettings, type ComfyUiSettings } from './settings';
import { stripEmptyComfyUiRuntime, type ComfyUiRuntimeConfig } from './config';
import {
  findComfyWorkflowFile,
  mergeCustomWorkflowTokens,
  type ComfyWorkflowFile,
} from './workflow-files';
import { loadSettingsCache, saveSharedSettings } from '../settings/cache';

const SERVER_WORKFLOW_PREFIX = 'server:';

export function getSelectedWorkflowFileId(): string | undefined {
  const shared = loadSettingsCache().shared;
  return shared.selectedWorkflowFileId ?? shared.selectedWorkflowPresetId;
}

/**
 * The runtime for a workflow file (or the picked one). `source`: the settings and workflow files
 * to read it from — a server run's own (its bundle), never this process's browser stores, which
 * are empty on the server (settings-parity audit B5). Unset: this browser's.
 */
export function resolveSelectedWorkflowRuntime(
  fileId?: string | null,
  source?: {
    comfyUi: ComfyUiSettings;
    workflowFiles: readonly ComfyWorkflowFile[];
  }
): ComfyUiRuntimeConfig | undefined {
  const settings = source?.comfyUi ?? loadComfyUiSettings();
  const id = fileId === undefined ? getSelectedWorkflowFileId() : fileId;
  const baseRuntime = comfyUiSettingsToRuntime(settings);

  if (!id) {
    return baseRuntime;
  }

  if (id.startsWith(SERVER_WORKFLOW_PREFIX)) {
    return stripEmptyComfyUiRuntime({
      ...(baseRuntime ?? {}),
      workflowFileId: id.slice(SERVER_WORKFLOW_PREFIX.length),
    });
  }

  const file = source
    ? source.workflowFiles.find(entry => entry.id === id)
    : findComfyWorkflowFile(id);
  if (!file) {
    return baseRuntime;
  }

  const workflowCustomTokens = file.customTokens ?? [];
  const customTokens = mergeCustomWorkflowTokens(baseRuntime?.customTokens, workflowCustomTokens);

  return stripEmptyComfyUiRuntime({
    ...(baseRuntime ?? {}),
    workflowJson: file.workflowJson,
    workflowOptimizedHash: file.lastOptimizedHash,
    workflowOptimizedModel: file.lastOptimizedModel,
    workflowOptimizedProfile: file.lastOptimizedProfile,
    customTokens: customTokens.length > 0 ? customTokens : undefined,
    workflowCustomTokens: workflowCustomTokens.length > 0 ? workflowCustomTokens : undefined,
  });
}

export function clearSelectedWorkflowFileIfDeleted(deletedId: string): void {
  const cache = loadSettingsCache();
  const selected = cache.shared.selectedWorkflowFileId ?? cache.shared.selectedWorkflowPresetId;
  if (selected === deletedId) {
    saveSharedSettings({
      ...cache.shared,
      selectedWorkflowFileId: undefined,
      selectedWorkflowPresetId: undefined,
    });
  }
}

export function setSelectedWorkflowFileId(fileId: string | undefined): void {
  const cache = loadSettingsCache();
  saveSharedSettings({
    ...cache.shared,
    selectedWorkflowFileId: fileId,
    selectedWorkflowPresetId: undefined,
  });
}

export { SERVER_WORKFLOW_PREFIX };
