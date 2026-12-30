/**
 * Who each ComfyUI job and file belongs to (2026-12-08, the owner rule). ComfyUI keeps no owner:
 * every signed-in user could open any file in its output, input or temp folder by name. The app
 * now records an owner where it knows one:
 *
 *  - a job, when the app queues it (`p:` — its prompt id), with the ComfyUI it went to;
 *  - a job's outputs, when the app learns them (its status, history or a server job's wait) — each
 *    file under the job's owners, by the same fingerprint the adult check uses (adultFileKey);
 *  - a file the app uploads to ComfyUI's input folder.
 *
 * Owners: a user id; '' (COMFY_OWNER_SHARED) — the local user with sign-in off, or work no one
 * owns (a scheduled batch), which every signed-in user's Gallery shows too; '@admin'
 * (COMFY_OWNER_ADMIN) — a file no one could be traced to, which belongs to the install's
 * administrator (comfy-file-access-server.ts).
 *
 * Files and jobs the app made before this table existed are taken from what each user's saved
 * data and Gallery named at that moment (once, the first time the table is used): never from a
 * later save, so nobody can claim a file by writing its name into their data.
 *
 * Keys only — never a prompt or a picture. Older releases never read these tables.
 */

import { isEarlierAgePass } from '../adult/age-passes';
import { isAuthEnabled } from '@/lib/auth/store';
import { adultFileKey } from '@/lib/gallery/adult-check';
import { canonicalServiceAddress } from '@/lib/server/url-safety';
import { encodeJson, getSchemaMeta, getStudioDb, inStudioWrite, setSchemaMeta } from './studio-db';
import { deleteKv, readKv, writeKv } from './kv';

export const COMFY_OWNER_SHARED = '';
export const COMFY_OWNER_ADMIN = '@admin';

export type ComfyFileRef = { filename?: string; subfolder?: string; type?: string };

/** How an owner was recorded. */
export type ComfyOwnerOrigin =
  /** The app queued the job. */
  | 'queued'
  /** An output of a job the app queued. */
  | 'output'
  /** Uploaded by the app to ComfyUI's input folder. */
  | 'upload'
  /** Named by a user's saved data or Gallery before this table existed. */
  | 'before'
  /** No one could be traced to it: the install's administrator's. */
  | 'untraced';

export type ComfyFileCheckState = 'pending' | 'clear' | 'withheld';

export type ComfyFileCheck = {
  state: ComfyFileCheckState;
  reason: string | null;
  at: number;
};

const BACKFILL_META_KEY = 'comfy-owner-backfill';
/**
 * sqlite/adult-held.ts's kv key. The adult check's keys here are not imported (that module reads
 * this one's neighbours): a test checks they match the writers' own.
 */
export const ADULT_HELD_REGISTER_KEY = 'adult-held-register';
/**
 * Records the adult check writes about files, never what a user saved (sqlite/adult-held.ts's
 * links, gallery/adult-seal-server.ts's seals and rollout): not read by the one pass. A link
 * names what a result was made from — the address it was read from — never who owns that file.
 */
export const ADULT_CHECK_RECORD_KEYS: ReadonlySet<string> = new Set([
  'adult-derived-links',
  'adult-job-sources',
  'adult-own-check',
  'adult-full-check',
  'adult-job-rating',
  'adult-job-rating-since',
  'adult-job-tool',
  'adult-seals',
  'adult-hash-rollout',
  'comfy-input-sha',
  'comfy-file-job',
  'picture-version',
]);

/** One of those keys, or a row of one kept per job or file (`adult-job-sources:<prompt id>`). */
export function isAdultCheckRecordKey(key: string): boolean {
  const colon = key.indexOf(':');
  return ADULT_CHECK_RECORD_KEYS.has(colon >= 0 ? key.slice(0, colon) : key);
}
const FILE_KEY = /^f:[0-9a-f]{16}$/;

const ownerOf = (owner: string | null | undefined) => owner?.trim() ?? '';

/* ---------------------------------- what saved data names ---------------------------------- */

