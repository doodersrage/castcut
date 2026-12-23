/**
 * Durable studio state that is not settings / history / gallery.
 * Synced to PROMPT_DATA_DIR as the `studio-extras` namespace.
 */
import { loadPoseLibrary, mergePoseLibraries, replacePoseLibrary } from '../pose/library';
import { pruneDeadCollapsibleIds } from '../settings/dead-settings';
import {
  applyServerPoseOutcomeStats,
  loadPoseOutcomeStats,
  poseOutcomeStatsForSync,
  type PoseOutcomeStats,
} from '../pose/outcome-stats';
import {
  loadSavedFootwear,
  replaceSavedFootwear,
  type SavedFootwear,
} from '@/lib/wardrobe/footwear-saved';
import { loadMyPoses, replaceMyPoses, type MyPose } from '@/lib/pose/my-poses';
import {
  loadFindingDecisions,
  replaceFindingDecisions,
  type FindingDecision,
} from '@/lib/checks/finding-decisions';
import { loadLocations, replaceLocations, type LocationRecord } from '@/lib/location/records';
import { loadTrash, replaceTrash, type TrashItem } from '@/lib/gallery/trash';
import {
  readBrowserValue,
  withSuppressedDurableSyncPush,
  writeBrowserValue,
  writeBrowserString,
  traceBrowserReads,
} from '../storage/browser-storage';
import { loadLocationBlocklist, saveLocationBlocklist } from '../prompt/history';
import { loadScenePresets, saveScenePresets } from '../scene/presets';
import { loadUserTemplates, saveUserTemplates } from '../user/templates';
import { loadComfyUiSettings, saveComfyUiSettings } from '../comfyui/settings';
import {
  loadComfyWorkflowFiles,
  loadDeletedComfyWorkflowFiles,
  saveComfyWorkflowFiles,
  saveDeletedComfyWorkflowFiles,
} from '../comfyui/workflow-files';
import { loadComfyWorkflowPresets, saveComfyWorkflowPresets } from '../comfyui/workflow-presets';
import { exportAvoidedTokenList, saveAvoidedTokens } from '../prompt/avoided-tokens';
import { loadWebhookLog, WEBHOOK_LOG_KEY, type WebhookLogEntry } from '../server/webhook-log';
import {
  loadActiveProjectId,
  loadPromptProjects,
  savePromptProjects,
  setActiveProjectId,
} from '../prompt/projects';
import {
  loadScheduledBatchConfig,
  saveScheduledBatchConfig,
  type ScheduledBatchConfig,
} from '../batch/scheduled-batch';
import {
  loadWebhookSettings,
  saveWebhookSettings,
  type WebhookSettings,
} from '../settings/webhook-settings';
import { webhookWithLocalSecret } from '../settings/secret-fields';
import { loadSessionRecipes, saveSessionRecipes } from '../prompt/session-recipes';
import {
  loadNsfwPresetPrefs,
  loadUserNsfwGeneratorPresets,
  saveNsfwPresetPrefs,
  saveUserNsfwGeneratorPresets,
} from '../adult/user-nsfw-generator-presets';
import {
  loadUserSceneStarterPresets,
  saveUserSceneStarterPresets,
} from '../user/scene-starter-presets';
import { loadPromptRecipes, savePromptRecipes } from '../prompt/recipes';
import { loadCampaignTemplates, saveCampaignTemplates } from '../batch/campaign-templates';
import { loadGallerySavedViews, saveGallerySavedViews } from '../gallery/saved-views';
import { loadHistorySavedViews, saveHistorySavedViews } from '../history/saved-views';
import { loadGalleryViewPreferences, saveGalleryViewPreferences } from '../gallery/comfyui-gallery';
import {
  loadGalleryLightboxUiPreferences,
  saveGalleryLightboxUiPreferences,
} from '../gallery/lightbox-prefs';
import { loadGalleryDensity, saveGalleryDensity } from '../gallery/density';
import { loadHistoryDensity, saveHistoryDensity } from '../history/density';
import { loadPluginOriginAllowlist, savePluginOriginAllowlist } from '../plugin/origin-allowlist';
import { loadKeyboardShortcuts, saveKeyboardShortcuts } from './keyboard-shortcuts-store';
import { loadNavFavorites, saveNavFavorites } from './nav-favorites';
import { loadQueueParamsSettings, saveQueueParamsSettings } from '../queue/params-settings';
import { loadWorkflowPresetPacks, saveWorkflowPresetPacks } from '../workflow/preset-packs';
import {
  EXPERIMENT_WINNERS_KEY,
  loadExperimentWinners,
  type ExperimentWinnerRecord,
} from '../experiment/winners';
import {
  loadGalleryEloStore,
  replaceGalleryEloStore,
  type GalleryEloRecord,
} from '../gallery/elo-store';
import { CATALOG_RATING_BIAS_KEY } from '../search/catalog-rating-bias';
import { loadNegativeSuggestions, saveNegativeSuggestions } from '../prompt/negative-learner';
import {
  saveCustomToolPlugins,
  TOOL_PLUGIN_REGISTRY_KEY,
  type ToolPlugin,
} from './tool-plugin-registry';
import {
  loadPluginQueueHooks,
  savePluginQueueHooks,
  type PluginQueueHook,
} from '../plugin/queue-hooks';
import {
  hasChosenWorkspaceMode,
  loadWorkspaceMode,
  saveWorkspaceMode,
  type WorkspaceMode,
} from './workspace-mode';
import { loadExpandedNavGroups, saveExpandedNavGroups } from './nav-expanded-groups';
import { loadRecentDestinations, type RecentDestination } from '../history/recent-destinations';
import {
  loadToolContextMemory,
  saveToolContextMemory,
  type ToolContextMemoryMap,
} from './tool-context-memory';
import { loadLastToolDraft, type ToolDraftSummary } from './tool-draft-memory';
import {
  LAST_FAILED_QUEUE_KEY,
  loadLastFailedQueue,
  saveLastFailedQueue,
  type LastFailedQueuePayload,
} from '../queue/last-failed-queue';
import { listHeldMaxJobs, replaceHeldMaxJobs, type HeldMaxJob } from '../queue/held-max-queue';
import { loadLastToolRoute, saveLastToolRoute } from './last-tool-route';
import {
  applySyncedCast,
  castSyncSnapshot,
  saveCharacters,
  type CharacterRecord,
} from '../character/os';
import { castEditsForPull, castPullApplied } from '../character/cast-sync-bases';
import {
  mergeStoryLists,
  RECORD_LISTS,
  withMergedRecordLists,
  type CastEditsMerged,
  type RecordTombstones,
} from '../storage/record-list-sync';
import { loadRecordTombstones, saveRecordTombstones } from '../storage/record-tombstones';
import { FIRST_QUEUE_SETUP_DISMISS_KEY } from './first-queue-setup';
import { loadNotifications, type AppNotification } from './notification-center';
import {
  LOCAL_OBSERVABILITY_KEY,
  loadLocalObservability,
  type LocalObservabilityCounters,
} from '../server/local-observability';
import { STUDIO_BACKUP_LAST_EXPORT_KEY } from '../storage/studio-backup-meta';
import { loadAppTheme, saveAppTheme, type AppTheme } from './theme-store';
import {
  loadAmbientIntensity,
  saveAmbientIntensity,
  type AmbientIntensity,
} from '../settings/ambient-settings';
import { loadUiDensity, saveUiDensity, type UiDensity } from '../settings/density-settings';
import { loadCalmUi, saveCalmUi } from '../settings/calm-settings';

