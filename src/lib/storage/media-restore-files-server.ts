import 'server-only';

/**
 * Unpacking an archive's kept files (a Pictures backup, a Cast bundle) without ever writing over
 * other content here. The parts of one kept copy — original, its details, its small copy; the
 * face lock and its details — are decided together:
 * - another original here: the one here stays, whole ('differs');
 * - the same original here: it is the same picture. What is missing beside it is added; what is
 *   here beside it stays;
 * - nothing here, or an empty file: it is added;
 * - only a small copy here: the original comes in when that small copy was made from it, or is the
 *   archive's too (made anew where it can be). Else it stays out ('onlySmall').
 * A small copy is made from its original. Where none can be made (a film), the archive's comes in
 * as a file of its own. Whatever comes in from the archive is marked first, by `mark`.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { encodeThumbWebp } from '../gallery/thumb-encode-server';
import {
  keptFileName,
  plainDetails,
  type KeptFileName,
  type KeptFilePart,
} from './kept-file-names';

const CHUNK = 1024 * 1024;
/** Past this no still is read to make its small copy (the app keeps none as large). */
const MAX_STILL_BYTES = 80 * 1024 * 1024;
const MAX_DETAILS_BYTES = 1024 * 1024;

export type ArchiveFile = { rel: string; at: number; size: number };
/** The files of one kept copy in an archive, by what they are of it. */
export type KeptGroup = {
  /** Its original's path. */
  key: string;
  entryId: string;
  index: number;
  files: Partial<Record<KeptFilePart, ArchiveFile>>;
};

export type RestoredGroup = {
  outcome: 'added' | 'same' | 'differs' | 'onlySmall';
  /** Files written here, and files of the archive that were here already. */
  written: number;
  present: number;
  /** Its details were left out. */
  details?: true;
  /** Bytes of the original written; 0 for none. */
  original: number;
};

/** What comes in from the archive, told before it is written. Throws: it isn't written. */
export type MarkRestored = (file: {
  entryId: string;
  index: number;
  part: 'original' | 'small';
  /** No other content was here: nothing, or only what is the archive's or made from it. */
  arrived: boolean;
}) => void;

/**
 * An archive's files as kept copies, whatever order they come in, and how many have a name the app
 * doesn't use. A path given twice starts a second copy, decided after the first is in place: it
 * can't replace it.
 */
export function keptGroups(
  files: readonly ArchiveFile[],
  lock: boolean
): { groups: KeptGroup[]; unknownNames: number } {
  const groups: KeptGroup[] = [];
  const last = new Map<string, KeptGroup>();
  let unknownNames = 0;
  for (const file of files) {
    const name = keptFileName(file.rel, lock);
    if (!name) {
      unknownNames += 1;
      continue;
    }
    const { entryId, index, part } = name;
    const key = partPath(name, 'original');
    let group = last.get(key);
    if (!group || group.files[part]) {
      group = { key, entryId, index, files: {} };
      groups.push(group);
      last.set(key, group);
    }
    group.files[part] = file;
  }
  return { groups, unknownNames };
}

function partPath({ entryId, index }: Omit<KeptFileName, 'part'>, part: KeptFilePart): string {
  if (!entryId) return part === 'meta' ? 'lock.meta.json' : 'lock';
  const suffix = index ? `-${index}` : '';
  const name =
    part === 'thumb'
      ? `thumb${suffix}.webp`
      : `original${suffix}${part === 'meta' ? '.meta.json' : ''}`;
  return `${entryId}/${name}`;
}

export async function readExactly(
  handle: fs.promises.FileHandle,
  position: number,
  length: number
): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  let read = 0;
  while (read < length) {
    const { bytesRead } = await handle.read(buffer, read, length - read, position + read);
    if (bytesRead === 0) throw new Error('The backup file ends early (upload incomplete?).');
    read += bytesRead;
  }
  return buffer;
}

/** Bytes of the file here; 0: none, or an empty one. Throws when that can't be told. */
function sizeHere(target: string): number {
  try {
    const stat = fs.statSync(target);
    if (!stat.isFile()) throw new Error('something else has its name here');
    return stat.size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    throw error;
  }
}

/** Is the file here the archive's, byte for byte? */
async function sameContent(
  handle: fs.promises.FileHandle,
  file: ArchiveFile,
  target: string
): Promise<boolean> {
  if (sizeHere(target) !== file.size) return false;
  const here = await fs.promises.open(target, 'r');
  try {
    for (let done = 0; done < file.size; done += CHUNK) {
      const length = Math.min(CHUNK, file.size - done);
      const [a, b] = await Promise.all([
        readExactly(handle, file.at + done, length),
        readExactly(here, done, length),
      ]);
      if (!a.equals(b)) return false;
    }
    return true;
  } finally {
    await here.close();
  }
}

/** The small copy made from this still; null when it can't be (a film, a drawing in SVG). */
async function smallCopyOf(original: string): Promise<Buffer | null> {
  try {
    if (fs.statSync(original).size > MAX_STILL_BYTES) return null;
    const bytes = await fs.promises.readFile(original);
    const sharp = (await import('sharp')).default;
    if ((await sharp(bytes).metadata()).format === 'svg') return null;
    return await encodeThumbWebp(bytes);
  } catch {
    return null;
  }
}