const VIEW_PATH = /\/api\/comfyui\/view\?[^\s"'<>]*/g;
const PROMPT_ID = /^[A-Za-z0-9_-]{8,80}$/;

/**
 * The ComfyUI files and job ids a stored value names: objects with a `filename` (and its
 * `subfolder` / `type`), the app's own `/api/comfyui/view?…` addresses, and `promptId` fields.
 * Pure (the backfill and its tests).
 */
export function storedComfyRefs(value: unknown): { files: ComfyFileRef[]; promptIds: string[] } {
  const files: ComfyFileRef[] = [];
  const promptIds = new Set<string>();
  const seen = new Set<unknown>();
  const visitString = (text: string) => {
    if (!text.includes('/api/comfyui/view?')) return;
    for (const match of text.matchAll(VIEW_PATH)) {
      try {
        const params = new URL(match[0].replace(/&amp;/g, '&'), 'http://castcut.invalid')
          .searchParams;
        const filename = params.get('filename')?.trim();
        if (filename) {
          files.push({
            filename,
            subfolder: params.get('subfolder')?.trim() ?? '',
            type: params.get('type')?.trim() || 'output',
          });
        }
      } catch {
        // not an address
      }
    }
  };
  const visit = (node: unknown, depth: number) => {
    if (depth > 64 || node === null || node === undefined) return;
    if (typeof node === 'string') return visitString(node);
    if (typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const item of node) visit(item, depth + 1);
      return;
    }
    const record = node as Record<string, unknown>;
    if (typeof record.filename === 'string' && record.filename.trim()) {
      files.push({
        filename: record.filename.trim(),
        subfolder: typeof record.subfolder === 'string' ? record.subfolder.trim() : '',
        type: typeof record.type === 'string' && record.type.trim() ? record.type.trim() : 'output',
      });
    }
    if (typeof record.promptId === 'string' && PROMPT_ID.test(record.promptId.trim())) {
      promptIds.add(record.promptId.trim());
    }
    for (const child of Object.values(record)) visit(child, depth + 1);
  };
  visit(value, 0);
  return { files, promptIds: [...promptIds] };
}

/** The owner a kv scope's data belongs to ('user:<id>' → id; 'global' → shared); null: none. */
function ownerOfKvScope(scope: string): string | null {
  if (scope === 'global') return COMFY_OWNER_SHARED;
  if (scope.startsWith('user:') && scope.length > 5) return scope.slice(5);
  return null;
}

let backfilledFor: string | null = null;

const BACKFILL_REPORT_KEY = 'comfy-owner-backfill-report';

/** How the one-time back-fill went, for the administrator (file-access-server.ts tells them). */
export type ComfyOwnerBackfillReport = {
  /**
   * done: every row read. partial: done, but `unreadable` rows could not be read (their files
   * stay untraced: the administrator's, checked on first open). failed: nothing was recorded;
   * it is tried again on the next start.
   */
  state: 'done' | 'partial' | 'failed';
  /** Saved-data and Gallery rows that could not be read (bad JSON, unexpected shape). */
  unreadable: number;
  /** Why it failed (the error's message), when it did. */
  reason?: string;
  at: number;
};

function writeBackfillReport(report: ComfyOwnerBackfillReport): void {
  try {
    setSchemaMeta(BACKFILL_REPORT_KEY, JSON.stringify(report));
  } catch {
    // read-only: the report is a courtesy, the next start tries again anyway
  }
}

