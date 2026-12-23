/**
 * The setting paths a note names become links (setting-links.ts, NoteText): the real notes, the
 * hrefs and params the pages read, and the places notes are shown (take card, status line, run
 * log). The pages' side (drawer and Get models opening) is in e2e/note-setting-links.spec.ts.
 *
 * Needs --experimental-test-module-mocks (the unit runner passes it).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

import {
  advancedChecksHref,
  getModelsHref,
  hasAdvancedDrawer,
  noteParts,
  wantsAdvancedChecks,
  wantsGetModels,
  withoutAdvancedParam,
} from './setting-links';
import { bestEngineSwitchPath, getModelsPath, serverStoragePath } from './ui-labels';
import { directionNotes } from './ui-labels-test-helpers';
import { normalizeComfyUiSettingsSection } from '../settings/comfyui-nav';

const ROOT = process.cwd();

async function renderNote(text: string): Promise<string> {
  const { createElement } = await import('react');
  const { renderToString } = await import('react-dom/server');
  const NoteText = (await import('@/components/ui/NoteText')).default;
  return renderToString(createElement(NoteText, { text })).replace(/<!-- -->/g, '');
}

describe('a note’s setting paths', () => {
  it('the real notes: each path the note names is one link, the rest stays text', async () => {
    const notes = await directionNotes();
    assert.deepEqual(
      noteParts(notes.qwen21).filter(part => part.link),
      [{ text: bestEngineSwitchPath(), link: 'advanced-checks' }]
    );
    const fibo = noteParts(notes.fiboNoTurbo);
    assert.deepEqual(
      fibo.filter(part => part.link),
      [
        { text: bestEngineSwitchPath(), link: 'advanced-checks' },
        { text: getModelsPath(), link: 'get-models' },
      ]
    );
    // Nothing is lost or added: the parts are the note.
    assert.equal(fibo.map(part => part.text).join(''), notes.fiboNoTurbo);
    assert.equal(noteParts(notes.qwen21).map(part => part.text).join(''), notes.qwen21);
  });

  it('a note naming no setting is one plain part', () => {
    const text = 'Image 4 (the room photo) went only to the reference latent.';
    assert.deepEqual(noteParts(text), [{ text }]);
    assert.deepEqual(noteParts(''), []);
  });

  it('rendered: the paths are links to the setting, the words unchanged', async () => {
    const notes = await directionNotes();
    const html = await renderNote(notes.fiboNoTurbo);
    assert.ok(
      html.includes(
        `<a class="ui-text-link" data-testid="note-link-advanced-checks" href="/day?advanced=checks">${bestEngineSwitchPath()}</a>`
      ),
      html
    );
    assert.ok(
      html.includes(
        `<a class="ui-text-link" data-testid="note-link-get-models" href="/settings?tab=comfyui&amp;section=model-assets&amp;models=get">${getModelsPath()}</a>`
      ),
      html
    );
    assert.equal(html.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&'), notes.fiboNoTurbo);
    assert.equal(await renderNote('Plain words.'), 'Plain words.');
  });

  /** The run's note about its Castcut nodes (run-pack-fallbacks.ts), as a run says it. */
  const nodesNote = async () => {
    const { withRunPackFallbacks } = await import('../day/run-pack-fallbacks');
    return withRunPackFallbacks([], new Map(), new Map([['pose', 2]]))![0]!;
  };

  it('a run’s note names the Castcut nodes section: a link to it, the rest unchanged (#619)', async () => {
    const note = await nodesNote();
    const link =
      '<a class="ui-text-link" data-testid="note-link-castcut-nodes" href="/settings?tab=comfyui&amp;section=castcut-nodes">Settings → ComfyUI → Castcut nodes</a>';
    assert.equal(
      await renderNote(note),
      `Castcut nodes failed during this run: pose ×2. The app tried the slower way each time, so those steps may have taken longer. Check the nodes in ${link}.`
    );
    assert.equal(normalizeComfyUiSettingsSection('castcut-nodes'), 'castcut-nodes');
  });

  it('while a run renders in this tab, the Castcut nodes link opens a new one (#619)', async () => {
    const { holdPage } = await import('./page-hold');
    const release = holdPage();
    try {
      assert.match(
        await renderNote(await nodesNote()),
        /<a [^>]*data-testid="note-link-castcut-nodes"[^>]*target="_blank"[^>]*rel="noopener"/
      );
    } finally {
      release();
    }
  });

  it('the Checks link stays on the page that has the drawer, its params kept', () => {
    for (const page of ['/day', '/scene', '/m/day', '/m/scene']) {
      assert.equal(hasAdvancedDrawer(page), true, page);
      assert.equal(advancedChecksHref(page), `${page}?advanced=checks`);
    }
    assert.equal(
      advancedChecksHref('/scene', '?script=s1&advanced=old'),
      '/scene?script=s1&advanced=checks'
    );
    for (const page of ['/', '/gallery', '/settings', null, undefined]) {
      assert.equal(hasAdvancedDrawer(page), false, String(page));
      assert.equal(advancedChecksHref(page, '?x=1'), '/day?advanced=checks');
    }
  });

  it('the pages read their params, and the drawer’s is taken off the URL', () => {
    assert.equal(wantsAdvancedChecks('?advanced=checks'), true);
    assert.equal(wantsAdvancedChecks('?slot=a&advanced=checks'), true);
    assert.equal(wantsAdvancedChecks('?advanced=other'), false);
    assert.equal(wantsAdvancedChecks(''), false);
    assert.equal(wantsGetModels('?tab=comfyui&section=model-assets&models=get'), true);
    assert.equal(wantsGetModels('?models=disk'), false);
    assert.equal(wantsGetModels(''), false);
    assert.equal(withoutAdvancedParam('/day', '?advanced=checks'), '/day');
    assert.equal(
      withoutAdvancedParam('/scene', '?script=s1&advanced=checks', '#x'),
      '/scene?script=s1#x'
    );
  });

  it('the size notice’s path opens the section, also from another Settings tab (#771)', async () => {
    const { saveSizeCornerText } = await import('./save-size-notice');
    const text = saveSizeCornerText('settings-cache', 68 * 1024 * 1024, 'near');
    const html = await renderNote(text);
    assert.ok(
      html.includes(
        `<a class="ui-text-link" data-testid="note-link-server-storage" href="/settings?tab=advanced&amp;focus=settings-server-storage">${serverStoragePath()}</a>.`
      ),
      html
    );
    assert.match(
      readFileSync(join(ROOT, 'src/components/SettingsAdvancedPanel.tsx'), 'utf8'),
      /<ToolSection id=\{SERVER_STORAGE_SECTION_ID\} title=\{UI_LABELS\.serverStorageSection\}>[\s\S]*<SyncStatusLine \/>[\s\S]*\{status \?/
    );
  });

  it('Get models opens Settings’ ComfyUI tab at its Models section', () => {
    const url = new URL(getModelsHref(), 'http://x');
    assert.equal(url.pathname, '/settings');
    assert.equal(url.searchParams.get('tab'), 'comfyui');
    assert.equal(normalizeComfyUiSettingsSection(url.searchParams.get('section')), 'model-assets');
    assert.equal(wantsGetModels(url.search), true);
  });

  it('the status line renders its notes with links', async () => {
    const notes = await directionNotes();
    const { createElement } = await import('react');
    const { renderToString } = await import('react-dom/server');
    const StatusToastStrip = (await import('@/components/ui/StatusToastStrip')).default;
    const html = renderToString(
      createElement(StatusToastStrip, {
        notes: [{ id: 'comfy', text: `prompt_id p1 · ${notes.qwen21}`, tone: 'success' }],
      })
    );
    assert.ok(html.includes('data-testid="note-link-advanced-checks"'), html);
  });

  it('the take card and the run log show their notes through NoteText', () => {
    const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
    assert.match(
      read('src/components/day-planner/DaySlotBoard.tsx'),
      /<NoteText text=\{still\.referenceNote\} \/>/
    );
    assert.match(
      read('src/components/day-planner/SceneRunControls.tsx'),
      /<NoteText text=\{entry\.detail\} \/>/
    );
  });

  it('the Gallery shows a picture’s queue notes through NoteText, and nothing without (#336)', async () => {
    const notes = await directionNotes();
    const { createElement } = await import('react');
    const { renderToString } = await import('react-dom/server');
    const GalleryQueueNotes = (await import('@/components/gallery/GalleryQueueNotes')).default;
    const render = (props: { notes?: string[]; compact?: boolean }) =>
      renderToString(createElement(GalleryQueueNotes, props)).replace(
        /<!-- -->/g,
        ''
      );
    const left = 'The room photo was left out: the edit model here reads 3 pictures.';
    const html = render({ notes: [left, notes.qwen21] });
    assert.ok(html.includes('data-testid="gallery-queue-notes"'), html);
    assert.ok(html.includes('>Notes</p>'), html);
    assert.equal(html.match(/data-testid="gallery-queue-note"/g)?.length, 2, html);
    assert.ok(html.includes(left), html);
    // Off the drawer's pages (the Gallery), the Checks link goes to the Short page's drawer.
    assert.ok(
      html.includes(
        `<a class="ui-text-link" data-testid="note-link-advanced-checks" href="/day?advanced=checks">${bestEngineSwitchPath()}</a>`
      ),
      html
    );
    assert.equal(render({ notes: undefined }), '');
    assert.equal(render({ notes: [] }), '');
    assert.equal(render({ notes: ['  '] }), '');
    // The desk lightbox's Details and the phone's Selected panel show them.
    const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
    assert.match(
      read('src/components/gallery/buildGalleryLightboxSlideChrome.tsx'),
      /<GalleryQueueNotes notes=\{entry\.queueNotes\} compact=\{compact\} \/>/
    );
    assert.match(
      read('src/components/mobile/MobileGalleryTool.tsx'),
      /<GalleryQueueNotes notes=\{selected\.queueNotes\} \/>/
    );
  });

  it('every page with the drawer opens it from the link', () => {
    for (const path of [
      'src/components/day-planner/useDayPlannerSectionsState.tsx',
      'src/components/day-planner/SceneToolSections.tsx',
      'src/components/mobile/MobileDayToolSections.tsx',
      'src/components/mobile/MobileSceneToolSections.tsx',
    ]) {
      const source = readFileSync(join(ROOT, path), 'utf8');
      assert.match(source, /useAdvancedChecksLink\(/, path);
      assert.match(source, /setAdvancedOpen\(true\)/, path);
    }
  });

  it('while a run renders in this tab, links that leave the page open in a new tab', async () => {
    const { holdPage, pageIsHeld } = await import('./page-hold');
    const notes = await directionNotes();
    const release = holdPage();
    try {
      assert.equal(pageIsHeld(), true);
      const html = await renderNote(notes.fiboNoTurbo);
      // Rendered off the drawer's pages (no pathname here): both links leave it.
      assert.match(html, /<a [^>]*data-testid="note-link-get-models"[^>]*target="_blank"[^>]*rel="noopener"/);
      assert.match(html, /<a [^>]*data-testid="note-link-advanced-checks"[^>]*target="_blank"/);
    } finally {
      release();
      release();
    }
    assert.equal(pageIsHeld(), false, 'let go once, however often called');
    const html = await renderNote(notes.fiboNoTurbo);
    assert.doesNotMatch(html, /target=/);
  });

  it('the page is held while useSceneRun renders a run in this tab', () => {
    assert.match(
      readFileSync(join(ROOT, 'src/hooks/day-planner/useSceneRun.ts'), 'utf8'),
      /useEffect\(\(\) => \(looping \? holdPage\(\) : undefined\), \[looping\]\)/
    );
  });
});

