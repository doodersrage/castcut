/**
 * A take's kept copy against the page's own save, which fetches the file by its name: ComfyUI can
 * have used the name again (its output folder was emptied, two films share one), and the file there
 * now is another one. Decided by the server's own record and the files' content. No answer: go on
 * with the save.
 */
import fs from 'node:fs';
import path from 'node:path';
import { adultEntryLinks } from '../sqlite/adult-held';
import { readGalleryEntryForCheck } from '../sqlite/gallery';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';
import {
  keptGalleryFile,
  keptGalleryFolder,
  originalFileName,
  originalMetaFileName,
} from './kept-files';
import { sanitizeGalleryUploadFilename } from './upload-filename';

/** 'film' and 'take': its copy stays. 'anothers': a film with no copy. 'later': ask again. */
export type CopyRefusal = 'film' | 'take' | 'anothers' | 'later';

export const COPY_REFUSED: Record<CopyRefusal, string> = {
  film: 'The film’s kept copy wasn’t replaced: the file with its name is a different one now.',
  anothers: 'The film wasn’t kept: the file with its name belongs to another film now.',
  take: 'The take’s kept copy wasn’t replaced: the file with its name is a different one now.',
  later: 'The take has a copy of another file. The server doesn’t know of this one yet.',
};

type At = { userId: string | null; entryId: string };

/** Null: no row, or one that can't be read (a held one), so it can't be told from that. */
function isFilm({ userId, entryId }: At): {
  film: boolean | null;
  /** 'unreadable': a held one, or one that won't decode. */
  row: ComfyGalleryEntry | 'unreadable' | null;
} {
  const row = readGalleryEntryForCheck(userId ?? '', entryId);
  if (adultEntryLinks(userId, entryId).film) return { film: true, row };
  if (!row || row === 'unreadable') return { film: null, row };
  return { film: row.derivedKind === 'film' || Boolean(row.cutRecipe), row };
}

/** The kept original at this place, when it has any content. */
function original(at: At, index: number): { path: string; size: number } | null {
  const kept = keptGalleryFile({ ...at, index });
  if (!kept || kept.small) return null;
  const { size } = fs.statSync(kept.path);
  return size > 0 ? { path: kept.path, size } : null;
}

/** What is written beside a kept original: its type, and the name of the file it was made from. */
function noteOf(at: At, index: number): { video: boolean; filename: string } {
  try {
    const file = path.join(keptGalleryFolder(at)!, originalMetaFileName(index));
    const meta = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    const filename = typeof meta.filename === 'string' ? meta.filename.trim() : '';
    return {
      video: String(meta.contentType).startsWith('video/'),
      // The name written for a file that had none.
      filename: filename === 'upload.png' ? '' : filename,
    };
  } catch {
    return { video: false, filename: '' };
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
    if (!row || !(film ?? noteOf(other, 0).video)) return false;
    return fs.readFileSync(file).equals(bytes);
  });
}

/**
 * Asked before anything about the save is recorded or written. A film that has a copy with other
 * content keeps it, whatever the file is called; one with no copy isn't kept with another film's
 * content. A take keeps its copy too, unless its own row names a different file now than the one
 * the copy was made from. An entry the server can't read the row of counts as a film when its copy
 * is a video.
 */
export function keptCopyRefusal(
  at: At & { index: number; filename: string },
  bytes: Buffer
): CopyRefusal | null {
  const { film, row } = isFilm(at);
  const mine = original(at, at.index);
  if (!mine) return film !== false && isAnotherFilms(at, bytes) ? 'anothers' : null;
  if (mine.size === bytes.byteLength && fs.readFileSync(mine.path).equals(bytes)) return null;
  const note = noteOf(at, at.index);
  if (film ?? note.video) return 'film';
  const isNewFile =
    note.filename &&
    note.filename !== at.filename &&
    // An import's row has its file's name with other characters.
    sanitizeGalleryUploadFilename(note.filename) !== at.filename;
  if (!isNewFile) return 'take';
  const named = row && row !== 'unreadable' ? row.images?.[at.index]?.filename : undefined;
  return named?.trim() === at.filename ? null : 'later';
}
