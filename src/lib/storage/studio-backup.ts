import {
  loadLocationBlocklist,
  saveLocationBlocklist,
  loadPromptHistoryStore,
  savePromptHistoryStore,
  PROMPT_HISTORY_LIMIT,
  type PromptHistoryEntry,
} from '@/lib/prompt/history';
import {
  loadSettingsCache,
  saveSettingsCache,
  SETTINGS_CACHE_KEY,
  type SettingsCache,
} from '@/lib/settings/cache';
import { loadScenePresets, saveScenePresets, type ScenePreset } from '@/lib/scene/presets';
import {
  loadUserTemplates,
  saveUserTemplates,
  type UserPromptTemplate,
} from '@/lib/user/templates';
import {
  loadComfyGallery,
  saveComfyGallery,
  type ComfyGalleryEntry,
} from '@/lib/gallery/comfyui-gallery';
import {
  loadComfyUiSettings,
  saveComfyUiSettings,
  type ComfyUiSettings,
} from '@/lib/comfyui/settings';
import {
  loadComfyWorkflowFiles,
  saveComfyWorkflowFiles,
  type ComfyWorkflowFile,
} from '@/lib/comfyui/workflow-files';
import {
  loadComfyWorkflowPresets,
  saveComfyWorkflowPresets,
  type ComfyWorkflowPreset,
} from '@/lib/comfyui/workflow-presets';
import { exportAvoidedTokenList, saveAvoidedTokens } from '@/lib/prompt/avoided-tokens';
import { WEBHOOK_LOG_KEY, loadWebhookLog, type WebhookLogEntry } from '@/lib/server/webhook-log';
import { writeBrowserValue } from '@/lib/storage/browser-storage';
import { withStoredWorkflows } from '@/lib/gallery/db-store';
import {
  extrasWithoutSecrets,
  settingsWithLocalSecrets,
  settingsWithoutSecrets,
  webhookWithLocalSecret,
  webhookWithoutSecret,
} from '@/lib/settings/secret-fields';
import {
  loadActiveProjectId,
  loadPromptProjects,
  savePromptProjects,
  setActiveProjectId,
  type PromptProject,
} from '@/lib/prompt/projects';
import {
  loadScheduledBatchConfig,
  saveScheduledBatchConfig,
  type ScheduledBatchConfig,
} from '@/lib/batch/scheduled-batch';
import {
  loadWebhookSettings,
  saveWebhookSettings,
  type WebhookSettings,
} from '@/lib/settings/webhook-settings';
import {
  loadSessionRecipes,
  saveSessionRecipes,
  type SessionRecipe,
} from '@/lib/prompt/session-recipes';
import {
  loadUserNsfwGeneratorPresets,
  loadNsfwPresetPrefs,
  saveNsfwPresetPrefs,
  saveUserNsfwGeneratorPresets,
  type NsfwPresetPrefs,
  type UserNsfwGeneratorPreset,
} from '@/lib/adult/user-nsfw-generator-presets';
import {
  applyStudioExtras,
  collectStudioExtras,
  type StudioExtrasPayload,
} from '@/lib/app/studio-extras';

export type StudioBackupV1 = {
  version: 1;
  exportedAt: string;
  history: PromptHistoryEntry[];
  locationBlocklist: string[];
  settings: SettingsCache;
  scenePresets?: ScenePreset[];
  userTemplates?: UserPromptTemplate[];
};

export type StudioBackupV2 = Omit<StudioBackupV1, 'version'> & {
  version: 2;
  comfyUiSettings?: ComfyUiSettings;
  comfyGallery?: ComfyGalleryEntry[];
  comfyWorkflowPresets?: ComfyWorkflowPreset[];
  comfyWorkflowFiles?: ComfyWorkflowFile[];
};

export type StudioBackupV3 = Omit<StudioBackupV2, 'version'> & {
  version: 3;
  avoidedTokens?: string[];
  webhookLog?: WebhookLogEntry[];
  promptProjects?: PromptProject[];
  activeProjectId?: string;
  scheduledBatch?: ScheduledBatchConfig;
  webhookSettings?: WebhookSettings;
};

