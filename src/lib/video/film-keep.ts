/**
 * A film kept on its Cast when its encode finishes (stage 1, jobs): Cut sends what the Gallery
 * entry should say with the encode, and the server keeps the film and adds the entry itself — so
 * a film that finished with the page closed is on the Cast all the same. A page still open uses
 * the entry the server made (the same id), so the film is kept once.
 *
 * Client-safe: the request's shape, its check, and the entry both sides build from it.
 */
import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery-entry';
import { ownSavePromptId } from '../gallery/own-saves';
import { isCutRecipe, type CutRecipe } from './cut-recipe';

export type FilmKeepRequest = {
  /** The Gallery entry's id, chosen by the page (a UUID). */
  entryId: string;
  /** The film's file name, as the Gallery shows it. */
  filename: string;
  prompt: string;
  tool: string;
  characterId?: string;
  lookId?: string;
  parentGalleryEntryId?: string;
  projectId?: string;
  userTags?: string[];
  cutRecipe?: CutRecipe;
  /** The ComfyUI the page uses (a Gallery entry names one). */
  comfyUrl?: string;
};

/** What the server kept: the entry's id and the film's path under the data folder. */
export type FilmKept = {
  entryId: string;
  originalPath: string;
  /** The job that made it, kept beside it (film-job.ts); absent for films kept before. */
  cutJobPath?: string;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A cut recipe holds the shot list: generous, but bounded. */
const MAX_RECIPE_JSON = 2_000_000;

const text = (value: unknown, max: number): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim().slice(0, max);
  return trimmed || undefined;
};

/** The request as sent, every field checked; null when it can't name an entry and a file. */
export function normalizeFilmKeepRequest(raw: unknown): FilmKeepRequest | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const entryId = text(value.entryId, 64);
  // A file name only: no folder, nothing hidden.
  const filename = text(value.filename, 200)?.replace(/[\\/]/g, '-');
  if (!entryId || !UUID.test(entryId) || !filename || filename.startsWith('.')) return null;
  const recipe =
    isCutRecipe(value.cutRecipe) && JSON.stringify(value.cutRecipe).length <= MAX_RECIPE_JSON
      ? value.cutRecipe
      : undefined;
  const tags = Array.isArray(value.userTags)
    ? value.userTags.flatMap(tag => text(tag, 60) ?? []).slice(0, 20)
    : undefined;
  const optional = {
    characterId: text(value.characterId, 200),
    lookId: text(value.lookId, 200),
    parentGalleryEntryId: text(value.parentGalleryEntryId, 200),
    projectId: text(value.projectId, 200),
    comfyUrl: text(value.comfyUrl, 500),
  };
  return {
    entryId,
    filename,
    prompt: text(value.prompt, 2000) ?? 'Assembled film',
    tool: text(value.tool, 60) ?? 'roleplay',
    ...Object.fromEntries(Object.entries(optional).filter(([, field]) => field !== undefined)),
    ...(tags?.length ? { userTags: tags } : {}),
    ...(recipe ? { cutRecipe: recipe } : {}),
  };
}

/** The film's Gallery entry, once its file is kept (the page and the server build the same). */
export function filmKeptGalleryEntry(
  keep: FilmKeepRequest,
  kept: {
    originalPath: string;
    thumbPath?: string;
    /** The job that made it (film-job.ts), when kept. */
    cutJobPath?: string;
    mimeType: string;
    completedAt: number;
    /** Whose it is, with sign-in on. */
    userId?: string | null;
  }
): ComfyGalleryEntry {
  const originalUrl = `/api/gallery/media/${encodeURIComponent(keep.entryId)}?variant=original`;
  return {
    id: keep.entryId,
    promptId: ownSavePromptId('film', keep.entryId),
    prompt: keep.prompt,
    tool: keep.tool,
    derivedKind: 'film',
    characterId: keep.characterId,
    lookId: keep.lookId,
    parentGalleryEntryId: keep.parentGalleryEntryId,
    projectId: keep.projectId,
    comfyUrl: keep.comfyUrl || 'http://127.0.0.1:8188',
    status: 'completed',
    queuedAt: kept.completedAt,
    completedAt: kept.completedAt,
    ...(kept.userId ? { userId: kept.userId } : {}),
    images: [{ filename: keep.filename, subfolder: '', type: 'output', format: kept.mimeType }],
    durableOriginalPath: kept.originalPath,
    durableThumbPath: kept.thumbPath,
    sourceImageUrl: originalUrl,
    userTags: keep.userTags ?? ['film'],
    ...(keep.cutRecipe ? { cutRecipe: keep.cutRecipe } : {}),
    ...(kept.cutJobPath ? { cutJobPath: kept.cutJobPath } : {}),
  } as ComfyGalleryEntry;
}
