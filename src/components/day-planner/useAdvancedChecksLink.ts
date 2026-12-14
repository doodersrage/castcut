'use client';

import { useEffect, useRef } from 'react';
import { scheduleAfterCommit } from '@/lib/batch/schedule-after-commit';
import {
  ADVANCED_CHECKS_EVENT,
  ADVANCED_CHECKS_TARGET,
  wantsAdvancedChecks,
  withoutAdvancedParam,
} from '@/lib/app/setting-links';
import { focusSettingsElement } from '@/lib/settings/focus';

/**
 * A note's "Quality → Advanced → Checks" link (NoteText): `?advanced=checks` on arrival, or the
 * link's event on this page, runs `open` (the Advanced drawer, and a folded setup around it) and
 * scrolls to the drawer's Checks row. The param is read once and taken off the URL.
 */
export function useAdvancedChecksLink(open: () => void): void {
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  }, [open]);
  useEffect(() => {
    const go = () => {
      openRef.current();
      focusSettingsElement(ADVANCED_CHECKS_TARGET);
    };
    const { pathname, search, hash } = window.location;
    if (wantsAdvancedChecks(search)) {
      window.history.replaceState(null, '', withoutAdvancedParam(pathname, search, hash));
      scheduleAfterCommit(go);
    }
    window.addEventListener(ADVANCED_CHECKS_EVENT, go);
    return () => window.removeEventListener(ADVANCED_CHECKS_EVENT, go);
  }, []);
}
