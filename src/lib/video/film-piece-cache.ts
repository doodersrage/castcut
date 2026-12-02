/**
 * Server: the rendered-piece cache. A long film (more than LONG_FORM_MIN_SHOTS shots) is rendered
 * in pieces of LONG_FORM_CHUNK_SHOTS and joined (server-encode.ts encodeFilmLongFormServer); a
 * recut that changes one shot renders only the piece that holds it again, and takes the others
 * from here.
 *
 * A piece is keyed on its ffmpeg command — every filter, setting and option, with the work
 * folder's files named by a hash of their bytes (the shots as fetched, the subtitles' text, the
 * LUT, a logo) and any other file it reads (a font) by its path, size and time — and on the
 * ffmpeg build. ffmpeg and x264 are deterministic, so a piece from here is the file the same
 * command would write now: the film, its joins included, is byte-for-byte what a render from
 * nothing makes (film-piece-cache.test.ts proves it on a real film).
 *
 * Kept in the data folder's `film-cache/`, least recently used first out past
 * CASTCUT_FILM_CACHE_GB (default 4 GB; 0 turns the cache off).
 */

import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { resolvePromptDataDir } from '../prompt/data-paths';

/** Bump when the key's recipe changes: pieces made under the old one are never used. */
export const FILM_PIECE_CACHE_VERSION = 1;

const DEFAULT_CACHE_GB = 4;

/** The cache's size limit in bytes (0: off), from CASTCUT_FILM_CACHE_GB. */
export function filmPieceCacheLimitBytes(
  env: Readonly<Record<string, string | undefined>> = process.env
): number {
  const raw = env.CASTCUT_FILM_CACHE_GB?.trim();
  const gb = raw === undefined || raw === '' ? DEFAULT_CACHE_GB : Number(raw);
  if (!Number.isFinite(gb) || gb <= 0) return 0;
  return Math.round(gb * 1024 ** 3);
}

export function filmPieceCacheDir(): string {
  return path.join(/* turbopackIgnore: true */ resolvePromptDataDir(), 'film-cache');
}

async function fileHash(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** An absolute path in an argument or a filter (a quoted file= value, an -i input). */
const ABSOLUTE_PATH = /(?:[A-Za-z]:)?\/(?:[^'",;\s[\]=]+\/)*[^'",;\s[\]=]+/g;

/**
 * The cache key for an ffmpeg run: its arguments with the output named `<out>`, each file in the
 * work folder by the hash of its bytes, any other file by its path, size and time, and the
 * ffmpeg build. Null when a file it names can't be read (nothing is cached then).
 */
export async function filmEncodeCacheKey(input: {
  args: readonly string[];
  workDir: string;
  outputPath: string;
  ffmpegVersion: string;
}): Promise<string | null> {
  const seen = new Map<string, string>();
  const name = async (file: string): Promise<string | null> => {
    if (file === input.outputPath) return '<out>';
    const known = seen.get(file);
    if (known) return known;
    const stat = await fs.stat(file).catch(() => null);
    let label: string;
    if (file.startsWith(`${input.workDir}${path.sep}`) || file.startsWith(`${input.workDir}/`)) {
      if (!stat?.isFile()) return null;
      label = `<file:${await fileHash(file)}>`;
    } else if (stat?.isFile()) {
      label = `<ext:${file}:${stat.size}:${Math.round(stat.mtimeMs)}>`;
    } else {
      // Not a file (a lavfi source, an option value that looks like a path): as written.
      label = file;
    }
    seen.set(file, label);
    return label;
  };
  const work = new RegExp(`${escapeRegex(input.workDir)}`, 'g');
  const normalized: string[] = [];
  for (const arg of input.args) {
    const paths = [...new Set(arg.match(ABSOLUTE_PATH) ?? [])].sort((a, b) => b.length - a.length);
    let out = arg;
    for (const file of paths) {
      const label = await name(file);
      if (label === null) return null;
      out = out.split(file).join(label);
    }
    // Anything left naming the (random) work folder.
    normalized.push(out.replace(work, '<work>'));
  }
  return createHash('sha256')
    .update(JSON.stringify([FILM_PIECE_CACHE_VERSION, input.ffmpegVersion, normalized]))
    .digest('hex');
}

/** Counts since the server started (the tests read them). */
export const filmPieceCacheStats = { hits: 0, misses: 0 };

const cachedFile = (dir: string, key: string, extension: string) =>
  path.join(/* turbopackIgnore: true */ dir, `${key}.${extension}`);

/** A cached piece copied to `outputPath`; false when there is none (or it can't be read). */
export async function takeCachedFilmEncode(input: {
  key: string;
  outputPath: string;
  dir?: string;
}): Promise<boolean> {
  const dir = input.dir ?? filmPieceCacheDir();
  const file = cachedFile(dir, input.key, path.extname(input.outputPath).slice(1) || 'mp4');
  try {
    await fs.copyFile(file, input.outputPath);
    // Used now: last in line to go.
    const now = new Date();
    await fs.utimes(file, now, now).catch(() => undefined);
    filmPieceCacheStats.hits += 1;
    return true;
  } catch {
    filmPieceCacheStats.misses += 1;
    return false;
  }
}

/** Keep a freshly rendered piece, then trim the cache to its limit. Never fails the render. */
export async function keepFilmEncode(input: {
  key: string;
  outputPath: string;
  dir?: string;
  limitBytes?: number;
}): Promise<void> {
  const dir = input.dir ?? filmPieceCacheDir();
  const limit = input.limitBytes ?? filmPieceCacheLimitBytes();
  if (limit <= 0) return;
  try {
    await fs.mkdir(dir, { recursive: true });
    const target = cachedFile(dir, input.key, path.extname(input.outputPath).slice(1) || 'mp4');
    const tmp = `${target}.${process.pid}.tmp`;
    await fs.copyFile(input.outputPath, tmp);
    await fs.rename(tmp, target);
    await trimFilmPieceCache(dir, limit);
  } catch {
    // A full disk or a read-only folder: the film is rendered either way.
  }
}

/** Remove the least recently used pieces until the folder is within `limitBytes`. */
export async function trimFilmPieceCache(dir: string, limitBytes: number): Promise<number> {
  const names = await fs.readdir(dir).catch(() => [] as string[]);
  const files: Array<{ file: string; size: number; at: number }> = [];
  for (const name of names) {
    const file = path.join(/* turbopackIgnore: true */ dir, name);
    const stat = await fs.stat(file).catch(() => null);
    if (!stat?.isFile()) continue;
    // A copy left half-written by a stopped process.
    if (name.endsWith('.tmp') && Date.now() - stat.mtimeMs > 60 * 60 * 1000) {
      await fs.rm(file, { force: true }).catch(() => undefined);
      continue;
    }
    if (!/^[0-9a-f]{64}\.(mp4|mov)$/.test(name)) continue;
    files.push({ file, size: stat.size, at: stat.mtimeMs });
  }
  let total = files.reduce((sum, entry) => sum + entry.size, 0);
  let removed = 0;
  for (const entry of files.sort((a, b) => a.at - b.at)) {
    if (total <= limitBytes) break;
    await fs.rm(entry.file, { force: true }).catch(() => undefined);
    total -= entry.size;
    removed += 1;
  }
  return removed;
}
