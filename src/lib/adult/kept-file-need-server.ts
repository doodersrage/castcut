/**
 * What a kept file with no Gallery row needs before it leaves. The Gallery's list of deleted takes
 * can be full, so a file whose row is gone can't be told from one that never had a row: it gets the
 * full check, about skin too unless a job on record says otherwise. Not one the app itself keeps
 * without a row (files-without-a-row.ts), while nothing says that this one is something else: one
 * made from a picture still follows that; one that is a copy of a ComfyUI file is a take. Saved
 * again, it is still the app's own: the picture check reads the content it has now.
 * Asked again each time: a row that comes later speaks for its files, and nothing is stored here.
 */
import { adultFileKey } from '../gallery/adult-check';
import { isOwnFileWithoutRow } from '../gallery/files-without-a-row';
import { keptGalleryFile, keptGalleryFileIndexes } from '../gallery/kept-files';
import {
  adultFileKeyNeedsFullCheck,
  adultFileKeyNeedsOwnCheck,
  adultKeptCopySources,
} from '../sqlite/adult-held';
import { getStudioDb } from '../sqlite/studio-db';
import {
  entryMarkKey,
  keptArrivalMarkKey,
  keptFileMarkKey,
  keptFileMarkKeys,
  type KeptPart,
} from './kept-file-marks-server';
import { keptFileRef } from './kept-media-address';
import {
  filmFileNeedOf,
  keptCopyFullCheck,
  stillNeedOf,
  takesNeed,
} from './untraced-file-check-server';

const NAME_ENDINGS = ['', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.mp4', '.webm', '.mov'];

/** The files an entry's kept copies were linked to as copies of, not those by their own name. */
function copiedFrom(owner: string, entryId: string): string[] {
  const linked = adultKeptCopySources(owner, entryId).filter(key => key.startsWith('f:'));
  if (linked.length === 0) return [];
  const at = { userId: owner || null, entryId };
  const { originals, thumbs } = keptGalleryFileIndexes(at);
  const own = new Set(
    [...new Set([...originals, ...thumbs])].flatMap(index =>
      [...NAME_ENDINGS, keptGalleryFile({ ...at, index })?.filename ?? '', null].map(name =>
        adultFileKey(keptFileRef(owner, entryId, index, name))
      )
    )
  );
  return linked.filter(key => !own.has(key));
}

const deleted = (owner: string, entryId: string): boolean =>
  getStudioDb()
    .prepare("SELECT 1 FROM gallery_deleted_ids WHERE id = ? AND owner IN (?, '')")
    .get(entryId, owner) !== undefined;

/** For an entry with no Gallery row (the caller looked). Never throws: not known is yes. */
export function needWithoutRow(
  owner: string,
  entryId: string,
  index: number
): { full: boolean; bare: boolean } {
  try {
    const sources = keptCopyFullCheck(entryId);
    const from = copiedFrom(owner, entryId);
    const marks = [
      ...keptFileMarkKeys(owner, entryId, index, 'original'),
      ...keptFileMarkKeys(owner, entryId, index, 'small'),
    ];
    if (
      isOwnFileWithoutRow(entryId) &&
      from.length === 0 &&
      !deleted(owner, entryId) &&
      !adultFileKeyNeedsFullCheck(entryMarkKey(entryId)) &&
      // (Marked for the full check, but what it was made from asks for that itself: skin as that says.)
      (sources.full || !marks.some(adultFileKeyNeedsFullCheck))
    )
      return sources;
    const told = from.flatMap(key => filmFileNeedOf(key).skin ?? []);
    return { full: true, bare: sources.bare || told.length === 0 || told.includes(true) };
  } catch {
    return { full: true, bare: true };
  }
}

/** Does a job on record, a Gallery row or a link say that this file is asked about skin? */
const skinCalledFor = (fileKey: string, ofClip = false): boolean =>
  stillNeedOf(fileKey)[ofClip ? 'bare' : 'skin'] || filmFileNeedOf(fileKey).mustStayClothed;

/**
 * What a kept file with new content needs before it leaves, for an entry that has a Gallery
 * row: a check of its own, whatever was told of the file before it; the full one when its mark, its
 * row, its shots or what it was made from ask for that. Null: it isn't marked. Read again each time.
 * One that only came where nothing else was (markArrived) is asked about skin when a job on record or
 * a link calls for that; one with new content also when nothing is known.
 * Never throws: not known is yes.
 */
export function needOfContent(
  owner: string,
  entryId: string,
  index: number,
  part: KeptPart,
  /** Is it the small copy of a clip? It is then asked about as that. */
  ofClip: () => boolean = () => false
): { full: boolean; bare: boolean } | null {
  const [renewed, arrived] = [keptFileMarkKey, keptArrivalMarkKey].map(name => {
    const key = name(owner, entryId, index, part);
    const full = adultFileKeyNeedsFullCheck(key);
    return full || adultFileKeyNeedsOwnCheck(key) ? { full } : null;
  });
  if (!renewed && !arrived) return null;
  try {
    const sources = keptCopyFullCheck(entryId);
    const take = takesNeed([entryId]).get(entryId);
    const files = [...(take?.files ?? []), ...(take?.shots ?? [])];
    const told = files.flatMap(each => filmFileNeedOf(each).skin ?? []);
    return {
      full:
        renewed?.full === true || arrived?.full === true || sources.full || take?.full !== false,
      bare:
        sources.bare ||
        (renewed
          ? told.length === 0 || told.includes(true)
          : files.some(key => skinCalledFor(key, ofClip()))),
    };
  } catch {
    return { full: true, bare: true };
  }
}