/** The last back-fill's report, or null when none has run. */
export function comfyOwnerBackfillReport(): ComfyOwnerBackfillReport | null {
  try {
    const raw = getSchemaMeta(BACKFILL_REPORT_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<ComfyOwnerBackfillReport>;
    if (value.state !== 'done' && value.state !== 'partial' && value.state !== 'failed')
      return null;
    return {
      state: value.state,
      unreadable: Number.isFinite(value.unreadable) ? Number(value.unreadable) : 0,
      ...(typeof value.reason === 'string' ? { reason: value.reason } : {}),
      at: Number(value.at) || 0,
    };
  } catch {
    return null;
  }
}

/**
 * Once per data folder: what every user's saved data and Gallery named before the table existed.
 * A database pass (no folder is listed). Never throws. A row that can't be read is skipped and
 * counted (the report says how many). If the pass itself fails, nothing is marked done: the next
 * start tries again (not this process — it would fail the same way on every file opened).
 */
export function ensureComfyOwnerBackfill(now = Date.now()): void {
  const dir = process.env.PROMPT_DATA_DIR ?? '';
  if (backfilledFor === dir) return;
  backfilledFor = dir;
  let db: ReturnType<typeof getStudioDb>;
  try {
    db = getStudioDb();
    // Done (a time). 'failed' was written by a build before this one: tried again.
    const done = getSchemaMeta(BACKFILL_META_KEY);
    if (done && done !== 'failed') return;
  } catch (error) {
    writeBackfillReport({ state: 'failed', unreadable: 0, reason: messageOf(error), at: now });
    return;
  }
  let unreadable = 0;
  try {
    const insertFile = db.prepare(
      `INSERT OR IGNORE INTO comfy_owned_files (file_key, owner, origin, prompt_id, at)
       VALUES (?, ?, 'before', NULL, ?)`
    );
    const insertJob = db.prepare(
      `INSERT OR IGNORE INTO comfy_owned_jobs (prompt_id, owner, origin, comfy_url, at, landed_at)
       VALUES (?, ?, 'before', NULL, ?, ?)`
    );
    const record = (owner: string, json: string) => {
      let value: unknown;
      try {
        value = JSON.parse(json);
      } catch {
        unreadable += 1;
        return;
      }
      const refs = storedComfyRefs(value);
      for (const file of refs.files) {
        const key = adultFileKey(file);
        if (key) insertFile.run(key, owner, now);
      }
      for (const promptId of refs.promptIds) insertJob.run(promptId, owner, now, now);
    };
    const recordHeldKeys = (owner: string, json: string) => {
      let entries: Record<string, { k?: unknown; p?: unknown }> = {};
      try {
        entries = (JSON.parse(json) as { entries?: typeof entries })?.entries ?? {};
      } catch {
        unreadable += 1;
        return;
      }
      for (const [id, record] of Object.entries(entries)) {
        // Only the Gallery's own takes (not a server clip's or an untraced file's hold).
        if (id.includes(':') || !record || typeof record !== 'object') continue;
        for (const key of Array.isArray(record.k) ? record.k : []) {
          if (typeof key === 'string' && FILE_KEY.test(key)) insertFile.run(key, owner, now);
        }
        if (typeof record.p === 'string' && PROMPT_ID.test(record.p)) {
          insertJob.run(record.p, owner, now, now);
        }
      }
    };
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const row of db.prepare('SELECT scope, key, json FROM kv').iterate() as Iterable<{
        scope?: unknown;
        key?: unknown;
        json?: unknown;
      }>) {
        if (typeof row.scope !== 'string') continue;
        if (typeof row.key === 'string' && isAdultCheckRecordKey(row.key)) continue;
        const owner = ownerOfKvScope(row.scope);
        if (owner === null) continue;
        if (typeof row.json !== 'string') {
          unreadable += 1;
          continue;
        }
        if (row.key === ADULT_HELD_REGISTER_KEY) {
          // A held take's Gallery row is kept as a stub with no file names; its keys are here.
          recordHeldKeys(owner, row.json);
          continue;
        }
        record(owner, row.json);
      }
      for (const row of db
        .prepare('SELECT owner, prompt_id, json FROM gallery_entries')
        .iterate() as Iterable<{ owner?: unknown; prompt_id?: unknown; json?: unknown }>) {
        if (typeof row.owner !== 'string' || typeof row.json !== 'string') {
          unreadable += 1;
          continue;
        }
        record(row.owner, row.json);
        if (typeof row.prompt_id === 'string' && row.prompt_id.trim()) {
          insertJob.run(row.prompt_id.trim(), row.owner, now, now);
        }
      }
      db.prepare('INSERT OR REPLACE INTO schema_meta (key, value) VALUES (?, ?)').run(
        BACKFILL_META_KEY,
        String(now)
      );
      db.exec('COMMIT');
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // nothing to roll back
      }
      throw error;
    }
  } catch (error) {
    // Nothing recorded and nothing marked done: the next start tries again. Until then the
    // files from before are untraced (the administrator's, checked on first open) — said.
    console.warn('[file-owner] could not read what saved data names:', error);
    writeBackfillReport({ state: 'failed', unreadable, reason: messageOf(error), at: now });
    return;
  }
  writeBackfillReport({ state: unreadable ? 'partial' : 'done', unreadable, at: now });
}

function messageOf(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 300);
}

/** Test hook: run the backfill again on the next use. */
export function resetComfyOwnerBackfillMemo(): void {
  backfilledFor = null;
}

/* ---------------------------------------- records ---------------------------------------- */

/** A job the app queued (or queued again for someone), with the ComfyUI it went to. */
export function recordComfyJobOwner(
  promptId: string | null | undefined,
  owner: string | null | undefined,
  options: { comfyUrl?: string | null; origin?: ComfyOwnerOrigin; now?: number } = {}
): void {
  const id = promptId?.trim();
  if (!id) return;
  ensureComfyOwnerBackfill();
  getStudioDb()
    .prepare(
      `INSERT INTO comfy_owned_jobs (prompt_id, owner, origin, comfy_url, at, landed_at)
       VALUES (?, ?, ?, ?, ?, NULL)
       ON CONFLICT (prompt_id, owner) DO UPDATE SET
         comfy_url = COALESCE(excluded.comfy_url, comfy_owned_jobs.comfy_url)`
    )
    .run(
      id,
      ownerOf(owner),
      options.origin ?? 'queued',
      options.comfyUrl?.trim() || null,
      options.now ?? Date.now()
    );
}

