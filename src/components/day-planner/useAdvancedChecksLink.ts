'use client';

import { useEffect, useRef, useState } from 'react';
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
 * link's event on this page, runs `open` (the Advanced drawer, and a folded setup or sheet around
 * it) and scrolls to the drawer's Checks row.
 *
 * `ready`: whether the drawer can show now (Shot's desk page has it only while a shot is open).
 * Not ready, the link is claimed only with `waitWhenNotReady` (the page then says what to do while
 * `waitingNotReady`); it waits, and the drawer opens at Checks once it can (the `advanced` param
 * stays on the URL until then). Otherwise an unclaimed click is left to the link (NoteText
 * navigates as usual).
 */
export function useAdvancedChecksLink(
  open: () => void,
  { ready = true, waitWhenNotReady = false }: { ready?: boolean; waitWhenNotReady?: boolean } = {}
): { waitingNotReady: boolean } {
  const openRef = useRef(open);
  const readyRef = useRef(ready);
  const waitRef = useRef(waitWhenNotReady);
  useEffect(() => {
    openRef.current = open;
    readyRef.current = ready;
    waitRef.current = waitWhenNotReady;
  }, [open, ready, waitWhenNotReady]);
  const [waiting, setWaiting] = useState(false);
  // Clicked here (not arrived with the param): the page says what to do while it waits.
  const [clicked, setClicked] = useState(false);

  useEffect(() => {
    const onLink = (event: Event) => {
      if (!readyRef.current && !waitRef.current) return;
      // Claimed: the link stays on this page (NoteText checks defaultPrevented).
      event.preventDefault();
      setClicked(true);
      setWaiting(true);
    };
    // Arriving with the param: waits for the drawer (a page still loading its shot isn't told).
    if (wantsAdvancedChecks(window.location.search)) scheduleAfterCommit(() => setWaiting(true));
    window.addEventListener(ADVANCED_CHECKS_EVENT, onLink);
    return () => window.removeEventListener(ADVANCED_CHECKS_EVENT, onLink);
  }, []);

  useEffect(() => {
    if (!waiting || !ready) return;
    // Read once it is applied: a reload doesn't reopen the drawer.
    const { pathname, search, hash } = window.location;
    if (wantsAdvancedChecks(search)) {
      window.history.replaceState(null, '', withoutAdvancedParam(pathname, search, hash));
    }
    scheduleAfterCommit(() => {
      setWaiting(false);
      setClicked(false);
      openRef.current();
      focusSettingsElement(ADVANCED_CHECKS_TARGET);
    });
  }, [waiting, ready]);
  return { waitingNotReady: waiting && clicked && !ready };
}
