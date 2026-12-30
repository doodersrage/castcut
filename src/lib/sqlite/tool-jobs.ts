/**
 * Which jobs the server itself sent as a tool's job (Fix an area, the shared tool jobs) without
 * keeping a graph of them (submitted-graphs.ts): a job with no graph on record is then known from
 * one whose graph is gone. One kv row per job, `adult-job-tool:<prompt id>`; no storage namespace
 * carries these keys, so a page can't write them. A row that is missing, damaged or not of this
 * form says nothing. Nothing reads them yet.
 */
import { isServerStorageEnabled } from '@/lib/storage/server-storage';
import { encodeJson, getStudioDb, inStudioWrite } from './studio-db';
import { SUBMITTED_GRAPH_LIMIT } from './submitted-graphs';

export const TOOL_JOB_KEY = 'adult-job-tool';
const SCOPE = 'global';
const JOB_ID = /^[A-Za-z0-9_.:-]{1,200}$/;

/**
 * Keep that the server sent this job as a tool's, under the id ComfyUI runs it as. Never throws:
 * the job is sent already, and one that can't be written is a job with no row.
 */
export function noteToolJob(
  promptId: string,
  { now = Date.now(), limit = SUBMITTED_GRAPH_LIMIT }: { now?: number; limit?: number } = {}
): void {
  const id = promptId.trim();
  if (!JOB_ID.test(id) || !isServerStorageEnabled()) return;
  try {
    inStudioWrite(() => {
      const db = getStudioDb();
      db.prepare(
        'INSERT OR REPLACE INTO kv (scope, key, json, updated_at) VALUES (?, ?, ?, ?)'
      ).run(SCOPE, `${TOOL_JOB_KEY}:${id}`, encodeJson({ v: 1 }), now);
      // As many as there are graphs, oldest out first. (';' follows ':'.)
      db.prepare(
        `DELETE FROM kv WHERE scope = ? AND key IN (
           SELECT key FROM kv WHERE scope = ? AND key >= ? AND key < ?
           ORDER BY updated_at DESC, rowid DESC LIMIT -1 OFFSET ?
         )`
      ).run(SCOPE, SCOPE, `${TOOL_JOB_KEY}:`, `${TOOL_JOB_KEY};`, limit);
    });
  } catch (error) {
    console.error("[tool-jobs] a tool's job could not be noted as one:", error);
  }
}
