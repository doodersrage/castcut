import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useRouter } from 'next/navigation';
import { resolveNavHref } from '@/lib/app/nav-links';
import { loadSettingsCache } from '@/lib/settings/cache';
import {
  commandActionsVersion,
  listCommandActions,
  runCommandAction,
  subscribeCommandActions,
} from '@/lib/app/command-actions';
import { galleryCardCaption } from '@/lib/gallery/card-caption';
import type { AppFeatureId } from '@/lib/auth/features';
import { nsfwGeneratorNavLinks } from '@/lib/adult/nsfw-generator-nav';
import { isMissingNsfwGeneratorHref } from '@/lib/adult/nsfw-generator-plugin';
import { loadNavFavorites } from '@/lib/app/nav-favorites';
import { loadRecentDestinations, type RecentDestination } from '@/lib/history/recent-destinations';
import { clearLastToolRoute, loadLastToolRoute } from '@/lib/app/last-tool-route';
import {
  clearLastToolDraft,
  loadLastToolDraft,
  type ToolDraftSummary,
} from '@/lib/app/tool-draft-memory';
import type { GlobalSearchResult } from '@/lib/search/global-search';
import { scheduleAfterCommit } from '@/lib/batch/schedule-after-commit';
import { loadWorkspaceMode, usesPlayChrome } from '@/lib/app/workspace-mode';
import {
  buildNavItems,
  isCommandItemAllowed,
  allowPaletteItemOnPath,
} from '@/components/command-palette/catalog';
import type { CommandItem } from '@/components/command-palette/types';
import type { SessionRecipe } from '@/lib/prompt/session-recipes';
import type { ComfyGalleryEntry } from '@/lib/gallery/comfyui-gallery-entry';
import { appHasRoute } from '@/lib/app/profile';
import { describeQueueJob } from '@/lib/queue/job-context';

type UseCommandPaletteDataOptions = {
  open: boolean;
  pathname: string;
  allowedFeatures: AppFeatureId[] | 'all';
  guestShell: boolean;
  nsfwGeneratorEnabled: boolean;
  onOpenShortcuts: () => void;
};

export function useCommandPaletteCatalog({
  pathname,
  nsfwGeneratorEnabled,
  onOpenShortcuts,
}: Pick<UseCommandPaletteDataOptions, 'pathname' | 'nsfwGeneratorEnabled' | 'onOpenShortcuts'>) {
  const [pluginNavItems, setPluginNavItems] = useState<CommandItem[]>([]);
  const playChrome = usesPlayChrome(loadWorkspaceMode(), pathname);

  const catalog = useMemo(() => {
    const base = buildNavItems(pathname);
    const existing = new Set(base.map(item => item.href).filter(Boolean));
    const pluginExtras = playChrome
      ? []
      : pluginNavItems.filter(item => item.href && !existing.has(item.href));
    const envGatedExtras = nsfwGeneratorNavLinks(!playChrome && nsfwGeneratorEnabled)
      .filter(link => !existing.has(link.href))
      .map(
        link =>
          ({
            id: 'plugin-nav-nsfw-generator',
            label: link.label,
            subtitle: link.description,
            href: link.href,
            group: 'Plugins',
          }) satisfies CommandItem
      );
    return [
      ...base,
      ...pluginExtras,
      ...envGatedExtras,
      {
        id: 'keyboard-shortcuts',
        label: 'Keyboard shortcuts',
        subtitle: 'Cheat sheet · palette also lists Resume draft & Continue',
        group: 'Actions',
        action: onOpenShortcuts,
      } satisfies CommandItem,
    ];
  }, [nsfwGeneratorEnabled, onOpenShortcuts, pathname, playChrome, pluginNavItems]);

  // Feature and page actions ("Queue the short" while Day is open). Listed fresh on every render
  // so `available` (the button's own enabled state) is read when the palette shows.
  const router = useRouter();
  useSyncExternalStore(subscribeCommandActions, commandActionsVersion, () => 0);
  const registered: CommandItem[] = listCommandActions().map(action => ({
    id: `registered-${action.id}`,
    label: action.label,
    subtitle: action.subtitle,
    keywords: action.keywords,
    group: action.group ?? 'Actions',
    registered: true,
    gateHref: action.href,
    action: () =>
      runCommandAction(action, {
        navigate: href =>
          router.push(resolveNavHref(href, loadSettingsCache().shared.activeCharacterId)),
      }),
  }));

  return { catalog: [...registered, ...catalog], setPluginNavItems, playChrome };
}

