import 'server-only';

/**
 * The administrator's Delete of a picture held as explicit (adult/explicit-check.ts) removes the
 * files too: the picture's ComfyUI file (output or input folder), the app's kept copies and
 * thumbnails of its Gallery entry, the thumbnail cache's copies, and a kept copy of a ComfyUI
 * input file. Only the content block stays (the sha256, sqlite/adult-explicit.ts), so the same
 * picture is still refused if it comes back.
 *
 * Every file is checked against the held picture's hash before it goes: a file that no longer
 * hashes to it (replaced under the same name) is left. The ComfyUI file is resolved by its exact
 * name inside ComfyUI's output or input folder on this machine — no globbing, no `..`, no links,
 * nothing outside the folder. Nothing is silent: each file that couldn't be removed is reported
 * with why (missing, no permission, ComfyUI's folders not reachable from here).
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getComfyUiBaseUrl } from '@/lib/comfyui/client';
import { getComfyUiRoot } from '@/lib/comfyui/comfy-asset-paths';
import { stripEmptyComfyUiRuntime } from '@/lib/comfyui/config';
import { comfyInputCopyPath } from '@/lib/comfyui/input-store-server';
import { loadComfyInstallStore } from '@/lib/comfyui/install-store-server';
import { removeViewCacheForSha256 } from '@/lib/comfyui/view-cache';
import { removeGalleryEntryCopies } from '@/lib/gallery/media-store';
import { normalizeAdultSha256 } from '@/lib/gallery/adult-check';
import { sanitizeComfyViewFilename, sanitizeComfyViewSubfolder } from '@/lib/server/url-safety';
import { readGalleryEntries } from '@/lib/sqlite/gallery';
import { explicitOwnerUserId, type ExplicitHeldItem } from '@/lib/sqlite/adult-explicit';
import type { ExplicitFileOutcome } from '@/lib/gallery/explicit-decisions';

export type ComfyFileRef = { filename: string; subfolder?: string; type?: string };

export type ComfyFileRemoval = { removed: true; file: string } | { removed: false; reason: string };

function sha256File(file: string): string {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function errnoReason(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === 'ENOENT') return 'the file is missing';
  if (code === 'EACCES' || code === 'EPERM') return 'no permission to remove it';
  if (code === 'EBUSY') return 'the file is in use';
  if (code === 'EROFS') return 'the folder is read-only';
  return code ? `the system refused (${code})` : 'it could not be removed';
}

/**
 * Remove one ComfyUI file: `ref`'s exact name inside `folders` (ComfyUI's output or input folder,
 * as found on this machine — tried in order; the first that holds the name decides), only when its
 * bytes hash to `sha256`. Refused: any other folder type, a name or subfolder with `..`, `\`, a
 * leading `/` or a NUL, anything that resolves outside the folder, a link, a folder.
 */
