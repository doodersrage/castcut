/**
 * The names the app's own kept files are marked under (`adult-own-check:`, `adult-full-check:` in
 * sqlite/adult-held.ts): by whose they are, their entry, which of its pictures, and whether it is
 * the original or the small copy. Never by the file's extension or the letters' case, which a
 * restore or another disk can change; so these are not the names a check is recorded under
 * (kept-media-address.ts keptFileRef).
 */
import { adultFileKey } from '../gallery/adult-check';
import { mediaOwner } from '../gallery/kept-files';

export type KeptPart = 'original' | 'small';

const markKey = (owner: string, entryId: string, filename: string): string =>
  adultFileKey({
    filename,
    subfolder: `kept-mark/${owner}/${entryId.trim().toLowerCase()}`,
    type: 'kept',
  })!;

/** One kept file's name for its marks. */
export function keptFileMarkKey(
  owner: string | null | undefined,
  entryId: string,
  index: number,
  part: KeptPart
): string {
  // By the folder it is kept in.
  const id = mediaOwner(owner);
  return markKey(id === '_global' ? id : `u-${id}`, entryId, `${part}-${index}`);
}

/**
 * The name for a file that came where no other content was kept (a restore). Not a file's key: none
 * starts like this, so nothing a page sends, and no list of files, can name it.
 */
export const keptArrivalMarkKey = (...of: Parameters<typeof keptFileMarkKey>): string =>
  `arrived:${keptFileMarkKey(...of)}`;

/** Both names of one kept file: as one with new content, and as one that came. */
export const keptFileMarkKeys = (...of: Parameters<typeof keptFileMarkKey>): [string, string] => [
  keptFileMarkKey(...of),
  keptArrivalMarkKey(...of),
];

/** An entry's own, whoever has it: what was made from it asks by its id alone. */
export function entryMarkKey(entryId: string): string {
  return markKey('*', entryId, 'entry');
}
