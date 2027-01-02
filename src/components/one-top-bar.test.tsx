/**
 * Castcut's shell shows the app's own bar on every page, whatever number of controls is chosen;
 * with no bar given (Prompt Studio) the sidebar stays.
 */
import assert from 'node:assert/strict';
import { it, mock } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { WorkspaceMode } from '@/lib/app/workspace-mode';

let pathname = '/compose';
let mode: WorkspaceMode = 'studio';
const nothing = { defaultExport: () => null };
mock.module('next/navigation', {
  namedExports: {
    usePathname: () => pathname,
    useSearchParams: () => new URLSearchParams(),
    useRouter: () => ({ push() {} }),
  },
});
mock.module('@/hooks/useWorkspaceMode', { namedExports: { useWorkspaceMode: () => mode } });
mock.module('@/hooks/useHydrated', { namedExports: { useHydrated: () => true } });
mock.module('@/components/AppNav', {
  defaultExport: () => createElement('aside', null, 'sidebar'),
});
for (const name of [
  'InventorySyncNotice',
  'ComfyPictureKeeper',
  'ComfyNewInstallNotice',
  'OtherTabNotice',
  'RenderOfflineBanner',
  'LlmOfflineBanner',
]) {
  mock.module(`@/components/${name}`, nothing);
}

async function shell(withBar: boolean): Promise<string> {
  const { default: AppShell } = await import('./AppShell');
  const bar = { header: createElement('header', null, 'top bar'), contentClassName: 'under-bar' };
  return renderToStaticMarkup(
    <AppShell kiosk={withBar ? (bar as never) : undefined}>the page</AppShell>
  );
}

it('the top bar is there on a tool’s page with more controls chosen, and no sidebar', async () => {
  for (mode of ['studio', 'play'] as const) {
    for (pathname of ['/compose', '/inpaint', '/gallery', '/day']) {
      const html = await shell(true);
      assert.ok(html.includes('top bar'), `${mode} ${pathname}`);
      assert.ok(html.includes('under-bar'), `${mode} ${pathname}: the page sits under the bar`);
      assert.equal(html.includes('sidebar'), false, `${mode} ${pathname}`);
    }
  }
});

it('without a bar of its own the app keeps the sidebar', async () => {
  for (pathname of ['/compose', '/gallery']) {
    const html = await shell(false);
    assert.ok(html.includes('<aside>sidebar</aside>'));
    assert.ok(html.includes('lg:pl-[var(--sidebar-width)]'));
  }
});