const ONBOARDING_KEY = 'comfy-onboarding-v2';
const COLLAPSIBLE_KEY = 'comfy-collapsible-open-v1';
const RECENT_DESTINATIONS_KEY = 'comfy-recent-destinations-v1';
const TOOL_DRAFT_KEY = 'comfy-last-tool-draft-v1';
const NOTIFICATIONS_KEY = 'comfy-notification-center-v1';
const WORKSPACE_CHOSEN_KEY = 'comfy-workspace-mode-chosen-v1';

export type StudioExtrasPayload = {
  updatedAt: number;
  locationBlocklist?: string[];
  scenePresets?: ReturnType<typeof loadScenePresets>;
  userTemplates?: ReturnType<typeof loadUserTemplates>;
  comfyUiSettings?: ReturnType<typeof loadComfyUiSettings>;
  comfyWorkflowPresets?: ReturnType<typeof loadComfyWorkflowPresets>;
  comfyWorkflowFiles?: ReturnType<typeof loadComfyWorkflowFiles>;
  comfyWorkflowTrash?: ReturnType<typeof loadDeletedComfyWorkflowFiles>;
  avoidedTokens?: string[];
  webhookLog?: WebhookLogEntry[];
  promptProjects?: ReturnType<typeof loadPromptProjects>;
  activeProjectId?: string;
  scheduledBatch?: ReturnType<typeof loadScheduledBatchConfig>;
  webhookSettings?: ReturnType<typeof loadWebhookSettings>;
  sessionRecipes?: ReturnType<typeof loadSessionRecipes>;
  userNsfwGeneratorPresets?: ReturnType<typeof loadUserNsfwGeneratorPresets>;
  nsfwPresetPrefs?: ReturnType<typeof loadNsfwPresetPrefs>;
  userSceneStarterPresets?: ReturnType<typeof loadUserSceneStarterPresets>;
  promptRecipes?: ReturnType<typeof loadPromptRecipes>;
  campaignTemplates?: ReturnType<typeof loadCampaignTemplates>;
  gallerySavedViews?: ReturnType<typeof loadGallerySavedViews>;
  historySavedViews?: ReturnType<typeof loadHistorySavedViews>;
  galleryViewPreferences?: ReturnType<typeof loadGalleryViewPreferences>;
  galleryLightboxPreferences?: ReturnType<typeof loadGalleryLightboxUiPreferences>;
  galleryDensity?: ReturnType<typeof loadGalleryDensity>;
  historyDensity?: ReturnType<typeof loadHistoryDensity>;
  pluginOriginAllowlist?: ReturnType<typeof loadPluginOriginAllowlist>;
  keyboardShortcuts?: ReturnType<typeof loadKeyboardShortcuts>;
  navFavorites?: ReturnType<typeof loadNavFavorites>;
  queueParams?: ReturnType<typeof loadQueueParamsSettings>;
  workflowPresetPacks?: ReturnType<typeof loadWorkflowPresetPacks>;
  experimentWinners?: Record<string, ExperimentWinnerRecord>;
  galleryElo?: Record<string, GalleryEloRecord>;
  catalogRatingBias?: { token: string; score: number }[];
  negativeLearner?: ReturnType<typeof loadNegativeSuggestions>;
  toolPluginRegistry?: ToolPlugin[];
  pluginQueueHooks?: PluginQueueHook[];
  onboardingDone?: Record<string, boolean>;
  workspaceMode?: WorkspaceMode;
  workspaceModeChosen?: boolean;
  navExpandedGroups?: string[];
  recentDestinations?: RecentDestination[];
  collapsibleOpen?: Record<string, boolean>;
  toolContextMemory?: ToolContextMemoryMap;
  lastToolDraft?: ToolDraftSummary | null;
  lastFailedQueue?: LastFailedQueuePayload | null;
  heldMaxJobs?: HeldMaxJob[];
  lastToolRoute?: string | null;
  firstQueueSetupDismissed?: boolean;
  notifications?: AppNotification[];
  localObservability?: LocalObservabilityCounters;
  studioBackupLastExport?: string | null;
  characters?: CharacterRecord[];
  /** Cast deletions and when they happened — merged per id across devices (record-list-sync.ts). */
  characterRemovedIds?: string[];
  characterRemovedAt?: Record<string, number>;
  /** Deletions from the record lists (record-tombstones.ts), per list, per id. */
  recordTombstones?: RecordTombstones;
  /**
   * Story's saved stories (roleplay-library). Kept in the browser only, they never reached the
   * server: opening Story on another device, or a fresh browser, lost every story set aside when
   * the Cast changed.
   */
  roleplayLibrary?: StoredRoleplaySession[];
  /** Poses learned from kept stills (pose-library) — browser-only before. */
  poseLibrary?: import('../pose/library').PoseLibraryEntry[];
  /** What the player keeps per pose × engine (pose-outcome-stats) — counts per device. */
  poseOutcomes?: PoseOutcomeStats;
  appTheme?: AppTheme;
  ambientIntensity?: AmbientIntensity;
  uiDensity?: UiDensity;
  calmUi?: boolean;
  /**
   * Fields features add through registerStudioExtrasSection (Play: playMetrics,
   * playCampaignState, fittingSavedGarments, dressPlates — play-studio-extras.ts).
   */
  [featureField: string]: unknown;
  /** Saved shoe photos (the footwear picker's "Saved shoes"). */
  savedFootwear?: SavedFootwear[];
  /** "My poses" — dragged / photo skeletons saved by name. */
  myPoses?: MyPose[];
  /** Your decisions about continuity findings (checks/finding-decisions.ts). */
  continuityDecisions?: FindingDecision[];
  /** Location records (location/records.ts, M8 T1). */
  locations?: LocationRecord[];
  /** Deleted Gallery entries and removed takes, restorable for 14 days (gallery/trash.ts). */
  trash?: TrashItem[];
};