/** The owners of a job (empty: the app never queued it, or queued it before the table). */
export function comfyJobOwners(promptId: string | null | undefined): string[] {
  const id = promptId?.trim();
  if (!id) return [];
  ensureComfyOwnerBackfill();
  return (
    getStudioDb()
      .prepare('SELECT owner FROM comfy_owned_jobs WHERE prompt_id = ?')
      .all(id) as Array<{ owner: string }>
  ).map(row => row.owner);
}

/** Was this owner's job named by the data saved before the owner tables began ('before')? */
export function comfyJobFromSavedData(promptId: string, owner: string): boolean {
  if (!promptId) return false;
  ensureComfyOwnerBackfill();
  return Boolean(
    getStudioDb()
      .prepare(
        "SELECT 1 FROM comfy_owned_jobs WHERE prompt_id = ? AND owner = ? AND origin = 'before'"
      )
      .get(promptId, ownerOf(owner))
  );
}

/**
 * ComfyUI can use a file's name again, and `comfy_owned_files` keeps one job per file and owner:
 * the first. Each further job has a row of its own here, `comfy-file-job:<file key>:<prompt id>`
 * (scope 'global'; no storage namespace). One row per job, never pruned.
 */
export const COMFY_FILE_JOB_KEY = 'comfy-file-job';
const FILE_JOB_SCOPE = 'global';

/** The file is on record for this owner by now; when not for this job, the job gets its own row. */
function recordFurtherFileJob(key: string, owner: string, promptId: string, now: number): void {
  const db = getStudioDb();
  const row = db
    .prepare('SELECT prompt_id FROM comfy_owned_files WHERE file_key = ? AND owner = ?')
    .get(key, owner) as { prompt_id: string | null } | undefined;
  if (row?.prompt_id === promptId) return;
  // A job and a file both named by the data saved before this table: one from the other, as far as
  // is known, not a name used again.
  if (!row?.prompt_id && comfyJobFromSavedData(promptId, owner)) return;
  db.prepare('INSERT OR IGNORE INTO kv (scope, key, json, updated_at) VALUES (?, ?, ?, ?)').run(
    FILE_JOB_SCOPE,
    `${COMFY_FILE_JOB_KEY}:${key}:${promptId}`,
    encodeJson({ at: now }),
    now
  );
}

/** The further jobs that wrote a file under this name. Throws when they can't be read. */
export function furtherComfyFileJobs(key: string): string[] {
  const start = `${COMFY_FILE_JOB_KEY}:${key}:`;
  const rows = getStudioDb()
    .prepare('SELECT key FROM kv WHERE scope = ? AND key >= ? AND key < ?')
    .all(FILE_JOB_SCOPE, start, `${start.slice(0, -1)};`) as { key: string }[];
  return rows.map(row => row.key.slice(start.length));
}

/**
 * What is on record of many jobs and files, each asked for at once: the rows of further jobs are
 * read one time for all of them. Every answer throws when it can't be read.
 */
