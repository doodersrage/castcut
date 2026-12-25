import 'server-only';

/**
 * The job that made a film, kept beside it (film-job.ts): a film kept on its Cast has it in its
 * Gallery folder (`gallery-media/<owner>/<entry id>/cut-job.json`, removed with the entry). Never
 * fails the film: a job that can't be written is said in the log and left out.
 */

import { FILM_JOB_FILE, filmJobText, normalizeFilmJobRecord, type FilmJobRecord } from './film-job';
import type { StartFilmAssembleInput } from './assemble-jobs';

/** Keep the job in the film's Gallery folder; its path under the data folder, or null. */
export async function keepFilmJobWithEntry(input: {
  userId: string | null;
  entryId: string;
  job: StartFilmAssembleInput;
  at: number;
}): Promise<string | null> {
  try {
    const text = filmJobText(input.job, input.at);
    if (!text) {
      console.warn(`The job for film ${input.entryId} is too large to keep.`);
      return null;
    }
    const { persistGalleryEntrySideFile } = await import('../gallery/media-store');
    return persistGalleryEntrySideFile({
      userId: input.userId,
      entryId: input.entryId,
      name: FILM_JOB_FILE,
      text,
    }).relativePath;
  } catch (error) {
    console.warn(`Could not keep the job for film ${input.entryId}:`, error);
    return null;
  }
}

/** The job kept with a film on the Cast; null for a film without one (made before, or none). */
export async function readFilmJobOfEntry(input: {
  userId: string | null;
  entryId: string;
}): Promise<FilmJobRecord | null> {
  const { readGalleryEntrySideFile } = await import('../gallery/media-store');
  const text = readGalleryEntrySideFile({
    userId: input.userId,
    entryId: input.entryId,
    name: FILM_JOB_FILE,
  });
  if (!text) return null;
  try {
    return normalizeFilmJobRecord(JSON.parse(text));
  } catch {
    return null;
  }
}