/**
 * Each plain field of studio-extras with its loader, in payload order: before the Cast's fields,
 * then after them. Listed per field so the key → field map (studioExtrasKeyFields) can be read off
 * the loaders themselves.
 */
const FIELDS_BEFORE_CAST = {
  locationBlocklist: () => loadLocationBlocklist(),
  scenePresets: () => loadScenePresets(),
  userTemplates: () => loadUserTemplates(),
  comfyUiSettings: () => loadComfyUiSettings(),
  comfyWorkflowPresets: () => loadComfyWorkflowPresets(),
  comfyWorkflowFiles: () => loadComfyWorkflowFiles(),
  comfyWorkflowTrash: () => loadDeletedComfyWorkflowFiles(),
  avoidedTokens: () => exportAvoidedTokenList(),
  webhookLog: () => loadWebhookLog(),
  promptProjects: () => loadPromptProjects(),
  activeProjectId: () => loadActiveProjectId(),
  scheduledBatch: () => loadScheduledBatchConfig(),
  webhookSettings: () => loadWebhookSettings(),
  sessionRecipes: () => loadSessionRecipes(),
  userNsfwGeneratorPresets: () => loadUserNsfwGeneratorPresets(),
  nsfwPresetPrefs: () => loadNsfwPresetPrefs(),
  userSceneStarterPresets: () => loadUserSceneStarterPresets(),
  promptRecipes: () => loadPromptRecipes(),
  campaignTemplates: () => loadCampaignTemplates(),
  gallerySavedViews: () => loadGallerySavedViews(),
  historySavedViews: () => loadHistorySavedViews(),
  galleryViewPreferences: () => loadGalleryViewPreferences(),
  galleryLightboxPreferences: () => loadGalleryLightboxUiPreferences(),
  galleryDensity: () => loadGalleryDensity(),
  historyDensity: () => loadHistoryDensity(),
  pluginOriginAllowlist: () => loadPluginOriginAllowlist(),
  keyboardShortcuts: () => loadKeyboardShortcuts(),
  navFavorites: () => loadNavFavorites(),
  queueParams: () => loadQueueParamsSettings(),
  workflowPresetPacks: () => loadWorkflowPresetPacks(),
  experimentWinners: () => loadExperimentWinners(),
  galleryElo: () => loadGalleryEloStore(),
  catalogRatingBias: () =>
    readBrowserValue<{ token: string; score: number }[]>(CATALOG_RATING_BIAS_KEY) ?? [],
  negativeLearner: () => loadNegativeSuggestions(),
  toolPluginRegistry: () => readBrowserValue<ToolPlugin[]>(TOOL_PLUGIN_REGISTRY_KEY) ?? [],
  pluginQueueHooks: () => loadPluginQueueHooks(),
  onboardingDone: () => readBrowserValue<Record<string, boolean>>(ONBOARDING_KEY) ?? {},
  workspaceMode: () => loadWorkspaceMode(),
  workspaceModeChosen: () => hasChosenWorkspaceMode(),
  navExpandedGroups: () => loadExpandedNavGroups() ?? [],
  recentDestinations: () => loadRecentDestinations(),
  // Fold states of removed sections never go back to the server (see dead-settings).
  collapsibleOpen: () =>
    pruneDeadCollapsibleIds(readBrowserValue<Record<string, boolean>>(COLLAPSIBLE_KEY) ?? {}).map,
  toolContextMemory: () => loadToolContextMemory(),
  lastToolDraft: () => loadLastToolDraft(),
  lastFailedQueue: () => loadLastFailedQueue(),
  heldMaxJobs: () => listHeldMaxJobs(),
  lastToolRoute: () => loadLastToolRoute(),
  firstQueueSetupDismissed: () => readBrowserValue<boolean>(FIRST_QUEUE_SETUP_DISMISS_KEY) === true,
  notifications: () => loadNotifications(),
  localObservability: () => loadLocalObservability(),
  studioBackupLastExport: () => readBrowserValue<string>(STUDIO_BACKUP_LAST_EXPORT_KEY) ?? null,
} satisfies { [K in keyof StudioExtrasPayload]?: () => StudioExtrasPayload[K] };

