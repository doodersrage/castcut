/**
 * The Tools part of the top bar's More menu (PlayKioskShell): every page the bar itself doesn't
 * hold, the person's pinned pages first. Anything pinned shows here, a film step too: a pin is the
 * person's own, so none is dropped because the bar has that page as well.
 */
import {
  APP_NAV_GROUPS,
  APP_NAV_SETTINGS_LINK,
  flattenAppNavLinks,
  mergePluginLinksIntoNav,
  type AppNavLink,
} from '@/lib/app/nav-catalog';
import { FILM_DOCK_TABS } from '@/lib/play/film-dock-tabs';

const BAR_HREFS: ReadonlySet<string> = new Set(FILM_DOCK_TABS.map(tab => tab.href));

/** Every page this person may open: the catalog's, the links they added, and Settings. */
export function openablePages(
  addedLinks: AppNavLink[],
  canOpen: (href: string) => boolean
): AppNavLink[] {
  return [
    ...flattenAppNavLinks(mergePluginLinksIntoNav(APP_NAV_GROUPS, addedLinks)),
    APP_NAV_SETTINGS_LINK,
  ].filter(link => canOpen(link.href));
}

/** `pages` (openablePages) as the menu lists them. */
export function moreMenuTools(
  pages: AppNavLink[],
  favorites: readonly string[]
): { pinned: AppNavLink[]; tools: AppNavLink[] } {
  const pinned = favorites
    .map(href => pages.find(page => page.href === href))
    .filter((page): page is AppNavLink => Boolean(page));
  return {
    pinned,
    tools: pages.filter(
      page =>
        !BAR_HREFS.has(page.href) &&
        page.href !== APP_NAV_SETTINGS_LINK.href &&
        !pinned.includes(page)
    ),
  };
}
