'use client';

import { SETTINGS_SYNCED_WITH_SERVER_EVENT } from '@/lib/settings/push-flush';
import { loadSettingsCache } from '@/lib/settings/cache';
import { isPlayStoryLocked } from '@/lib/play/step-machine';

import { loadLocalObservability } from '@/lib/server/local-observability';
import { loadLookPack } from '@/lib/look/pack';
import { playEffectiveProgressLabel } from '@/lib/play/campaign';
import { FILM_SCRIPT_EVENTS, readFilmScript } from '@/lib/play/film-script-client';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import BrandMark from '@/components/BrandMark';
import UiIcon from '@/components/ui/UiIcon';
import AppStatusLine from '@/components/AppStatusLine';
import ReportBugLink from '@/components/ReportBugLink';
import { dockGridColsClass } from '@/lib/play/dock-cols';
import { FILM_DOCK_TABS } from '@/lib/play/film-dock-tabs';
import PlayContinueChip from '@/components/PlayContinueChip';
import { canAccessNavFeature, useAuth } from '@/hooks/useAuth';
import { useBottomDockRef } from '@/hooks/useBottomDockRef';
import { featureForPath } from '@/lib/auth/features';
import { APP_NAV_PROFILE_LINK, APP_NAV_SETTINGS_LINK } from '@/lib/app/nav-catalog';
import { ROLEPLAY_FOCUS_ESCAPE_HREF, saveWorkspaceMode } from '@/lib/app/workspace-mode';
import { galleryNavHref } from '@/lib/gallery/session-state';
import { accentForPath } from '@/lib/app/tool-theme';
import { loadActivePlayCampaign, PLAY_CAMPAIGN_UPDATED_EVENT } from '@/lib/play/campaign';
import { loadPlayMetrics, PLAY_METRICS_UPDATED_EVENT } from '@/lib/play/metrics';
import { scheduleAfterCommit } from '@/lib/batch/schedule-after-commit';
import { choosePhoneView } from '@/lib/app/phone-view';
import ActionMenu, {
  ACTION_MENU_ITEM_CLASS,
  type ActionMenuHandle,
} from '@/components/ui/ActionMenu';

// The tabs live in lib/play/film-dock-tabs.ts (the phone dock and the steps use the same names).
const PLAY_KIOSK_TABS = FILM_DOCK_TABS;

function tabIsActive(href: string, pathname: string): boolean {
  if (href === '/characters') {
    return pathname === '/characters' || pathname.startsWith('/characters/');
  }
  if (href === '/story') {
    return (
      pathname === '/story' ||
      pathname.startsWith('/story/') ||
      pathname === '/roleplay' ||
      pathname.startsWith('/roleplay/')
    );
  }
  return pathname === href || pathname.startsWith(`${href}/`);
}