const FIELDS_AFTER_CAST = {
  recordTombstones: () => loadRecordTombstones(),
  roleplayLibrary: () => readStoredRoleplayLibrary(),
  poseLibrary: () => loadPoseLibrary(),
  poseOutcomes: () => poseOutcomeStatsForSync(loadPoseOutcomeStats()),
  appTheme: () => loadAppTheme(),
  ambientIntensity: () => loadAmbientIntensity(),
  uiDensity: () => loadUiDensity(),
  calmUi: () => loadCalmUi(),
  savedFootwear: () => loadSavedFootwear(),
  myPoses: () => loadMyPoses(),
  continuityDecisions: () => loadFindingDecisions(),
  locations: () => loadLocations(),
  trash: () => loadTrash(),
} satisfies { [K in keyof StudioExtrasPayload]?: () => StudioExtrasPayload[K] };

type FieldLoaders = Record<string, () => unknown>;

/** Each field's loader called, in order. */
export function collectFields<L extends FieldLoaders>(
  loaders: L
): { [K in keyof L]: ReturnType<L[K]> } {
  return Object.fromEntries(Object.entries(loaders).map(([field, load]) => [field, load()])) as {
    [K in keyof L]: ReturnType<L[K]>;
  };
}

export function collectStudioExtras(): StudioExtrasPayload {
  return {
    updatedAt: Date.now(),
    ...collectFields(FIELDS_BEFORE_CAST),
    ...castSyncSnapshot(),
    ...collectFields(FIELDS_AFTER_CAST),
    ...Object.assign({}, ...[...studioExtrasSections.values()].map(section => section.collect())),
  };
}

/**
 * A feature's own fields in the synced studio-extras payload (docs/architecture-boundaries.md).
 * `collect` adds its keys; `apply` reads them back inside the no-push-back block, with the same
 * guards the fields always had. Registered at app start, before the first sync.
 */
export type StudioExtrasSection = {
  collect: () => Record<string, unknown>;
  /**
   * Each of `collect`'s fields with its own loader (collect = collectFields(fields)), so the
   * key → field map can be read off them (studioExtrasKeyFields).
   */
  fields?: Record<string, () => unknown>;
  apply: (payload: StudioExtrasPayload) => void;
};

const studioExtrasSections = new Map<string, StudioExtrasSection>();

export function registerStudioExtrasSection(id: string, section: StudioExtrasSection): void {
  studioExtrasSections.set(id, section);
}

/**
 * Fields studio-extras merges record by record (the Cast, stories, RECORD_LISTS and the lists'
 * deletion records): never taken whole from the server, so never "replaced".
 */
