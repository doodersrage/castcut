'use client';

import { useEffect, useMemo, useState } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { featureForPath } from '@/lib/auth/features';
import { canAccessNavFeature, useAuth } from '@/hooks/useAuth';
import { scheduleAfterCommit } from '@/lib/batch/schedule-after-commit';
import {
  APP_NAV_GROUPS,
  APP_NAV_SETTINGS_LINK,
  mergePluginLinksIntoNav,
  type AppNavLink,
} from '@/lib/app/nav-catalog';
import { defaultExpandedNavGroups, navGroupsForPath } from '@/lib/app/workspace-mode';
import { nsfwGeneratorNavLinks } from '@/lib/adult/nsfw-generator-nav';
import { useNsfwGeneratorEnabled } from '@/hooks/useNsfwGeneratorEnabled';
import { useWorkspaceMode } from '@/hooks/useWorkspaceMode';
import { useNavFavorites } from '@/hooks/useNavFavorites';
import { usePluginNavLinks } from '@/hooks/usePluginNavLinks';
import { useRecordVisitedTool } from '@/hooks/useRecordVisitedTool';
import { useEndImpersonation } from '@/hooks/useEndImpersonation';
import {
  loadExpandedNavGroups,
  saveExpandedNavGroups,
  toggleExpandedNavGroup,
} from '@/lib/app/nav-expanded-groups';
import { linkIsActive } from '@/components/app-nav/linkIsActive';

export function useAppNavSidebar() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const search = searchParams.toString();

  const rawAuth = useAuth();
  const isNullContext = !rawAuth;

  const {
    authEnabled,
    user,
    allowedFeatures,
    logout,
    impersonating,
    impersonatorUsername,
    loading,
  } = rawAuth ?? {
    loading: true,
    authEnabled: false,
    user: null,
    allowedFeatures: 'all' as const,
    impersonating: false,
    logout: async () => {},
    isAdmin: false,
  };

  const addedLinks = usePluginNavLinks(!isNullContext);
  const { favorites, toggleFavorite } = useNavFavorites();
  const endImpersonation = useEndImpersonation();
  const [expandedGroups, setExpandedGroups] = useState<string[] | null>(null);
  const workspaceMode = useWorkspaceMode();
  const nsfwGeneratorEnabled = useNsfwGeneratorEnabled();

  const visibleGroups = useMemo(() => {
    if (isNullContext || loading) {
      return [{ label: '__placeholder__', links: [] as AppNavLink[] }];
    }

    const envGatedLinks = nsfwGeneratorNavLinks(nsfwGeneratorEnabled);
    const pluginLinks = [...addedLinks, ...envGatedLinks];
    const catalog = navGroupsForPath(
      workspaceMode,
      pathname,
      mergePluginLinksIntoNav(APP_NAV_GROUPS, pluginLinks)
    );

    return catalog
      .map(group => ({
        ...group,
        links: group.links.filter(link =>
          canAccessNavFeature(allowedFeatures, featureForPath(link.href.split('?')[0] ?? link.href))
        ),
      }))
      .filter(group => group.links.length > 0);
  }, [
    isNullContext,
    allowedFeatures,
    loading,
    addedLinks,
    pathname,
    workspaceMode,
    nsfwGeneratorEnabled,
  ]);

  const allLinks = useMemo(
    () =>
      isNullContext
        ? [APP_NAV_SETTINGS_LINK]
        : [
            ...visibleGroups
              .filter(g => g.label !== '__placeholder__')
              .flatMap(group => group.links),
            ...(canAccessNavFeature(allowedFeatures, 'settings') ? [APP_NAV_SETTINGS_LINK] : []),
          ],
    [isNullContext, allowedFeatures, visibleGroups]
  );

  const pinnedLinks = useMemo(() => {
    const byHref = new Map(allLinks.map(link => [link.href, link]));
    return favorites
      .map(href => byHref.get(href))
      .filter((link): link is AppNavLink => Boolean(link));
  }, [allLinks, favorites]);

  useEffect(() => {
    if (isNullContext) return;
    if (expandedGroups !== null || visibleGroups.length === 0) {
      return;
    }
    const saved = loadExpandedNavGroups();
    if (saved && saved.length > 0) {
      scheduleAfterCommit(() => {
        setExpandedGroups(saved);
      });
      return;
    }
    if (favorites.length > 0) {
      const activeGroup = visibleGroups.find(group =>
        group.links.some(link => linkIsActive(link, pathname, search))
      );
      scheduleAfterCommit(() => {
        setExpandedGroups(
          [
            ...defaultExpandedNavGroups(workspaceMode, visibleGroups).slice(0, 1),
            ...(activeGroup ? [activeGroup.label] : []),
          ].filter((label, index, list) => list.indexOf(label) === index)
        );
      });
      return;
    }
    scheduleAfterCommit(() => {
      setExpandedGroups(defaultExpandedNavGroups(workspaceMode, visibleGroups));
    });
  }, [
    isNullContext,
    expandedGroups,
    favorites.length,
    pathname,
    search,
    visibleGroups,
    workspaceMode,
  ]);

  useEffect(() => {
    const saved = loadExpandedNavGroups();
    if (saved && saved.length > 0) {
      return;
    }
    scheduleAfterCommit(() => {
      setExpandedGroups(defaultExpandedNavGroups(workspaceMode, visibleGroups));
    });
  }, [workspaceMode]); // eslint-disable-line react-hooks/exhaustive-deps

  useRecordVisitedTool(allLinks, pathname, search);

  useEffect(() => {
    if (expandedGroups === null) {
      return;
    }
    const activeGroup = visibleGroups.find(group =>
      group.links.some(link => linkIsActive(link, pathname, search))
    );
    if (!activeGroup || expandedGroups.includes(activeGroup.label)) {
      return;
    }
    const next = [...expandedGroups, activeGroup.label];
    scheduleAfterCommit(() => {
      setExpandedGroups(next);
    });
    saveExpandedNavGroups(next);
  }, [expandedGroups, pathname, search, visibleGroups]);

  const settingsVisible = canAccessNavFeature(allowedFeatures, 'settings');
  const profileVisible = authEnabled && Boolean(user);
  const guestShell = authEnabled && !user;
  const navReady = !loading && (!authEnabled || Boolean(user));
  const openGroups = expandedGroups ?? visibleGroups.map(group => group.label);

  function handleToggleGroup(label: string) {
    const next = toggleExpandedNavGroup(label, openGroups);
    setExpandedGroups(next);
  }

  return {
    pathname,
    search,
    authEnabled,
    user,
    logout,
    impersonating,
    impersonatorUsername,
    favorites,
    workspaceMode,
    visibleGroups,
    pinnedLinks,
    settingsVisible,
    profileVisible,
    guestShell,
    navReady,
    openGroups,
    handleToggleFavorite: toggleFavorite,
    handleToggleGroup,
    endImpersonation,
    setExpandedGroups,
  };
}

export type AppNavSidebarViewModel = ReturnType<typeof useAppNavSidebar>;