export default function PlayKioskShell() {
  const dockRef = useBottomDockRef<HTMLElement>();
  const pathname = usePathname() ?? '/play';
  const galleryHref = galleryNavHref('/gallery');
  const accent = accentForPath(pathname);
  const auth = useAuth();
  const allowed = auth?.allowedFeatures ?? 'all';
  const [firstFilmDone, setFirstFilmDone] = useState(false);
  const [progressLabel, setProgressLabel] = useState('Film · start');
  const moreMenu = useRef<ActionMenuHandle>(null);

  useEffect(() => {
    const refresh = () => {
      const metrics = loadPlayMetrics();
      const campaign = loadActivePlayCampaign(loadSettingsCache().shared.activeCharacterId);
      // Story's tab: after the first cut, or once a whole Day of stills has rendered.
      setFirstFilmDone(!isPlayStoryLocked(metrics, loadLocalObservability()));
      setProgressLabel(
        playEffectiveProgressLabel({
          metrics,
          funnel: loadLocalObservability(),
          campaign,
          lookPack: loadLookPack(),
          activeCharacterId: loadSettingsCache().shared.activeCharacterId,
          // A film with a script counts its own steps (Film item 3): "Film · 3 of 4 · Run".
          ...readFilmScript(loadSettingsCache().shared.activeCharacterId),
        })
      );
    };
    scheduleAfterCommit(refresh);
    window.addEventListener(PLAY_METRICS_UPDATED_EVENT, refresh);
    window.addEventListener(PLAY_CAMPAIGN_UPDATED_EVENT, refresh);
    window.addEventListener('storage', refresh);
    window.addEventListener('focus', refresh);
    // The picked Cast can land after mount (server sync): re-read whose film it is.
    window.addEventListener(SETTINGS_SYNCED_WITH_SERVER_EVENT, refresh);
    for (const name of FILM_SCRIPT_EVENTS) window.addEventListener(name, refresh);
    return () => {
      for (const name of FILM_SCRIPT_EVENTS) window.removeEventListener(name, refresh);
      window.removeEventListener(PLAY_METRICS_UPDATED_EVENT, refresh);
      window.removeEventListener(PLAY_CAMPAIGN_UPDATED_EVENT, refresh);
      window.removeEventListener('storage', refresh);
      window.removeEventListener('focus', refresh);
      window.removeEventListener(SETTINGS_SYNCED_WITH_SERVER_EVENT, refresh);
    };
  }, []);

  const visibleTabs = useMemo(
    () =>
      PLAY_KIOSK_TABS.filter(entry => {
        if (entry.requiresFirstFilm && !firstFilmDone) {
          return false;
        }
        return canAccessNavFeature(allowed, featureForPath(entry.href));
      }),
    [allowed, firstFilmDone]
  );
  // The bottom dock: the film's steps from 640 px to lg, the `phone` five below 640 px (Gallery
  // is both a phone tab and, from 640 px, a More item). CSS picks each width's set.
  const dockTabs = useMemo(
    () => visibleTabs.filter(entry => entry.primary || entry.phone),
    [visibleTabs]
  );
  const phoneTabCount = dockTabs.filter(entry => entry.phone).length;
  const wideTabCount = dockTabs.filter(entry => entry.primary).length;
  // The header's More menu: what is on neither dock, plus each width's leftovers.
  const moreTabs = useMemo(
    () => visibleTabs.filter(entry => !(entry.primary && entry.phone)),
    [visibleTabs]
  );
  const settingsVisible = canAccessNavFeature(allowed, 'settings');
  // More sits in the same row on phones — counted, or it wrapped onto a second row.
  const phoneMoreTabs = moreTabs.filter(entry => !entry.phone);
  const colClass = dockGridColsClass(phoneTabCount, wideTabCount, phoneMoreTabs.length > 0);
  // The More button is on phones only: a page under More there lights it up and names it.
  const moreOpenPage = phoneMoreTabs.find(entry => tabIsActive(entry.href, pathname));
  const moreActive = Boolean(moreOpenPage);
  const deskTabs = useMemo(
    () => visibleTabs.filter(entry => entry.primary || entry.desk),
    [visibleTabs]
  );

  return (
    <div data-accent={accent}>
      <header className="fixed inset-x-0 top-0 z-40 flex items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[color-mix(in_oklab,var(--bg-base)_88%,transparent)] px-4 py-3 pt-[max(0.75rem,env(safe-area-inset-top))] backdrop-blur-md">
        <div className="flex min-w-0 items-center gap-2">
          <BrandMark size={28} />
          <div className="min-w-0">
            {/* Logo only on phones — beside the Continue button the name truncated to "Ca…". */}
            <p className="type-brand type-heading hidden truncate tracking-tight sm:block">
              Castcut
            </p>
            {/* Where the film is (Film item 3), under the name; what the app is doing is the
                status line on the right (AppStatusLine). One truncated line from sm up. On a
                phone it only had room for "Fil…" beside the buttons — the bottom tabs already
                mark the step. Report a bug lives in More. */}
            <p
              className="type-caption hidden truncate whitespace-nowrap text-[var(--text-muted)] sm:block"
              data-testid="play-kiosk-progress"
            >
              {progressLabel}
            </p>
          </div>
        </div>
        {/* Desktop: the sections are a tab row in the header, not a phone dock along the bottom
            of a wide screen (UI review 2026-10-15). */}
        <nav aria-label="Film sections" className="hidden min-w-0 flex-1 justify-center lg:flex">
          <ul className="flex items-center gap-1">
            {deskTabs.map((entry, index) => {
              const active = tabIsActive(entry.href, pathname);
              const href = entry.href === '/gallery' ? galleryHref : entry.href;
              const firstAfterSteps = !entry.primary && deskTabs[index - 1]?.primary;
              return (
                <li
                  key={entry.href}
                  className={
                    firstAfterSteps
                      ? 'ml-2 border-l border-[var(--border-subtle)] pl-3 lg:max-xl:ml-1 lg:max-xl:pl-1.5'
                      : undefined
                  }
                >
                  <Link
                    href={href}
                    data-active={active ? 'true' : 'false'}
                    aria-current={active ? 'page' : undefined}
                    className={[
                      // Padded less at 1024–1279 px, where the status line needs the room (4C).
                      'block rounded-[var(--radius-md)] px-3 py-1.5 text-sm font-medium transition lg:max-xl:px-1.5',
                      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-ring)]',
                      active
                        ? 'bg-[var(--accent-muted)] text-[var(--accent-text)]'
                        : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
                    ].join(' ')}
                  >
                    {entry.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
        {/* The status is the one part that gives way (whole pieces drop, by the one rule) when
            Continue and More leave it little room on a phone. */}
        <div className="relative flex min-w-0 items-center justify-end gap-1.5 sm:gap-2 [&>*]:shrink-0 [&>[data-testid=app-status]]:shrink [&>[data-testid=app-status-compact]]:shrink">
          {/* The one status line (ComfyUI, what renders, how many wait), opening the Queue; its
              ▾ opens the jobs panel, on a phone too (the corner badge then steps aside). */}
          {/* On a phone: the compact form, one tap opening the jobs panel, no ▾ (owner, #286 C). */}
          <AppStatusLine phoneCompact />
          <PlayContinueChip variant="secondary" />
          <ActionMenu
            label="More"
            caret={false}
            summaryClassName="ui-btn-secondary px-3 py-2 text-xs"
            handleRef={moreMenu}
            triggerTestId="play-kiosk-more"
            panelTestId="play-kiosk-more-menu"
          >
            {moreTabs.map(entry => {
              const href = entry.href === '/gallery' ? galleryHref : entry.href;
              const active = tabIsActive(entry.href, pathname);
              // A step is on the dock from 640 px (so in More on phones only); a phone tab is on
              // the dock below 640 px; a desk tab is in the header's row from lg.
              const hide = [
                entry.primary ? 'sm:!hidden' : '',
                entry.phone ? 'max-sm:!hidden' : '',
                entry.desk ? 'lg:!hidden' : '',
              ]
                .filter(Boolean)
                .join(' ');
              return (
                <Link
                  key={entry.href}
                  href={href}
                  aria-current={active ? 'page' : undefined}
                  className={[
                    hide,
                    ACTION_MENU_ITEM_CLASS,
                    // The open page below lg (the desk's menu is unchanged).
                    active
                      ? 'max-lg:!bg-[var(--accent-muted)] max-lg:!text-[var(--accent-text)]'
                      : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                >
                  {entry.label}
                </Link>
              );
            })}
            {settingsVisible ? (
              <Link href={APP_NAV_SETTINGS_LINK.href} className={ACTION_MENU_ITEM_CLASS}>
                Settings
              </Link>
            ) : null}
            <Link href={APP_NAV_PROFILE_LINK.href} className={ACTION_MENU_ITEM_CLASS}>
              Profile
            </Link>
            {/* The way back after Desk on a phone (lib/app/phone-view.ts). */}
            <Link
              href="/m/film"
              className={`${ACTION_MENU_ITEM_CLASS} lg:!hidden`}
              data-testid="film-phone-view"
              onClick={() => choosePhoneView()}
            >
              Phone view
            </Link>
            <ReportBugLink className={ACTION_MENU_ITEM_CLASS} />
            <Link
              href={ROLEPLAY_FOCUS_ESCAPE_HREF}
              className={`${ACTION_MENU_ITEM_CLASS} border-t !border-t-[var(--border-subtle)]`}
              data-testid="film-all-tools"
              onClick={() => {
                // A real switch: Film sends "/" back to Play, so leaving it means Studio.
                saveWorkspaceMode('studio');
              }}
            >
              All tools
            </Link>
          </ActionMenu>
        </div>
      </header>
      <nav
        ref={dockRef}
        aria-label="Film"
        // Solid: page text showed through the translucent bar on phones (UI review 2026-10-15).
        className="fixed inset-x-0 bottom-0 z-40 border-t border-[var(--border-subtle)] bg-[var(--bg-base)] pb-[env(safe-area-inset-bottom)] lg:hidden"
      >
        {/* Phones: no gap and a 4 px edge — five tabs + More, about 60 px each at 360 px
            (dock-cols.ts). From sm up the seven steps and the old spacing. */}
        <ul
          className={`mx-auto grid max-w-4xl ${colClass} gap-0 px-1 py-2 sm:gap-0.5 sm:px-2`}
          data-testid="play-kiosk-dock"
        >
          {dockTabs.map(entry => {
            const active = tabIsActive(entry.href, pathname);
            const href = entry.href === '/gallery' ? galleryHref : entry.href;
            // A step that is not a phone tab is under More below 640 px; a phone tab that is
            // not a step is under More from 640 px.
            const widthClass = !entry.phone ? 'max-sm:hidden' : !entry.primary ? 'sm:hidden' : '';
            return (
              <li key={entry.href} className={widthClass || undefined}>
                <Link
                  href={href}
                  data-active={active ? 'true' : 'false'}
                  aria-current={active ? 'page' : undefined}
                  className={[
                    // At least 44 × 44 px (a tap target); the icon and label make it about 52 px tall.
                    'flex min-h-11 min-w-11 flex-col items-center justify-center gap-0.5 rounded-[var(--radius-md)] px-0.5 py-1 text-center transition',
                    // Above its neighbours: with no gap the next tab's fill would cover the ring.
                    'relative focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-ring)]',
                    active
                      ? 'bg-[var(--accent-muted)] text-[var(--accent-text)]'
                      : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
                  ].join(' ')}
                >
                  {entry.icon ? <UiIcon name={entry.icon} size={20} /> : null}
                  <span className="text-xs font-medium min-[400px]:text-sm">{entry.label}</span>
                </Link>
              </li>
            );
          })}
          {phoneMoreTabs.length > 0 ? (
            <li className="sm:hidden">
              <button
                type="button"
                data-active={moreActive ? 'true' : 'false'}
                // The label names the open page; the name keeps "More".
                aria-label={moreOpenPage ? `More, ${moreOpenPage.label} open` : undefined}
                className={[
                  'flex min-h-11 min-w-11 w-full flex-col items-center justify-center gap-0.5 rounded-[var(--radius-md)] px-0.5 py-1 text-center transition',
                  // Above its neighbours: with no gap the next tab's fill would cover the ring.
                  'relative focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-ring)]',
                  moreActive
                    ? 'bg-[var(--accent-muted)] text-[var(--accent-text)]'
                    : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
                ].join(' ')}
                onClick={() => moreMenu.current?.open()}
              >
                <UiIcon name="more" size={20} />
                <span className="text-xs font-medium min-[400px]:text-sm">
                  {moreOpenPage ? moreOpenPage.label : 'More'}
                </span>
              </button>
            </li>
          ) : null}
        </ul>
      </nav>
    </div>
  );
}
