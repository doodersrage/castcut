import { castcutKindLabel } from './nodes-setup';

/**
 * Read the server's per-process Castcut node fallback counts (`appFallbacks`) from
 * `/api/comfyui/castcut-nodes`. Returns `null` when the status cannot be read.
 */
export async function readCastcutFallbackSnapshot(
  fetcher: typeof fetch = fetch
): Promise<Record<string, number> | null> {
  try {
    const response = await fetcher('/api/comfyui/castcut-nodes', { cache: 'no-store' });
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
