/**
 * The one-time pass over adult marks made before the server's record (adult/adult-check-rollout.ts
 * plans it): reading every owner's marks from a database — the live one, or a copy opened
 * read-only for the dry run — and applying or undoing the plan. Its own release; never run on
 * start-up.
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  planAdultCheckRollout,
  rolloutRecordId,
  withoutRolloutHolds,
  type RolloutAction,
  type RolloutCounts,
  type RolloutEntry,
  type RolloutOwnerInput,
  type RolloutRecord,
} from '@/lib/adult/adult-check-rollout';
import { normalizeAdultCheckSettings } from '@/lib/adult/adult-check-record';
import { adultMediaKeys, normalizeAdultSha256 } from '@/lib/gallery/adult-check';
import { enqueueAdultCheck, readAdultCheckRow, recordAdultAge } from './adult-check-records';
import { readAdultHeldRegisterFresh, writeAdultHeldRegisterAsServer } from './adult-held';
import { kvScopeForUser, readKv, writeKv, deleteKv } from './kv';
import { getStudioDb } from './studio-db';

export const ADULT_CHECK_ROLLOUT_KEY = 'adult-check-record-rollout';

export type RolloutState = { v: 1; done: boolean; at: number; counts: RolloutCounts };

const json = (text: unknown): unknown => {
  if (typeof text !== 'string') return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** Every owner's marks, register and seals, from `db` (read only). */
export function readRolloutInputs(db: DatabaseSync): {
  owners: RolloutOwnerInput[];
  recheckPagePasses: boolean;
  since: number;
} {
  const byScope = new Map<string, RolloutOwnerInput>();
  const ownerOf = (scope: string) => {
    let input = byScope.get(scope);
    if (!input) {
      input = { owner: scope, entries: [], register: {}, seals: {} };
      byScope.set(scope, input);
    }
    return input;
  };
  const rows = db.prepare('SELECT owner, json FROM gallery_entries').all() as Array<{
    owner: string;
    json: string;
  }>;
  for (const row of rows) {
    const entry = json(row.json) as RolloutEntry | null;
    if (!entry?.id) continue;
    const owner = row.owner.trim() === '_global' ? '' : row.owner;
    (ownerOf(kvScopeForUser(owner)).entries as RolloutEntry[]).push(entry);
  }
  const kv = (key: string) =>
    db.prepare('SELECT scope, json FROM kv WHERE key = ?').all(key) as Array<{
      scope: string;
      json: string;
    }>;
  for (const row of kv('adult-held-register')) {
    const entries = (json(row.json) as { entries?: Record<string, RolloutRecord> } | null)?.entries;
    if (entries && typeof entries === 'object') ownerOf(row.scope).register = entries;
  }
  for (const row of kv('adult-seals')) {
    const entries = (
      json(row.json) as { entries?: Record<string, { c: string; h?: string }> } | null
    )?.entries;
    if (entries && typeof entries === 'object') ownerOf(row.scope).seals = entries;
  }
  const settings = kv('adult-check-settings').find(row => row.scope === 'global');
  const state = kv(ADULT_CHECK_ROLLOUT_KEY).find(row => row.scope === 'global');
  const last = json(state?.json) as Partial<RolloutState> | null;
  return {
    owners: [...byScope.values()],
    recheckPagePasses: normalizeAdultCheckSettings(json(settings?.json)).recheckPagePasses,
    since: typeof last?.at === 'number' ? last.at : 0,
  };
}

/** The plan for a database (counts only matter for the dry run). */
export function planRolloutFor(
  db: DatabaseSync,
  options: { recheckPagePasses?: boolean } = {}
): { actions: RolloutAction[]; counts: RolloutCounts; recheckPagePasses: boolean; since: number } {
  const inputs = readRolloutInputs(db);
  const recheckPagePasses = options.recheckPagePasses ?? inputs.recheckPagePasses;
  return {
    ...planAdultCheckRollout(inputs.owners, { recheckPagePasses, since: inputs.since }),
    recheckPagePasses,
    since: inputs.since,
  };
}

