import { isMissingNsfwGeneratorHref } from '../adult/nsfw-generator-plugin';
import type { AppFeatureId } from '../auth/features';
import { readBrowserString, writeBrowserString } from '../storage/browser-storage';
import { LANDING_PAGES, movedHref, routeAllowedForFeatures } from './moved-routes';

const KEY = 'comfy-last-tool-route-v1';

const BLOCKED_PREFIXES = ['/login', '/forbidden', '/api'];

/** The address as a page of this app, resolved as a browser does, or null. */
function pageHere(href: string): string | null {
  const base = 'http://this-app.invalid';
  if (!href.startsWith('/')) return null;
  let url: URL;
  try {
    url = new URL(href, base);
  } catch {
    return null;
  }
  if (url.origin !== base || url.pathname.startsWith('//')) return null;
  const path = url.pathname;
  if (BLOCKED_PREFIXES.some(prefix => path === prefix || path.startsWith(`${prefix}/`))) {
    return null;
  }
  return `${path}${url.search}${url.hash}`;
}

/** Whether a deep link is allowed for the user's feature set (nav, onboarding, palette). */
export function isRouteAllowedForFeatures(href: string, allowed: AppFeatureId[] | 'all'): boolean {
  return routeAllowedForFeatures(href, allowed);
}

/**
 * Pick a post-login destination the user can actually open.
 * Order: explicit `?next=` → remembered tool → safe fallbacks.
 */
export function resolveLandingRoute(input: {
  explicitNext?: string | null;
  remembered?: string | null;
  allowedFeatures?: AppFeatureId[] | 'all' | null;
}): string {
  const allowed = input.allowedFeatures ?? 'all';
  const candidates = [input.explicitNext, input.remembered, ...LANDING_PAGES];

  for (const candidate of candidates) {
    const page = pageHere(candidate?.trim() ?? '');
    const href = page && movedHref(page);
    if (!href || isMissingNsfwGeneratorHref(href)) {
      continue;
    }
    if (routeAllowedForFeatures(href, allowed)) {
      return href;
    }
  }

  return '/';
}

/**
 * What "Pick up where you left off" offers: not a page this app no longer has. What is saved stays
 * (the backup reads it).
 */
export function resumableWork<Draft extends { href: string }>(saved: {
  lastRoute: string | null;
  draft: Draft | null;
}): { lastRoute: string | null; draft: Draft | null } {
  return {
    lastRoute: isMissingNsfwGeneratorHref(saved.lastRoute ?? undefined) ? null : saved.lastRoute,
    draft: isMissingNsfwGeneratorHref(saved.draft?.href) ? null : saved.draft,
  };
}

export function saveLastToolRoute(href: string): void {
  if (typeof window === 'undefined') {
    return;
  }
  const page = pageHere(href.trim());
  if (!page) {
    return;
  }
  writeBrowserString(KEY, page);
}

export function loadLastToolRoute(): string | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const page = pageHere(readBrowserString(KEY)?.trim() ?? '');
  return page && movedHref(page);
}

export function clearLastToolRoute(): void {
  if (typeof window === 'undefined') {
    return;
  }
  writeBrowserString(KEY, '');
}
