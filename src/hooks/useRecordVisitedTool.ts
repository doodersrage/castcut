'use client';

import { useEffect } from 'react';
import { linkIsActive } from '@/components/app-nav/linkIsActive';
import type { AppNavLink } from '@/lib/app/nav-catalog';
import { saveLastToolRoute } from '@/lib/app/last-tool-route';
import { pushRecentDestination } from '@/lib/history/recent-destinations';

/**
 * Remembers the open page for the command palette's recent list, the Dashboard's "Pick up where
 * you left off" and the page after signing in. Only pages in `links` count.
 */
export function useRecordVisitedTool(links: AppNavLink[], pathname: string, search: string): void {
  useEffect(() => {
    const match =
      links.find(link => linkIsActive(link, pathname, search)) ??
      links.find(link => (link.href.split('?')[0] || '/') === pathname);
    if (!match) return;
    pushRecentDestination({ href: match.href, label: match.label });
    saveLastToolRoute(match.href);
  }, [links, pathname, search]);
}