function isRecordListField(field: string): boolean {
  return (
    field === 'characters' ||
    field === 'characterRemovedIds' ||
    field === 'characterRemovedAt' ||
    field === 'recordTombstones' ||
    field === 'roleplayLibrary' ||
    field === 'comfyWorkflowTrash' ||
    RECORD_LISTS.some(spec => spec.field === field)
  );
}

/** The plain fields of studio-extras (taken whole from the server's copy), with their loaders. */
export function studioExtrasPlainFieldLoaders(): Record<string, () => unknown> {
  const loaders: Record<string, () => unknown> = {
    ...FIELDS_BEFORE_CAST,
    ...FIELDS_AFTER_CAST,
  };
  for (const section of studioExtrasSections.values()) Object.assign(loaders, section.fields ?? {});
  return Object.fromEntries(Object.entries(loaders).filter(([field]) => !isRecordListField(field)));
}

/**
 * Which plain field each browser-storage key feeds, read off the fields' own loaders (the keys
 * each one reads) — never a hand-written list. A key two fields read is left out.
 */
export function studioExtrasKeyFields(): Map<string, string> {
  const fields = new Map<string, string>();
  const shared = new Set<string>();
  for (const [field, load] of Object.entries(studioExtrasPlainFieldLoaders())) {
    for (const key of traceBrowserReads(load).keys) {
      if (fields.has(key) && fields.get(key) !== field) shared.add(key);
      else fields.set(key, field);
    }
  }
  for (const key of shared) fields.delete(key);
  return fields;
}

