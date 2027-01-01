'use client';

import { SETTINGS_SYNCED_WITH_SERVER_EVENT } from '@/lib/settings/push-flush';
import { loadSettingsCache, SETTINGS_CACHE_UPDATED_EVENT } from '@/lib/settings/cache';
import { isPlayStoryLocked } from '@/lib/play/step-machine';

import { loadLocalObservability } from '@/lib/server/local-observability';
import { loadLookPack } from '@/lib/look/pack';
import { playEffectiveProgressLabel } from '@/lib/play/campaign';
import { FILM_SCRIPT_EVENTS, readFilmScript } from '@/lib/play/film-script-client';
import Link from 'next/link';
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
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
import {
  APP_NAV_PROFILE_LINK,
  APP_NAV_SETTINGS_LINK,
  type AppNavLink,
} from '@/lib/app/nav-catalog';
import { commandPaletteShortcutLabel, openCommandPalette } from '@/lib/app/command-palette-events';
import { followNavClick, resolveNavHref } from '@/lib/app/nav-links';
import { moreMenuTools, openablePages } from '@/lib/play/more-tools';
import { CHARACTERS_UPDATED_EVENT, getCharacter } from '@/lib/character/os';
import NotificationBell from '@/components/NotificationBell';
import VisitedPageRecorder from '@/components/play/VisitedPageRecorder';
import { useWorkspaceMode } from '@/hooks/useWorkspaceMode';
import { useNavFavorites } from '@/hooks/useNavFavorites';
import { usePluginNavLinks } from '@/hooks/usePluginNavLinks';
import { useEndImpersonation } from '@/hooks/useEndImpersonation';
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

/** A menu item: full width, and a thumb's height on touch screens and below lg. */
const MENU_ITEM = `${ACTION_MENU_ITEM_CLASS} max-lg:!min-h-11 pointer-coarse:!min-h-11 whitespace-nowrap`;

/** One page under More's Tools heading, with its pin. */
function ToolRow({
  page,
  active,
  pinned,
  onTogglePin,
}: {
  page: AppNavLink;
  active: boolean;
  pinned: boolean;
  onTogglePin: () => void;
}) {
  const router = useRouter();
  // The phone view opens on the film (as this menu always did), not on its Cast page.
  const phoneView = page.href === '/m';
  const baseHref = phoneView ? '/m/film' : page.href;
  const href = resolveNavHref(baseHref, loadSettingsCache().shared.activeCharacterId);
  return (
    <div className="flex items-center gap-0.5" data-testid="more-tool">
      <Link
        href={href}
        title={page.description}
        aria-current={active ? 'page' : undefined}
        data-testid={phoneView ? 'film-phone-view' : undefined}
        className={`${MENU_ITEM} min-w-0 flex-1 aria-[current=page]:!bg-[var(--accent-muted)] aria-[current=page]:!text-[var(--accent-text)]`}
        onClick={event => {
          // A phone remembers it (lib/app/phone-view.ts).
          if (phoneView) choosePhoneView();
          followNavClick(event, href, baseHref, next => router.push(next));
        }}
      >
        {page.label}
      </Link>
      <button
        type="button"
        // Beside the item: reached with Tab, and the menu stays open.
        data-menu-aside
        aria-pressed={pinned}
        aria-label={`Pin ${page.label}`}
        title={pinned ? 'Unpin' : 'Pin: show it first'}
        className={`inline-flex min-h-9 min-w-9 shrink-0 items-center justify-center rounded-[var(--radius-md)] text-sm transition hover:bg-[var(--bg-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-ring)] max-lg:min-h-11 max-lg:min-w-11 pointer-coarse:min-h-11 pointer-coarse:min-w-11 ${
          pinned ? 'text-[var(--accent-text)]' : 'text-[var(--text-muted)]'
        }`}
        onClick={event => {
          event.stopPropagation();
          onTogglePin();
        }}
      >
        <span aria-hidden>{pinned ? '★' : '☆'}</span>
      </button>
    </div>
  );
}

const MENU_RULE = 'my-1 border-t border-[var(--border-subtle)]';

