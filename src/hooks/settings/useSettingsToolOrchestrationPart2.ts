'use client';

import { useCallback, useEffect, useMemo } from 'react';
import { undoNotice } from '@/lib/app/undo-notice';
import { STUDIO_BACKUP_LAST_EXPORT_KEY } from '@/lib/storage/studio-backup-meta';
import { writeBrowserString } from '@/lib/storage/browser-storage';
import { validateWorkflowJson, type CustomWorkflowToken } from '@/lib/comfyui/config';
import {
  mergeLoraLibraryIntoCustomTokens,
  placeholderTokensFromSettings,
  resetComfyUiSettings,
  serverDefaultsKeepingLibraries,
  saveComfyUiSettings,
} from '@/lib/comfyui/settings';
import {
  formatModelCheckpointMap,
  formatModelVaeMap,
  formatModelRefinerMap,
  mergeSuggestedLoaderMaps,
  formatSuggestedLoaderMergeMessage,
} from '@/lib/model/checkpoint-map';
import { formatModelUpscaleMap } from '@/lib/model/upscale-map';
import { formatModelControlNetMap } from '@/lib/model/controlnet-map';
import {
  formatInventorySyncMessage,
  syncLoaderMapsFromInventory,
} from '@/lib/workflow/loader-map-inventory-sync';
import { fetchComfyObjectInfoCached } from '@/lib/comfyui/object-info-cache';
import { loadSettingsCache } from '@/lib/settings/cache';
import { requestComfyNotificationPermission } from '@/lib/comfyui/notifications';
import { scheduleAfterCommit } from '@/lib/batch/schedule-after-commit';
import { isHealthResponse } from '@/components/settings/tabs/settings-tool-shared';
import { markOnboardingComfyHealthOk, markOnboardingLlmHealthOk } from '@/lib/app/onboarding-hooks';
import { fetchWorkflowPreview } from '@/lib/comfyui/requeue';
import { resolveQueueParams } from '@/lib/queue/params-settings';
import { runHealAndReady, readAdaptedLoaderMapTexts } from '@/lib/app/first-run-setup';

import type { SettingsToolOrchestrationCore } from '@/hooks/settings/useSettingsToolOrchestrationCore';
import { confirmAction } from '@/components/ui/ConfirmDialog';