export function comfyJobRecords() {
  const db = getStudioDb();
  const start = `${COMFY_FILE_JOB_KEY}:`;
  let rows: { fileKey: string; job: string }[] | null = null;
  const further = () =>
    (rows ??= (
      db
        .prepare('SELECT key FROM kv WHERE scope = ? AND key >= ? AND key < ?')
        .all(FILE_JOB_SCOPE, start, `${start.slice(0, -1)};`) as { key: string }[]
    ).flatMap(({ key }) => {
      const [, fileKey, job] = /^[^:]+:(f:[0-9a-f]{16}):([^]*)$/.exec(key) ?? [];
      return fileKey && job ? [{ fileKey, job }] : [];
    }));
  const collect = (pairs: Iterable<readonly [string, string]>) => {
    const all = new Map<string, Set<string>>();
    for (const [key, value] of pairs) all.set(key, (all.get(key) ?? new Set()).add(value));
    return new Map([...all].map(([key, values]) => [key, [...values]]));
  };
  return {
    /**
     * The jobs that wrote each file, with '' for a further one that isn't known. A file with no job
     * on record isn't there (as readFileJobIds, adult/server-verdict-server.ts).
     */
    jobsOf(files: readonly string[]): Map<string, string[]> {
      const asked = new Set(files);
      const first = db
        .prepare(
          `SELECT file_key, prompt_id FROM comfy_owned_files
           WHERE file_key IN (SELECT value FROM json_each(?))`
        )
        .all(JSON.stringify([...asked])) as { file_key: string; prompt_id: string | null }[];
      const found = collect([
        ...first.map(row => [row.file_key, row.prompt_id ?? ''] as const),
        ...further().flatMap(row => (asked.has(row.fileKey) ? [[row.fileKey, row.job]] : [])),
      ] as [string, string][]);
      return new Map([...found].filter(([, jobs]) => jobs.some(Boolean)));
    },
    /** The files on record as each job's outputs. A job with none isn't there. */
    outputsOf(jobs: readonly string[]): Map<string, string[]> {
      const asked = new Set(jobs);
      const first = db
        .prepare(
          `SELECT file_key, prompt_id FROM comfy_owned_files
           WHERE prompt_id IN (SELECT value FROM json_each(?))`
        )
        .all(JSON.stringify([...asked])) as { file_key: string; prompt_id: string }[];
      return collect([
        ...first.map(row => [row.prompt_id, row.file_key] as const),
        ...further().flatMap(row => (asked.has(row.job) ? [[row.job, row.fileKey]] : [])),
      ] as [string, string][]);
    },
    /** Those of these jobs on record for this owner or the shared one; the operator's count as shared. */
    ownedBy(owner: string, jobs: readonly string[]): Set<string> {
      const found = db
        .prepare(
          `SELECT DISTINCT prompt_id FROM comfy_owned_jobs
           WHERE prompt_id IN (SELECT value FROM json_each(?)) AND owner IN (?, ?, ?)`
        )
        .all(
          JSON.stringify([...new Set(jobs)]),
          ownerOf(owner),
          COMFY_OWNER_SHARED,
          COMFY_OWNER_ADMIN
        ) as {
        prompt_id: string;
      }[];
      return new Set(found.map(row => row.prompt_id));
    },
  };
}

/**
 * A job's outputs, now known: each recorded under the job's owners (nothing when the job has
 * none — its files stay untraced), all or none of them. Returns how many owners they went to.
 */
export function recordComfyJobOutputs(
  promptId: string | null | undefined,
  files: readonly ComfyFileRef[],
  now = Date.now()
): number {
  const id = promptId?.trim();
  if (!id || files.length === 0) return 0;
  const owners = comfyJobOwners(id);
  if (owners.length === 0) return 0;
  const keys = [
    ...new Set(files.map(file => adultFileKey(file)).filter((key): key is string => !!key)),
  ];
  if (keys.length === 0) return 0;
  const db = getStudioDb();
  return inStudioWrite(() => {
    const insert = db.prepare(
      `INSERT OR IGNORE INTO comfy_owned_files (file_key, owner, origin, prompt_id, at)
     VALUES (?, ?, 'output', ?, ?)`
    );
    // Traced now: an earlier "no one's" record of the same file goes first, then the owner's row
    // is written (the administrator's own too).
    const untraced = db.prepare(
      `DELETE FROM comfy_owned_files WHERE file_key = ? AND owner = ? AND origin = 'untraced'`
    );
    for (const key of keys) {
      untraced.run(key, COMFY_OWNER_ADMIN);
      for (const owner of owners) {
        insert.run(key, owner, id, now);
        recordFurtherFileJob(key, owner, id, now);
      }
    }
    db.prepare(
      'UPDATE comfy_owned_jobs SET landed_at = ? WHERE prompt_id = ? AND landed_at IS NULL'
    ).run(now, id);
    return owners.length;
  });
}

/** A file recorded for an owner directly (an upload, an untraced file's administrator). */
export function recordComfyFileOwner(
  file: ComfyFileRef,
  owner: string | null | undefined,
  origin: ComfyOwnerOrigin,
  options: { promptId?: string | null; now?: number } = {}
): void {
  const key = adultFileKey(file);
  if (!key) return;
  ensureComfyOwnerBackfill();
  const db = getStudioDb();
  const promptId = options.promptId?.trim() || null;
  const now = options.now ?? Date.now();
  inStudioWrite(() => {
    // First, as in recordComfyJobOutputs.
    if (origin !== 'untraced') {
      db.prepare(
        `DELETE FROM comfy_owned_files WHERE file_key = ? AND owner = ? AND origin = 'untraced'`
      ).run(key, COMFY_OWNER_ADMIN);
    }
    db.prepare(
      `INSERT OR IGNORE INTO comfy_owned_files (file_key, owner, origin, prompt_id, at)
     VALUES (?, ?, ?, ?, ?)`
    ).run(key, ownerOf(owner), origin, promptId, now);
    if (promptId) recordFurtherFileJob(key, ownerOf(owner), promptId, now);
  });
}

