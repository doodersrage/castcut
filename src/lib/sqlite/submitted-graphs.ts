/**
 * The graph each render was submitted with (M7 T4), keyed by its ComfyUI prompt id. A take used to
 * keep only its template and parameters, and the template filled in again on replay; the filled
 * graph was in ComfyUI's history (memory: gone on a restart) and in the one browser that queued it
 * (M6 D19: it never syncs). Kept here, every device can replay a take exactly, and say which input
 * is missing when one is. Best-effort: a render never fails for want of this row.
 */
import { isServerStorageEnabled } from '@/lib/storage/server-storage';
import { adultGraphPositiveText, adultGraphText } from '@/lib/adult/adult-check-needed';
import { mustStayClothed } from '@/lib/adult/clothed-words';
import {
  jobMayShowNudity,
  noteJobRatingsKept,
  pruneJobRatings,
  ratingAllowsNudity,
  readJobRating,
  sceneRatingOf,
  writeJobRating,
  type JobRating,
} from './job-rating';
import { getStudioDb, withStudioTransaction } from './studio-db';

/** ComfyUI's own history keeps 10 000 by default; this keeps twice that, oldest out first. */
export const SUBMITTED_GRAPH_LIMIT = 20_000;
/** A graph larger than this (an inlined image, say) isn't kept. */
export const SUBMITTED_GRAPH_MAX_CHARS = 512 * 1024;

export type SubmittedGraph = {
  promptId: string;
  comfyUrl?: string;
  model?: string;
  graph: Record<string, unknown>;
  createdAt: number;
};

/** What whoever queued a job says of its scene. */
export type JobScene = {
  /** The rating or mood the prompt was written for (job-rating.ts: only its fixed list). */
  rating?: unknown;
  /** The job this one repeats, or whose still it edits; the caller has checked that it is the asker's own. */
  repeatOf?: string;
  /** It names a job, and whose that is isn't known. */
  repeatUnread?: boolean;
};

const evenWords = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * What a job is kept with: two facts, each the stricter of the scene's now and of the job it
 * repeats, or whose still it edits.
 * - The rating (is bare skin asked about?). Suggestive wins, from either. A rating sent that
 *   doesn't allow nudity stands; one the server doesn't know is none. Else the old job's; an
 *   earlier job's only while the positive words are the same.
 * - Whether either may show nudity (is the full check needed?).
 */
function ratingToKeep(
  graph: Record<string, unknown>,
  scene: JobScene | undefined
): { rating: JobRating; mayShowNudity: boolean } {
  const claimed = sceneRatingOf(scene?.rating) ?? 'none';
  const allows = claimed !== 'none' && ratingAllowsNudity(claimed);
  if (scene?.repeatUnread) {
    return { rating: claimed === 'suggestive' ? claimed : 'none', mayShowNudity: true };
  }
  const old = readSubmittedGraph(scene?.repeatOf);
  if (!old) return { rating: claimed, mayShowNudity: allows };
  const kept = readJobRating(old.promptId, old.createdAt);
  const mayShowNudity = allows || jobMayShowNudity(old.promptId, kept);
  const keep = (rating: JobRating) => ({ rating, mayShowNudity });
  if (claimed === 'suggestive' || kept === 'suggestive') return keep('suggestive');
  if (mustStayClothed(adultGraphText(old.graph))) return keep('suggestive');
  if (scene?.rating !== undefined && !allows) return keep(claimed);
  if (kept === 'none') return keep(claimed);
  if (kept !== 'earlier') return keep(kept);
  const words = evenWords(adultGraphPositiveText(graph));
  const same = words && words === evenWords(adultGraphPositiveText(old.graph));
  return keep(same ? 'earlier' : claimed);
}

export function recordSubmittedGraph(input: {
  promptId: string | undefined;
  comfyUrl?: string;
  model?: string;
  graph: unknown;
  /** Kept with the graph (job-rating.ts). */
  scene?: JobScene;
  now?: number;
  /** Rows kept (tests); default {@link SUBMITTED_GRAPH_LIMIT}. */
  limit?: number;
}): boolean {
  const promptId = input.promptId?.trim();
  if (!promptId || !isServerStorageEnabled()) return false;
  if (!input.graph || typeof input.graph !== 'object' || Array.isArray(input.graph)) return false;
  const json = JSON.stringify(input.graph);
  if (json.length > SUBMITTED_GRAPH_MAX_CHARS) return false;
  const now = input.now ?? Date.now();
  const limit = input.limit ?? SUBMITTED_GRAPH_LIMIT;
  const keep = (rated: boolean) =>
    withStudioTransaction(db => {
      if (rated) {
        noteJobRatingsKept(now);
        const kept = ratingToKeep(input.graph as Record<string, unknown>, input.scene);
        writeJobRating(promptId, kept.rating, now, kept.mayShowNudity);
      }
      db.prepare(
        `INSERT OR REPLACE INTO submitted_graphs (prompt_id, comfy_url, model, graph, created_at)
         VALUES (?, ?, ?, ?, ?)`
      ).run(promptId, input.comfyUrl ?? null, input.model ?? null, json, now);
      if (rated) pruneJobRatings(limit);
      db.prepare(
        `DELETE FROM submitted_graphs WHERE prompt_id IN (
           SELECT prompt_id FROM submitted_graphs ORDER BY created_at DESC LIMIT -1 OFFSET ?
         )`
      ).run(limit);
    });
  try {
    keep(true);
  } catch (error) {
    // The render goes on, and its still is asked everything: a later job with no rating.
    console.error("[submitted-graphs] a job's rating could not be kept:", error);
    try {
      noteJobRatingsKept(now);
    } catch {
      // said above
    }
    keep(false);
  }
  return true;
}

export function readSubmittedGraph(promptId: string | undefined): SubmittedGraph | null {
  const id = promptId?.trim();
  if (!id || !isServerStorageEnabled()) return null;
  const row = getStudioDb()
    .prepare(
      'SELECT prompt_id, comfy_url, model, graph, created_at FROM submitted_graphs WHERE prompt_id = ?'
    )
    .get(id) as
    | {
        prompt_id: string;
        comfy_url: string | null;
        model: string | null;
        graph: string;
        created_at: number;
      }
    | undefined;
  if (!row) return null;
  try {
    const graph = JSON.parse(row.graph) as unknown;
    if (!graph || typeof graph !== 'object' || Array.isArray(graph)) return null;
    return {
      promptId: row.prompt_id,
      ...(row.comfy_url ? { comfyUrl: row.comfy_url } : {}),
      ...(row.model ? { model: row.model } : {}),
      graph: graph as Record<string, unknown>,
      createdAt: row.created_at,
    };
  } catch {
    return null;
  }
}
