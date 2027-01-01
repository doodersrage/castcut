import { castcutKindLabel } from './nodes-setup';

export const PAGE_RUN_FALLBACKS_TIMEOUT_MS = 2_000;

/**
 * Race a promise against a timeout, returning `null` if it doesn't settle in time.
 */
export function withinFallbackTimeout<T>(
  promise: Promise<T>,
  timeoutMs = PAGE_RUN_FALLBACKS_TIMEOUT_MS
): Promise<T | null> {
  return new Promise(resolve => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(null);
    }, timeoutMs);
    promise.then(
      value => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(null);
      }
    );
  });
}

/**
 * Read the server's per-process Castcut node fallback counts (`appFallbacks`) from
 * `/api/comfyui/castcut-nodes?counts=1`. Returns `null` when the status cannot be read
 * or does not respond within `timeoutMs`.
 */
export async function readCastcutFallbackSnapshot(
  fetcher: typeof fetch = fetch,
  timeoutMs = PAGE_RUN_FALLBACKS_TIMEOUT_MS
): Promise<Record<string, number> | null> {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const doFetch = async (): Promise<Record<string, number> | null> => {
    try {
      const response = await fetcher('/api/comfyui/castcut-nodes?counts=1', {
        cache: 'no-store',
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (!response.ok) return null;
      const data = (await response.json()) as { appFallbacks?: unknown };
      if (!data || typeof data !== 'object' || !data.appFallbacks) return null;
      const raw = data.appFallbacks;
      if (typeof raw !== 'object' || Array.isArray(raw)) return null;
      const out: Record<string, number> = {};
      for (const [kind, value] of Object.entries(raw as Record<string, unknown>)) {
        if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
          out[kind] = value;
        }
      }
      return out;
    } catch {
      return null;
    }
  };
  const timer = setTimeout(() => controller?.abort(), timeoutMs);
  try {
    return await withinFallbackTimeout(doFetch(), timeoutMs);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Compare fallback counts taken at the start and end of a page-rendered run (#606).
 * Returns a single human-readable line for "What it did", or `null` when nothing fell back.
 */
export function describePageRunFallbacks(
  before: Record<string, number> | null,
  after: Record<string, number> | null
): string | null {
  if (!before || !after) {
    return 'Castcut node fallback counts could not be read for this run.';
  }
  const deltas: Array<[string, number]> = [];
  let total = 0;
  for (const [kind, count] of Object.entries(after)) {
    const delta = count - (before[kind] ?? 0);
    if (delta > 0) {
      deltas.push([kind, delta]);
      total += delta;
    }
  }
  if (total === 0) return null;
  deltas.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const parts = deltas.map(([kind, delta]) => `${castcutKindLabel(kind)} ${delta}`).join(', ');
  const times = total === 1 ? '1 time' : `${total} times`;
  return `While this run was going, Castcut nodes fell back to the queue ${times} (${parts}) — Settings → Castcut nodes shows why.`;
}