/** Castcut's one bar, on every page: the film's steps, the status line, alerts and More. */
export default function PlayKioskShell() {
  const dockRef = useBottomDockRef<HTMLElement>('app');
  const pathname = usePathname() ?? '/play';
  const galleryHref = galleryNavHref('/gallery');
  const accent = accentForPath(pathname);
  const auth = useAuth();
  const allowed = auth?.allowedFeatures ?? 'all';
  const moreControls = useWorkspaceMode() === 'studio';
  const [firstFilmDone, setFirstFilmDone] = useState(false);
  const [progressLabel, setProgressLabel] = useState('Film · start');
  const [castName, setCastName] = useState('');
  const moreMenu = useRef<ActionMenuHandle>(null);
  const addedLinks = usePluginNavLinks(Boolean(auth));
  const { favorites, toggleFavorite } = useNavFavorites();
  const endImpersonation = useEndImpersonation();

  useEffect(() => {
    const refresh = () => {
      const castId = loadSettingsCache().shared.activeCharacterId?.trim() || '';
      setCastName((castId && getCharacter(castId)?.name?.trim()) || '');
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
    // The film's own changes, and whose film it is (the Cast list loads after the first paint).
    const events = [...FILM_SCRIPT_EVENTS, CHARACTERS_UPDATED_EVENT, SETTINGS_CACHE_UPDATED_EVENT];
    // Read a moment later: the Cast list is filled right after its news goes out.
    const later = () => scheduleAfterCommit(refresh);
    for (const name of events) window.addEventListener(name, later);
    return () => {
      for (const name of events) window.removeEventListener(name, later);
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
        // Story waits for the first film; with more controls it never did.
        if (entry.requiresFirstFilm && !firstFilmDone && !moreControls) {
          return false;
        }
        return canAccessNavFeature(allowed, featureForPath(entry.href));
      }),
    [allowed, firstFilmDone, moreControls]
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
  // Signed out (sign-in on): no tools, no alerts, a way to sign in — as the sidebar had it.
  const signedOut = Boolean(auth?.authEnabled && !auth.user);
  const ready = Boolean(auth && !auth.loading) && !signedOut;
  const pages = useMemo(
    () =>
      ready
        ? openablePages(addedLinks, href =>
            canAccessNavFeature(allowed, featureForPath(href.split('?')[0] || '/'))
          )
        : [],
    [ready, addedLinks, allowed]
  );
  const { pinned, tools } = useMemo(() => moreMenuTools(pages, favorites), [pages, favorites]);
  const isPinned = (href: string) => pinned.some(page => page.href === href);
  const phoneMoreTabs = moreTabs.filter(entry => !entry.phone);
  // More sits in the same row on phones — counted, or it wrapped onto a second row. Always there:
  // it is the phone's only way to Settings and the tools.
  const colClass = dockGridColsClass(phoneTabCount, wideTabCount, true);
  // The More button is on phones only: a page under More there lights it up and names it.
  const moreOpenPage = phoneMoreTabs.find(entry => tabIsActive(entry.href, pathname));
  // A tool's page lights it too, under its own word: a name like "Character stills" doesn't fit.
  // Not a pinned film step: its own tab is lit.
  const openTool = [...tools, ...pinned].find(
    page =>
      !PLAY_KIOSK_TABS.some(tab => tab.href === page.href) &&
      tabIsActive(page.href.split('?')[0] || '/', pathname)
  );
  const moreActive = Boolean(moreOpenPage ?? openTool);
  const moreOpenName = (moreOpenPage ?? openTool)?.label;
  const deskTabs = useMemo(
    () => visibleTabs.filter(entry => entry.primary || entry.desk),
    [visibleTabs]
  );

  return (
    <div data-accent={accent}>
      {ready ? (
        <Suspense fallback={null}>
          <VisitedPageRecorder pages={pages} />
        </Suspense>
      ) : null}
      <header className="fixed inset-x-0 top-0 z-40 flex items-center justify-between gap-3 lg:max-xl:gap-2 border-b border-[var(--border-subtle)] bg-[color-mix(in_oklab,var(--bg-base)_88%,transparent)] px-4 py-3 pt-[max(0.75rem,env(safe-area-inset-top))] backdrop-blur-md">
        {/* From lg as wide as its longest line ("Film · Outfit (optional)"): the steps beside it
            stay where they are whatever the line says. */}
        <div className="flex min-w-0 items-center gap-2 lg:w-40 lg:shrink-0">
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
            of a wide screen (UI review 2026-10-15). From the left, not centred in what Continue
            leaves: the steps jumped between a page with it and one without. */}
        <nav aria-label="Film sections" className="hidden min-w-0 flex-1 lg:flex">
          <ul className="flex items-center gap-1">
            {deskTabs.map((entry, index) => {
              const active = tabIsActive(entry.href, pathname);
              const href = entry.href === '/gallery' ? galleryHref : entry.href;
              const firstAfterSteps = !entry.primary && deskTabs[index - 1]?.primary;
              // Cast and Gallery are in More at 1024–1279 px: with the bell, the film's step, the
              // tabs and Continue no longer fit there together.
              return (
                <li
                  key={entry.href}
                  className={`${entry.primary ? '' : 'max-xl:hidden'} ${
                    firstAfterSteps ? 'ml-2 border-l border-[var(--border-subtle)] pl-3' : ''
                  }`}
                >
                  <Link
                    href={href}
                    data-active={active ? 'true' : 'false'}
                    aria-current={active ? 'page' : undefined}
                    className={[
                      // Padded less below 1440 px, where the status line needs the room (4C).
                      'block rounded-[var(--radius-md)] px-1 py-1.5 text-sm font-medium transition xl:px-1.5 min-[90rem]:px-2.5',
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
          {ready ? <NotificationBell opens="below" /> : null}
          <ActionMenu
            label="More"
            caret={false}
            // On a phone the dock's own More opens it: the bell and the status need the room here.
            summaryClassName="ui-btn-secondary px-3 py-2 text-xs max-sm:!hidden"
            panelClassName="!min-w-[15rem] max-sm:top-7"
            handleRef={moreMenu}
            triggerTestId="play-kiosk-more"
            panelTestId="play-kiosk-more-menu"
          >
            {castName ? (
              <p
                className="type-caption max-w-[14rem] shrink-0 truncate px-4 pt-1 text-[var(--text-muted)]"
                data-testid="more-film-about"
                title={castName}
              >
                Film about {castName}
              </p>
            ) : null}
            {moreTabs.map(entry => {
              // Pinned: it is under Tools, first.
              if (isPinned(entry.href)) return null;
              const href = entry.href === '/gallery' ? galleryHref : entry.href;
              const active = tabIsActive(entry.href, pathname);
              // A step is on the dock from 640 px (so in More on phones only); a phone tab is on
              // the dock below 640 px; a desk tab is in the header's row from lg.
              const hide = [
                entry.primary ? 'sm:!hidden' : '',
                entry.phone ? 'max-sm:!hidden' : '',
                entry.desk ? 'xl:!hidden' : '',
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
                    MENU_ITEM,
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
            {pinned.length + tools.length > 0 ? (
              <div
                role="group"
                aria-labelledby="more-tools-heading"
                className="flex flex-col gap-0.5"
                data-testid="more-tools"
              >
                <p id="more-tools-heading" className="type-overline px-4 pb-1 pt-2">
                  Tools
                </p>
                {[...pinned, ...tools].map(page => (
                  <ToolRow
                    key={page.href}
                    page={page}
                    active={tabIsActive(page.href.split('?')[0] || '/', pathname)}
                    pinned={isPinned(page.href)}
                    onTogglePin={() => toggleFavorite(page.href)}
                  />
                ))}
              </div>
            ) : null}
            <div className={MENU_RULE} role="separator" />
            <button
              type="button"
              className={`${MENU_ITEM} !justify-between gap-3`}
              data-testid="nav-search"
              onClick={openCommandPalette}
            >
              Search or jump to…
              <kbd className="ui-kbd" suppressHydrationWarning>
                {commandPaletteShortcutLabel(
                  typeof navigator === 'undefined' ? undefined : navigator.platform
                )}
              </kbd>
            </button>
            {settingsVisible && !isPinned(APP_NAV_SETTINGS_LINK.href) ? (
              <Link href={APP_NAV_SETTINGS_LINK.href} className={MENU_ITEM}>
                Settings
              </Link>
            ) : null}
            <Link href={APP_NAV_PROFILE_LINK.href} className={MENU_ITEM}>
              Profile
            </Link>
            <ReportBugLink className={MENU_ITEM} />
            {auth?.authEnabled ? <div className={MENU_RULE} role="separator" /> : null}
            {auth?.authEnabled && auth.user ? (
              <>
                <p
                  className="type-caption max-w-[14rem] shrink-0 truncate px-4 pt-1 text-[var(--text-muted)]"
                  title={auth.user.username}
                >
                  Signed in as {auth.user.username}
                </p>
                {auth.impersonating ? (
                  <button
                    type="button"
                    className={MENU_ITEM}
                    onClick={() => void endImpersonation()}
                  >
                    Exit impersonation
                  </button>
                ) : null}
                <button type="button" className={MENU_ITEM} onClick={() => void auth.logout()}>
                  Sign out
                </button>
              </>
            ) : signedOut ? (
              <Link href="/login" className={MENU_ITEM}>
                Sign in
              </Link>
            ) : null}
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
          <li className="sm:hidden">
            <button
              type="button"
              aria-haspopup="true"
              data-testid="play-kiosk-dock-more"
              data-active={moreActive ? 'true' : 'false'}
              // The label names the open page; the name keeps "More".
              aria-label={moreOpenName ? `More, ${moreOpenName} open` : undefined}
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
        </ul>
      </nav>
    </div>
  );
}
