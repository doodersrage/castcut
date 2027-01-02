/** The Tools part of the top bar's More menu (the owner's choice: no sidebar, no separate panel). */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { APP_NAV_GROUPS, flattenAppNavLinks, type AppNavLink } from '@/lib/app/nav-catalog';
import { featureForPath, type AppFeatureId } from '@/lib/auth/features';
import { FILM_DOCK_TABS } from './film-dock-tabs';
import { moreMenuTools, openablePages } from './more-tools';

const everyone = () => true;
const hrefs = (links: AppNavLink[]) => links.map(link => link.href);
const catalog = hrefs(flattenAppNavLinks(APP_NAV_GROUPS));
const bar = FILM_DOCK_TABS.map(tab => tab.href);

describe('the More menu’s tools', () => {
  it('every page of the catalog is in the bar or under Tools, each once', () => {
    const { tools, pinned } = moreMenuTools(openablePages([], everyone), []);
    assert.deepEqual(pinned, []);
    assert.deepEqual([...bar, ...hrefs(tools)].sort(), [...catalog].sort());
    assert.ok(hrefs(tools).includes('/compose'));
  });

  it('a page someone may not use is not there, pinned or not', () => {
    const allowed: AppFeatureId[] = ['gallery', 'video'];
    const may = (href: string) => {
      const feature = featureForPath(href);
      return !feature || allowed.includes(feature);
    };
    const { tools, pinned } = moreMenuTools(openablePages([], may), ['/compose', '/video', '/settings']);
    assert.deepEqual(hrefs(pinned), ['/video']);
    for (const href of ['/compose', '/inpaint', '/refine', '/dashboard', '/character']) {
      assert.ok(catalog.includes(href), href);
      assert.equal(hrefs(tools).includes(href), false, href);
    }
  });

  it('pins come first in the person’s order, a film step and Settings too, and not twice', () => {
    const favorites = ['/inpaint', '/day', '/settings', '/gone-page'];
    const { tools, pinned } = moreMenuTools(openablePages([], everyone), favorites);
    assert.deepEqual(hrefs(pinned), ['/inpaint', '/day', '/settings']);
    assert.equal(hrefs(tools).includes('/inpaint'), false);
    assert.ok(hrefs(tools).includes('/compose'));
  });

  it('links a person added are there, and can be pinned', () => {
    const mine = { href: '/plugins/mine', label: 'Mine', description: 'My own page' };
    const pages = openablePages([mine, { ...mine, href: '/compose' }], everyone);
    assert.equal(hrefs(moreMenuTools(pages, []).tools).filter(h => h === '/plugins/mine').length, 1);
    assert.equal(hrefs(pages).filter(h => h === '/compose').length, 1, 'no second Compose');
    assert.deepEqual(hrefs(moreMenuTools(pages, ['/plugins/mine']).pinned), ['/plugins/mine']);
  });
});
