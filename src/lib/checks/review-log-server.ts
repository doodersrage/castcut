/**
 * The review log (#111, the review-set harness): with CASTCUT_REVIEW_LOG set to a file path on
 * the server, a Scene run appends one JSON line per take it files or withholds — the take's checks
 * as filed, the engine, the adult check's state, and what the checks saw that the take doesn't
 * keep (the outfit check's description on every take; a face match that couldn't run). Unset (the
 * default, and every install's), nothing is written. The log is the harness's, outside the data
 * folder's stores: nothing new is stored on takes. scripts/review-set.mts builds the set from it.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { ReviewLogLine } from './review-set';

/** The log's path, or null when the harness is off. Only an absolute path is used. */
export function reviewLogPath(
  env: Record<string, string | undefined> = process.env
): string | null {
  const value = env.CASTCUT_REVIEW_LOG?.trim();
  return value && path.isAbsolute(value) ? value : null;
}

/** One line appended. A write that fails is said in the server log and never stops the run. */
export function appendReviewLogLine(file: string, line: ReviewLogLine): boolean {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify(line)}\n`, 'utf8');
    return true;
  } catch (error) {
    console.warn(
      `[review-log] not written: ${error instanceof Error ? error.message : String(error)}`
    );
    return false;
  }
}
