import type { CatalogClothingEntry } from '../search/catalog-index';
import type { ClothingCatalogFieldKey } from './clothing-catalog-fields';
import { yourKitIds } from './your-kits';

const labelCache = new Map<string, string | null>();

type ClothingSelectOption = {
  value: string;
  label: string;
  group?: string;
  /** Its fabric doesn't fit its garment (fabric-fit.ts): offered only when it is yours. */
  misfit?: true;
};

const selectOptionsCache = new Map<string, ClothingSelectOption[]>();
const selectOptionsInflight = new Map<string, Promise<ClothingSelectOption[]>>();

export async function fetchClothingLabels(
  ids: readonly string[]
): Promise<Map<string, string | null>> {
  const pending = ids
    .map(id => id.trim())
    .filter(Boolean)
    .filter(id => !labelCache.has(id));

  if (pending.length > 0) {
    try {
      const response = await fetch(
        `/api/catalog?type=clothing&ids=${encodeURIComponent(pending.join(','))}`
      );
      if (response.ok) {
        const data = (await response.json()) as {
          clothing?: CatalogClothingEntry[];
        };
        const returned = new Set<string>();
        for (const entry of data.clothing ?? []) {
          labelCache.set(entry.id, entry.label);
          returned.add(entry.id);
        }
        for (const id of pending) {
          if (!returned.has(id)) {
            labelCache.set(id, null);
          }
        }
      } else {
        for (const id of pending) {
          labelCache.set(id, null);
        }
      }
    } catch {
      for (const id of pending) {
        labelCache.set(id, null);
      }
    }
  }

  const result = new Map<string, string | null>();
  for (const id of ids) {
    const trimmed = id.trim();
    if (!trimmed) {
      continue;
    }
    result.set(trimmed, labelCache.get(trimmed) ?? null);
  }
  return result;
}

export function getCachedClothingLabel(id: string | undefined): string | null {
  if (!id?.trim()) {
    return null;
  }
  return labelCache.get(id.trim()) ?? null;
}

export async function fetchClothingSelectOptions(
  field: ClothingCatalogFieldKey,
  gender: 'women' | 'men' | 'any' = 'any'
): Promise<ClothingSelectOption[]> {
  const cacheKey = `${field}:${gender}`;
  const cached = selectOptionsCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const inflight = selectOptionsInflight.get(cacheKey);
  if (inflight) {
    return inflight;
  }

  const request = (async () => {
    const fallback: ClothingSelectOption[] = [{ value: '', label: 'Default (random / LLM)' }];

    try {
      const response = await fetch(
        `/api/catalog?type=clothing-options&field=${encodeURIComponent(field)}&gender=${encodeURIComponent(gender)}`
      );
      if (!response.ok) {
        return fallback;
      }
      const data = (await response.json()) as {
        options?: ClothingSelectOption[];
      };
      // A kit whose fabric doesn't fit its garment is left out — unless it is yours (starred,
      // saved, worn, on a Shot, on now): Outfit brief item 1.
      const yours = yourKitIds();
      const options =
        Array.isArray(data.options) && data.options.length > 0
          ? data.options.filter(option => !option.misfit || yours.has(option.value))
          : fallback;
      selectOptionsCache.set(cacheKey, options);
      return options;
    } catch {
      return fallback;
    } finally {
      selectOptionsInflight.delete(cacheKey);
    }
  })();

  selectOptionsInflight.set(cacheKey, request);
  return request;
}

const CLOTHING_ID_CATEGORY_PREFIX =
  /^(?:outfit|formalwear|casual|streetwear|sportswear|activewear|loungewear|sleepwear|workwear|swimwear|lingerie|outerwear|uniform)-/;

/**
 * Readable text for a catalog clothing id when its label hasn't loaded yet:
 * "outfit-relaxed-fit-lavender-slip-dress" → "relaxed-fit lavender slip dress". The raw id in a
 * Day brief read as a code, not clothes — Rapid kept the plate's underwear (live 2026-09-29).
 */
export function humanizeClothingId(id: string): string {
  const trimmed = id.trim();
  if (!trimmed || /\s/.test(trimmed)) {
    return trimmed;
  }
  return trimmed
    .replace(CLOTHING_ID_CATEGORY_PREFIX, '')
    .split('-')
    .join(' ')
    .replace(
      /\b(relaxed|wide|single|double|high|low|slim|cropped|oversized|long|short) (fit|leg|breasted|waisted|rise|sleeve)\b/g,
      '$1-$2'
    );
}

/** One catalog item with its description and gender (the clothing editor's copy); null when gone. */
export async function fetchClothingCatalogItem(id: string): Promise<CatalogClothingEntry | null> {
  const target = id.trim();
  if (!target) return null;
  try {
    const response = await fetch(`/api/catalog?type=clothing&ids=${encodeURIComponent(target)}`);
    if (!response.ok) return null;
    const data = (await response.json()) as { clothing?: CatalogClothingEntry[] };
    return data.clothing?.find(entry => entry.id === target) ?? null;
  } catch {
    return null;
  }
}