export function removeHeldComfyFile(
  ref: ComfyFileRef,
  sha256: string,
  folders: readonly string[]
): ComfyFileRemoval {
  const type = (ref.type?.trim() || 'output').toLowerCase();
  if (type !== 'output' && type !== 'input') {
    return {
      removed: false,
      reason: `it is in ComfyUI's ${type} folder, which is not removed here`,
    };
  }
  let filename: string;
  let subfolder: string;
  try {
    filename = sanitizeComfyViewFilename(ref.filename);
    subfolder = sanitizeComfyViewSubfolder(ref.subfolder ?? '');
  } catch {
    return { removed: false, reason: 'its path is not a plain name inside ComfyUI’s folder' };
  }
  const parts = subfolder ? subfolder.split('/').filter(Boolean) : [];
  if (parts.some(part => part === '.' || part === '..')) {
    return { removed: false, reason: 'its path is not a plain name inside ComfyUI’s folder' };
  }
  const reachable = folders.filter(folder => {
    try {
      return fs.statSync(/* turbopackIgnore: true */ folder).isDirectory();
    } catch {
      return false;
    }
  });
  if (reachable.length === 0) {
    return {
      removed: false,
      reason: `ComfyUI's ${type} folder isn't reachable from this machine (ComfyUI may run on another one)`,
    };
  }
  let firstMiss: string | null = null;
  for (const folder of reachable) {
    const root = path.resolve(/* turbopackIgnore: true */ folder);
    const full = path.resolve(/* turbopackIgnore: true */ root, ...parts, filename);
    const rel = path.relative(root, full);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      return { removed: false, reason: 'its path is outside ComfyUI’s folder' };
    }
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(/* turbopackIgnore: true */ full);
    } catch (error) {
      firstMiss ??= errnoReason(error);
      continue;
    }
    if (stat.isSymbolicLink()) return { removed: false, reason: 'it is a link, not a file' };
    if (!stat.isFile()) return { removed: false, reason: 'it is not a file' };
    try {
      const realRoot = fs.realpathSync(/* turbopackIgnore: true */ root);
      const real = fs.realpathSync(/* turbopackIgnore: true */ full);
      if (!real.startsWith(realRoot + path.sep)) {
        return { removed: false, reason: 'its path is outside ComfyUI’s folder' };
      }
      if (sha256File(real) !== sha256) {
        return {
          removed: false,
          reason:
            'the file there is no longer the held picture (its content changed), so it was left',
        };
      }
      fs.unlinkSync(/* turbopackIgnore: true */ real);
      return { removed: true, file: `${type}/${[...parts, filename].join('/')}` };
    } catch (error) {
      return { removed: false, reason: errnoReason(error) };
    }
  }
  return { removed: false, reason: firstMiss ?? 'the file is missing' };
}

/**
 * ComfyUI's output or input folder as this machine sees it: the one the install at `comfyUrl`
 * reported (when it runs here), then `<ComfyUI folder>/<type>` (COMFYUI_ROOT, or the folder chosen
 * in Settings). Folders that don't exist are dropped by the caller.
 */
export function comfyFoldersFor(type: 'output' | 'input', comfyUrl?: string | null): string[] {
  const folders: string[] = [];
  try {
    const url = getComfyUiBaseUrl(
      stripEmptyComfyUiRuntime({ apiUrl: comfyUrl ?? undefined })
    ).replace(/\/+$/, '');
    const host = new URL(url).hostname;
    const local = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(host);
    const record = loadComfyInstallStore().installs[url]?.current;
    const dir = type === 'output' ? record?.outputDir : record?.inputDir;
    if (local && dir) folders.push(dir);
  } catch {
    /* no URL: the folder setting below */
  }
  const root = getComfyUiRoot();
  if (root) folders.push(path.join(/* turbopackIgnore: true */ root, type));
  return [...new Set(folders.map(folder => path.resolve(/* turbopackIgnore: true */ folder)))];
}

/** The ComfyUI file a held picture's app address names (`/api/comfyui/view?…`), else null. */
export function comfyRefFromAppAddress(
  ref: string | null | undefined
): (ComfyFileRef & { comfyUrl?: string }) | null {
  if (!ref?.startsWith('/api/comfyui/view?')) return null;
  const params = new URLSearchParams(ref.slice('/api/comfyui/view?'.length));
  const filename = params.get('filename');
  if (!filename) return null;
  return {
    filename,
    subfolder: params.get('subfolder') ?? '',
    type: params.get('type') ?? 'output',
    ...(params.get('comfyUrl') ? { comfyUrl: params.get('comfyUrl')! } : {}),
  };
}

export type ExplicitDeleteFileSteps = {
  folders?: (type: 'output' | 'input', comfyUrl?: string | null) => string[];
  entries?: (owner: string) => Array<{
    id: string;
    promptId: string;
    images?: ComfyFileRef[];
    adultCheck?: { sha256?: string } | null;
  }>;
  inputCopyPath?: (ref: ComfyFileRef) => string | null;
};

/**
 * Remove a deleted held picture's files (see the header). Returns one line per kind of file, each
 * removed or not with why — the review screen shows every one that wasn't.
 */
