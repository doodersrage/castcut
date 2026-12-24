/**
 * A note's directions ("Short or Shot page, Quality → Advanced → Checks", "Settings → ComfyUI →
 * Models → Get models") are the labels the menus render: the menus as rendered, the notes as
 * given, from the same constants (ui-labels.ts). ui-labels-rename.test.ts renames them.
 *
 * Needs --experimental-test-module-mocks (the unit runner passes it).
 */
import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

import { directionNotes, renderedMenus } from './ui-labels-test-helpers';

describe('a note’s directions are the menus’ own labels', () => {
  it('each step a note names is what its menu renders', async () => {
    const {
      UI_LABELS,
      bestEngineSwitchPath,
      bestEngineSwitchPages,
      castcutNodesPath,
      checksSectionPath,
      getModelsPath,
      serverStoragePath,
    } = await import('./ui-labels');
    const menus = await renderedMenus();
    const notes = await directionNotes();
    // The per-pose switch: its page, the plan bar's Quality and Advanced, the drawer's Checks row.
    assert.ok(notes.qwen21.includes(`on the ${bestEngineSwitchPages()}, under ${bestEngineSwitchPath()}.`));
    assert.ok(notes.qwen21.includes(`“${UI_LABELS.bestEnginePerPose}”`));
    assert.match(menus.planBar, new RegExp(`>${UI_LABELS.planQuality}<`));
    assert.match(menus.planBar, new RegExp(`>${UI_LABELS.planAdvanced} ▾<`));
    assert.match(menus.drawer, new RegExp(`>${UI_LABELS.advancedChecks}<`));
    assert.ok(menus.drawer.includes(UI_LABELS.bestEnginePerPose));
    // The Checks row's Auto-review and Check poses switches, as notes name them.
    assert.equal(UI_LABELS.autoReviewStills, 'Auto-review stills');
    assert.equal(UI_LABELS.checkPoses, 'Check poses');
    assert.ok(menus.drawer.includes(`>${UI_LABELS.autoReviewStills}<`), 'the drawer shows Auto-review stills');
    assert.ok(menus.drawer.includes(`>${UI_LABELS.checkPoses}<`), 'the drawer shows Check poses');
    const { APP_NAV_GROUPS, APP_NAV_SETTINGS_LINK } = await import('./nav-catalog');
    const links = APP_NAV_GROUPS.flatMap(group => group.links);
    assert.equal(links.find(link => link.href === '/day')?.label, UI_LABELS.shortPage);
    assert.equal(links.find(link => link.href === '/scene')?.label, UI_LABELS.shotPage);
    assert.equal(links.find(link => link.href === '/play')?.label, UI_LABELS.filmPage);
    assert.equal(links.find(link => link.href === '/fitting')?.label, UI_LABELS.outfitPage);
    assert.equal(links.find(link => link.href === '/story')?.label, UI_LABELS.storyPage);
    assert.equal(links.find(link => link.href === '/characters')?.label, UI_LABELS.castPage);
    // The install path: the nav's Settings, its ComfyUI tab, the Models section, Get models.
    assert.ok(notes.fiboNoTurbo.includes(`go to ${getModelsPath()} and choose`));
    assert.ok(notes.extendRestore.includes(`install SeedVR2 from ${getModelsPath()}, then`));
    assert.equal(APP_NAV_SETTINGS_LINK.label, UI_LABELS.settings);
    const { SETTINGS_TABS } = await import('../settings/nav');
    assert.equal(SETTINGS_TABS.find(tab => tab.id === 'comfyui')?.label, UI_LABELS.settingsComfyUiTab);
    assert.match(menus.modelsPanel, new RegExp(`>${UI_LABELS.modelsSection}<`));
    assert.ok(menus.modelsPanel.includes(UI_LABELS.getModels));
    // The Castcut nodes section: its card's title and its entry in Settings' ComfyUI list.
    assert.match(menus.castcutNodesPanel, new RegExp(`>${UI_LABELS.castcutNodesSection}<`));
    const { COMFYUI_SETTINGS_SECTIONS } = await import('../settings/comfyui-nav');
    assert.equal(
      COMFYUI_SETTINGS_SECTIONS.find(section => section.id === 'castcut-nodes')?.label,
      UI_LABELS.castcutNodesSection
    );
    assert.equal(castcutNodesPath(), 'Settings → ComfyUI → Castcut nodes');
    // Server storage: Settings' Advanced tab, and the section's card there.
    assert.equal(
      SETTINGS_TABS.find(tab => tab.id === 'advanced')?.label,
      UI_LABELS.settingsAdvancedTab
    );
    assert.equal(serverStoragePath(), 'Settings → Advanced → Server storage');
    // Built here, not in directionNotes: the helpers ship with the shared code, and this note is Play's.
    const { withRunPackFallbacks } = await import('../day/run-pack-fallbacks');
    const packFallbacks = withRunPackFallbacks([], new Map(), new Map([['pose', 1]]))![0]!;
    assert.ok(packFallbacks.endsWith(`Check the nodes in ${castcutNodesPath()}.`));
    // The checks list (once "Play checks"): its Settings tab, its heading, the palette's entry.
    assert.ok(notes.codeformer.includes(`needs the ReActor node pack: ${checksSectionPath()})`));
    assert.equal(SETTINGS_TABS.find(tab => tab.id === 'overview')?.label, UI_LABELS.settingsOverviewTab);
    assert.match(menus.checksList, new RegExp(`>${UI_LABELS.checksSection}</p>`));
    const { buildSettingsSearchEntries } = await import('../settings/search-index');
    const entry = buildSettingsSearchEntries().find(item => item.id === 'play-checks');
    assert.equal(entry?.label, `${UI_LABELS.checksSection} readiness`);
    // And the words themselves (the owner-approved sentences and names).
    assert.equal(checksSectionPath(), 'Settings → Overview → Checks');
    assert.ok(!menus.checksList.includes('Play checks'));
    assert.equal(getModelsPath(), 'Settings → ComfyUI → Models → Get models');
    assert.equal(bestEngineSwitchPath(), 'Quality → Advanced → Checks');
    assert.equal(bestEngineSwitchPages(), 'Short or Shot page');
  });
});

describe("Short's Clothing sheet with no kit picked", () => {
  it('says moment, for one moment or for each (docs/glossary.md; it said slot)', async () => {
    const { shortEmptyKitLabel } = await import('./ui-labels');
    assert.equal(
      shortEmptyKitLabel('slot'),
      'No kit picked — the planner chooses one for this moment.'
    );
    assert.equal(
      shortEmptyKitLabel('day'),
      'No kit picked — the planner chooses one for each moment.'
    );
  });
});
