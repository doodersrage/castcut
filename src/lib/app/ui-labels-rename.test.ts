/**
 * Rename every label a note names (ui-labels.ts), then load the menus and the notes: both say the
 * new words. A menu that went back to its own hard-coded label fails here. Its own file, so the
 * renamed labels are in place before anything reads them (node --test runs each file alone).
 *
 * Needs --experimental-test-module-mocks (the unit runner passes it).
 */
import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import { UI_LABELS } from './ui-labels';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

describe('renaming a menu label renames the note’s directions with it', () => {
  it('every label: the menu and the note both change', async () => {
    const renamed = Object.fromEntries(
      Object.entries(UI_LABELS).map(([key, value]) => [key, `${value} X`])
    ) as typeof UI_LABELS;
    Object.assign(UI_LABELS, renamed);
    // Loaded only now, with the new labels in place.
    const { directionNotes, renderedMenus } = await import('./ui-labels-test-helpers');
    const menus = await renderedMenus();
    const notes = await directionNotes();
    const { APP_NAV_GROUPS, APP_NAV_SETTINGS_LINK } = await import('./nav-catalog');
    const { SETTINGS_TABS } = await import('../settings/nav');
    const links = APP_NAV_GROUPS.flatMap(group => group.links);

    // The menus.
    assert.match(menus.planBar, />Quality X</);
    assert.match(menus.planBar, />Advanced X ▾</);
    assert.match(menus.drawer, />Checks X</);
    assert.ok(menus.drawer.includes('Pick the best engine per pose X'));
    assert.match(menus.modelsPanel, />Models X</);
    assert.ok(menus.modelsPanel.includes('Get models X'));
    assert.match(menus.castcutNodesPanel, />Castcut nodes X</);
    assert.equal(APP_NAV_SETTINGS_LINK.label, 'Settings X');
    assert.equal(SETTINGS_TABS.find(tab => tab.id === 'comfyui')?.label, 'ComfyUI X');
    assert.equal(links.find(link => link.href === '/day')?.label, 'Short X');
    assert.equal(links.find(link => link.href === '/scene')?.label, 'Shot X');
    assert.equal(SETTINGS_TABS.find(tab => tab.id === 'overview')?.label, 'Overview X');
    assert.equal(SETTINGS_TABS.find(tab => tab.id === 'advanced')?.label, 'Advanced X');
    assert.match(menus.checksList, />Checks X<\/p>/);
    const { buildSettingsSearchEntries } = await import('../settings/search-index');
    assert.equal(
      buildSettingsSearchEntries().find(item => item.id === 'play-checks')?.label,
      'Checks X readiness'
    );
    // The notes.
    assert.ok(
      notes.codeformer.includes('needs the ReActor node pack: Settings X → Overview X → Checks X)'),
      notes.codeformer
    );
    assert.ok(
      notes.qwen21.includes(
        '“Pick the best engine per pose X” hands this pose to Rapid. To keep Qwen-Image 2.1, turn it off on the Short X or Shot X page, under Quality X → Advanced X → Checks X.'
      ),
      notes.qwen21
    );
    assert.ok(
      notes.fiboNoTurbo.includes('go to Settings X → ComfyUI X → Models X → Get models X and choose'),
      notes.fiboNoTurbo
    );
    assert.ok(
      notes.extendRestore.includes(
        'install SeedVR2 from Settings X → ComfyUI X → Models X → Get models X, then make it longer again.'
      ),
      notes.extendRestore
    );
    // The links in the notes (NoteText) follow the new words.
    const { noteParts } = await import('./setting-links');
    assert.deepEqual(
      noteParts(notes.extendRestore).filter(part => part.link),
      [{ text: 'Settings X → ComfyUI X → Models X → Get models X', link: 'get-models' }]
    );
    // Built here, not in directionNotes: the helpers ship with the shared code, and this note is Play's.
    const { withRunPackFallbacks } = await import('../day/run-pack-fallbacks');
    const packFallbacks = withRunPackFallbacks([], new Map(), new Map([['pose', 1]]))![0]!;
    assert.deepEqual(
      noteParts(packFallbacks).filter(part => part.link),
      [{ text: 'Settings X → ComfyUI X → Castcut nodes X', link: 'castcut-nodes' }]
    );
    assert.deepEqual(
      noteParts(notes.fiboNoTurbo).filter(part => part.link),
      [
        { text: 'Quality X → Advanced X → Checks X', link: 'advanced-checks' },
        { text: 'Settings X → ComfyUI X → Models X → Get models X', link: 'get-models' },
      ]
    );
  });
});
