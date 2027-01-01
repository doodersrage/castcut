/**
 * Castcut without the Adult generator: with the adult setting on, and with what an older version
 * left saved (the plugin, a visited page), no list offers it, and its route answers that it was
 * removed. Prompt Studio's side is in adult-generator-prompt-studio.test.ts.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it, mock } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CommandItem } from '@/components/command-palette/types';
import * as workspace from '../app/workspace-mode';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
mock.module('next/navigation', { namedExports: { useRouter: () => ({ push() {} }) } });
// The Studio workspace: the Film one lists its own pages only.
mock.module('../app/workspace-mode', {
  namedExports: { ...workspace, loadWorkspaceMode: () => 'studio' },
});
let asked = 0;
mock.module('../specialized/nsfw-generator', {
  namedExports: {
    generateNsfwPrompt: async () => {
      asked += 1;
      return { prompt: 'A woman by the window.' };
    },
  },
});

const FLAGS = ['PROMPT_NSFW_GENERATOR_ENABLED', 'NEXT_PUBLIC_PROMPT_NSFW_GENERATOR_ENABLED'];
const saved = FLAGS.map(key => process.env[key]);
before(() => FLAGS.forEach(key => (process.env[key] = 'true')));
after(() =>
  FLAGS.forEach((key, at) => {
    if (saved[at] === undefined) delete process.env[key];
    else process.env[key] = saved[at];
  })
);

const PAGE = '/plugins/nsfw-generator';
const opensIt = (href?: string) => Boolean(href?.startsWith(PAGE));

describe('Castcut does not offer the Adult generator, with the adult setting on', () => {
  it('the sidebar: not by the setting, nor by a plugin saved by an older version', async () => {
    const { nsfwGeneratorNavLinks } = await import('./nsfw-generator-nav');
    const { NSFW_GENERATOR_MANIFEST } = await import('./nsfw-generator-plugin');
    const { navLinksFromInstalledPlugins } = await import('../plugin/manifest');
    assert.deepEqual(nsfwGeneratorNavLinks(true), []);
    assert.deepEqual(navLinksFromInstalledPlugins([NSFW_GENERATOR_MANIFEST]), []);
    const other = { ...NSFW_GENERATOR_MANIFEST, id: 'another' };
    assert.equal(navLinksFromInstalledPlugins([other]).length, 1, 'another plugin stays');
  });

  it('signing in: a page remembered from before is skipped, also as a link', async () => {
    const { resolveLandingRoute } = await import('../app/last-tool-route');
    assert.equal(resolveLandingRoute({ remembered: PAGE }), '/dashboard');
    assert.equal(resolveLandingRoute({ explicitNext: `${PAGE}?a=1`, remembered: '/cut' }), '/cut');
  });

  it('the Dashboard: neither as the last tool nor as a draft; other work stays', async () => {
    const { resumableWork } = await import('../app/last-tool-route');
    const gone = { href: PAGE, label: 'Adult generator', preview: 'words' };
    assert.deepEqual(resumableWork({ lastRoute: PAGE, draft: gone }), {
      lastRoute: null,
      draft: null,
    });
    const other = { ...gone, href: '/refine' };
    assert.deepEqual(resumableWork({ lastRoute: '/cut', draft: other }), {
      lastRoute: '/cut',
      draft: other,
    });
  });

  it('the palette: not in its list, nor as a page visited before', async () => {
    const palette = await import('@/components/command-palette/useCommandPaletteData');
    let items: CommandItem[] = [];
    let playChrome = true;
    function Probe() {
      const made = palette.useCommandPaletteCatalog({
        pathname: '/refine',
        nsfwGeneratorEnabled: true,
        onOpenShortcuts: () => undefined,
      });
      items = made.catalog;
      playChrome = made.playChrome;
      return null;
    }
    renderToStaticMarkup(<Probe />);
    assert.equal(playChrome, false);
    assert.ok(items.some(item => item.href === '/gallery'));
    assert.deepEqual(
      items.filter(item => opensIt(item.href)),
      []
    );
    const shown = palette.filterCommandPaletteItems({
      query: '',
      items: [],
      favorites: [],
      recent: [
        { href: PAGE, label: 'Adult generator', at: 2 },
        { href: '/gallery', label: 'Gallery', at: 1 },
      ],
      globalMatches: [],
      allowedFeatures: 'all',
      guestShell: false,
      pathname: '/refine',
      lastDraft: { href: `${PAGE}?hints=x`, label: 'Adult generator', preview: 'x' } as never,
      lastRoute: PAGE,
      lastLook: null,
      keeperStack: null,
      recentGallery: [],
      activeProjectLabel: null,
      onDismissContinue: () => undefined,
      onApplyLastLook: () => undefined,
      onRestoreKeeperStack: () => undefined,
    });
    assert.deepEqual(
      shown.map(item => item.id),
      ['dismiss-continue', 'recent-/gallery']
    );
  });

  it('search: no preset of it, and the results it can open are not pushed out', async () => {
    const { searchGlobalForApp, registerGlobalSearchSource } = await import(
      '../search/global-search'
    );
    const scene = { id: 's', label: 'x', subtitle: '', href: '/scene', group: 'Shots' } as const;
    registerGlobalSearchSource('test', () => [{ ...scene, score: 1 }]);
    const { searchGlobal } = await import('../search/global-search');
    assert.ok(searchGlobal('skin', 500).length > 24, 'the words match many presets');
    assert.deepEqual(
      searchGlobalForApp('skin').map(result => result.href),
      ['/scene']
    );
  });

  it('the scheduled batch: not among its targets', async () => {
    const { scheduledBatchTargets } = await import('../batch/scheduled-batch');
    assert.deepEqual(
      scheduledBatchTargets().map(target => target.id),
      ['random-scene', 'topics']
    );
  });

  it('the quality recipes: none of its built-in ones, and the user’s own stays', async () => {
    const { mergeToolQualityRecipes, recipesForTool } = await import('../app/tool-quality-recipes');
    const mine = { id: 'mine', label: 'Mine', toolIds: ['nsfw-generator'] };
    const own = { ...mine, queueQualityProfile: 'final' } as const;
    // As saved: the built-in ones are in the list too, no longer marked built in.
    const all = mergeToolQualityRecipes([...mergeToolQualityRecipes(undefined), own]);
    const its = (list: typeof all) => list.filter(one => one.toolIds?.includes('nsfw-generator'));
    assert.deepEqual(
      its(recipesForTool(all)).map(one => one.id),
      ['mine']
    );
    assert.equal(recipesForTool(all).length, all.length - 6);
    assert.equal(its(all).length, 7);
  });

  it('its route: says it was removed, and asks no language model', async () => {
    const { POST } = await import('@/app/api/nsfw-generate/route');
    const response = await POST(
      new Request('http://localhost/api/nsfw-generate', { method: 'POST', body: '{}' })
    );
    assert.equal(response.status, 404);
    assert.match(await response.text(), /The Adult generator was removed from Castcut\./);
    assert.equal(asked, 0);
  });

  it('a picture it made still has its tool’s name, and opens in the Gallery', async () => {
    const { galleryToolHref, galleryToolLabel } = await import('../gallery/tool-href');
    assert.equal(galleryToolLabel('nsfw-generator'), 'Adult generator');
    assert.equal(galleryToolHref('nsfw-generator'), '/gallery');
  });
});
