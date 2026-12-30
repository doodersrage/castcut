/**
 * The app's own kept files when their content changes, or they get another entry: the
 * marks that have the new content checked by itself (kept-file-marks-server.ts), written before the
 * file is. A mark whose file then never came costs one check.
 */
import fs from 'node:fs';
import { keptGalleryFile, keptGalleryFileIndexes } from '../gallery/kept-files';
import { encodeThumbWebp } from '../gallery/thumb-encode-server';
import {
  adultFileKeyNeedsFullCheck,
  adultFileKeyNeedsOwnCheck,
  fileCheckMarksAt,
  markKeptFileContent,
} from '../sqlite/adult-held';
import {
  keptArrivalMarkKey,
  keptFileMarkKey,
  keptFileMarkKeys,
  type KeptPart,
} from './kept-file-marks-server';
import { takesNeed } from './untraced-file-check-server';

type Kept = { owner: string | null | undefined; entryId: string; index: number; part: KeptPart };

/** This kept file is about to be another one. Throws when that can't be recorded: don't write it. */
export function markNewContent({ owner, entryId, index, part }: Kept): void {
  const full = takesNeed([entryId]).get(entryId)?.full !== false;
  markKeptFileContent(owner, keptFileMarkKey(owner, entryId, index, part), full);
}

/** This file is about to come where no other content was kept. Throws as markNewContent does. */
export function markArrived({ owner, entryId, index, part }: Kept): void {
  const full = takesNeed([entryId]).get(entryId)?.full !== false;
  markKeptFileContent(owner, keptArrivalMarkKey(owner, entryId, index, part), full);
}

/**
 * For a save of an original. One with another content is kept: markNewContent. Only a small copy is:
 * that too, unless it is the one the app makes of these bytes (markArrived). The same one, or
 * nothing: no mark.
 */
export async function markIfNewContent(at: Omit<Kept, 'part'>, bytes: Buffer): Promise<void> {
  const kept = keptGalleryFile({
    userId: at.owner?.trim() || null,
    entryId: at.entryId,
    index: at.index,
  });
  if (!kept) return;
  const isKept = (one: Uint8Array) =>
    fs.statSync(kept.path).size === one.byteLength && fs.readFileSync(kept.path).equals(one);
  if (kept.small) {
    const small = await encodeThumbWebp(bytes).catch(() => null);
    (small && isKept(small) ? markArrived : markNewContent)({ ...at, part: 'original' });
  } else if (!isKept(bytes)) markNewContent({ ...at, part: 'original' });
}

const partsOf = (owner: string | null | undefined, entryId: string) => {
  const kept = keptGalleryFileIndexes({ userId: owner?.trim() || null, entryId });
  return [
    ...kept.originals.map(index => ({ index, part: 'original' as const })),
    ...kept.thumbs.map(index => ({ index, part: 'small' as const })),
  ];
};

/** An entry's kept files are about to be copied for another: that one's get the marks these have. */
export function copyKeptFileMarks(
  owner: string | null | undefined,
  from: string,
  to: string
): void {
  for (const { index, part } of partsOf(owner, from)) {
    const names = keptFileMarkKeys(owner, to, index, part);
    for (const [at, key] of keptFileMarkKeys(owner, from, index, part).entries()) {
      const full = adultFileKeyNeedsFullCheck(key);
      if (full || adultFileKeyNeedsOwnCheck(key)) markKeptFileContent(owner, names[at]!, full);
    }
  }
}

/**
 * Which of an entry's kept files have new content, since when, and which file each is now: '' for
 * none. For an answer kept a while about what its files are. Throws when it can't be read.
 */
export function keptContentStamp(owner: string | null | undefined, entryId: string): string {
  const parts = partsOf(owner, entryId);
  const marks = fileCheckMarksAt(
    parts.flatMap(({ index, part }) => keptFileMarkKeys(owner, entryId, index, part))
  );
  if (!marks.replaceAll('|', '')) return '';
  const files = parts.map(({ index }) => {
    const kept = keptGalleryFile({ userId: owner?.trim() || null, entryId, index });
    const file = kept ? fs.statSync(kept.path) : null;
    return file ? `${file.size}:${file.mtimeMs}:${file.ino}` : '';
  });
  return `${marks}#${files.join('|')}`;
}