/** Put one kept copy of an archive here, or leave the one here as it is. */
export async function restoreKeptGroup(
  handle: fs.promises.FileHandle,
  group: KeptGroup,
  root: string,
  mark: MarkRestored
): Promise<RestoredGroup> {
  const parts: KeptFilePart[] = group.entryId
    ? ['original', 'meta', 'thumb']
    : ['original', 'meta'];
  const target = (part: KeptFilePart) =>
    path.join(/* turbopackIgnore: true */ root, partPath(group, part));
  const sizes = () => parts.map(part => sizeHere(target(part)));
  const seen = sizes();
  const here = (part: KeptFilePart) => (seen[parts.indexOf(part)] ?? 0) > 0;
  const result: RestoredGroup = { outcome: 'same', written: 0, present: 0, original: 0 };
  // An empty file in the archive is no copy of anything.
  const files = Object.fromEntries(
    Object.entries(group.files).filter(([, file]) => file.size > 0)
  ) as KeptGroup['files'];
  let details: Uint8Array | null = null;
  if (files.meta) {
    const { at, size } = files.meta;
    details = size <= MAX_DETAILS_BYTES ? plainDetails(await readExactly(handle, at, size)) : null;
    if (!details) {
      delete files.meta;
      result.details = true;
    }
  }
  const carried = Object.keys(files) as KeptFilePart[];
  if (carried.length === 0) return result;
  // Details of no picture.
  if (!files.original && !files.thumb) return { ...result, details: true };
  const same = (part: KeptFilePart) => sameContent(handle, files[part]!, target(part));

  /** Files to write as the archive has them, and where a small copy of its own is made from. */
  const copied: KeptFilePart[] = [];
  let smallFrom: 'here' | 'archive' | null = null;
  if (here('original')) {
    if (!files.original) {
      // The archive has only a small copy: the one here, or it can't be told.
      return here('thumb') && (await same('thumb'))
        ? { ...result, present: 1 }
        : { ...result, outcome: 'differs' };
    }
    if (!(await same('original'))) return { ...result, outcome: 'differs' };
    if (files.meta && !here('meta')) copied.push('meta');
    if (files.thumb && !here('thumb')) smallFrom = 'here';
  } else if (files.original) {
    copied.push('original');
    // Details of a picture that is gone go with it.
    if (files.meta) copied.push('meta');
    if (files.thumb || here('thumb')) smallFrom = 'archive';
  } else if (here('thumb')) {
    return (await same('thumb')) ? { ...result, present: 1 } : { ...result, outcome: 'differs' };
  } else copied.push('thumb');

  const staged = new Map<KeptFilePart, string>();
  const stage = async (
    part: KeptFilePart,
    write: (out: fs.promises.FileHandle) => Promise<void>
  ) => {
    fs.mkdirSync(path.dirname(target(part)), { recursive: true });
    const temp = `${target(part)}.restore-${crypto.randomUUID()}`;
    staged.set(part, temp);
    const out = await fs.promises.open(temp, 'wx');
    try {
      await write(out);
    } finally {
      await out.close();
    }
  };
  const stageCopy = (part: KeptFilePart) =>
    stage(part, async out => {
      if (part === 'meta') return out.writeFile(details!);
      const file = files[part]!;
      for (let done = 0; done < file.size; done += CHUNK) {
        await out.writeFile(
          await readExactly(handle, file.at + done, Math.min(CHUNK, file.size - done))
        );
      }
    });
  try {
    for (const part of copied) await stageCopy(part);
    let smallIsArchives = copied.includes('thumb');
    if (smallFrom) {
      const small = await smallCopyOf(
        smallFrom === 'here' ? target('original') : staged.get('original')!
      );
      if (here('thumb')) {
        const mine = await fs.promises.readFile(target('thumb'));
        // Its own: made from it, or the archive has the same beside this original.
        const own = small?.equals(mine) || (files.thumb ? await same('thumb') : false);
        if (!own) return { ...result, outcome: 'onlySmall' };
        // None can be made (a film): the one here is the archive's own, and stays.
        if (!small) smallIsArchives = true;
        else if (!small.equals(mine)) await stage('thumb', out => out.writeFile(small));
      } else if (small) await stage('thumb', out => out.writeFile(small));
      else {
        await stageCopy('thumb');
        smallIsArchives = true;
      }
    }
    if (group.entryId && staged.size > 0) {
      const { entryId, index } = group;
      // (Details left alone here are of a file that is gone, and nobody knows which.)
      const arrived = here('original') || here('thumb') || !here('meta');
      // (Its details say what kind of file it is, so an original that gets them counts too.)
      if (staged.has('original') || staged.has('meta'))
        mark({ entryId, index, part: 'original', arrived });
      if (smallIsArchives) mark({ entryId, index, part: 'small', arrived });
    }
    // Saved here while this was read: that one stays. Nothing else runs between this and the
    // renames.
    if (sizes().some((size, at) => size !== seen[at])) return { ...result, outcome: 'differs' };
    // Cut short, the next restore finishes it: a small copy made anew goes before its original, so
    // that none is beside another's; the archive's own goes after it.
    const order: KeptFilePart[] = smallIsArchives
      ? ['original', 'meta', 'thumb']
      : ['thumb', 'meta', 'original'];
    for (const part of order) {
      const temp = staged.get(part);
      if (temp) fs.renameSync(temp, target(part));
    }
    return {
      ...result,
      outcome: staged.size ? 'added' : 'same',
      written: staged.size,
      present: carried.filter(part => here(part) && !staged.has(part)).length,
      original: staged.has('original') ? files.original!.size : 0,
    };
  } finally {
    for (const temp of staged.values()) fs.rmSync(temp, { force: true });
  }
}
