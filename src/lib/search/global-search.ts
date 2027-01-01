import { loadPromptHistoryStore } from '../prompt/history';
import { loadComfyGallery } from '../gallery/comfyui-gallery';
import { withoutHiddenGalleryEntries } from '../gallery/adult-check';
import { loadScenePresets } from '../scene/presets';
import { mergeNsfwPresetCatalog } from '../adult/nsfw-generator-presets';
import { loadUserNsfwGeneratorPresets } from '../adult/user-nsfw-generator-presets';
import { searchPluginPresetCache } from '../plugin/preset-catalog';
import { appHasRoute } from '../app/profile';

export type GlobalSearchResult = {
  id: string;
  label: string;
  subtitle: string;
  href: string;
  group:
    | 'History'
    | 'Gallery'
    | 'Presets'
    | 'Adult presets'
    // A feature's own records (registerGlobalSearchSource): the production's (M9 T1).
    | 'Cast'
    | 'Shots'
    | 'Scripts'
    | 'Locations'
    | 'Cut versions';
  score: number;
};

/**
 * A feature's records in global search (docs/architecture-boundaries.md: the shared search names
 * no feature; Play registers its Cast, Scenes, scripts… from lib/play/features.ts).
 */
export type GlobalSearchSource = (
  query: string,
  score: (text: string, query: string) => number
) => GlobalSearchResult[];

const globalSearchSources = new Map<string, GlobalSearchSource>();

export function registerGlobalSearchSource(id: string, source: GlobalSearchSource): void {
  globalSearchSources.set(id, source);
}

/** How well `text` matches `query`: 100 the same, 80 starts with it, 50 contains it, 0 not. */
export function matchScore(text: string, query: string): number {
  const lower = text.toLowerCase();
  const q = query.toLowerCase();
  if (lower === q) {
    return 100;
  }
  if (lower.startsWith(q)) {
    return 80;
  }
  if (lower.includes(q)) {
    return 50;
  }
  const tokens = q.split(/\s+/).filter(Boolean);
  if (tokens.every(token => lower.includes(token))) {
    return 40;
  }
  return 0;
}

export function searchGlobal(query: string, limit = 12): GlobalSearchResult[] {
  const q = query.trim();
  if (q.length < 2) {
    return [];
  }

  const results: GlobalSearchResult[] = [];

  for (const entry of loadPromptHistoryStore().slice(0, 80)) {
    const score = Math.max(
      matchScore(entry.prompt, q),
      matchScore(entry.hints ?? '', q),
      matchScore(entry.tool, q)
    );
    if (score > 0) {
      results.push({
        id: `history-${entry.id}`,
        label: entry.prompt.slice(0, 80),
        subtitle: `${entry.tool} · ${entry.model}`,
        href: `/studio?history=${entry.id}`,
        group: 'History',
        score,
      });
    }
  }

  // Only entries the Gallery shows (adult-check.ts): a held or withheld one, or one made from it,
  // is left out — its words as well as its picture.
  for (const entry of withoutHiddenGalleryEntries(loadComfyGallery()).slice(0, 80)) {
    const score = matchScore(entry.prompt, q);
    if (score > 0) {
      results.push({
        id: `gallery-${entry.id}`,
        label: entry.prompt.slice(0, 80),
        subtitle: entry.model ?? 'gallery',
        href: `/gallery`,
        group: 'Gallery',
        score,
      });
    }
  }

  for (const preset of loadScenePresets().slice(0, 120)) {
    const score = Math.max(matchScore(preset.name, q), matchScore(preset.hints ?? '', q));
    if (score > 0) {
      results.push({
        id: `preset-${preset.id}`,
        label: preset.name,
        subtitle: (preset.hints ?? '').slice(0, 60),
        href: `/?scene=${encodeURIComponent(preset.id)}`,
        group: 'Presets',
        score,
      });
    }
  }

  for (const preset of mergeNsfwPresetCatalog(loadUserNsfwGeneratorPresets()).slice(0, 160)) {
    const score = Math.max(
      matchScore(preset.label, q),
      matchScore(preset.hints, q),
      matchScore(preset.category, q),
      matchScore(preset.mood ?? '', q)
    );
    if (score > 0) {
      results.push({
        id: `nsfw-preset-${preset.id}`,
        label: preset.label,
        subtitle: preset.hints.slice(0, 60),
        href: `/plugins/nsfw-generator?nsfwPresetId=${encodeURIComponent(preset.id)}`,
        group: 'Adult presets',
        score,
      });
    }
  }

  results.push(...searchPluginPresetCache(q, limit));

  for (const source of globalSearchSources.values()) {
    try {
      results.push(...source(q, matchScore));
    } catch {
      // a feature's own search failing leaves the rest
    }
  }

  return results.sort((a, b) => b.score - a.score).slice(0, limit);
}

/** searchGlobal, keeping results that open a page this app has (Castcut: no Prompt Studio pages). */
export function searchGlobalForApp(query: string, limit = 12): GlobalSearchResult[] {
  // Filtered before the cut: results it can't open would push out the ones it can.
  return searchGlobal(query, Number.MAX_SAFE_INTEGER)
    .filter(result => appHasRoute(result.href))
    .slice(0, limit);
}