export function useCommandPaletteOpenState(open: boolean) {
  const [favorites, setFavorites] = useState<string[]>([]);
  const [recent, setRecent] = useState<RecentDestination[]>([]);
  const [lastRoute, setLastRoute] = useState<string | null>(null);
  const [lastDraft, setLastDraft] = useState<ToolDraftSummary | null>(null);
  const [lastLook, setLastLook] = useState<SessionRecipe | null>(null);
  const [keeperStack, setKeeperStack] = useState<ComfyGalleryEntry | null>(null);
  const [recentGallery, setRecentGallery] = useState<ComfyGalleryEntry[]>([]);
  const [activeProjectLabel, setActiveProjectLabel] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    scheduleAfterCommit(() => {
      setFavorites(loadNavFavorites());
      setRecent(loadRecentDestinations());
      setLastRoute(loadLastToolRoute());
      setLastDraft(loadLastToolDraft());
    });
    void import('@/lib/prompt/session-recipes').then(({ latestGenerateLookRecipe }) => {
      setLastLook(latestGenerateLookRecipe());
    });
    void import('@/lib/gallery/stack-restore').then(async ({ pickKeeperStackEntry }) => {
      const { loadVisibleComfyGallery } = await import('@/lib/gallery/comfyui-gallery');
      const gallery = loadVisibleComfyGallery();
      setKeeperStack(pickKeeperStackEntry(gallery));
      setRecentGallery(
        gallery
          .filter(entry => entry.status === 'completed')
          .sort((a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0))
          .slice(0, 5)
      );
    });
    void import('@/lib/prompt/projects').then(({ loadActiveProjectId, loadPromptProjects }) => {
      const activeId = loadActiveProjectId();
      if (!activeId) {
        setActiveProjectLabel(null);
        return;
      }
      const project = loadPromptProjects().find(entry => entry.id === activeId);
      setActiveProjectLabel(project?.name ?? activeId);
    });
  }, [open]);

  return {
    favorites,
    setFavorites,
    recent,
    lastRoute,
    setLastRoute,
    lastDraft,
    setLastDraft,
    lastLook,
    keeperStack,
    recentGallery,
    activeProjectLabel,
  };
}

export function useCommandPalettePluginNav(
  open: boolean,
  setPluginNavItems: (items: CommandItem[]) => void
) {
  useEffect(() => {
    if (!open) {
      return;
    }
    void import('@/lib/plugin/nav-links').then(({ resolveAllPluginNavLinks }) => {
      setPluginNavItems(
        resolveAllPluginNavLinks().map(link => ({
          id: `plugin-nav-${link.href}`,
          label: link.label,
          subtitle: link.description,
          href: link.href,
          group: 'Plugins',
        }))
      );
    });
  }, [open, setPluginNavItems]);
}

export function useCommandPaletteGlobalSearch(query: string) {
  const [globalMatches, setGlobalMatches] = useState<CommandItem[]>([]);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      scheduleAfterCommit(() => setGlobalMatches([]));
      return;
    }

    let cancelled = false;
    void import('@/lib/search/global-search').then(({ searchGlobalForApp }) => {
      if (cancelled) {
        return;
      }
      setGlobalMatches(
        searchGlobalForApp(query).map((result: GlobalSearchResult) => ({
          id: result.id,
          label: result.label,
          subtitle: result.subtitle,
          href: result.href,
          group: result.group,
        }))
      );
    });

    return () => {
      cancelled = true;
    };
  }, [query]);

  return globalMatches;
}