export function useSettingsToolOrchestrationPart2(ctx: SettingsToolOrchestrationCore) {
  const {
    settings,
    updateSettings,
    tab,
    sharedSettings,
    setModelCheckpointMapText,
    setModelVaeMapText,
    setModelRefinerMapText,
    setModelUpscaleMapText,
    setModelControlNetMapText,
    setLoaderMapMergeHint,
    setHealth,
    setLoading,
    setHealBusy,
    setHealProgress,
    setStatus,
    setWorkflowHealthRefresh,
    setWorkflowError,
    setNotificationPermission,
    previewPrompt,
    setPreviewLoading,
    setPreviewError,
    setWorkflowPreview,
    setBackupReminder,
    updateSharedSettings,
  } = ctx;

  const applySuggestedLoaderMaps = useCallback(() => {
    const merged = mergeSuggestedLoaderMaps({
      checkpointMap: sharedSettings.modelCheckpointMap,
      vaeMap: sharedSettings.modelVaeMap,
      refinerMap: sharedSettings.modelRefinerMap,
    });
    const message = formatSuggestedLoaderMergeMessage(merged);
    updateSharedSettings({
      modelCheckpointMap: merged.modelCheckpointMap,
      modelVaeMap: merged.modelVaeMap,
      modelRefinerMap: merged.modelRefinerMap,
    });
    setModelCheckpointMapText(formatModelCheckpointMap(merged.modelCheckpointMap));
    setModelVaeMapText(formatModelVaeMap(merged.modelVaeMap));
    setModelRefinerMapText(formatModelRefinerMap(merged.modelRefinerMap));
    setLoaderMapMergeHint(message);
    setStatus(message);
  }, [
    sharedSettings.modelCheckpointMap,
    sharedSettings.modelRefinerMap,
    sharedSettings.modelVaeMap,
    updateSharedSettings,
    setLoaderMapMergeHint,
    setModelCheckpointMapText,
    setModelRefinerMapText,
    setModelVaeMapText,
    setStatus,
  ]);

  const syncLoaderMapsFromComfyInventory = useCallback(async () => {
    setStatus('Fetching ComfyUI inventory…');
    const objectInfo = await fetchComfyObjectInfoCached({
      comfyUrl: settings.apiUrl || undefined,
    });
    if (!objectInfo?.models) {
      setStatus('Could not fetch ComfyUI object_info — is ComfyUI reachable?');
      return;
    }
    const synced = syncLoaderMapsFromInventory({
      models: objectInfo.models,
      checkpointMap: sharedSettings.modelCheckpointMap,
      vaeMap: sharedSettings.modelVaeMap,
      upscaleMap: sharedSettings.modelUpscaleMap,
      controlNetMap: sharedSettings.modelControlNetMap,
      healMissing: true,
    });
    const message = formatInventorySyncMessage(synced);
    updateSharedSettings({
      modelCheckpointMap: synced.modelCheckpointMap,
      modelVaeMap: synced.modelVaeMap,
      modelUpscaleMap: synced.modelUpscaleMap,
      modelControlNetMap: synced.modelControlNetMap,
    });
    setModelCheckpointMapText(formatModelCheckpointMap(synced.modelCheckpointMap));
    setModelVaeMapText(formatModelVaeMap(synced.modelVaeMap));
    setModelUpscaleMapText(formatModelUpscaleMap(synced.modelUpscaleMap));
    setModelControlNetMapText(formatModelControlNetMap(synced.modelControlNetMap));
    setLoaderMapMergeHint(message);
    setStatus(message);
    setWorkflowHealthRefresh(n => n + 1);
  }, [
    settings.apiUrl,
    sharedSettings.modelCheckpointMap,
    sharedSettings.modelControlNetMap,
    sharedSettings.modelUpscaleMap,
    sharedSettings.modelVaeMap,
    updateSharedSettings,
    setLoaderMapMergeHint,
    setModelCheckpointMapText,
    setModelControlNetMapText,
    setModelUpscaleMapText,
    setModelVaeMapText,
    setStatus,
    setWorkflowHealthRefresh,
  ]);

  const workflowValidation = useMemo(() => {
    if (!settings.workflowJson?.trim()) {
      return null;
    }
    // Only the positive/negative tokens are configurable; the rest are fixed defaults.
    const tokens = placeholderTokensFromSettings({
      positiveToken: settings.positiveToken,
      negativeToken: settings.negativeToken,
    });
    return validateWorkflowJson(settings.workflowJson, tokens);
  }, [settings.workflowJson, settings.positiveToken, settings.negativeToken]);

  const refreshHealth = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (!settings.useServerDefaults && settings.apiUrl?.trim()) {
        params.set('comfyUrl', settings.apiUrl.trim());
      }
      const query = params.toString();
      const response = await fetch(query ? `/api/health?${query}` : '/api/health');
      const payload = (await response.json().catch(() => null)) as unknown;
      if (!isHealthResponse(payload)) {
        // Keep the last good health: a rate-limited or failed check must not blank the panels.
        const reason =
          response.status === 429
            ? 'Health check rate-limited — try again in a moment.'
            : ((payload as { error?: string } | null)?.error ??
              `Health check failed (HTTP ${response.status}).`);
        setStatus(reason);
        return;
      }
      const healthData = payload;
      setHealth(healthData);
      if (healthData.llm?.ok) {
        markOnboardingLlmHealthOk();
      }
      if (healthData.comfyui?.ok) {
        markOnboardingComfyHealthOk();
      }
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Health check failed.');
    } finally {
      setLoading(false);
    }
  }, [settings.apiUrl, settings.useServerDefaults, setHealth, setLoading, setStatus]);

  const handleHealAndReady = useCallback(async () => {
    setHealBusy(true);
    setHealProgress('Starting Heal & ready…');
    try {
      const result = await runHealAndReady({
        comfyUrl:
          !settings.useServerDefaults && settings.apiUrl?.trim()
            ? settings.apiUrl.trim()
            : undefined,
        onProgress: progress => {
          setHealProgress(progress.message);
          setStatus(progress.message);
        },
      });
      if (result.ok || result.systemWorkflowsEnabled) {
        void import('@/lib/app/first-run-dismiss').then(({ dismissFirstRunSetupSurfaces }) => {
          dismissFirstRunSetupSurfaces();
        });
      }
      const adapted = loadSettingsCache().shared;
      updateSharedSettings({
        useSystemWorkflows: true,
        queueQualityProfile: adapted.queueQualityProfile,
        modelCheckpointMap: adapted.modelCheckpointMap,
        modelVaeMap: adapted.modelVaeMap,
        modelRefinerMap: adapted.modelRefinerMap,
        modelUpscaleMap: adapted.modelUpscaleMap,
        modelControlNetMap: adapted.modelControlNetMap,
      });
      const texts = readAdaptedLoaderMapTexts();
      setModelCheckpointMapText(texts.checkpoint);
      setModelVaeMapText(texts.vae);
      setModelRefinerMapText(texts.refiner);
      setModelUpscaleMapText(texts.upscale);
      setModelControlNetMapText(texts.controlNet);
      setStatus(result.message);
      setHealProgress(result.message);
      setWorkflowHealthRefresh(n => n + 1);
      await refreshHealth();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Heal & ready failed.';
      setStatus(message);
      setHealProgress(message);
    } finally {
      setHealBusy(false);
    }
  }, [
    refreshHealth,
    settings.apiUrl,
    settings.useServerDefaults,
    updateSharedSettings,
    setHealBusy,
    setHealProgress,
    setModelCheckpointMapText,
    setModelControlNetMapText,
    setModelRefinerMapText,
    setModelUpscaleMapText,
    setModelVaeMapText,
    setStatus,
    setWorkflowHealthRefresh,
  ]);

  useEffect(() => {
    // The LLM tab needs the health snapshot too: opened directly, its Test button stayed
    // disabled on "Testing…" (loading starts true and only this refresh clears it).
    if (tab !== 'overview' && tab !== 'comfyui' && tab !== 'llm') {
      return;
    }
    scheduleAfterCommit(() => {
      void refreshHealth();
    });
  }, [refreshHealth, tab]);

  const handleImport = useCallback(
    async (file: File) => {
      try {
        const raw = await file.text();
        const { importStudioBackup, parseStudioBackupFile } =
          await import('@/lib/storage/studio-backup');
        const { restoreThenReload } = await import('@/lib/storage/restore-finish');
        const backup = parseStudioBackupFile(raw);
        const said = await restoreThenReload(() => importStudioBackup(backup), 'Backup imported.');
        setStatus(`${said} Reloading…`);
      } catch (err) {
        setStatus(err instanceof Error ? err.message : 'Import failed.');
      }
    },
    [setStatus]
  );

  const handleExportBackup = useCallback(() => {
    void import('@/lib/storage/studio-backup').then(({ downloadStudioBackup }) => {
      downloadStudioBackup();
      writeBrowserString(STUDIO_BACKUP_LAST_EXPORT_KEY, String(Date.now()));
      setBackupReminder(null);
      setStatus('Studio backup downloaded.');
    });
  }, [setBackupReminder, setStatus]);

  const handleSaveComfySettings = useCallback(() => {
    if (!settings.useServerDefaults && settings.workflowJson?.trim()) {
      const validation = validateWorkflowJson(
        settings.workflowJson,
        placeholderTokensFromSettings(settings)
      );
      if (!validation.ok) {
        setWorkflowError(validation.error ?? 'Invalid workflow JSON.');
        return;
      }
    }

    saveComfyUiSettings(mergeLoraLibraryIntoCustomTokens(settings));
    setWorkflowError(null);
    setStatus('ComfyUI settings saved.');
    void refreshHealth();
  }, [refreshHealth, settings, setStatus, setWorkflowError]);

  const handleImportWorkflow = useCallback(
    async (file: File) => {
      try {
        const raw = await file.text();
        const validation = validateWorkflowJson(raw, placeholderTokensFromSettings(settings));
        if (!validation.ok) {
          setWorkflowError(validation.error ?? 'Invalid workflow JSON.');
          return;
        }

        updateSettings({
          useServerDefaults: false,
          workflowJson: raw.trim(),
        });
        setWorkflowError(null);
        setStatus(
          `Imported workflow · ${validation.placeholders?.positive ?? 0} positive placeholder(s).`
        );
      } catch (err) {
        setStatus(err instanceof Error ? err.message : 'Workflow import failed.');
      }
    },
    [settings, updateSettings, setStatus, setWorkflowError]
  );

  const handleResetComfySettings = useCallback(async () => {
    if (
      !(await confirmAction({
        title: 'Reset the ComfyUI settings?',
        body: "The address, workflow, models, queue settings and this page's switches go back to the server defaults. Your LoRA library, saved stacks, custom tokens and negative profiles stay.",
        confirmLabel: 'Reset',
        tone: 'danger',
      }))
    ) {
      return;
    }
    // The libraries the user built stay (SERVER_DEFAULTS_RESET_KEEPS); the rest goes back.
    const previous = structuredClone(settings);
    const next = serverDefaultsKeepingLibraries(settings);
    resetComfyUiSettings();
    updateSettings(next);
    setWorkflowError(null);
    setStatus('ComfyUI settings reset to server defaults.');
    undoNotice({
      text: 'ComfyUI settings reset to server defaults',
      undo: () => {
        updateSettings(previous);
        setStatus('Restored previous ComfyUI settings.');
        void refreshHealth();
      },
    });
    void refreshHealth();
  }, [refreshHealth, settings, updateSettings, setStatus, setWorkflowError]);

  const handleEnableNotifications = useCallback(async () => {
    const permission = await requestComfyNotificationPermission();
    setNotificationPermission(permission);
    if (permission === 'granted') {
      updateSettings({ notifyOnComplete: true });
      setStatus('Browser notifications enabled for completed ComfyUI jobs.');
    } else if (permission === 'denied') {
      setStatus('Notifications blocked in browser settings.');
    }
  }, [updateSettings, setNotificationPermission, setStatus]);

  const updateQueueParam = useCallback(
    (key: 'seed' | 'width' | 'height' | 'cfg' | 'steps', value: string) => {
      updateSettings({
        queueParams: {
          ...settings.queueParams,
          [key]: value,
        },
      });
    },
    [settings.queueParams, updateSettings]
  );

  const updateCustomToken = useCallback(
    (index: number, patch: Partial<CustomWorkflowToken>) => {
      const current = settings.customTokens ?? [];
      const next = current.map((entry, entryIndex) =>
        entryIndex === index ? { ...entry, ...patch } : entry
      );
      updateSettings({ customTokens: next });
    },
    [settings.customTokens, updateSettings]
  );

  const addCustomToken = useCallback(() => {
    updateSettings({
      customTokens: [...(settings.customTokens ?? []), { token: '{{CHECKPOINT}}', value: '' }],
    });
  }, [settings.customTokens, updateSettings]);

  const removeCustomToken = useCallback(
    (index: number) => {
      updateSettings({
        customTokens: (settings.customTokens ?? []).filter((_, entryIndex) => entryIndex !== index),
      });
    },
    [settings.customTokens, updateSettings]
  );

  const handlePreviewWorkflow = useCallback(async () => {
    setPreviewLoading(true);
    setPreviewError(null);
    setWorkflowPreview(null);
    try {
      saveComfyUiSettings(settings);
      const preview = await fetchWorkflowPreview({
        prompt: previewPrompt,
        model: sharedSettings.model,
        params: resolveQueueParams({ model: sharedSettings.model }),
      });
      setWorkflowPreview(preview);
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : 'Preview failed.');
    } finally {
      setPreviewLoading(false);
    }
  }, [
    previewPrompt,
    settings,
    sharedSettings.model,
    setPreviewError,
    setPreviewLoading,
    setWorkflowPreview,
  ]);
  return {
    applySuggestedLoaderMaps,
    syncLoaderMapsFromComfyInventory,
    workflowValidation,
    refreshHealth,
    handleHealAndReady,
    handleImport,
    handleExportBackup,
    handleSaveComfySettings,
    handleImportWorkflow,
    handleResetComfySettings,
    handleEnableNotifications,
    updateQueueParam,
    updateCustomToken,
    addCustomToken,
    removeCustomToken,
    handlePreviewWorkflow,
  };
}
