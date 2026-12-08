/**
 * A take's made-from record as stored (stale takes, take-made-from.ts): its type and normalisers,
 * with no imports, so the Day planner (a still's fields) and Scenes (a take's) can read it.
 */

/**
 * The groups of a shot a still is made from, in the order a mark names them. The line is not one:
 * the still prompt never reads it — the clip says it (clipLineHash, take-made-from.ts).
 */
export const TAKE_GROUPS = [
  'beat',
  'place',
  'pose',
  'people',
  'kit',
  'clothes',
  'mood',
  'weather',
  'light',
  'side',
  'other',
] as const;

export type TakeGroup = (typeof TAKE_GROUPS)[number];

/** The version of the grouping: a record of another version reads as unknown, never marked. */
export const TAKE_MADE_FROM_VERSION = 1;

/**
 * What a take was made from: one short hash per group of its shot as queued (after a run's or the
 * page's fills — the beat drawn, the kit picked, the side set — the shot as it was rendered).
 * A group missing from a record is unknown for that take. `side` is recorded only when a side was
 * set.
 */
export type TakeMadeFrom = { v: typeof TAKE_MADE_FROM_VERSION } & Partial<
  Record<TakeGroup, string>
>;

const HASH_RE = /^[0-9a-z]{1,24}$/;

/** A stored made-from record read back; undefined (unknown) when it isn't one of this version. */
export function normalizeTakeMadeFrom(raw: unknown): TakeMadeFrom | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  if (record.v !== TAKE_MADE_FROM_VERSION) return undefined;
  const out: TakeMadeFrom = { v: TAKE_MADE_FROM_VERSION };
  for (const group of TAKE_GROUPS) {
    const value = record[group];
    if (typeof value === 'string' && HASH_RE.test(value)) out[group] = value;
  }
  return Object.keys(out).length > 1 ? out : undefined;
}

/** A stored clip-line hash read back; undefined (unknown) when it isn't one. */
export function normalizeClipLineHash(raw: unknown): string | undefined {
  return typeof raw === 'string' && HASH_RE.test(raw) ? raw : undefined;
}
