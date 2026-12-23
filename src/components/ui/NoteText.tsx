'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Fragment, useState, useSyncExternalStore, type MouseEvent } from 'react';
import {
  ADVANCED_CHECKS_EVENT,
  advancedChecksHref,
  castcutNodesHref,
  getModelsHref,
  hasAdvancedDrawer,
  noteParts,
  serverStorageHref,
} from '@/lib/app/setting-links';
import { pageIsHeld, subscribePageHold } from '@/lib/app/page-hold';

function subscribeLocation(listener: () => void): () => void {
  window.addEventListener('popstate', listener);
  return () => window.removeEventListener('popstate', listener);
}

/** Read again on each render (the link refreshes on hover and focus: a replaceState is silent). */
const locationSearch = () => window.location.search;
const noSearch = () => '';

/** The paths that open Settings, each at its place. */
const SETTINGS_HREFS = {
  'get-models': getModelsHref,
  'castcut-nodes': castcutNodesHref,
  'server-storage': serverStorageHref,
};

/**
 * A note's text with the setting paths it names as links (setting-links.ts): the Checks path
 * opens the Advanced drawer at Checks, the other paths open Settings there.
 *
 * - The Checks link keeps this page's params (a new tab or a copied link lands on the same
 *   script and Cast). On a page with the drawer, a click asks the page first
 *   (useAdvancedChecksLink): claimed, it opens in place; not, the link navigates as usual.
 * - While a run renders in this tab (page-hold.ts), a link that would leave the page opens in a
 *   new tab: leaving would stop the run.
 */
export default function NoteText({ text }: { text: string }) {
  const pathname = usePathname();
  const search = useSyncExternalStore(subscribeLocation, locationSearch, noSearch);
  const held = useSyncExternalStore(subscribePageHold, pageIsHeld, pageIsHeld);
  const [, refresh] = useState(0);
  const parts = noteParts(text);
  if (parts.length === 1 && !parts[0]!.link) return <>{text}</>;
  const checksHref = advancedChecksHref(pathname, search);
  const newTab = { target: '_blank', rel: 'noopener' } as const;
  const onChecks = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
      return;
    }
    if (!hasAdvancedDrawer(window.location.pathname)) return;
    const ask = new Event(ADVANCED_CHECKS_EVENT, { cancelable: true });
    if (!window.dispatchEvent(ask)) {
      event.preventDefault();
      return;
    }
    // Not claimed: the link goes to the drawer page — in a new tab while a run renders here.
    if (pageIsHeld()) {
      event.preventDefault();
      window.open(
        advancedChecksHref(window.location.pathname, window.location.search),
        '_blank',
        'noopener'
      );
    }
  };
  const fresh = { onPointerEnter: () => refresh(n => n + 1), onFocus: () => refresh(n => n + 1) };
  return (
    <>
      {parts.map((part, index) =>
        part.link && part.link !== 'advanced-checks' ? (
          <Link
            key={index}
            href={SETTINGS_HREFS[part.link]()}
            className="ui-text-link"
            data-testid={`note-link-${part.link}`}
            {...(held ? newTab : {})}
          >
            {part.text}
          </Link>
        ) : part.link ? (
          <Link
            key={index}
            href={checksHref}
            className="ui-text-link"
            data-testid="note-link-advanced-checks"
            onClick={onChecks}
            {...fresh}
            // Off the drawer's pages the link leaves this one.
            {...(held && !hasAdvancedDrawer(pathname) ? newTab : {})}
          >
            {part.text}
          </Link>
        ) : (
          <Fragment key={index}>{part.text}</Fragment>
        )
      )}
    </>
  );
}
