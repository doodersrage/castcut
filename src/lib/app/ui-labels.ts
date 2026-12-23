/**
 * Menu labels a note names as a place to go ("Short or Shot page, Quality → Advanced → Checks",
 * "Settings → ComfyUI → Models → Get models"). The menus render these and the notes build their
 * paths from them, so a renamed menu renames the note's directions with it (ui-labels.test.ts).
 */
export const UI_LABELS = {
  /** The app nav's Settings link (nav-catalog APP_NAV_SETTINGS_LINK). */
  settings: 'Settings',
  /** Settings' ComfyUI tab (settings/nav.ts). */
  settingsComfyUiTab: 'ComfyUI',
  /** That tab's engine section, in Castcut (SettingsInferenceEnginePanel). */
  engineSection: 'Engine for Generate & Video',
  /** That tab's Models section (SettingsModelAssetsPanel). */
  modelsSection: 'Models',
  /** That tab's Castcut nodes section (SettingsCastcutNodesPanel, settings/comfyui-nav.ts). */
  castcutNodesSection: 'Castcut nodes',
  /** The Models section's download view (ModelsManager). */
  getModels: 'Get models',
  /** The Short page in the app nav (/day). */
  shortPage: 'Short',
  /** The Shot page in the app nav (/scene). */
  shotPage: 'Shot',
  /** The Film page in the app nav (/play). */
  filmPage: 'Film',
  /** The Outfit page in the app nav (/fitting). */
  outfitPage: 'Outfit',
  /** The Story page in the app nav (/story). */
  storyPage: 'Story',
  /** The Cast page in the app nav (/characters). */
  castPage: 'Cast',
  /** The Cast page's Voice section (CastVoiceSection). */
  castVoiceSection: 'Voice',
  /** The plan bar's Quality group (DayPlanBar). */
  planQuality: 'Quality',
  /** The plan bar's Advanced drawer toggle (DayPlanBar). */
  planAdvanced: 'Advanced',
  /** The Advanced drawer's Checks row (DayAdvancedDrawer). */
  advancedChecks: 'Checks',
  /** A card on the Short board (was "slot"; docs/glossary.md). */
  shortCard: 'moment',
  /** Cards on the Short board, plural. */
  shortCards: 'moments',
  /** The Cast's base picture for the current look (was look / Cast / body plate; glossary). */
  plate: 'Plate',
  /** The plate in an outfit (was Outfit plate). */
  dressedPlate: 'Dressed plate',
  /** Cut's colour setting (FilmCutOptionsControls; was Look). */
  cutColour: 'Colour',
  /** A clip restyle's choice (ClipRestyleHost; was Look). */
  clipStyle: 'Style',
  /** Story bible editor's field for how someone looks (RoleplayBibleEditor; was Look). */
  bibleLook: 'How they look',
  /** Where the Cast looks, in the pose picks (PosePreview; was Look). */
  poseEyes: 'Eyes',
  /** The per-pose engine switch in that row (DayAdvancedDrawer). */
  bestEnginePerPose: 'Pick the best engine per pose',
  /** The Auto-review switch in that row (DayAdvancedDrawer). */
  autoReviewStills: 'Auto-review stills',
  /** The pose-check switch in that row (DayAdvancedDrawer; stored as `redoPoseMisses`). */
  checkPoses: 'Check poses',
  /** Settings' Overview tab (settings/nav.ts). */
  settingsOverviewTab: 'Overview',
  /** Settings' Advanced tab (settings/nav.ts). */
  settingsAdvancedTab: 'Advanced',
  /** That tab's section with the last sync and the pushes by hand (SettingsAdvancedPanel). */
  serverStorageSection: 'Server storage',
  /** Cast home's tab for who a Cast member is (CharacterHomeSections; was "Bible"). */
  castBibleTab: 'Character bible',
  /** The checks' readiness list on that tab (PlayChecksReadinessRows; was "Play checks"). */
  checksSection: 'Checks',
  /** One of Story's four choices (was "beat"; docs/glossary.md). */
  storyChoice: 'scene',
  /** Story's choices, plural. */
  storyChoices: 'scenes',
  /** The same, starting a label ("Scene The letter progress"). */
  storyChoiceTitle: 'Scene',
};

/** The Advanced drawer's Checks row, from the Short or Shot page: "Quality → Advanced → Checks". */
export function checksRowPath(): string {
  return [UI_LABELS.planQuality, UI_LABELS.planAdvanced, UI_LABELS.advancedChecks].join(' → ');
}

/** Where the per-pose switch is: the Checks row ({@link checksRowPath}). */
export function bestEngineSwitchPath(): string {
  return checksRowPath();
}

/** The pages with that switch: "Short or Shot page". */
export function bestEngineSwitchPages(): string {
  return `${UI_LABELS.shortPage} or ${UI_LABELS.shotPage} page`;
}

/** Where models install: "Settings → ComfyUI → Models → Get models". */
export function getModelsPath(): string {
  return [
    UI_LABELS.settings,
    UI_LABELS.settingsComfyUiTab,
    UI_LABELS.modelsSection,
    UI_LABELS.getModels,
  ].join(' → ');
}

/** Where the Castcut nodes are checked and updated: "Settings → ComfyUI → Castcut nodes". */
export function castcutNodesPath(): string {
  return [UI_LABELS.settings, UI_LABELS.settingsComfyUiTab, UI_LABELS.castcutNodesSection].join(
    ' → '
  );
}

/** Where the last sync is told in full: "Settings → Advanced → Server storage". */
export function serverStoragePath(): string {
  return [UI_LABELS.settings, UI_LABELS.settingsAdvancedTab, UI_LABELS.serverStorageSection].join(
    ' → '
  );
}

/** Where the checks' readiness list is: "Settings → Overview → Checks". */
export function checksSectionPath(): string {
  return [UI_LABELS.settings, UI_LABELS.settingsOverviewTab, UI_LABELS.checksSection].join(' → ');
}

/** Short's Clothing sheet with no kit picked: one moment's sheet, or the whole short's row. */
export function shortEmptyKitLabel(scope: 'slot' | 'day'): string {
  return scope === 'day'
    ? `No kit picked — the planner chooses one for each ${UI_LABELS.shortCard}.`
    : `No kit picked — the planner chooses one for this ${UI_LABELS.shortCard}.`;
}