export function applyStudioExtras(
  payload: StudioExtrasPayload | null | undefined,
  /** The startup pull's Cast merge: what this browser still has to send, and to ask (#644). */
  castMerged?: CastEditsMerged
): void {
  if (!payload || typeof payload !== 'object') {
    return;
  }

  withSuppressedDurableSyncPush(() => {
    if (payload.locationBlocklist) {
      saveLocationBlocklist(payload.locationBlocklist);
    }
    if (payload.scenePresets) {
      saveScenePresets(payload.scenePresets);
    }
    if (payload.userTemplates) {
      saveUserTemplates(payload.userTemplates);
    }
    if (payload.comfyUiSettings) {
      saveComfyUiSettings(payload.comfyUiSettings);
    }
    if (payload.comfyWorkflowPresets) {
      saveComfyWorkflowPresets(payload.comfyWorkflowPresets);
    }
    if (payload.comfyWorkflowFiles) {
      saveComfyWorkflowFiles(payload.comfyWorkflowFiles, { fromSync: true });
    }
    if (payload.comfyWorkflowTrash) {
      saveDeletedComfyWorkflowFiles(payload.comfyWorkflowTrash);
    }
    if (payload.avoidedTokens) {
      saveAvoidedTokens(payload.avoidedTokens);
    }
    if (payload.webhookLog) {
      writeBrowserValue(WEBHOOK_LOG_KEY, payload.webhookLog);
    }
    if (payload.promptProjects) {
      savePromptProjects(payload.promptProjects);
    }
    if ('activeProjectId' in payload) {
      setActiveProjectId(payload.activeProjectId);
    }
    if (payload.scheduledBatch) {
      saveScheduledBatchConfig(payload.scheduledBatch);
    }
    if (payload.webhookSettings) {
      // Its signing secret stays this browser's (settings/secret-fields.ts).
      saveWebhookSettings(webhookWithLocalSecret(payload.webhookSettings, loadWebhookSettings()));
    }
    if (payload.sessionRecipes) {
      saveSessionRecipes(payload.sessionRecipes);
    }
    if (payload.characters) {
      // With deletions (payloads since record-list-sync): the merged Cast as is; older payloads
      // carry records only.
      if (Array.isArray(payload.characterRemovedIds)) {
        applySyncedCast(
          {
            characters: payload.characters,
            characterRemovedIds: payload.characterRemovedIds,
            characterRemovedAt: payload.characterRemovedAt,
          },
          castMerged?.bases
        );
      } else {
        saveCharacters(payload.characters, {});
      }
      castPullApplied(castMerged ?? { clashes: {} });
    }
    if (payload.roleplayLibrary) {
      writeBrowserValue(ROLEPLAY_LIBRARY_STORAGE_KEY, payload.roleplayLibrary);
    }
    if (payload.recordTombstones) {
      saveRecordTombstones(payload.recordTombstones);
    }
    if (payload.poseLibrary) {
      replacePoseLibrary(mergePoseLibraries(loadPoseLibrary(), payload.poseLibrary));
    }
    // Merged per device, never replaced: a copy that has not caught up can't roll counts back.
    if (payload.poseOutcomes) {
      applyServerPoseOutcomeStats(payload.poseOutcomes);
    }
    if (payload.userNsfwGeneratorPresets) {
      saveUserNsfwGeneratorPresets(payload.userNsfwGeneratorPresets);
    }
    if (payload.nsfwPresetPrefs) {
      saveNsfwPresetPrefs(payload.nsfwPresetPrefs);
    }
    if (payload.userSceneStarterPresets) {
      saveUserSceneStarterPresets(payload.userSceneStarterPresets);
    }
    if (payload.promptRecipes) {
      savePromptRecipes(payload.promptRecipes);
    }
    if (payload.campaignTemplates) {
      saveCampaignTemplates(payload.campaignTemplates);
    }
    if (payload.gallerySavedViews) {
      saveGallerySavedViews(payload.gallerySavedViews);
    }
    if (payload.historySavedViews) {
      saveHistorySavedViews(payload.historySavedViews);
    }
    if (payload.galleryViewPreferences) {
      saveGalleryViewPreferences(payload.galleryViewPreferences);
    }
    if (payload.galleryLightboxPreferences) {
      saveGalleryLightboxUiPreferences(payload.galleryLightboxPreferences);
    }
    if (payload.galleryDensity) {
      saveGalleryDensity(payload.galleryDensity);
    }
    if (payload.historyDensity) {
      saveHistoryDensity(payload.historyDensity);
    }
    if (payload.pluginOriginAllowlist) {
      savePluginOriginAllowlist(payload.pluginOriginAllowlist);
    }
    if (payload.keyboardShortcuts) {
      saveKeyboardShortcuts(payload.keyboardShortcuts);
    }
    if (payload.navFavorites) {
      saveNavFavorites(payload.navFavorites);
    }
    // An empty list from the server never empties a local one: these are replaced whole, and a
    // copy that has not caught up yet would wipe shoes saved on this device.
    if (
      payload.savedFootwear &&
      (payload.savedFootwear.length > 0 || loadSavedFootwear().length === 0)
    ) {
      replaceSavedFootwear(payload.savedFootwear);
    }
    if (payload.myPoses) {
      replaceMyPoses(payload.myPoses);
    }
    if (payload.continuityDecisions) {
      replaceFindingDecisions(payload.continuityDecisions);
    }
    if (payload.locations) {
      replaceLocations(payload.locations);
    }
    if (payload.trash) {
      replaceTrash(payload.trash);
    }
    if (payload.queueParams) {
      saveQueueParamsSettings(payload.queueParams);
    }
    if (payload.workflowPresetPacks) {
      saveWorkflowPresetPacks(payload.workflowPresetPacks);
    }
    if (payload.experimentWinners) {
      writeBrowserValue(EXPERIMENT_WINNERS_KEY, payload.experimentWinners);
    }
    if (payload.galleryElo) {
      replaceGalleryEloStore(payload.galleryElo);
    }
    if (payload.catalogRatingBias) {
      writeBrowserValue(CATALOG_RATING_BIAS_KEY, payload.catalogRatingBias);
    }
    if (payload.negativeLearner) {
      saveNegativeSuggestions(payload.negativeLearner);
    }
    if (payload.toolPluginRegistry) {
      saveCustomToolPlugins(payload.toolPluginRegistry);
    }
    if (payload.pluginQueueHooks) {
      savePluginQueueHooks(payload.pluginQueueHooks);
    }
    if (payload.onboardingDone) {
      writeBrowserValue(ONBOARDING_KEY, payload.onboardingDone);
    }
    if (payload.workspaceMode) {
      saveWorkspaceMode(payload.workspaceMode);
    }
    if (typeof payload.workspaceModeChosen === 'boolean') {
      writeBrowserString(WORKSPACE_CHOSEN_KEY, payload.workspaceModeChosen ? '1' : '');
    }
    if (payload.navExpandedGroups) {
      saveExpandedNavGroups(payload.navExpandedGroups);
    }
    if (payload.recentDestinations) {
      writeBrowserValue(RECENT_DESTINATIONS_KEY, payload.recentDestinations);
    }
    if (payload.collapsibleOpen) {
      // A copy from an older device may still carry removed sections' fold states.
      writeBrowserValue(COLLAPSIBLE_KEY, pruneDeadCollapsibleIds(payload.collapsibleOpen).map);
    }
    if (payload.toolContextMemory) {
      saveToolContextMemory(payload.toolContextMemory);
    }
    if ('lastToolDraft' in payload) {
      writeBrowserValue(TOOL_DRAFT_KEY, payload.lastToolDraft ?? null);
    }
    if (payload.lastFailedQueue) {
      saveLastFailedQueue(payload.lastFailedQueue);
    } else if ('lastFailedQueue' in payload && payload.lastFailedQueue === null) {
      writeBrowserValue(LAST_FAILED_QUEUE_KEY, null);
    }
    if (payload.heldMaxJobs) {
      replaceHeldMaxJobs(payload.heldMaxJobs);
    }
    if (typeof payload.lastToolRoute === 'string' && payload.lastToolRoute) {
      saveLastToolRoute(payload.lastToolRoute);
    }
    if (typeof payload.firstQueueSetupDismissed === 'boolean') {
      writeBrowserValue(FIRST_QUEUE_SETUP_DISMISS_KEY, payload.firstQueueSetupDismissed);
    }
    if (payload.notifications) {
      writeBrowserValue(NOTIFICATIONS_KEY, payload.notifications);
    }
    if (payload.localObservability) {
      writeBrowserValue(LOCAL_OBSERVABILITY_KEY, payload.localObservability);
    }
    if ('studioBackupLastExport' in payload) {
      writeBrowserValue(STUDIO_BACKUP_LAST_EXPORT_KEY, payload.studioBackupLastExport ?? null);
    }
    if (payload.appTheme) {
      saveAppTheme(payload.appTheme);
    }
    if (payload.ambientIntensity) {
      saveAmbientIntensity(payload.ambientIntensity);
    }
    if (payload.uiDensity) {
      saveUiDensity(payload.uiDensity);
    }
    if (typeof payload.calmUi === 'boolean') {
      saveCalmUi(payload.calmUi);
    }
    for (const section of studioExtrasSections.values()) {
      section.apply(payload);
    }
  });
}