const userOf = (scope: string) => (scope.startsWith('user:') ? scope.slice(5) : '');

/**
 * Apply the plan to the live database (PROMPT_DATA_DIR): kept passes recorded as page-reported,
 * passes to re-check held (`rollout:<id>`) and queued, held records queued. Returns its counts.
 */
export function applyAdultCheckRollout(
  options: { recheckPagePasses?: boolean; now?: number } = {}
): RolloutCounts {
  const now = options.now ?? Date.now();
  const db = getStudioDb();
  const plan = planRolloutFor(db, options);
  const entries = new Map<string, RolloutEntry>();
  for (const owner of readRolloutInputs(db).owners) {
    for (const entry of owner.entries) entries.set(`${owner.owner}\u0000${entry.id}`, entry);
  }
  const holds = new Map<string, Array<{ id: string; record: RolloutRecord }>>();
  for (const action of plan.actions) {
    if (action.kind === 'keep-pass') {
      // The server's own result for this content, if any, stands.
      if (readAdultCheckRow(action.sha256)?.age) continue;
      recordAdultAge(
        action.sha256,
        {
          verdict: 'pass',
          reason: 'page-reported pass, file unchanged since the mark',
          source: 'page-reported',
        },
        now,
        { instance: 'rollout', pid: process.pid, version: 'rollout' }
      );
    } else if (action.kind === 'recheck-pass') {
      const entry = entries.get(`${action.owner}\u0000${action.entryId}`);
      const h = normalizeAdultSha256(entry?.adultCheck?.sha256);
      const list = holds.get(action.owner) ?? [];
      list.push({
        id: rolloutRecordId(action.entryId),
        record: {
          ...(entry?.promptId ? { p: entry.promptId } : {}),
          ...(h ? { h } : {}),
          k: entry ? adultMediaKeys(entry) : [],
          s: 'pending',
          t: now,
        },
      });
      holds.set(action.owner, list);
      if (action.ref) {
        enqueueAdultCheck(
          {
            owner: action.owner,
            ref: action.ref,
            need: 'classify',
            entryId: action.entryId,
            promptId: entry?.promptId,
            reason: `re-checked: ${action.why}`,
          },
          now
        );
      }
    } else if (action.kind === 'queue-held' && action.ref) {
      enqueueAdultCheck(
        { owner: action.owner, ref: action.ref, need: 'age', entryId: action.recordId },
        now
      );
    }
  }
  for (const [scope, list] of holds) {
    const owner = userOf(scope);
    const previous = readAdultHeldRegisterFresh(owner);
    const next = { v: 1 as const, entries: { ...previous.entries } };
    for (const { id, record } of list) next.entries[id] = { k: [], ...record } as never;
    writeAdultHeldRegisterAsServer(owner, previous, next);
  }
  writeKv('global', ADULT_CHECK_ROLLOUT_KEY, {
    v: 1,
    done: true,
    at: now,
    counts: plan.counts,
  } satisfies RolloutState);
  return plan.counts;
}

/**
 * The way back: every hold the pass added (`rollout:<id>`) comes off each owner's register, and
 * its key goes. The rows it wrote stay (an older release ignores them; a later pass reuses them).
 */
export function undoAdultCheckRollout(): { removed: number } {
  const db = getStudioDb();
  const scopes = (
    db.prepare("SELECT scope FROM kv WHERE key = 'adult-held-register'").all() as Array<{
      scope: string;
    }>
  ).map(row => row.scope);
  let removed = 0;
  for (const scope of scopes) {
    const owner = userOf(scope);
    const previous = readAdultHeldRegisterFresh(owner);
    const kept = withoutRolloutHolds(previous.entries);
    removed += Object.keys(previous.entries).length - Object.keys(kept).length;
    writeAdultHeldRegisterAsServer(owner, previous, { v: 1, entries: kept });
  }
  deleteKv('global', ADULT_CHECK_ROLLOUT_KEY);
  return { removed };
}

export function readAdultCheckRolloutState(): RolloutState | null {
  return readKv<RolloutState>('global', ADULT_CHECK_ROLLOUT_KEY);
}
