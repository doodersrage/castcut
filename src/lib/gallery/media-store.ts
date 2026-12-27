import 'server-only';

import fs from 'node:fs';
import path from 'node:path';
import { resolvePromptDataDir } from '../prompt/data-paths';
import { isServerStorageEnabled } from '../storage/server-storage';
import {
  assertSafeId,
  mediaOwner,
  originalFileName,
  originalMetaFileName,
  safeIndex,
  thumbDir,
  thumbFileName,
} from './kept-files';

export { keptGalleryFileIndexes } from './kept-files';

export type DurableMediaFile = {
  buffer: Buffer;
  contentType: string;
};

function identityDir(owner: string): string {
  return path.join(/* turbopackIgnore: true */ resolvePromptDataDir(), 'identity', owner);
}

export function durableThumbRelativePath(owner: string, entryId: string, index?: number): string {
  return `gallery-media/${owner}/${entryId}/${thumbFileName(safeIndex(index))}`;
}

export function persistGalleryOriginalFile(input: {
  userId?: string | null;
  entryId: string;
  index?: number;
  buffer: Buffer;
  contentType?: string;
  filename?: string;
}): { relativePath: string } {
  if (!isServerStorageEnabled()) {
    throw new Error('Server storage is disabled.');
  }
  const owner = mediaOwner(input.userId);
  const entryId = assertSafeId(input.entryId, 'gallery id');
  const index = safeIndex(input.index);
  const dir = thumbDir(owner, entryId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, originalFileName(index)), input.buffer);
  fs.writeFileSync(
    path.join(dir, originalMetaFileName(index)),
    JSON.stringify({
      contentType: input.contentType?.trim() || 'application/octet-stream',
      filename: input.filename?.trim() || 'upload.png',
    })
  );
  return { relativePath: `gallery-media/${owner}/${entryId}/${originalFileName(index)}` };
}

export function readGalleryOriginalFile(input: {
  userId?: string | null;
  entryId: string;
  index?: number;
}): (DurableMediaFile & { filename?: string }) | null {
  if (!isServerStorageEnabled()) {
    return null;
  }
  const owner = mediaOwner(input.userId);
  const entryId = assertSafeId(input.entryId, 'gallery id');
  const index = safeIndex(input.index);
  const dir = thumbDir(owner, entryId);
  const filePath = path.join(dir, originalFileName(index));
  if (!fs.existsSync(filePath)) {
    return null;
  }
  let contentType = 'application/octet-stream';
  let filename: string | undefined;
  try {
    const metaRaw = fs.readFileSync(path.join(dir, originalMetaFileName(index)), 'utf8');
    const meta = JSON.parse(metaRaw) as { contentType?: string; filename?: string };
    if (typeof meta.contentType === 'string' && meta.contentType.trim()) {
      contentType = meta.contentType.trim();
    }
    if (typeof meta.filename === 'string' && meta.filename.trim()) {
      filename = meta.filename.trim();
    }
  } catch {
    // Missing meta is fine — serve as octet-stream.
  }
  return {
    buffer: fs.readFileSync(filePath),
    contentType,
    filename,
  };
}

export function persistGalleryThumbFile(input: {
  userId?: string | null;
  entryId: string;
  index?: number;
  buffer: Buffer;
}): { relativePath: string } {
  if (!isServerStorageEnabled()) {
    throw new Error('Server storage is disabled.');
  }
  const owner = mediaOwner(input.userId);
  const entryId = assertSafeId(input.entryId, 'gallery id');
  const index = safeIndex(input.index);
  const dir = thumbDir(owner, entryId);
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, thumbFileName(index));
  fs.writeFileSync(filePath, input.buffer);
  return { relativePath: durableThumbRelativePath(owner, entryId, index) };
}

export function readGalleryThumbFile(input: {
  userId?: string | null;
  entryId: string;
  index?: number;
}): DurableMediaFile | null {
  if (!isServerStorageEnabled()) {
    return null;
  }
  const owner = mediaOwner(input.userId);
  const entryId = assertSafeId(input.entryId, 'gallery id');
  const index = safeIndex(input.index);
  const filePath = path.join(thumbDir(owner, entryId), thumbFileName(index));
  if (!fs.existsSync(filePath)) {
    return null;
  }
  return {
    buffer: fs.readFileSync(filePath),
    contentType: 'image/webp',
  };
}

/**
 * What `GET /api/gallery/media/[id]` serves. `original` is the original or nothing (M6 D18): it
 * used to fall back to the 512 px thumbnail, served as the original with a 200 — so a gone
 * original was never listed as missing, and Cut encoded and packaged the thumbnail.
 */
export function readGalleryMediaVariant(input: {
  userId?: string | null;
  entryId: string;
  index?: number;
  variant: 'original' | 'thumb';
}): (DurableMediaFile & { filename?: string }) | null {
  return input.variant === 'original'
    ? readGalleryOriginalFile(input)
    : readGalleryThumbFile(input);
}

export function persistIdentityFile(input: {
  userId?: string | null;
  buffer: Buffer;
  contentType?: string;
  filename?: string;
}): { relativePath: string } {
  if (!isServerStorageEnabled()) {
    throw new Error('Server storage is disabled.');
  }
  const owner = mediaOwner(input.userId);
  const dir = identityDir(owner);
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, 'lock');
  fs.writeFileSync(filePath, input.buffer);
  const meta = {
    contentType: input.contentType?.trim() || 'application/octet-stream',
    filename: input.filename?.trim() || 'identity.png',
  };
  fs.writeFileSync(path.join(dir, 'lock.meta.json'), JSON.stringify(meta));
  return { relativePath: `identity/${owner}/lock` };
}

export function readIdentityFile(input: { userId?: string | null }): DurableMediaFile | null {
  if (!isServerStorageEnabled()) {
    return null;
  }
  const owner = mediaOwner(input.userId);
  const filePath = path.join(identityDir(owner), 'lock');
  if (!fs.existsSync(filePath)) {
    return null;
  }
  let contentType = 'application/octet-stream';
  try {
    const metaRaw = fs.readFileSync(path.join(identityDir(owner), 'lock.meta.json'), 'utf8');
    const meta = JSON.parse(metaRaw) as { contentType?: string };
    if (typeof meta.contentType === 'string' && meta.contentType.trim()) {
      contentType = meta.contentType.trim();
    }
  } catch {
    // Missing meta is fine — serve as octet-stream.
  }
  return {
    buffer: fs.readFileSync(filePath),
    contentType,
  };
}