/**
 * Fold legacy single-purpose server namespaces into a studio-extras payload
 * when those fields are missing (one-time migration path).
 */
export function foldLegacyNamespacesIntoExtras(
  extras: StudioExtrasPayload,
  legacy: {
    scheduledBatch?: ScheduledBatchConfig | null;
    webhookSettings?: WebhookSettings | null;
    avoidedTokens?: string[] | null;
    promptProjects?: unknown;
  }
): StudioExtrasPayload {
  const next = { ...extras };
  if (!next.scheduledBatch && legacy.scheduledBatch) {
    next.scheduledBatch = legacy.scheduledBatch;
  }
  if (!next.webhookSettings && legacy.webhookSettings) {
    next.webhookSettings = legacy.webhookSettings;
  }
  if ((!next.avoidedTokens || next.avoidedTokens.length === 0) && legacy.avoidedTokens?.length) {
    next.avoidedTokens = legacy.avoidedTokens;
  }
  if (
    (!next.promptProjects || next.promptProjects.length === 0) &&
    Array.isArray(legacy.promptProjects) &&
    legacy.promptProjects.length > 0
  ) {
    next.promptProjects = legacy.promptProjects as ReturnType<typeof loadPromptProjects>;
  }
  return next;
}

/**
 * Records a browser may hold that were kept only in it before they synced: Short's templates
 * (browser-only until 2026-12). Taking the server's copy whole would replace them, so a browser
 * holding any merges instead (and pushes them up), however empty it looks otherwise.
 */
export function holdsUnsyncedRecords(extras?: StudioExtrasPayload | null): boolean {
  const templates = (extras as Record<string, unknown> | null | undefined)?.dayTemplates;
  return Array.isArray(templates) && templates.length > 0;
}

/** True when this browser has no looks, recipes, or workflow library yet. */
export function localStudioExtrasLooksEmpty(extras?: StudioExtrasPayload | null): boolean {
  if (!extras) {
    return true;
  }
  if (extras.sessionRecipes && extras.sessionRecipes.length > 0) {
    return false;
  }
  if (extras.comfyWorkflowFiles && extras.comfyWorkflowFiles.length > 0) {
    return false;
  }
  if (extras.comfyWorkflowPresets && extras.comfyWorkflowPresets.length > 0) {
    return false;
  }
  if (extras.promptRecipes && extras.promptRecipes.length > 0) {
    return false;
  }
  if (extras.characters && extras.characters.length > 0) {
    return false;
  }
  if (extras.userTemplates && extras.userTemplates.length > 0) {
    return false;
  }
  return true;
}

/**
 * What the startup pull of a browser with no renders or history yet applies: the server's copy,
 * with this browser's own Cast, stories and record lists merged in record by record when it has
 * any (`ownRecords`: push them back). M6 D10: a Cast member imported on the page before, whose
 * push had not gone out when the page went (too big for the page-exit keepalive), was replaced
 * by the server's copy without them on the next load.
 */
export function extrasForEmptyStartup(
  local: StudioExtrasPayload,
  server: StudioExtrasPayload
): { apply: StudioExtrasPayload; ownRecords: boolean; castMerged?: CastEditsMerged } {
  if (localStudioExtrasLooksEmpty(local) && !holdsUnsyncedRecords(local))
    return { apply: server, ownRecords: false };
  const castMerged: CastEditsMerged = { clashes: {}, bases: {} };
  const edits = castEditsForPull(local.characters, server.characters);
  return {
    apply: withMergedRecordLists(server, local, edits, castMerged),
    ownRecords: true,
    castMerged,
  };
}

/**
 * The server's record lists merged into this device's own — the Cast, stories and the
 * record-list-sync RECORD_LISTS (outfits, shoes, poses, pose packs, dress plates, the workflow
 * library), record by record with deletions; the rest of studio-extras untouched. Startup sync on
 * a device that already has data: it used to keep its own copies whole and never saw the other
 * device's edits. True when anything here changed.
 */