export type ComfyFileOwnerRow = { owner: string; origin: ComfyOwnerOrigin };

/** Who a file belongs to, as recorded (empty: untraced). */
export function comfyFileOwners(file: ComfyFileRef): ComfyFileOwnerRow[] {
  const key = adultFileKey(file);
  return key ? comfyFileOwnersByKey(key) : [];
}

/** comfyFileOwners, for a file known by its key only. */
export function comfyFileOwnersByKey(key: string): ComfyFileOwnerRow[] {
  ensureComfyOwnerBackfill();
  return getStudioDb()
    .prepare('SELECT owner, origin FROM comfy_owned_files WHERE file_key = ?')
    .all(key) as ComfyFileOwnerRow[];
}

/** Is this job on record as one the app queued, for this account and no one else? */
function queuedForOnly(promptId: string, owner: string): boolean {
  return comfyJobSoleOwner(promptId) === owner;
}

/**
 * The one account a job is on record for: the app queued it for them, and no one else has a row on
 * it, one from saved data included. Null: anything else. Throws when it can't be read.
 */
export function comfyJobSoleOwner(promptId: string): string | null {
  ensureComfyOwnerBackfill();
  const rows = getStudioDb()
    .prepare('SELECT owner, origin FROM comfy_owned_jobs WHERE prompt_id = ?')
    .all(promptId) as ComfyFileOwnerRow[];
  const [row] = rows;
  if (rows.length !== 1 || !row!.owner || row!.owner === COMFY_OWNER_ADMIN) return null;
  return row!.origin === 'queued' ? row!.owner : null;
}

/**
 * The one account a file is on record for, by what the server recorded itself: an output or an
 * upload of theirs, and no row of anyone else, one from saved data included. What saved data named
 * is no proof (a file, or the only job an output is known by), unless a job the app queued for
 * them alone wrote the file too. Null: anything else (the shared account and an untraced file
 * too). Throws when it can't be read.
 */
export function comfyFileSoleOwner(key: string): string | null {
  ensureComfyOwnerBackfill();
  const rows = getStudioDb()
    .prepare('SELECT owner, origin, prompt_id AS job FROM comfy_owned_files WHERE file_key = ?')
    .all(key) as (ComfyFileOwnerRow & { job: string | null })[];
  const [row] = rows;
  if (rows.length !== 1 || !row!.owner || row!.owner === COMFY_OWNER_ADMIN) return null;
  const { owner, origin, job } = row!;
  if (origin === 'upload') return owner;
  if (origin === 'output' && !(job && comfyJobFromSavedData(job, owner))) return owner;
  if (origin !== 'output' && origin !== 'before') return null;
  const jobs = [...(job ? [job] : []), ...furtherComfyFileJobs(key)];
  return jobs.some(each => queuedForOnly(each, owner)) ? owner : null;
}

/**
 * Is this file on record for another account only (comfyFileSoleOwner)? What the server reads of it
 * is then never kept with a hold of `holder`'s. The shared and the administrator's lists are no
 * account's: no. Sign-in off, or it can't be told: no, so it is as for any file.
 */
export function comfyFileOnlyAnothers(
  holder: string | null | undefined,
  file: ComfyFileRef
): boolean {
  const account = ownerOf(holder);
  if (!account || account === '_global' || account === COMFY_OWNER_ADMIN || !isAuthEnabled()) {
    return false;
  }
  try {
    const key = adultFileKey(file);
    const owner = key ? comfyFileSoleOwner(key) : null;
    return owner !== null && owner !== account;
  } catch (error) {
    console.error('[file-owner] whose a file is could not be read:', error);
    return false;
  }
}

/**
 * Every file's owners on record, by file key (the Storage page's scan: one read, not one per
 * file). Read only.
 */
export function allComfyFileOwners(): Map<string, string[]> {
  ensureComfyOwnerBackfill();
  const out = new Map<string, string[]>();
  for (const row of getStudioDb()
    .prepare('SELECT file_key, owner FROM comfy_owned_files')
    .iterate() as Iterable<{ file_key: string; owner: string }>) {
    const list = out.get(row.file_key);
    if (list) list.push(row.owner);
    else out.set(row.file_key, [row.owner]);
  }
  return out;
}

/**
 * An owner's jobs whose outputs the app hasn't learned yet (queued in the last `withinMs`,
 * newest first): an output opened before its job's status was read is looked up there.
 */
