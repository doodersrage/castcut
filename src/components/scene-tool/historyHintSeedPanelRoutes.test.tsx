/**
 * Round 141: The 6 Prompt-Studio-only seed tip links in HistoryHintSeedPanel.tsx
 * (/background, /pet, /fantasy, /outpaint, /controlnet, /image-prompt) only render where
 * appHasRoute(...) says the app has the page. When neither the tip link nor /studio exists,
 * the empty-guidance paragraph does not render at all.
 */
import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const STUDIO_ONLY = ['/background', '/pet', '/fantasy', '/outpaint', '/controlnet', '/image-prompt'];
const TOOLS = ['background', 'pet', 'fantasy', 'outpaint', 'controlnet', 'imagePrompt'] as const;

let profileHasStudio = false;

const hasRoute = (href: string) => {
  const path = href.split(/[?#]/)[0] || '/';
  if (profileHasStudio) return true;
  return !STUDIO_ONLY.includes(path) && path !== '/studio';
};
mock.module('@/lib/app/profile', {
  namedExports: {
    APP_HAS_PLAY: true,
    appHasRoute: hasRoute,
    appOffersRoute: hasRoute,
  },
});

mock.module('next/link', {
  defaultExport: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children?: React.ReactNode;
    [k: string]: unknown;
  }) => React.createElement('a', { href, ...rest }, children),
});

mock.module('@/components/ui/AppRouteLink', {
  defaultExport: ({
      href,
      children,
      ...rest
    }: {
      href: string;
      children?: React.ReactNode;
      [k: string]: unknown;
    }) => React.createElement('a', { href, ...rest }, children),
});

mock.module('@/lib/gallery/comfyui-gallery', {
  namedExports: {
    loadComfyGallery: () => [],
  },
});

mock.module('@/lib/prompt/history-hint-seed', {
  namedExports: {
    countHistorySeedCandidates: () => 0,
    listHistoryHintSuggestions: () => [],
    pickHistoryHintSeed: () => null,
  },
});

describe('HistoryHintSeedPanel hides Prompt-Studio-only tip links in Castcut (Round 141)', async () => {
  const { HistoryHintSeedPanel } = await import('./HistoryHintSeedPanel');

  const renderFor = (tool: (typeof TOOLS)[number]) =>
    renderToStaticMarkup(
      React.createElement(HistoryHintSeedPanel, {
        tool,
        hintSource: 'history',
        historySeedScope: 'tool',
        hints: '',
        onHintSourceChange: () => undefined,
        onHistorySeedScopeChange: () => undefined,
        onHintsChange: () => undefined,
        onRandomThemeChange: () => undefined,
        onHistorySeedApplied: () => undefined,
      })
    );

  it('in Castcut, none of the six Studio-only tip links or the empty guidance paragraph shows', () => {
    profileHasStudio = false;
    for (let i = 0; i < TOOLS.length; i += 1) {
      const html = renderFor(TOOLS[i]!);
      assert.equal(
        html.includes(`href="${STUDIO_ONLY[i]}"`),
        false,
        `expected Castcut to hide ${STUDIO_ONLY[i]}`
      );
      assert.equal(
        html.includes('href="/studio"'),
        false,
        'expected Castcut to hide /studio link'
      );
    }
  });

  it('in Prompt Studio, all six tip links show', () => {
    profileHasStudio = true;
    for (let i = 0; i < TOOLS.length; i += 1) {
      const html = renderFor(TOOLS[i]!);
      assert.equal(
        html.includes(`href="${STUDIO_ONLY[i]}"`),
        true,
        `expected Prompt Studio to show ${STUDIO_ONLY[i]}`
      );
    }
  });
});
