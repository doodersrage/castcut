/** The top bar's More menu follows what the signed-in person may use, as the sidebar did. */
import assert from 'node:assert/strict';
import { it, mock } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import * as realAuth from '@/hooks/useAuth';

let auth: Record<string, unknown> = {};
mock.module('next/navigation', {
  namedExports: {
    usePathname: () => '/compose',
    useSearchParams: () => new URLSearchParams(),
    useRouter: () => ({ push() {} }),
  },
});
mock.module('@/hooks/useAuth', { namedExports: { ...realAuth, useAuth: () => auth } });
mock.module('@/components/AppStatusLine', { defaultExport: () => null });

const person = {
  loading: false,
  authEnabled: true,
  user: { username: 'someone' },
  allowedFeatures: 'all',
  impersonating: false,
  logout: async () => {},
  refresh: async () => {},
};

async function bar(state: Record<string, unknown>): Promise<string> {
  auth = { ...person, ...state };
  const { default: PlayKioskShell } = await import('./PlayKioskShell');
  return renderToStaticMarkup(<PlayKioskShell />);
}
const has = (html: string, href: string) => html.includes(`href="${href}"`);

it('someone who may use everything has every tool, alerts, their name and Sign out', async () => {
  const html = await bar({});
  for (const href of ['/compose', '/inpaint', '/video', '/settings', '/profile']) {
    assert.ok(has(html, href), href);
  }
  assert.ok(html.includes('data-testid="notification-bell"'));
  assert.match(html, /Signed in as (<!-- -->)?someone/);
  assert.ok(html.includes('Sign out'));
  assert.equal(html.includes('Exit impersonation'), false);
});

it('a page they may not use is not in the bar or under Tools', async () => {
  const html = await bar({ allowedFeatures: ['gallery', 'video'] });
  assert.ok(has(html, '/video'));
  for (const href of ['/compose', '/inpaint', '/refine', '/settings']) {
    assert.equal(has(html, href), false, href);
  }
});

it('signed out: no tools and no alerts, a way to sign in', async () => {
  const html = await bar({ user: null, allowedFeatures: [] });
  assert.ok(has(html, '/login'));
  assert.equal(html.includes('data-testid="more-tools"'), false);
  assert.equal(html.includes('data-testid="notification-bell"'), false);
  assert.equal(html.includes('Sign out'), false);
});

it('viewing as someone else: a way out in the menu and on the page', async () => {
  const state = { impersonating: true, impersonatorUsername: 'the-admin' };
  assert.ok((await bar(state)).includes('Exit impersonation'));
  const { default: ImpersonationNotice } = await import('./play/ImpersonationNotice');
  assert.match(renderToStaticMarkup(<ImpersonationNotice />), /Viewing as .*someone.*the-admin/);
  auth = person;
  assert.equal(renderToStaticMarkup(<ImpersonationNotice />), '');
});