export function unlandedComfyJobs(
  owner: string | null | undefined,
  options: { withinMs?: number; limit?: number; now?: number } = {}
): Array<{ promptId: string; comfyUrl: string | null }> {
  ensureComfyOwnerBackfill();
  const now = options.now ?? Date.now();
  const rows = getStudioDb()
    .prepare(
      `SELECT prompt_id, comfy_url FROM comfy_owned_jobs
       WHERE owner = ? AND landed_at IS NULL AND origin = 'queued' AND at >= ?
       ORDER BY at DESC LIMIT ?`
    )
    .all(ownerOf(owner), now - (options.withinMs ?? 24 * 3600_000), options.limit ?? 12) as Array<{
    prompt_id: string;
    comfy_url: string | null;
  }>;
  return rows.map(row => ({ promptId: row.prompt_id, comfyUrl: row.comfy_url }));
}

/** How long a job counts as in flight for the reader (see comfyJobsInFlight). */
export const COMFY_JOB_IN_FLIGHT_MS = 6 * 3600_000;

/**
 * Jobs the app queued — anyone's, or a server run's (run_watch_jobs) — not landed yet, queued in
 * the last `withinMs`: their outputs can be on disk before the app records whose they are. The
 * reader (file-access-server.ts) looks them up before it calls a file untraced, and while one is
 * in flight a file it can't trace is no one's to open yet.
 */
export function comfyJobsInFlight(
  options: {
    withinMs?: number;
    limit?: number;
    now?: number;
    /** Only jobs on this ComfyUI (or on none recorded): a file there can't be another's. */
    comfyUrl?: string;
  } = {}
): Array<{ promptId: string; comfyUrl: string | null }> {
  ensureComfyOwnerBackfill();
  const now = options.now ?? Date.now();
  const since = now - (options.withinMs ?? COMFY_JOB_IN_FLIGHT_MS);
  const limit = options.limit ?? 24;
  const db = getStudioDb();
  const owned = db
    .prepare(
      `SELECT prompt_id, comfy_url FROM comfy_owned_jobs
       WHERE landed_at IS NULL AND origin = 'queued' AND at >= ?
       ORDER BY at DESC LIMIT ?`
    )
    .all(since, limit) as Array<{ prompt_id: string; comfy_url: string | null }>;
  const watched = db
    .prepare(
      `SELECT prompt_id, comfy_url FROM run_watch_jobs
       WHERE seen_at >= ? AND landed_at IS NULL AND cancelled_at IS NULL AND requeued_at IS NULL
       ORDER BY seen_at DESC LIMIT ?`
    )
    .all(since, limit) as Array<{ prompt_id: string; comfy_url: string | null }>;
  const byId = new Map<string, string | null>();
  for (const row of [...owned, ...watched]) {
    if (!byId.has(row.prompt_id) || (!byId.get(row.prompt_id) && row.comfy_url)) {
      byId.set(row.prompt_id, row.comfy_url);
    }
  }
  // Addresses compared as the app compares them (localhost = 127.0.0.1, any case); one that
  // can't be read either way is kept — in flight, never dropped.
  const host = options.comfyUrl?.trim() ? canonicalServiceAddress(options.comfyUrl) : '';
  return [...byId]
    .filter(([, comfyUrl]) => {
      if (host === '' || !comfyUrl) return true;
      const own = canonicalServiceAddress(comfyUrl);
      return host === null || own === null || own === host;
    })
    .map(([promptId, comfyUrl]) => ({ promptId, comfyUrl }));
}

/**
 * A job ComfyUI has finished with — done with no picture, failed or cancelled — settled: no longer
 * in flight for the reader (comfyJobsInFlight). A job with pictures settles as they are recorded.
 */
export function settleComfyJob(promptId: string, now = Date.now()): void {
  const id = promptId.trim();
  if (!id) return;
  getStudioDb()
    .prepare('UPDATE comfy_owned_jobs SET landed_at = ? WHERE prompt_id = ? AND landed_at IS NULL')
    .run(now, id);
}

/* ------------------------------ the picture check of a file ------------------------------ */

/**
 * What the picture check (and gate) said about these bytes under this name; null: never read, or
 * passed on age before (isEarlierAgePass; a gate answer says so itself: gateVerdictOf).
 */
export function readComfyFileCheck(
  fileKey: string,
  sha256: string | null | undefined
): ComfyFileCheck | null {
  const row = readStoredFileCheck(fileKey, sha256);
  return row && !fileKey.startsWith('gate:') && isEarlierAgePass(row) ? null : row;
}

