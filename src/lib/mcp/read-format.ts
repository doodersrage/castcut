import {
  adultEntryMayLeave,
  effectiveAdultCheck,
  type AdultHeldIndex,
  type AdultParentLookup,
} from '@/lib/gallery/adult-check';
import type { ComfyGalleryEntry } from '@/lib/gallery/comfyui-gallery-entry';
import { friendlyErrorText } from '@/lib/server/friendly-error';
import type { StoredSceneRun } from '@/lib/sqlite/scene-runs';

export const MCP_RUN_LOG_MAX = 200;
export const MCP_RUN_LOG_DEFAULT = 50;

const URL_RE = /\bhttps?:\/\/[^\s"'<>]+/gi;
const POSIX_PATH_RE = /(?:^|[\s"'(=])(\/(?:[\w.-]+\/)+[\w.-]*)/g;
const WIN_PATH_RE = /\b[A-Za-z]:\\(?:[\w.-]+\\)+[\w.-]*/g;

/**
 * Cleans free-form `SceneRunLogEntry.detail` text: strips stack frames, caps length, and redacts
 * URLs and absolute filesystem paths so internal topology never leaks to an MCP client.
 */
export function sanitizeMcpLogDetail(detail: unknown): string | undefined {
  if (typeof detail !== 'string' || !detail.trim()) {
    return undefined;
  }
  const redacted = detail
    .replace(URL_RE, '[redacted]')
    .replace(WIN_PATH_RE, '[redacted]')
    .replace(POSIX_PATH_RE, (match, captured: string) => match.replace(captured, '[redacted]'));
  const cleaned = friendlyErrorText(redacted, { maxLength: 240, fallback: '' }).trim();
  return cleaned || undefined;
}

export type McpRunSummary = {
  id: string;
  castId: string;
  scriptId?: string;
  label?: string;
  state: string;
  itemCount: number;
  updatedAt: number;
};

export function summarizeMcpRun(run: StoredSceneRun): McpRunSummary {
  const raw = run as StoredSceneRun & { scriptId?: unknown; label?: unknown };
  const scriptId =
    typeof raw.scriptId === 'string' && raw.scriptId.trim() ? raw.scriptId : undefined;
  const label = typeof raw.label === 'string' && raw.label.trim() ? raw.label : undefined;
  return {
    id: run.id,
    castId: run.castId,
    ...(scriptId ? { scriptId } : {}),
    ...(label ? { label } : {}),
    state: typeof run.state === 'string' && run.state ? run.state : 'unknown',
    itemCount: Array.isArray(run.items) ? run.items.length : 0,
    updatedAt: run.updatedAt,
  };
}

export type McpRunLogEntry = {
  at: number;
  event: string;
  sceneId?: string;
  detail?: string;
};

export function formatMcpRunLog(
  run: StoredSceneRun,
  options?: { limit?: number; after?: number }
): { total: number; truncated: boolean; entries: McpRunLogEntry[] } {
  const raw = run as StoredSceneRun & { log?: unknown };
  const list = Array.isArray(raw.log) ? raw.log : [];
  const after =
    typeof options?.after === 'number' && Number.isFinite(options.after) ? options.after : 0;
  const requested =
    typeof options?.limit === 'number' && Number.isFinite(options.limit)
      ? Math.floor(options.limit)
      : MCP_RUN_LOG_DEFAULT;
  const limit = Math.max(1, Math.min(MCP_RUN_LOG_MAX, requested));

  const valid: McpRunLogEntry[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as { at?: unknown; event?: unknown; sceneId?: unknown; detail?: unknown };
    if (typeof entry.at !== 'number' || !Number.isFinite(entry.at)) continue;
    if (entry.at <= after) continue;
    if (typeof entry.event !== 'string' || !entry.event.trim()) continue;
    const sceneId =
      typeof entry.sceneId === 'string' && entry.sceneId.trim() ? entry.sceneId.trim() : undefined;
    const detail = sanitizeMcpLogDetail(entry.detail);
    valid.push({
      at: entry.at,
      event: entry.event.trim(),
      ...(sceneId ? { sceneId } : {}),
      ...(detail ? { detail } : {}),
    });
  }

  const total = valid.length;
  const truncated = total > limit;
  const entries = truncated ? valid.slice(total - limit) : valid;
  return { total, truncated, entries };
}

export type McpGalleryItem = {
  id: string;
  prompt?: string;
  negativePrompt?: string;
  status?: string;
  tool?: string;
  queuedAt?: number;
  completedAt?: number;
  favorite?: boolean;
  reviewRating?: number;
  userTags?: string[];
  customGroup?: string;
  characterId?: string;
  derivedKind?: string;
  adultCheckState: 'passed' | 'none';
};

/** What the search asks of the shared exit rule (adult-check.ts) for one entry. */
export type McpGalleryGate = {
  /** The entries an entry was made from (its parent, a film's shots), held ones included. */
  parentOf?: AdultParentLookup;
  /** The server's held list for the token's user (adultHeldIndexFor). */
  held?: AdultHeldIndex;
};

/**
 * Projects a Gallery entry to safe, text-only metadata for MCP search.
 * Returns `null` unless the entry may leave the app by the shared exit rule: its own mark and the
 * mark of every picture it was made from (`adultEntryMayLeave` with `parentOf`), and the server's
 * held list by entryId, promptId and each of its own files. A take whose check is still pending — even one still
 * rendering — is not listed either.
 * Never returns `workflowJson`, file paths, URLs, `adultCheck.reason`, or image bytes.
 */
/**
 * Is any of an entry's own files held by the server's list under its file name (a tool result
 * linked to a held source is held that way, not by its entry or job id)? Asked as each file's
 * ComfyUI address, which the list reads as the file's key (adultRefKeys).
 */
export function mcpEntryFilesHeld(
  entry: { images?: readonly { filename?: string; subfolder?: string; type?: string }[] },
  held: AdultHeldIndex | undefined,
  /** A file whose hold this says to leave to the caller (held only while its check runs). */
  except?: (ref: { url: string }) => boolean
): boolean {
  if (!held) return false;
  for (const image of entry.images ?? []) {
    const filename = image?.filename?.trim();
    if (!filename) continue;
    const query = new URLSearchParams({
      filename,
      subfolder: image.subfolder?.trim() ?? '',
      type: image.type?.trim() || 'output',
    });
    const ref = { url: `/api/comfyui/view?${query.toString()}` };
    if (held.held(ref) && !except?.(ref)) return true;
  }
  return false;
}

export function projectMcpGalleryEntry(
  entry: ComfyGalleryEntry,
  gate: McpGalleryGate = {}
): McpGalleryItem | null {
  if (!entry?.id) return null;
  if (!adultEntryMayLeave(entry, gate.parentOf)) return null;
  if (gate.held?.held({ entryId: entry.id, promptId: entry.promptId })) return null;
  if (mcpEntryFilesHeld(entry, gate.held)) return null;
  const effective = effectiveAdultCheck(entry, gate.parentOf)?.state;
  if (effective && effective !== 'passed') return null;
  const userTags = Array.isArray(entry.userTags)
    ? entry.userTags.filter(
        (tag): tag is string => typeof tag === 'string' && tag.trim().length > 0
      )
    : undefined;
  return {
    id: entry.id,
    ...(typeof entry.prompt === 'string' ? { prompt: entry.prompt } : {}),
    ...(typeof entry.negativePrompt === 'string' ? { negativePrompt: entry.negativePrompt } : {}),
    ...(typeof entry.status === 'string' ? { status: entry.status } : {}),
    ...(typeof entry.tool === 'string' ? { tool: entry.tool } : {}),
    ...(typeof entry.queuedAt === 'number' ? { queuedAt: entry.queuedAt } : {}),
    ...(typeof entry.completedAt === 'number' ? { completedAt: entry.completedAt } : {}),
    ...(typeof entry.favorite === 'boolean' ? { favorite: entry.favorite } : {}),
    ...(typeof entry.reviewRating === 'number' ? { reviewRating: entry.reviewRating } : {}),
    ...(userTags && userTags.length > 0 ? { userTags } : {}),
    ...(typeof entry.customGroup === 'string' && entry.customGroup
      ? { customGroup: entry.customGroup }
      : {}),
    ...(typeof entry.characterId === 'string' && entry.characterId
      ? { characterId: entry.characterId }
      : {}),
    ...(typeof entry.derivedKind === 'string' && entry.derivedKind
      ? { derivedKind: entry.derivedKind }
      : {}),
    adultCheckState: effective === 'passed' ? 'passed' : 'none',
  };
}

export type McpGalleryFilter = {
  q?: string;
  tag?: string;
  status?: string;
  favorite?: boolean;
  minRating?: number;
};

export function matchesMcpGalleryFilter(item: McpGalleryItem, filter: McpGalleryFilter): boolean {
  if (filter.status && item.status !== filter.status) {
    return false;
  }
  if (filter.favorite === true && !item.favorite) {
    return false;
  }
  if (
    typeof filter.minRating === 'number' &&
    Number.isFinite(filter.minRating) &&
    (item.reviewRating ?? 0) < filter.minRating
  ) {
    return false;
  }
  if (filter.tag) {
    const target = filter.tag.toLowerCase();
    if (!item.userTags?.some(tag => tag.toLowerCase() === target)) {
      return false;
    }
  }
  if (filter.q) {
    const needle = filter.q.toLowerCase();
    const haystack = [
      item.prompt ?? '',
      item.negativePrompt ?? '',
      item.customGroup ?? '',
      ...(item.userTags ?? []),
    ]
      .join(' ')
      .toLowerCase();
    if (!haystack.includes(needle)) {
      return false;
    }
  }
  return true;
}

export function clampInt(raw: string | null, fallback: number, min: number, max: number): number {
  if (raw === null || !raw.trim()) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}
