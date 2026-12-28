/**
 * A film's kept copy against the page's own save, which fetches the file by its name: two films can
 * have the same name, and the file there now may be the other one. Decided by the server's own
 * record and the files' content. No answer: go on with the save.
 */
import fs from 'node:fs';
import path from 'node:path';
import { adultEntryLinks } from '../sqlite/adult-held';
import { readGalleryEntryForCheck } from '../sqlite/gallery';
import {
  keptGalleryFile,
  keptGalleryFolder,
  originalFileName,
  originalMetaFileName,
} from './kept-files';

export type FilmCopyRefusal = 'kept' | 'anothers';

export const FILM_COPY_REFUSED: Record<FilmCopyRefusal, string> = {
  kept: 'The film’s kept copy wasn’t replaced: the file with its name is a different one now.',
  anothers: 'The film wasn’t kept: the file with its name belongs to another film now.',
};

type At = { userId: string | null; entryId: string };

/** Null: no row, or one that can't be read (a held one), so it can't be told from that. */
function isFilm({ userId, entryId }: At): { film: boolean | null; row: boolean } {
  const row = readGalleryEntryForCheck(userId ?? '', entryId);
  if (adultEntryLinks(userId, entryId).film) return { film: true, row: row !== null };
  if (!row || row === 'unreadable') return { film: null, row: row !== null };
  return { film: row.derivedKind === 'film' || Boolean(row.cutRecipe), row: true };
}

/** The kept original at this place, when it has any content. */
function original(at: At, index: number): { path: string; size: number } | null {
  const kept = keptGalleryFile({ ...at, index });
  if (!kept || kept.small) return null;
  const { size } = fs.statSync(kept.path);
  return size > 0 ? { path: kept.path, size } : null;
}

function isVideo(at: At, index: number): boolean {
  try {
    const file = path.join(keptGalleryFolder(at)!, originalMetaFileName(index));
    const meta = JSON.parse(fs.readFileSync(file, 'utf8')) as { contentType?: unknown };
    return String(meta.contentType).startsWith('video/');
  } catch {
    return false;
  }
}

/** Is this content the kept copy of another film of this owner's? */
function isAnotherFilms(at: At, bytes: Buffer): boolean {
  const folder = keptGalleryFolder(at);
  if (!folder) return false;
  let ids: string[];
  try {
    ids = fs.readdirSync(path.dirname(folder));
  } catch {
    return false;
  }
  return ids.some(entryId => {
    if (entryId === at.entryId) return false;
    const file = path.join(path.dirname(folder), entryId, originalFileName(0));
    if (fs.statSync(file, { throwIfNoEntry: false })?.size !== bytes.byteLength) return false;
    const other = { userId: at.userId, entryId };
    const { film, row } = isFilm(other);
    // One deleted from the Gallery has no row: its file is free.
    if (!row || !(film ?? isVideo(other, 0))) return false;
    return fs.readFileSync(file).equals(bytes);
  });
}

/**
 * Asked before anything about the save is recorded or written. 'kept': the film has a copy with
 * other content. 'anothers': it has none, and this content is another film's. A film the server
 * can't tell from its row goes by its kept copy being a video.
 */
export function filmCopyRefusal(at: At & { index: number }, bytes: Buffer): FilmCopyRefusal | null {
  const { film } = isFilm(at);
  if (film === false) return null;
  const mine = original(at, at.index);
  if (!mine) return isAnotherFilms(at, bytes) ? 'anothers' : null;
  if (!film && !isVideo(at, at.index)) return null;
  const same = mine.size === bytes.byteLength && fs.readFileSync(mine.path).equals(bytes);
  return same ? null : 'kept';
}
