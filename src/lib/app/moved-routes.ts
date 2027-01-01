import { featureForPath, type AppFeatureId } from '../auth/features';
import { appHasRoute } from './profile';

/** In Castcut its parts are on Film and Queue. */
const DASHBOARD = '/dashboard';
const FILM = '/play';

/** Whether `href` is this app's old Dashboard address. Prompt Studio keeps its Dashboard. */
export function isMovedDashboard(href: string): boolean {
  return (href.split(/[?#]/)[0] || '/') === DASHBOARD && !appHasRoute(DASHBOARD);
}

/**
 * A saved address (a pin, the last page, a link to sign in for) as it opens now: the Dashboard's
 * is Film. It is kept as Film when it is next saved.
 */
export function movedHref(href: string): string {
  return isMovedDashboard(href) ? FILM : href;
}

/** Where to go when nothing else is asked for, in this order: the ones this app has. */
export const LANDING_PAGES: readonly string[] = [
  DASHBOARD,
  '/',
  FILM,
  '/gallery',
  '/queue',
  '/profile',
  '/settings',
].filter(appHasRoute);

export function routeAllowedForFeatures(href: string, allowed: AppFeatureId[] | 'all'): boolean {
  const feature = featureForPath(href.split(/[?#]/)[0] || '/');
  return !feature || allowed === 'all' || allowed.includes(feature);
}

/** The first of those this person may open; null when they may open none. */
export function firstAllowedPage(allowed: AppFeatureId[] | 'all'): string | null {
  return LANDING_PAGES.find(href => routeAllowedForFeatures(href, allowed)) ?? null;
}