export function removeExplicitHeldFiles(
  item: Pick<ExplicitHeldItem, 'h' | 'o' | 'p' | 'ref'>,
  steps: ExplicitDeleteFileSteps = {}
): ExplicitFileOutcome[] {
  const sha256 = normalizeAdultSha256(item.h);
  if (!sha256) return [];
  const folders = steps.folders ?? comfyFoldersFor;
  const ownerId = explicitOwnerUserId(item.o);
  const outcomes: ExplicitFileOutcome[] = [];

  // The Gallery entries that are (or contain) the held picture.
  let entries: ReturnType<NonNullable<ExplicitDeleteFileSteps['entries']>> = [];
  try {
    entries = (steps.entries ?? readGalleryEntries)(ownerId).filter(
      entry =>
        normalizeAdultSha256(entry.adultCheck?.sha256) === sha256 ||
        (Boolean(item.p) && entry.promptId === item.p)
    );
  } catch {
    entries = [];
  }
  // A held address that is a kept copy (`/api/gallery/media/<entry>`): that entry's copies too.
  const keptEntry = /^\/api\/gallery\/media\/([A-Za-z0-9._-]{1,128})(?:[?#]|$)/.exec(
    item.ref ?? ''
  )?.[1];
  if (keptEntry && !entries.some(entry => entry.id === keptEntry)) {
    entries.push({ id: keptEntry, promptId: item.p ?? '', images: [], adultCheck: null });
  }

  // 1. The ComfyUI file: the held address, else the entries' own files (the one that hashes to it).
  const named = comfyRefFromAppAddress(item.ref);
  const candidates: Array<ComfyFileRef & { comfyUrl?: string }> = named
    ? [named]
    : entries.flatMap(entry => entry.images ?? []);
  if (candidates.length === 0) {
    outcomes.push({
      what: 'comfyui',
      removed: false,
      reason: 'no ComfyUI file is known for it',
    });
  } else {
    let done: ComfyFileRemoval | null = null;
    let firstFail: ComfyFileRemoval | null = null;
    for (const candidate of candidates) {
      const type = (candidate.type?.trim() || 'output').toLowerCase();
      const outcome = removeHeldComfyFile(
        candidate,
        sha256,
        type === 'output' || type === 'input' ? folders(type, candidate.comfyUrl) : []
      );
      if (outcome.removed) {
        done = outcome;
        break;
      }
      // A batch sibling with other content is not a failure when the held one is found.
      firstFail ??= outcome;
    }
    const final = done ?? firstFail!;
    outcomes.push(
      final.removed
        ? { what: 'comfyui', removed: true, file: final.file }
        : { what: 'comfyui', removed: false, reason: final.reason }
    );
    // 2. The app's kept copy of a ComfyUI input file.
    for (const candidate of candidates) {
      if ((candidate.type?.trim() || 'output').toLowerCase() !== 'input') continue;
      const copy = (steps.inputCopyPath ?? comfyInputCopyPath)(candidate);
      if (!copy) continue;
      try {
        if (sha256File(copy) !== sha256) continue;
        fs.unlinkSync(/* turbopackIgnore: true */ copy);
        outcomes.push({ what: 'input-copy', removed: true, file: path.basename(copy) });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        outcomes.push({ what: 'input-copy', removed: false, reason: errnoReason(error) });
      }
    }
  }

  // 3. The Gallery entry's kept copies and thumbnails.
  for (const entry of entries) {
    const copies = removeGalleryEntryCopies({
      userId: ownerId || null,
      entryId: entry.id,
      sha256,
      wholeEntry: normalizeAdultSha256(entry.adultCheck?.sha256) === sha256,
    });
    if (copies.removed.length) {
      outcomes.push({ what: 'kept-copies', removed: true, count: copies.removed.length });
    }
    for (const failure of copies.failed) {
      outcomes.push({
        what: 'kept-copies',
        removed: false,
        file: failure.file.split('/').pop(),
        reason: errnoReason({ code: failure.reason }),
      });
    }
  }

  // 4. The thumbnail cache's copies.
  const cache = removeViewCacheForSha256(sha256);
  if (cache.removed) outcomes.push({ what: 'cache', removed: true, count: cache.removed });
  for (const failure of cache.failed) {
    outcomes.push({ what: 'cache', removed: false, reason: errnoReason({ code: failure.reason }) });
  }
  return outcomes;
}