export function filterCommandPaletteItems(options: {
  query: string;
  items: CommandItem[];
  favorites: string[];
  recent: RecentDestination[];
  globalMatches: CommandItem[];
  allowedFeatures: AppFeatureId[] | 'all';
  guestShell: boolean;
  pathname: string;
  lastDraft: ToolDraftSummary | null;
  lastRoute: string | null;
  lastLook: SessionRecipe | null;
  keeperStack: ComfyGalleryEntry | null;
  recentGallery: ComfyGalleryEntry[];
  activeProjectLabel: string | null;
  onDismissContinue: () => void;
  onApplyLastLook: () => void;
  onRestoreKeeperStack: (entry: ComfyGalleryEntry) => void;
}): CommandItem[] {
  const {
    query,
    items,
    favorites,
    recent,
    globalMatches,
    allowedFeatures,
    guestShell,
    pathname,
    lastDraft,
    lastRoute,
    lastLook,
    keeperStack,
    recentGallery,
    activeProjectLabel,
    onDismissContinue,
    onApplyLastLook,
    onRestoreKeeperStack,
  } = options;

  const q = query.trim().toLowerCase();
  const favoriteHrefs = new Set(favorites);
  const continueItems: CommandItem[] = [];

  if (lastDraft) {
    continueItems.push({
      id: 'resume-draft',
      label: `Resume draft · ${lastDraft.label}`,
      subtitle: lastDraft.preview,
      href: lastDraft.href,
      group: 'Continue',
    });
  }
  if (lastRoute && lastRoute !== lastDraft?.href) {
    continueItems.push({
      id: 'continue-route',
      label: 'Continue where you left off',
      subtitle: lastRoute,
      href: lastRoute,
      group: 'Continue',
    });
  }
  if (lastLook) {
    continueItems.push({
      id: 'apply-last-look',
      label: `Apply last look · ${lastLook.label}`,
      subtitle: 'Model, LoRAs, embeddings, identity, quality',
      group: 'Continue',
      action: onApplyLastLook,
    });
  }
  if (keeperStack) {
    continueItems.push({
      id: 'restore-keeper-stack',
      label: `Restore keeper stack · ${keeperStack.model ?? 'session'}`,
      subtitle: keeperStack.reviewRating
        ? `${keeperStack.reviewRating}★ · ${keeperStack.tool ?? 'generate'}`
        : (keeperStack.tool ?? 'generate'),
      group: 'Continue',
      action: () => onRestoreKeeperStack(keeperStack),
    });
  }
  if (activeProjectLabel && appHasRoute('/studio')) {
    continueItems.push({
      id: 'active-project',
      label: `Active project · ${activeProjectLabel}`,
      subtitle: 'Studio projects tab',
      href: '/studio?tab=projects',
      group: 'Continue',
    });
  }
  for (const entry of recentGallery) {
    const preview =
      galleryCardCaption(entry.prompt).slice(0, 72) || entry.model || 'Gallery output';
    continueItems.push({
      id: `recent-gallery-${entry.id}`,
      label: `Gallery · ${preview}`,
      // "Day", "Outfit" — not the raw tool id ("image-prompt").
      subtitle: describeQueueJob(entry, null).label || 'Gallery',
      href: `/gallery?focus=${encodeURIComponent(entry.id)}`,
      group: 'Gallery',
    });
  }
  if (lastDraft || lastRoute) {
    continueItems.push({
      id: 'dismiss-continue',
      label: 'Forget where I was',
      subtitle: 'Clears the last page and draft Continue points to',
      group: 'Continue',
      action: onDismissContinue,
    });
  }

  const recentItems: CommandItem[] = recent.map(entry => ({
    id: `recent-${entry.href}`,
    label: entry.label,
    subtitle: entry.href,
    href: entry.href,
    group: 'Recent',
  }));

  const withFavFirst = [...items].sort((a, b) => {
    const aFav = a.href ? favoriteHrefs.has(a.href) : false;
    const bFav = b.href ? favoriteHrefs.has(b.href) : false;
    if (aFav === bFav) {
      return 0;
    }
    return aFav ? -1 : 1;
  });

  // A page visited before the Adult generator was removed can still be in Recent or Continue.
  const isAllowed = (item: CommandItem) =>
    !isMissingNsfwGeneratorHref(item.href) &&
    isCommandItemAllowed(item, allowedFeatures, guestShell) &&
    allowPaletteItemOnPath(item, pathname);

  if (!q) {
    const seen = new Set<string>();
    return [...continueItems, ...recentItems, ...withFavFirst]
      .filter(isAllowed)
      .filter(item => !item.searchOnly)
      .filter(item => {
        const key = item.group === 'Continue' ? item.id : (item.href ?? item.id);
        if (seen.has(key)) {
          return false;
        }
        seen.add(key);
        return true;
      });
  }

  const staticMatches = [...continueItems, ...recentItems, ...withFavFirst]
    .filter(isAllowed)
    .filter(item => {
      // Every word somewhere in the item ("pose controlnet" finds the pose lock switch).
      const haystack =
        `${item.label} ${item.group} ${item.subtitle ?? ''} ${item.keywords ?? ''}`.toLowerCase();
      return q
        .split(/\s+/)
        .filter(Boolean)
        .every(word => haystack.includes(word));
    });
  const seen = new Set<string>();
  return [...staticMatches, ...globalMatches].filter(isAllowed).filter(item => {
    if (seen.has(item.id)) {
      return false;
    }
    seen.add(item.id);
    return true;
  });
}

export function createDismissContinueHandler(
  setLastDraft: (value: ToolDraftSummary | null) => void,
  setLastRoute: (value: string | null) => void
) {
  return () => {
    clearLastToolDraft();
    clearLastToolRoute();
    setLastDraft(null);
    setLastRoute(null);
  };
}