export type StudioBackupV4 = Omit<StudioBackupV3, 'version'> & {
  version: 4;
  sessionRecipes?: SessionRecipe[];
  userNsfwGeneratorPresets?: UserNsfwGeneratorPreset[];
  nsfwPresetPrefs?: NsfwPresetPrefs;
};

export type StudioBackupV5 = Omit<StudioBackupV4, 'version'> & {
  version: 5;
  extras?: StudioExtrasPayload;
  /** What features add of their own ({@link registerBackupPart}), by id. Older versions skip it. */
  parts?: Record<string, unknown>;
};

export type StudioBackup =
  StudioBackupV1 | StudioBackupV2 | StudioBackupV3 | StudioBackupV4 | StudioBackupV5;

export const STUDIO_BACKUP_VERSIONS = [1, 2, 3, 4, 5] as const;

export function isSupportedStudioBackupVersion(
  version: unknown
): version is (typeof STUDIO_BACKUP_VERSIONS)[number] {
  return version === 1 || version === 2 || version === 3 || version === 4 || version === 5;
}

/** The backup file: everything but this browser's credentials (settings/secret-fields.ts). */
export function exportStudioBackup(): StudioBackupV5 {
  return {
    version: 5,
    exportedAt: new Date().toISOString(),
    history: loadHistoryFromStorage(),
    locationBlocklist: loadLocationBlocklist(),
    settings: withContributedSettings(settingsWithoutSecrets(loadSettingsCache())),
    scenePresets: loadScenePresets(),
    userTemplates: loadUserTemplates(),
    comfyUiSettings: loadComfyUiSettings(),
    // With each render's stored graph: the loaded list leaves them out, and a backup restored
    // without them lost how every take was made (R9).
    comfyGallery: withStoredWorkflows(loadComfyGallery()),
    comfyWorkflowPresets: loadComfyWorkflowPresets(),
    comfyWorkflowFiles: loadComfyWorkflowFiles(),
    avoidedTokens: exportAvoidedTokenList(),
    webhookLog: loadWebhookLog(),
    promptProjects: loadPromptProjects(),
    activeProjectId: loadActiveProjectId(),
    scheduledBatch: loadScheduledBatchConfig(),
    webhookSettings: webhookWithoutSecret(loadWebhookSettings()),
    sessionRecipes: loadSessionRecipes(),
    userNsfwGeneratorPresets: loadUserNsfwGeneratorPresets(),
    nsfwPresetPrefs: loadNsfwPresetPrefs(),
    extras: extrasWithoutSecrets(collectStudioExtras()),
    parts: Object.fromEntries([...backupParts].map(([id, part]) => [id, part.collect()])),
  };
}

/**
 * A feature's data that is in the backup but not in the synced extras (Play: Short's seasons,
 * #675). `restore` gets what the file holds, unchecked, and returns what the person should know,
 * as sentences. It is not called for a file without it.
 */
export type BackupPart = {
  collect: () => unknown;
  restore: (data: unknown) => string[];
};

const backupParts = new Map<string, BackupPart>();

export function registerBackupPart(id: string, part: BackupPart): void {
  backupParts.set(id, part);
}

/**
 * What a feature adds to the backup's settings (Play: the screenplays, kept in their own store
 * since M6 V6, go back in the Scene tool so a backup restores on any version). Registered by Play:
 * docs/architecture-boundaries.md.
 */
export type BackupSettingsContributor = (settings: SettingsCache) => SettingsCache;

const backupSettingsContributors = new Map<string, BackupSettingsContributor>();

export function registerBackupSettingsContributor(
  id: string,
  contributor: BackupSettingsContributor
): void {
  backupSettingsContributors.set(id, contributor);
}

function withContributedSettings(settings: SettingsCache): SettingsCache {
  let out = settings;
  for (const contribute of backupSettingsContributors.values()) out = contribute(out);
  return out;
}

