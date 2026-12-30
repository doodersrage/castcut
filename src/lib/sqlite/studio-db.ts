import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { resolvePromptDataDir } from '@/lib/prompt/data-paths';
import { importLegacyJsonFiles } from './json-import';

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS schema_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS kv (
  scope TEXT NOT NULL,
  key TEXT NOT NULL,
  json TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (scope, key)
);

CREATE TABLE IF NOT EXISTS gallery_entries (
  owner TEXT NOT NULL,
  id TEXT NOT NULL,
  prompt_id TEXT,
  queued_at INTEGER,
  completed_at INTEGER,
  json TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (owner, id)
);
CREATE INDEX IF NOT EXISTS idx_gallery_owner_sort
  ON gallery_entries (owner, completed_at DESC, queued_at DESC);

CREATE TABLE IF NOT EXISTS gallery_deleted_ids (
  owner TEXT NOT NULL,
  id TEXT NOT NULL,
  deleted_at INTEGER NOT NULL,
  PRIMARY KEY (owner, id)
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL COLLATE NOCASE,
  json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username ON users (username);

CREATE TABLE IF NOT EXISTS groups (
  id TEXT PRIMARY KEY,
  json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  revoked INTEGER NOT NULL DEFAULT 0,
  last_seen_at INTEGER NOT NULL,
  json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id, revoked);

CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  hash TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_api_keys_hash ON api_keys (hash);

CREATE TABLE IF NOT EXISTS mcp_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  label TEXT NOT NULL,
  prefix TEXT NOT NULL,
  hash TEXT NOT NULL,
  scopes TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_mcp_tokens_hash ON mcp_tokens (hash);
CREATE INDEX IF NOT EXISTS idx_mcp_tokens_user ON mcp_tokens (user_id, revoked_at);

CREATE TABLE IF NOT EXISTS password_reset_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT PRIMARY KEY,
  at INTEGER NOT NULL,
  json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_at ON audit_log (at DESC);

CREATE TABLE IF NOT EXISTS llm_usage (
  id TEXT PRIMARY KEY,
  at INTEGER NOT NULL,
  user_id TEXT,
  json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_llm_usage_at ON llm_usage (at DESC);

CREATE TABLE IF NOT EXISTS analytics_snapshots (
  user_id TEXT PRIMARY KEY,
  captured_at INTEGER NOT NULL,
  json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS analytics_history (
  user_id TEXT NOT NULL,
  captured_at INTEGER NOT NULL,
  json TEXT NOT NULL,
  PRIMARY KEY (user_id, captured_at)
);

-- Screenplays, one row per script (M6 V6: out of the whole-blob tool settings). A deleted one
-- keeps its row as a tombstone (json NULL, removed_at set), so a device that has not caught up
-- cannot bring it back.
CREATE TABLE IF NOT EXISTS scene_scripts (
  scope TEXT NOT NULL,
  id TEXT NOT NULL,
  cast_id TEXT,
  json TEXT,
  updated_at INTEGER NOT NULL,
  removed_at INTEGER,
  PRIMARY KEY (scope, id)
);

-- The graph each render was submitted with, as ComfyUI received it (M7 T4): the exact replay
-- of a take on any device, and after ComfyUI restarts (its history lives in memory).
CREATE TABLE IF NOT EXISTS submitted_graphs (
  prompt_id TEXT PRIMARY KEY,
  comfy_url TEXT,
  model TEXT,
  graph TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS submitted_graphs_created ON submitted_graphs (created_at);

CREATE TABLE IF NOT EXISTS collab_rooms (
  project_id TEXT PRIMARY KEY,
  json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
`;

type CachedDb = {
  path: string;
  db: DatabaseSync;
};

/**
 * One connection for the whole process: the production build has more than one copy of this module
 * (routes, start-up), and each would open its own.
 */
const shared = globalThis as { __castcutStudioDb?: CachedDb | null };

/** Absolute path of the studio SQLite file (WAL sidecars live beside it). */
export function studioDbPath(): string {
  const dir = resolvePromptDataDir();
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, 'studio.sqlite');
}

export function studioDbFileExists(): boolean {
  try {
    return fs.existsSync(studioDbPath());
  } catch {
    return false;
  }
}

function applyPragmas(db: DatabaseSync): void {
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
}

/**
 * The database's schema, versioned (FINISHING_PLAN Phase 2, 2026-11-13): `PRAGMA user_version`
 * says which of these ran. `STUDIO_DB_MIGRATIONS[n]` takes a database at version n to n + 1, in
 * its own transaction. Version 1 is the tables as 3.17 has them: a database made before versions
 * (user_version 0, with `schema_meta.schema_version` '1') already has them, and gets the stamp.
 * A change to a table adds a step here (ALTER, a copy, a backfill), with a test on the old one.
 */
export const STUDIO_DB_MIGRATIONS: ReadonlyArray<(db: DatabaseSync) => void> = [
  db => db.exec(SCHEMA_SQL),
  // 2 (2026-11-13, FINISHING_PLAN Phase 3): who renders a Scene run — a lease one renderer
  // (a tab, another device, later the server) holds and renews (sqlite/scene-run-leases.ts).
  db =>
    db.exec(`CREATE TABLE IF NOT EXISTS scene_run_leases (
      scope TEXT NOT NULL,
      run_id TEXT NOT NULL,
      holder TEXT NOT NULL,
      renewed_at INTEGER NOT NULL,
      PRIMARY KEY (scope, run_id)
    );`),
  // 3 (2026-11-13, Phase 3 step 1b): each Scene run's record as its renderer last saved it
  // (sqlite/scene-runs.ts) — what the server's job watcher and runner read.
  db =>
    db.exec(`CREATE TABLE IF NOT EXISTS scene_runs (
      scope TEXT NOT NULL,
      id TEXT NOT NULL,
      cast_id TEXT NOT NULL,
      json TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (scope, id)
    );
    CREATE INDEX IF NOT EXISTS scene_runs_recent ON scene_runs (scope, updated_at);`),
  // 4 (2026-11-13, Phase 3 step 3): the server's watch over handed-off runs' jobs
  // (sqlite/run-watch-jobs.ts) — seen in ComfyUI, landed, queued again, cancelled.
  db =>
    db.exec(`CREATE TABLE IF NOT EXISTS run_watch_jobs (
      prompt_id TEXT PRIMARY KEY,
      run_id TEXT,
      scene_id TEXT,
      comfy_url TEXT,
      seen_at INTEGER,
      landed_at INTEGER,
      landed_json TEXT,
      requeued_at INTEGER,
      requeued_as TEXT,
      cancelled_at INTEGER
    );`),
  // 5 (2026-11-13, Phase 3 step 2): a run's inputs frozen at Start, and the shadow check of each
  // take's decisions against them (sqlite/scene-run-bundles.ts).
  db =>
    db.exec(`CREATE TABLE IF NOT EXISTS scene_run_bundles (
      scope TEXT NOT NULL,
      run_id TEXT NOT NULL,
      json TEXT NOT NULL,
      captured_at INTEGER NOT NULL,
      PRIMARY KEY (scope, run_id)
    );
    CREATE TABLE IF NOT EXISTS scene_run_shadow (
      scope TEXT NOT NULL,
      run_id TEXT NOT NULL,
      scene_id TEXT NOT NULL,
      at INTEGER NOT NULL,
      diffs_json TEXT NOT NULL,
      page_json TEXT NOT NULL,
      server_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS scene_run_shadow_run ON scene_run_shadow (scope, run_id, at);`),
  // 6 (2026-11-14, Phase 3 step 8): a run the server renders — its working copy of the Scene
  // settings (resumed after a restart), and what it changed, in order, for the page to apply
  // (the patch queue; sqlite/scene-run-patches.ts).
  db =>
    db.exec(`CREATE TABLE IF NOT EXISTS scene_run_state (
      scope TEXT NOT NULL,
      run_id TEXT NOT NULL,
      json TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (scope, run_id)
    );
    CREATE TABLE IF NOT EXISTS scene_run_patches (
      scope TEXT NOT NULL,
      run_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      json TEXT NOT NULL,
      at INTEGER NOT NULL,
      PRIMARY KEY (scope, run_id, seq)
    );`),
  // 7 (2026-12-05, stage 1 jobs): the server's long jobs (clip finishing, Make longer, film
  // encodes) as last seen, so one asked about after a restart answers — finished, or stopped by
  // the restart — instead of being unknown (sqlite/server-jobs.ts). Only added: nothing moves.
  db =>
    db.exec(`CREATE TABLE IF NOT EXISTS server_jobs (
      kind TEXT NOT NULL,
      id TEXT NOT NULL,
      status TEXT NOT NULL,
      boot TEXT NOT NULL,
      json TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (kind, id)
    );
    CREATE INDEX IF NOT EXISTS server_jobs_age ON server_jobs (updated_at);`),
  // 8 (2026-12-05, stage 1 jobs): what the server has to say when a long job ends — a clip
  // finished, a film kept, a render ready — for every page to say it, also after the page that
  // started it was closed (sqlite/server-notices.ts). Only added: nothing moves.
  db =>
    db.exec(`CREATE TABLE IF NOT EXISTS server_notices (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      key TEXT NOT NULL UNIQUE,
      owner TEXT NOT NULL,
      at INTEGER NOT NULL,
      json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS server_notices_owner ON server_notices (owner, seq);`),
  // 9 (2026-12-05, stage 1 narration lines): lines read aloud, kept on the server under the keys
  // Cut's browser cache uses (film/read-lines.ts), so a cut on any page — or a server job — reuses
  // them (sqlite/read-lines.ts). Only added: the browser cache stays as it is, nothing moves.
  db =>
    db.exec(`CREATE TABLE IF NOT EXISTS read_lines (
      owner TEXT NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      at INTEGER NOT NULL,
      PRIMARY KEY (owner, key)
    );
    CREATE INDEX IF NOT EXISTS read_lines_age ON read_lines (owner, at);`),
  // 10 (2026-12-08, the owner rule): who each ComfyUI job and file belongs to — recorded when the
  // app queues a job, learns its outputs, or uploads a file — and what the picture check said
  // about a file no one could be traced to (sqlite/comfy-file-owners.ts). Only added: older
  // releases never read these tables, and nothing else moves.
  db =>
    db.exec(`CREATE TABLE IF NOT EXISTS comfy_owned_jobs (
      prompt_id TEXT NOT NULL,
      owner TEXT NOT NULL,
      origin TEXT NOT NULL,
      comfy_url TEXT,
      at INTEGER NOT NULL,
      landed_at INTEGER,
      PRIMARY KEY (prompt_id, owner)
    );
    CREATE INDEX IF NOT EXISTS comfy_owned_jobs_recent ON comfy_owned_jobs (owner, at);
    CREATE TABLE IF NOT EXISTS comfy_owned_files (
      file_key TEXT NOT NULL,
      owner TEXT NOT NULL,
      origin TEXT NOT NULL,
      prompt_id TEXT,
      at INTEGER NOT NULL,
      PRIMARY KEY (file_key, owner)
    );
    CREATE TABLE IF NOT EXISTS comfy_file_checks (
      file_key TEXT NOT NULL,
      sha256 TEXT NOT NULL,
      state TEXT NOT NULL,
      reason TEXT,
      at INTEGER NOT NULL,
      PRIMARY KEY (file_key, sha256)
    );`),
];
export const STUDIO_DB_VERSION = STUDIO_DB_MIGRATIONS.length;

export function studioDbVersion(db: DatabaseSync): number {
  const row = db.prepare('PRAGMA user_version').get() as { user_version?: unknown } | undefined;
  const at = Number(row?.user_version);
  return Number.isInteger(at) && at > 0 ? at : 0;
}

export function migrateSchema(db: DatabaseSync): void {
  // Every table this release uses exists, whatever the version (as before versions).
  db.exec(SCHEMA_SQL);
  const from = studioDbVersion(db);
  // A newer release's database (then rolled back): left as it is, never stepped down.
  if (from >= STUDIO_DB_VERSION) return;
  for (let at = from; at < STUDIO_DB_VERSION; at += 1) {
    db.exec('BEGIN IMMEDIATE');
    try {
      STUDIO_DB_MIGRATIONS[at]!(db);
      db.exec(`PRAGMA user_version = ${at + 1}`);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  db.prepare('INSERT OR REPLACE INTO schema_meta (key, value) VALUES (?, ?)').run(
    'schema_version',
    String(STUDIO_DB_VERSION)
  );
}

/** Open (or reuse) the process-wide studio database. Imports leftover JSON once per path. */
export function getStudioDb(): DatabaseSync {
  const cached = shared.__castcutStudioDb;
  // (Asked for thousands of times in one answer: the folder is made only to open it.)
  if (cached && cached.path === path.join(resolvePromptDataDir(), 'studio.sqlite')) {
    return cached.db;
  }
  const dbPath = studioDbPath();
  closeStudioDb();
  const db = new DatabaseSync(dbPath, { timeout: 5000 });
  applyPragmas(db);
  migrateSchema(db);
  shared.__castcutStudioDb = { path: dbPath, db };
  importLegacyJsonFiles();
  return db;
}

export function closeStudioDb(): void {
  const cached = shared.__castcutStudioDb;
  if (!cached) {
    return;
  }
  try {
    cached.db.close();
  } catch {
    // Already closed or never opened.
  }
  shared.__castcutStudioDb = null;
}

export function withStudioTransaction<T>(fn: (db: DatabaseSync) => T): T {
  const db = getStudioDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn(db);
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Ignore rollback failures after a failed BEGIN.
    }
    throw error;
  }
}

/**
 * Read, change and write as one step, in one transaction.
 * A caller already in a transaction is joined (what `fn` wrote is undone alone when it throws).
 * `fn` must not wait (no promise).
 */
export function inStudioWrite<T>(fn: () => T): T {
  const db = getStudioDb();
  if (!db.isTransaction) return withStudioTransaction(fn);
  db.exec('SAVEPOINT studio_write');
  try {
    const result = fn();
    db.exec('RELEASE studio_write');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK TO studio_write');
      db.exec('RELEASE studio_write');
    } catch {
      // The outer transaction was rolled back already.
    }
    throw error;
  }
}

/** Is a transaction open here? What is read now may still be undone: never keep it in memory. */
export function studioDbInTransaction(): boolean {
  return getStudioDb().isTransaction;
}

const stampReaders = new WeakMap<
  DatabaseSync,
  { id: number; others: StatementSync; own: StatementSync }
>();
let stampIds = 0;

/**
 * Changes whenever anything was written to the database: by this connection (`total_changes()`) or
 * by another one (`data_version`). For what is kept in memory: take it
 * before reading; while it stays the same, nothing read since has changed. Throws when it can't
 * be read.
 */
export function studioDbStamp(): string {
  const db = getStudioDb();
  let reader = stampReaders.get(db);
  if (!reader) {
    stampIds += 1;
    reader = {
      id: stampIds,
      others: db.prepare('PRAGMA data_version'),
      own: db.prepare('SELECT total_changes() AS changes'),
    };
    stampReaders.set(db, reader);
  }
  const others = reader.others.get() as { data_version?: number } | undefined;
  const own = reader.own.get() as { changes?: number } | undefined;
  if (typeof others?.data_version !== 'number' || typeof own?.changes !== 'number') {
    throw new Error('the database did not say whether it changed');
  }
  return `${reader.id}:${others.data_version}:${own.changes}`;
}

export function getSchemaMeta(key: string): string | null {
  const row = getStudioDb().prepare('SELECT value FROM schema_meta WHERE key = ?').get(key) as
    { value?: string } | undefined;
  return typeof row?.value === 'string' ? row.value : null;
}

export function setSchemaMeta(key: string, value: string): void {
  getStudioDb()
    .prepare('INSERT OR REPLACE INTO schema_meta (key, value) VALUES (?, ?)')
    .run(key, value);
}

export function encodeJson(value: unknown): string {
  return JSON.stringify(value);
}

export function decodeJson<T>(raw: string): T {
  return JSON.parse(raw) as T;
}
