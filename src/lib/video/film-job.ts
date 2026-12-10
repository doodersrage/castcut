/**
 * The job that made a film (stage 1, item 5): the encode request exactly as the encode received
 * it — every shot with its trims, lines and narration addresses, and every option — kept with the
 * finished film, so any film can be rebuilt (re-queued) as it was made. Before, only
 * CASTCUT_DEBUG_CUT=1 wrote it (`cut-debug-<id>.json`, the same payload).
 *
 * Kept as a file beside the film (film-job-server.ts), not in a row: a job holds every shot's
 * address and can hold data: URLs (a text card, a logo), so it runs from a few kB to megabytes.
 *
 * What is left out: whose it is and the app's address (`userId`, `requestOrigin`: the server
 * fills both in when it runs a job again), and the cut recipe inside `keepAs` (already on the
 * film's Gallery entry). Nothing else: no credentials go into an encode request.
 *
 * Pure.
 */

import type { StartFilmAssembleInput } from './assemble-jobs';
import { parseFilmAssembleRequest } from './assemble-request';
import type { FilmKeepRequest } from './film-keep';

export const FILM_JOB_VERSION = 1;
/** The file's name in the film's folder (gallery-media/<owner>/<entry id>/). */
export const FILM_JOB_FILE = 'cut-job.json';
/** A job past this isn't kept (the film still is): far above any cut measured. */
export const FILM_JOB_MAX_BYTES = 64 * 1024 * 1024;

/** The job as kept: the encode's input without whose it is, where the app was, or the recipe. */
export type StoredFilmJob = Omit<StartFilmAssembleInput, 'requestOrigin' | 'userId' | 'keepAs'> & {
  keepAs?: Omit<FilmKeepRequest, 'cutRecipe'> | null;
};

export type FilmJobRecord = {
  version: typeof FILM_JOB_VERSION;
  /** When the film finished (ms). */
  at: number;
  job: StoredFilmJob;
};

/** What to keep of the encode's input. */
export function storedFilmJob(input: StartFilmAssembleInput): StoredFilmJob {
  const { requestOrigin: _origin, userId: _user, keepAs, ...rest } = input;
  const job: StoredFilmJob = { ...rest };
  if (keepAs) {
    const { cutRecipe: _recipe, ...keep } = keepAs;
    job.keepAs = keep;
  }
  // As JSON writes it: undefined fields go, so a record read back is equal to the one written.
  return JSON.parse(JSON.stringify(job)) as StoredFilmJob;
}

export function filmJobRecord(input: StartFilmAssembleInput, at: number): FilmJobRecord {
  return { version: FILM_JOB_VERSION, at, job: storedFilmJob(input) };
}

/** The job as its file holds it; null when it is too large to keep. */
export function filmJobText(input: StartFilmAssembleInput, at: number): string | null {
  const text = JSON.stringify(filmJobRecord(input, at));
  return new TextEncoder().encode(text).byteLength > FILM_JOB_MAX_BYTES ? null : text;
}

/**
 * A kept record, read back through the encode request's own checks (assemble-request.ts): null
 * when it isn't one (another version, no shots, not an object).
 */
export function normalizeFilmJobRecord(raw: unknown): FilmJobRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  if (value.version !== FILM_JOB_VERSION) return null;
  if (!value.job || typeof value.job !== 'object' || Array.isArray(value.job)) return null;
  const parsed = parseFilmAssembleRequest(value.job as Record<string, unknown>, {});
  if (!parsed) return null;
  const at = typeof value.at === 'number' && Number.isFinite(value.at) ? value.at : 0;
  return { version: FILM_JOB_VERSION, at, job: storedFilmJob(parsed) };
}

/**
 * The encode request to make the film again: the job as kept, for this user at this address, and
 * not kept on the Cast a second time under the first film's entry (it goes to Cut's render queue).
 */
export function filmJobToRebuild(
  record: FilmJobRecord,
  context: { requestOrigin?: string; userId?: string | null }
): StartFilmAssembleInput {
  const { keepAs: _keepAs, ...job } = record.job;
  return {
    ...job,
    keepAs: null,
    requestOrigin: context.requestOrigin,
    userId: context.userId ?? null,
  };
}