/** readComfyFileCheck, an earlier pass on age included: what was once said, not whether it may go. */
export function readStoredFileCheck(
  fileKey: string,
  sha256: string | null | undefined
): ComfyFileCheck | null {
  if (!sha256) return null;
  const row = getStudioDb()
    .prepare('SELECT state, reason, at FROM comfy_file_checks WHERE file_key = ? AND sha256 = ?')
    .get(fileKey, sha256) as { state?: string; reason?: string | null; at?: number } | undefined;
  if (!row || (row.state !== 'pending' && row.state !== 'clear' && row.state !== 'withheld')) {
    return null;
  }
  return { state: row.state, reason: row.reason ?? null, at: Number(row.at) || 0 };
}

/** The content hashes the picture check has read under this name, now or earlier. */
export function comfyFileContentsSeen(fileKey: string): string[] {
  const rows = getStudioDb()
    .prepare('SELECT sha256 FROM comfy_file_checks WHERE file_key = ?')
    .all(fileKey) as { sha256: string }[];
  return rows.map(row => row.sha256);
}

/** kv (scope `global`): the content hash of the bytes the app last wrote to a ComfyUI input. */
export const COMFY_INPUT_SHA_KEY = 'comfy-input-sha';
const INPUT_SHA_SCOPE = 'global';
const SHA256_HEX = /^[0-9a-f]{64}$/;

/**
 * Note the content hash of the bytes the app just wrote to a ComfyUI file (null: they aren't
 * known, as for a mask ComfyUI makes). Throws when it can't be written; the caller goes on, since
 * an unknown hash only means the file is read again.
 */
export function noteComfyInputSha(fileKey: string, sha256: string | null): void {
  const key = `${COMFY_INPUT_SHA_KEY}:${fileKey}`;
  const sha = sha256?.trim().toLowerCase() ?? '';
  if (SHA256_HEX.test(sha)) writeKv(INPUT_SHA_SCOPE, key, sha);
  else deleteKv(INPUT_SHA_SCOPE, key);
}

/**
 * Before anything writes to a ComfyUI file: its noted hash is no longer known (the file is read
 * again until new bytes are noted). Throws when it can't be dropped: the caller doesn't write.
 */
export function forgetComfyInputSha(file: ComfyFileRef): void {
  const key = adultFileKey(file);
  if (key) deleteKv(INPUT_SHA_SCOPE, `${COMFY_INPUT_SHA_KEY}:${key}`);
}

/**
 * The picture check's verdict (clear or withheld, not pending) for the bytes the app last wrote
 * to this file, with their hash; null when they aren't known or have no verdict yet. A file
 * written outside the app keeps the hash of what the app wrote.
 */
export function readComfyInputVerdict(
  fileKey: string,
  checkKey: string
): { sha256: string; state: 'clear' | 'withheld' } | null {
  const sha = readComfyInputSha(fileKey);
  if (!sha) return null;
  const check = readComfyFileCheck(checkKey, sha);
  if (check?.state !== 'clear' && check?.state !== 'withheld') return null;
  return { sha256: sha, state: check.state };
}

/** The content hash the app recorded when it wrote this input file; null when it has none. */
export function readComfyInputSha(fileKey: string): string | null {
  const sha = readKv<string>(INPUT_SHA_SCOPE, `${COMFY_INPUT_SHA_KEY}:${fileKey}`);
  return typeof sha === 'string' && SHA256_HEX.test(sha) ? sha : null;
}

export function writeComfyFileCheck(
  fileKey: string,
  sha256: string,
  state: ComfyFileCheckState,
  reason: string | null,
  now = Date.now()
): void {
  getStudioDb()
    .prepare(
      `INSERT OR REPLACE INTO comfy_file_checks (file_key, sha256, state, reason, at)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(fileKey, sha256, state, reason, now);
}

/**
 * Is there any pass that counts (isEarlierAgePass) under this key, whatever its content hash? (The
 * per-entry marker the server writes when it confirms a Gallery picture: adult/server-verdict-server.ts.)
 */
export function comfyFileCheckCleared(fileKey: string): boolean {
  const rows = getStudioDb()
    .prepare(`SELECT state, reason FROM comfy_file_checks WHERE file_key = ? AND state = 'clear'`)
    .all(fileKey) as { state: string; reason: string | null }[];
  return rows.some(row => !isEarlierAgePass(row));
}

/** Was a check asked for under this key that hasn't cleared (still waiting, or withheld)? */
export function comfyFileCheckOpen(fileKey: string): boolean {
  const row = getStudioDb()
    .prepare(
      `SELECT 1 AS found FROM comfy_file_checks WHERE file_key = ? AND state <> 'clear' LIMIT 1`
    )
    .get(fileKey) as { found?: number } | undefined;
  return row?.found === 1;
}