export function mergeServerRecordListsIntoLocal(server: StudioExtrasPayload): boolean {
  const local = collectStudioExtras();
  const castMerged: CastEditsMerged = { clashes: {}, bases: {} };
  const edits = castEditsForPull(local.characters, server.characters);
  const merged = withMergedRecordLists(local, server, edits, castMerged) as StudioExtrasPayload;
  const changed = (field: string) =>
    JSON.stringify((merged as Record<string, unknown>)[field] ?? null) !==
    JSON.stringify((local as Record<string, unknown>)[field] ?? null);
  const castChanged =
    // The starting versions of Casts edited here follow, and what both changed is asked.
    Object.keys(edits.bases).length > 0 ||
    changed('characters') ||
    changed('characterRemovedIds') ||
    changed('characterRemovedAt');
  const fields = [
    'roleplayLibrary',
    'recordTombstones',
    'comfyWorkflowTrash',
    ...RECORD_LISTS.map(spec => spec.field),
  ].filter(changed);
  if (!castChanged && fields.length === 0) return false;
  withSuppressedDurableSyncPush(() => {
    if (castChanged) {
      applySyncedCast(
        {
          characters: (merged.characters ?? []) as CharacterRecord[],
          characterRemovedIds: merged.characterRemovedIds,
          characterRemovedAt: merged.characterRemovedAt,
        },
        castMerged.bases
      );
      castPullApplied(castMerged);
    }
    const sectionFields: Record<string, unknown> = {};
    for (const field of fields) {
      const value = (merged as Record<string, unknown>)[field];
      if (field === 'roleplayLibrary' && Array.isArray(value)) {
        writeBrowserValue(ROLEPLAY_LIBRARY_STORAGE_KEY, value);
      } else if (field === 'recordTombstones') {
        saveRecordTombstones(value as RecordTombstones);
      } else if (field === 'savedFootwear') {
        replaceSavedFootwear(value);
      } else if (field === 'myPoses') {
        replaceMyPoses(value);
      } else if (field === 'continuityDecisions') {
        replaceFindingDecisions(value);
      } else if (field === 'locations') {
        replaceLocations(value);
      } else if (field === 'trash') {
        replaceTrash(value);
      } else if (field === 'comfyWorkflowFiles' && Array.isArray(value)) {
        saveComfyWorkflowFiles(value as ReturnType<typeof loadComfyWorkflowFiles>, {
          fromSync: true,
        });
      } else if (field === 'comfyWorkflowTrash' && Array.isArray(value)) {
        saveDeletedComfyWorkflowFiles(value as ReturnType<typeof loadDeletedComfyWorkflowFiles>);
      } else {
        // A feature's own list (Play: saved outfits, dress plates, pose packs).
        sectionFields[field] = value;
      }
    }
    if (Object.keys(sectionFields).length) {
      for (const section of studioExtrasSections.values()) {
        section.apply(sectionFields as StudioExtrasPayload);
      }
    }
  });
  return true;
}

/** Prefer the newer extras snapshot; empty local never overwrites a populated server copy. */
export function mergeStudioExtras(
  local: StudioExtrasPayload,
  server: StudioExtrasPayload,
  /** Filled in for applyStudioExtras: what is left of this browser's Cast edits (#644). */
  castMerged?: CastEditsMerged
): StudioExtrasPayload {
  // The Cast and stories merge record by record (the newest copy of each wins, deletions travel):
  // a Cast member or story saved on one device must not be dropped because the other device
  // saved something else later.
  return withMergedRecordLists(
    mergeStudioExtrasWhole(local, server),
    server,
    castMerged && castEditsForPull(local.characters, server.characters),
    castMerged
  );
}

function mergeStudioExtrasWhole(
  local: StudioExtrasPayload,
  server: StudioExtrasPayload
): StudioExtrasPayload {
  const localAt = local.updatedAt ?? 0;
  const serverAt = server.updatedAt ?? 0;
  if (localStudioExtrasLooksEmpty(local) && !localStudioExtrasLooksEmpty(server)) {
    return { ...local, ...server, updatedAt: Math.max(localAt, serverAt) };
  }
  if (serverAt > localAt) {
    return { ...local, ...server, updatedAt: Math.max(localAt, serverAt) };
  }
  return { ...server, ...local, updatedAt: Math.max(localAt, serverAt) };
}

/** A saved story as stored (roleplay-library's RoleplayLibrarySession, read loosely). */
export type StoredRoleplaySession = { id: string; updatedAt?: number } & Record<string, unknown>;

/** Same key as roleplay-library's ROLEPLAY_LIBRARY_KEY (not imported: it pulls in the Story tool). */
const ROLEPLAY_LIBRARY_STORAGE_KEY = 'comfy-prompt-roleplay-library-v1';

function readStoredRoleplayLibrary(): StoredRoleplaySession[] {
  const raw = readBrowserValue<unknown>(ROLEPLAY_LIBRARY_STORAGE_KEY);
  return Array.isArray(raw)
    ? raw.filter(
        (entry): entry is StoredRoleplaySession =>
          Boolean(entry) && typeof (entry as { id?: unknown }).id === 'string'
      )
    : [];
}

/** Union of two story lists by id, newest copy of each; null when neither side has any. */
export function mergeRoleplayLibraries(
  local: StoredRoleplaySession[] | undefined,
  server: StoredRoleplaySession[] | undefined
): StoredRoleplaySession[] | null {
  return mergeStoryLists(local, server);
}
