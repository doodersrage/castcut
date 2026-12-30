/**
 * What rating a still's scene had when its job was queued, kept with the graph it was sent with
 * (submitted-graphs.ts): one kv row per job, written and pruned with that graph. The server takes
 * only its own fixed list; no storage namespace carries these keys, so a page can't write them.
 *
 * One more row, written once, says from when ratings are kept: a job from before it is "earlier"
 * and is judged as it was then; a later one with no rating is not (an older version of the app
 * queued it, or whoever queued it named none).
 */
import { decodeJson, encodeJson, getStudioDb } from './studio-db';

export const JOB_RATING_KEY = 'adult-job-rating';
export const JOB_RATING_SINCE_KEY = 'adult-job-rating-since';
const SCOPE = 'global';
const JOB_ID = /^[A-Za-z0-9_.:-]{1,200}$/;

/** A Story rating (RoleplayContentId) or a Short mood (DayMood). */
const SCENE_RATINGS = [
  'clean',
  'pg13',
  'suggestive',
  'sultry',
  'explicit',
  'raunchy',
  'everyday',
  'sport',
  'vacation',
  'intimate',
] as const;
export type SceneRating = (typeof SCENE_RATINGS)[number];

/** Ratings whose scenes may show nudity. */
const UNDRESSED: ReadonlySet<string> = new Set(['sultry', 'explicit', 'raunchy', 'intimate']);

/** A claimed rating, when it is one the server knows; anything else is none. */
export function sceneRatingOf(value: unknown): SceneRating | null {
  return typeof value === 'string' && (SCENE_RATINGS as readonly string[]).includes(value)
    ? (value as SceneRating)
    : null;
}

export function ratingAllowsNudity(rating: SceneRating): boolean {
  return UNDRESSED.has(rating);
}

/** What is known: a rating; 'earlier' (judged as before ratings were kept); 'none'. */
export type JobRating = SceneRating | 'earlier' | 'none';

/**
 * The row as stored: `r` the rating, or `e` a plain repeat of an earlier job. `n`: its scene now, or
 * a job it repeats, may show nudity, though `r` doesn't say so.
 */
type JobRatingRow = { r?: unknown; e?: unknown; n?: unknown };

function readRow(key: string): { value: unknown } | null {
  const row = getStudioDb()
    .prepare('SELECT json FROM kv WHERE scope = ? AND key = ?')
    .get(SCOPE, key) as { json?: unknown } | undefined;
  if (!row) return null;
  try {
    return { value: typeof row.json === 'string' ? decodeJson<unknown>(row.json) : null };
  } catch {
    return { value: null };
  }
}

/** A job's rating; `createdAt`: when its graph was kept. Throws when the store can't be read. */
export function readJobRating(promptId: string, createdAt: number): JobRating {
  const id = promptId.trim();
  if (!JOB_ID.test(id)) return 'none';
  const own = readRow(`${JOB_RATING_KEY}:${id}`);
  if (own) {
    const row = own.value as JobRatingRow | null;
    return sceneRatingOf(row?.r) ?? (row?.e === 1 ? 'earlier' : 'none');
  }
  const since = readRow(JOB_RATING_SINCE_KEY);
  if (!since) return 'earlier';
  const at = (since.value as { at?: unknown } | null)?.at;
  // A start that can't be read: no job is taken for an earlier one.
  return typeof at === 'number' && createdAt < at ? 'earlier' : 'none';
}

/** Could this job, or one it repeats, show nudity by its rating? Throws as readJobRating does. */
export function jobMayShowNudity(promptId: string, rating: JobRating): boolean {
  if (rating !== 'none' && rating !== 'earlier' && ratingAllowsNudity(rating)) return true;
  const id = promptId.trim();
  if (!JOB_ID.test(id)) return false;
  return (readRow(`${JOB_RATING_KEY}:${id}`)?.value as JobRatingRow | null | undefined)?.n === 1;
}

/** The start of keeping ratings: the first job queued with them. Never written over. */
export function noteJobRatingsKept(now: number): void {
  getStudioDb()
    .prepare('INSERT OR IGNORE INTO kv (scope, key, json, updated_at) VALUES (?, ?, ?, ?)')
    .run(SCOPE, JOB_RATING_SINCE_KEY, encodeJson({ at: now }), now);
}

/**
 * Keep a job's rating, and whether it or a job it repeats may show nudity (neither: no row). Call
 * it in the transaction that keeps the graph.
 */
export function writeJobRating(
  promptId: string,
  rating: JobRating,
  now: number,
  mayShowNudity = false
): void {
  if (!JOB_ID.test(promptId)) return;
  const db = getStudioDb();
  const key = `${JOB_RATING_KEY}:${promptId}`;
  if (rating === 'none' && !mayShowNudity) {
    db.prepare('DELETE FROM kv WHERE scope = ? AND key = ?').run(SCOPE, key);
    return;
  }
  const row: JobRatingRow =
    rating === 'none' ? {} : rating === 'earlier' ? { e: 1 } : { r: rating };
  // (A rating that allows nudity says it itself.)
  if (mayShowNudity && !('r' in row && ratingAllowsNudity(rating as SceneRating))) row.n = 1;
  db.prepare('INSERT OR REPLACE INTO kv (scope, key, json, updated_at) VALUES (?, ?, ?, ?)').run(
    SCOPE,
    key,
    encodeJson(row),
    now
  );
}

/** The ratings of the graphs about to be pruned (all but the newest `limit`). */
export function pruneJobRatings(limit: number): void {
  getStudioDb()
    .prepare(
      `DELETE FROM kv WHERE scope = ? AND key IN (
         SELECT ? || prompt_id FROM submitted_graphs ORDER BY created_at DESC LIMIT -1 OFFSET ?
       )`
    )
    .run(SCOPE, `${JOB_RATING_KEY}:`, limit);
}