/** Puts a file back. Returns what it could not add, as sentences to show. */
export function importStudioBackup(backup: StudioBackup): string[] {
  if (!isSupportedStudioBackupVersion(backup.version)) {
    throw new Error('Unsupported backup version.');
  }

  const version = backup.version;
  const payload = backup as StudioBackupV5;

  savePromptHistoryStore(payload.history.slice(0, PROMPT_HISTORY_LIMIT));
  saveLocationBlocklist(payload.locationBlocklist);
  // This browser's credentials stay; a backup's (an older file may carry them) are not taken.
  saveSettingsCache(settingsWithLocalSecrets(payload.settings, loadSettingsCache()));
  if (payload.scenePresets) {
    saveScenePresets(payload.scenePresets);
  }
  if (payload.userTemplates) {
    saveUserTemplates(payload.userTemplates);
  }

  if (version >= 2) {
    if (payload.comfyUiSettings) {
      saveComfyUiSettings(payload.comfyUiSettings);
    }
    if (payload.comfyGallery) {
      saveComfyGallery(payload.comfyGallery);
    }
    if (payload.comfyWorkflowPresets) {
      saveComfyWorkflowPresets(payload.comfyWorkflowPresets);
    }
    if (payload.comfyWorkflowFiles) {
      saveComfyWorkflowFiles(payload.comfyWorkflowFiles, { fromSync: true });
    }
  }

  if (version >= 3) {
    if (payload.avoidedTokens) {
      saveAvoidedTokens(payload.avoidedTokens);
    }
    if (payload.webhookLog) {
      writeBrowserValue(WEBHOOK_LOG_KEY, payload.webhookLog);
    }
    if (payload.promptProjects) {
      savePromptProjects(payload.promptProjects);
    }
    if (payload.activeProjectId) {
      setActiveProjectId(payload.activeProjectId);
    } else {
      setActiveProjectId(undefined);
    }
    if (payload.scheduledBatch) {
      saveScheduledBatchConfig(payload.scheduledBatch);
    }
    if (payload.webhookSettings) {
      saveWebhookSettings(webhookWithLocalSecret(payload.webhookSettings, loadWebhookSettings()));
    }
  }

  if (version >= 4) {
    if (payload.sessionRecipes) {
      saveSessionRecipes(payload.sessionRecipes);
    }
    if (payload.userNsfwGeneratorPresets) {
      saveUserNsfwGeneratorPresets(payload.userNsfwGeneratorPresets);
    }
    if (payload.nsfwPresetPrefs) {
      saveNsfwPresetPrefs(payload.nsfwPresetPrefs);
    }
  }

  if (version >= 5 && payload.extras) {
    // Null means the browser that made the file had none: that clears nothing here (#675).
    applyStudioExtras(
      Object.fromEntries(
        Object.entries(payload.extras).filter(([, value]) => value !== null)
      ) as StudioExtrasPayload
    );
  }
  const parts: unknown = payload.parts;
  if (!parts || typeof parts !== 'object') return [];
  return [...backupParts].flatMap(([id, part]) =>
    Object.hasOwn(parts, id) ? part.restore((parts as Record<string, unknown>)[id]) : []
  );
}

export function downloadStudioBackup(): void {
  const payload = JSON.stringify(exportStudioBackup(), null, 2);
  const blob = new Blob([payload], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `prompt-studio-backup-${Date.now()}.json`;
  anchor.click();
  URL.revokeObjectURL(url);
}

function loadHistoryFromStorage(): PromptHistoryEntry[] {
  try {
    return loadPromptHistoryStore();
  } catch {
    return [];
  }
}

export function parseStudioBackupFile(raw: string): StudioBackup {
  const parsed = JSON.parse(raw) as StudioBackup;
  if (
    !parsed ||
    !isSupportedStudioBackupVersion(parsed.version) ||
    !Array.isArray(parsed.history)
  ) {
    throw new Error('Invalid studio backup file.');
  }
  return parsed;
}

export function downloadHistoryExport(entries: PromptHistoryEntry[]): void {
  const payload = JSON.stringify(
    {
      version: 1,
      exportedAt: new Date().toISOString(),
      entries,
    },
    null,
    2
  );
  const blob = new Blob([payload], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `prompt-history-${Date.now()}.json`;
  anchor.click();
  URL.revokeObjectURL(url);
}

export { SETTINGS_CACHE_KEY };
