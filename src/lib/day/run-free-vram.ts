/**
 * Settings → Free VRAM after Max on a server run (audit B9): how often the run freed ComfyUI's
 * memory after a Max take or clip, and how often it didn't and why — said in What it did, never
 * silent. Pure; client and server.
 */

/** Why a free after Max was skipped, or that it was done. */
export type FreeVramOutcome =
  'freed' | 'busy' | 'unreadable' | 'not-configured' | 'not-allowed' | 'failed';

/** The run's counts (absent: Free VRAM after Max never came up on this run). */
export type RunFreeVram = Partial<Record<FreeVramOutcome, number>>;

const OUTCOMES: readonly FreeVramOutcome[] = [
  'freed',
  'busy',
  'unreadable',
  'not-configured',
  'not-allowed',
  'failed',
];

/** One more of this outcome. */
export function withFreeVramOutcome(
  counts: RunFreeVram | undefined,
  outcome: FreeVramOutcome
): RunFreeVram {
  return { ...(counts ?? {}), [outcome]: (counts?.[outcome] ?? 0) + 1 };
}

/** A stored copy, kept only as whole non-negative counts; null when there is nothing to say. */
export function normalizeRunFreeVram(raw: unknown): RunFreeVram | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out: RunFreeVram = {};
  for (const key of OUTCOMES) {
    const value = (raw as Record<string, unknown>)[key];
    if (typeof value === 'number' && Number.isFinite(value) && value >= 1) {
      out[key] = Math.round(value);
    }
  }
  return Object.keys(out).length ? out : null;
}

const SKIP_WHY: Record<Exclude<FreeVramOutcome, 'freed'>, string> = {
  busy: 'ComfyUI busy',
  unreadable: "ComfyUI's queue could not be read",
  'not-configured': 'not the configured ComfyUI',
  'not-allowed': 'not allowed for this account',
  failed: 'ComfyUI did not free it',
};

/**
 * Said in What it did, or '' when the setting never came up: e.g. "Free VRAM after Max: freed 2,
 * skipped 3 (ComfyUI busy), 1 (not allowed for this account)."
 */
export function freeVramLine(counts: RunFreeVram | undefined): string {
  const freed = counts?.freed ?? 0;
  const skips = (Object.keys(SKIP_WHY) as Array<keyof typeof SKIP_WHY>)
    .filter(key => (counts?.[key] ?? 0) > 0)
    .map(key => `${counts![key]} (${SKIP_WHY[key]})`);
  if (!freed && !skips.length) return '';
  return `Free VRAM after Max: freed ${freed}${skips.length ? `, skipped ${skips.join(', ')}` : ''}.`;
}
