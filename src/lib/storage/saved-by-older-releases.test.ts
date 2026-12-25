/**
 * #736: lists saved by every released version still load whole. The made-up entries were saved with
 * each release's own code (scripts/saved-by-older-releases.mjs), so the shapes are the ones users have. A
 * check that calls a stored list damaged must call none of these damaged.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, describe, it } from 'node:test';
import { loadUserNsfwGeneratorPresets } from '../adult/user-nsfw-generator-presets';
import { loadCampaignTemplates } from '../batch/campaign-templates';
import { loadCharacters } from '../character/os';
import { loadFindingDecisions } from '../checks/finding-decisions';
import { loadComfyWorkflowFiles } from '../comfyui/workflow-files';
import { loadComfyWorkflowPresets } from '../comfyui/workflow-presets';
import { loadDayTemplates } from '../day/day-templates';
import { loadDressPlates } from '../day/dress-plate-store';
import { loadSceneScriptStore } from '../day/scene-script-store-client';
import { loadAllDirections } from '../director/store';
import { loadSavedFittingGarments } from '../fitting/saved-garments';
import { loadGallerySavedViews } from '../gallery/saved-views';
import { loadTrash } from '../gallery/trash';
import { loadHistorySavedViews } from '../history/saved-views';
import { loadLocations } from '../location/records';
import { loadPlaySeriesStore } from '../play/series';
import { loadMyPosePacks } from '../pose/my-pose-packs';
import { loadMyPoses } from '../pose/my-poses';
import { loadPromptHistoryStore } from '../prompt/history';
import { loadPromptProjects } from '../prompt/projects';
import { loadPromptRecipes } from '../prompt/recipes';
import { loadSessionRecipes } from '../prompt/session-recipes';
import { loadScenePresets } from '../scene/presets';
import { loadRoleplayLibrary } from '../story/roleplay-library';
import { loadUserSceneStarterPresets } from '../user/scene-starter-presets';
import { loadUserTemplates } from '../user/templates';
import { loadSavedFootwear } from '../wardrobe/footwear-saved';
import { loadWorkflowPresetPacks } from '../workflow/preset-packs';
import { readBrowserValue, resetBrowserStorageCache } from './browser-storage';

type Entry = Record<string, unknown>;
type Saved = {
  /** The time the entries were saved at (Recently deleted keeps 14 days). */
  savedAt: number;
  /** Per key, each different shape, with the first and the last release that stored it. */
  keys: Record<string, { releases: string[]; value: unknown }[]>;
};

const saved = JSON.parse(
  readFileSync(new URL('../__fixtures__/saved-by-older-releases.json', import.meta.url), 'utf8')
) as Saved;

/** How each list is read today; its entries are matched by id, or by the field named here. */
const lists: Record<string, { load: () => unknown[]; in?: string; by?: string; moves?: true }> = {
  // One list per Cast member; reading it moves them all to the next key.
  'castcut-directions-v1': { load: loadAllDirections, in: '*', moves: true },
  'comfy-prompt-tool-history-v1': { load: loadPromptHistoryStore },
  'comfy-prompt-characters-v1': { load: loadCharacters, in: 'characters' },
  'comfy-prompt-roleplay-library-v1': { load: loadRoleplayLibrary },
  'castcut-locations-v1': { load: loadLocations },
  'castcut-trash-v1': { load: () => loadTrash(saved.savedAt) },
  'comfy-continuity-decisions-v1': { load: loadFindingDecisions },
  'comfy-my-poses-v1': { load: loadMyPoses },
  'comfy-my-pose-packs-v1': { load: loadMyPosePacks },
  'footwear-saved': { load: loadSavedFootwear },
  'fitting-saved-garments': { load: () => loadSavedFittingGarments() },
  'dress-plates': { load: loadDressPlates, by: 'key' },
  'castcut-directions-v2': { load: loadAllDirections },
  'day-templates': { load: loadDayTemplates },
  'castcut-scene-scripts-v1': { load: () => loadSceneScriptStore().scripts, in: 'scripts' },
  'play-series-v1': { load: () => loadPlaySeriesStore().series, in: 'series' },
  'comfyui-workflow-files-v1': { load: loadComfyWorkflowFiles },
  'comfyui-workflow-presets-v1': { load: loadComfyWorkflowPresets },
  'comfyui-workflow-preset-packs-v1': { load: loadWorkflowPresetPacks },
  'comfy-prompt-scene-presets-v1': { load: loadScenePresets },
  'comfy-prompt-user-templates-v1': { load: loadUserTemplates },
  'comfy-prompt-projects-v1': { load: loadPromptProjects },
  'comfy-prompt-session-recipes-v1': { load: loadSessionRecipes },
  'comfy-prompt-recipes-v1': { load: loadPromptRecipes },
  'prompt-campaign-templates-v1': { load: loadCampaignTemplates },
  'comfy-prompt-user-nsfw-presets-v1': { load: loadUserNsfwGeneratorPresets },
  'comfy-prompt-user-scene-starter-presets-v1': { load: loadUserSceneStarterPresets },
  'comfy-gallery-saved-views-v1': { load: loadGallerySavedViews },
  'comfy-history-saved-views-v1': { load: loadHistorySavedViews },
};

const realWindow = globalThis.window;
after(() => {
  Object.defineProperty(globalThis, 'window', { configurable: true, value: realWindow });
  resetBrowserStorageCache();
});

/** A browser that holds this one value. */
function browserWith(key: string, value: unknown): void {
  const stored = new Map([[key, JSON.stringify(value)]]);
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: {
        getItem: (name: string) => stored.get(name) ?? null,
        setItem: (name: string, text: string) => void stored.set(name, text),
        removeItem: (name: string) => void stored.delete(name),
      },
      dispatchEvent: () => true,
      addEventListener: () => {},
    },
  });
  resetBrowserStorageCache();
}

describe('lists saved by older releases', () => {
  it('there is a saved value for every list, and a reader for every saved value', () => {
    assert.deepEqual(Object.keys(saved.keys).sort(), Object.keys(lists).sort());
  });

  for (const [key, { load, in: field, by = 'id', moves }] of Object.entries(lists)) {
    for (const { releases, value } of saved.keys[key] ?? []) {
      it(`${key} as saved by ${releases[0]}: every entry loads${moves ? '' : ', and reading changes nothing'}`, () => {
        browserWith(key, value);
        const entries = (
          field === '*' ? Object.values(value as Entry).flat() : field ? (value as Entry)[field] : value
        ) as Entry[];
        assert.ok(Array.isArray(entries) && entries.length >= 2);
        const names = (list: unknown[]) => list.map(entry => (entry as Entry)[by]).sort();
        assert.ok(names(entries).every(name => typeof name === 'string' && name));
        assert.deepEqual(names(load()), names(entries));
        if (!moves) assert.deepEqual(readBrowserValue(key), value);
      });
    }
  }
});
