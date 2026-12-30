/**
 * Where the app's own copies of an entry's outputs are kept (media-store.ts reads and writes them):
 * their folder, their names, and which are there. No file is read whole here.
 */
import fs from 'node:fs';
import path from 'node:path';
import { resolvePromptDataDir } from '../prompt/data-paths';
import { isServerStorageEnabled } from '../storage/server-storage';

const SAFE_ID = /^[A-Za-z0-9._-]{1,128}$/;
// "." and ".." are otherwise valid under SAFE_ID's character class, and both are
// real path segments (path.join(dataRoot(), 'gallery-media', owner, '..') walks up
// a directory), so they must be rejected explicitly rather than relying on the
// character-class alone.
const DOT_SEGMENTS = new Set(['.', '..']);

/** Bound on per-entry image index — generous for any realistic batch, cheap to validate. */
const MAX_MEDIA_INDEX = 63;

function isSafeId(value: string): boolean {
  return SAFE_ID.test(value) && !DOT_SEGMENTS.has(value);
}

export function mediaOwner(userId?: string | null): string {
  const raw = userId?.trim() || '_global';
  return isSafeId(raw) ? raw : '_global';
}

export function assertSafeId(id: string, label: string): string {
  const trimmed = id.trim();
  if (!isSafeId(trimmed)) {
    throw new Error(`Invalid ${label}.`);
  }
  return trimmed;
}

/** Normalizes an optional per-entry image index — defaults to 0 (the primary output). */
export function safeIndex(index?: number | null): number {
  if (index == null) {
    return 0;
  }
  if (!Number.isInteger(index) || index < 0 || index > MAX_MEDIA_INDEX) {
    throw new Error(`Invalid media index.`);
  }
  return index;
}

function dataRoot(): string {
  return resolvePromptDataDir();
}

export function thumbDir(owner: string, entryId: string): string {
  return path.join(/* turbopackIgnore: true */ dataRoot(), 'gallery-media', owner, entryId);
}

/**
 * Filenames for index 0 stay the original flat names (`thumb.webp`,
 * `original`, `original.meta.json`) so existing single-image entries need no
 * migration. Index 1+ (multi-image batches) get an `-{index}` suffix in the
 * same entry directory.
 */
export function thumbFileName(index: number): string {
  return index === 0 ? 'thumb.webp' : `thumb-${index}.webp`;
}
export function originalFileName(index: number): string {
  return index === 0 ? 'original' : `original-${index}`;
}
export function originalMetaFileName(index: number): string {
  return index === 0 ? 'original.meta.json' : `original-${index}.meta.json`;
}

/** What is kept beside an original: its type and its name (none: nothing readable there). */
export function originalDetails(
  dir: string,
  index: number
): { contentType?: string; filename?: string } {
  try {
    const meta = JSON.parse(
      fs.readFileSync(path.join(dir, originalMetaFileName(index)), 'utf8')
    ) as { contentType?: unknown; filename?: unknown } | null;
    const text = (value: unknown) => (typeof value === 'string' && value.trim()) || undefined;
    return { contentType: text(meta?.contentType), filename: text(meta?.filename) };
  } catch {
    return {};
  }
}

/** The folder an entry's kept files are in. Null: no name for a folder. */
export function keptGalleryFolder(input: {
  userId?: string | null;
  entryId: string;
}): string | null {
  const entryId = input.entryId.trim();
  return isSafeId(entryId) ? thumbDir(mediaOwner(input.userId), entryId) : null;
}

/** An entry's kept original (else its small copy) without its bytes: where it is, and its name. */
export function keptGalleryFile(input: {
  userId?: string | null;
  entryId: string;
  index?: number;
}): { path: string; small: boolean; filename?: string } | null {
  if (!isServerStorageEnabled() || !isSafeId(input.entryId.trim())) return null;
  const index = safeIndex(input.index);
  const dir = thumbDir(mediaOwner(input.userId), input.entryId.trim());
  const original = path.join(dir, originalFileName(index));
  if (!fs.existsSync(original)) {
    const thumb = path.join(dir, thumbFileName(index));
    return fs.existsSync(thumb) ? { path: thumb, small: true } : null;
  }
  const { filename } = originalDetails(dir, index);
  return { path: original, small: false, ...(filename ? { filename } : {}) };
}

/** Which of an entry's outputs have a kept file here: its originals, and its small copies. */
export function keptGalleryFileIndexes(input: { userId?: string | null; entryId: string }): {
  originals: number[];
  thumbs: number[];
} {
  const kept = { originals: [] as number[], thumbs: [] as number[] };
  if (!isServerStorageEnabled() || !isSafeId(input.entryId.trim())) return kept;
  let names: string[];
  try {
    names = fs.readdirSync(thumbDir(mediaOwner(input.userId), input.entryId.trim()));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return kept;
    throw error;
  }
  for (const name of names) {
    const match = /^(?:(original)(?:-(\d+))?|thumb(?:-(\d+))?\.webp)$/.exec(name);
    if (match) kept[match[1] ? 'originals' : 'thumbs'].push(Number(match[2] ?? match[3] ?? 0));
  }
  return kept;
}
