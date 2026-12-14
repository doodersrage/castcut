'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Fragment, type MouseEvent } from 'react';
import {
  ADVANCED_CHECKS_EVENT,
  advancedChecksHref,
  getModelsHref,
  hasAdvancedDrawer,
  noteParts,
} from '@/lib/app/setting-links';

/**
 * A note's text with the setting paths it names as links (setting-links.ts): the Checks path
 * opens the Advanced drawer at Checks, the Get models path opens Settings on Get models. On the
 * page with the drawer, the Checks link opens it in place (the page and its other params stay).
 */
export default function NoteText({ text }: { text: string }) {
  const pathname = usePathname();
  const parts = noteParts(text);
  if (parts.length === 1 && !parts[0]!.link) return <>{text}</>;
  const openHere = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!hasAdvancedDrawer(window.location.pathname)) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
      return;
    }
    event.preventDefault();
    window.dispatchEvent(new Event(ADVANCED_CHECKS_EVENT));
  };
  return (
    <>
      {parts.map((part, index) =>
        part.link === 'get-models' ? (
          <Link
            key={index}
            href={getModelsHref()}
            className="ui-text-link"
            data-testid="note-link-get-models"
          >
            {part.text}
          </Link>
        ) : part.link === 'advanced-checks' ? (
          <Link
            key={index}
            href={advancedChecksHref(pathname)}
            className="ui-text-link"
            data-testid="note-link-advanced-checks"
            onClick={openHere}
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
