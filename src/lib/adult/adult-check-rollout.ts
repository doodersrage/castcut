/**
 * The one-time pass over adult marks made before the server's record of adult checks
 * (server-check-record design §4, 2026-12-08) — its own release, a data change: a dry run on a
 * copy of the data first (counts only), and a way back (below).
 *
 * What it does with each owner's marks:
 *  - A sealed 'passed' mark whose file is unchanged since the mark (the content-hash rollout's
 *    seal: kv `adult-seals` c 'sealed', with the hash): kept — recorded on that content's row as
 *    passed, `by` the rollout, source 'page-reported'. With the setting "Re-check page-reported
 *    passes too" on (kv `adult-check-settings`, off by default) it is re-checked instead.
 *  - A 'passed' mark that is changed, unsealed or whose file is missing: held as pending
 *    (record `rollout:<entry id>`) and queued for the server's check.
 *  - Held records (pending, a legacy 'unchecked', withheld-because-unchecked): kept held, and
 *    queued when the server knows an address for them; withheld records: kept as they are.
 *  - Server-run records (a run's clip, a master cut, an explicit hold): imported as decided by
 *    the server (nothing changes — they are the server's already).
 * It looks only at marks newer than its last run (kv `adult-check-record-rollout`), so running
 * it again after an upgrade-downgrade-upgrade only adds what is new.
 *
 * The way back: every hold it adds is a register record named `rollout:<entry id>`; `undo`
 * removes exactly those (and its kv key) — nothing else it wrote changes what an older release
 * does (the adult_checks rows are ignored there). Pure planning here; the script
 * (scripts/adult-check-rollout.mts) reads the data and, without --dry-run, applies the plan.
 */

import { normalizeAdultSha256, type GalleryAdultCheck } from '../gallery/adult-check';

export type RolloutEntry = {
  id: string;
  promptId?: string;
  status?: string;
  completedAt?: number;
  queuedAt?: number;
  images?: readonly { filename?: string; subfolder?: string; type?: string }[];
  adultCheck?: GalleryAdultCheck | null;
};

export type RolloutRecord = { s: string; h?: string; k?: string[]; p?: string; t?: number };

export type RolloutOwnerInput = {
  owner: string;
  /** The server's Gallery rows (held ones are stubs with no file names). */
  entries: readonly RolloutEntry[];
  /** The owner's held register entries. */
  register: Readonly<Record<string, RolloutRecord>>;
  /** The content-hash rollout's seal results by entry id. */
  seals: Readonly<Record<string, { c: string; h?: string }>>;
};

export type RolloutAction =
  | { kind: 'keep-pass'; owner: string; entryId: string; sha256: string }
  | { kind: 'recheck-pass'; owner: string; entryId: string; ref: string | null; why: string }
  | { kind: 'queue-held'; owner: string; recordId: string; ref: string | null }
  | { kind: 'keep-withheld'; owner: string; recordId: string }
  | { kind: 'server-decided'; owner: string; recordId: string };

export type RolloutCounts = {
  owners: number;
  /** Sealed, unchanged page passes kept (recorded as page-reported). */
  keptPasses: number;
  /** Page passes held again and re-checked: changed, unsealed or missing (or the setting on). */
  recheckChanged: number;
  recheckUnsealed: number;
  recheckMissing: number;
  /** Unchanged passes re-checked only because the setting is on. */
  recheckBySetting: number;
  /** …of the re-checked, how many the server has no file address for (it waits for a page). */
  recheckNoAddress: number;
  /** Held records kept held and queued (pending / legacy unchecked). */
  heldQueued: number;
  /** …of those, no address known to the server (held until a page sends it). */
  heldNoAddress: number;
  /** Withheld records kept as they are. */
  withheldKept: number;
  /** Server-made records (run clips, master cuts, explicit holds): already the server's. */
  serverDecided: number;
  /** Marks older than the last run, skipped. */
  skippedOld: number;
  /** Gallery rows with no adult mark (not touched). */
  unmarked: number;
};

export function emptyRolloutCounts(): RolloutCounts {
  return {
    owners: 0,
    keptPasses: 0,
    recheckChanged: 0,
    recheckUnsealed: 0,
    recheckMissing: 0,
    recheckBySetting: 0,
    recheckNoAddress: 0,
    heldQueued: 0,
    heldNoAddress: 0,
    withheldKept: 0,
    serverDecided: 0,
    skippedOld: 0,
    unmarked: 0,
  };
}

const SERVER_RECORD = /^(?:clip:|derived:|explicit:|check:|link:)/;

function refOf(entry: RolloutEntry): string | null {
  const first = entry.images?.[0];
  const filename = first?.filename?.trim();
  if (!filename) return null;
  const params = new URLSearchParams({
    filename,
    subfolder: first?.subfolder?.trim() ?? '',
    type: first?.type?.trim() || 'output',
  });
  return `/api/comfyui/view?${params.toString()}`;
}

/** The plan for every owner, and its counts. Nothing is changed here. */
export function planAdultCheckRollout(
  owners: readonly RolloutOwnerInput[],
  options: { recheckPagePasses?: boolean; since?: number } = {}
): { actions: RolloutAction[]; counts: RolloutCounts } {
  const counts = emptyRolloutCounts();
  const actions: RolloutAction[] = [];
  const since = options.since ?? 0;
  for (const input of owners) {
    counts.owners += 1;
    const { owner } = input;
    for (const entry of input.entries) {
      const check = entry.adultCheck;
      if (!check) {
        counts.unmarked += 1;
        continue;
      }
      if (check.state !== 'passed') continue; // held marks: read from the register below
      if ((check.at ?? 0) <= since && since > 0) {
        counts.skippedOld += 1;
        continue;
      }
      const seal = input.seals[entry.id];
      const sha = normalizeAdultSha256(check.sha256) ?? normalizeAdultSha256(seal?.h);
      const sealed = seal?.c === 'sealed' && sha;
      if (sealed && !options.recheckPagePasses) {
        counts.keptPasses += 1;
        actions.push({ kind: 'keep-pass', owner, entryId: entry.id, sha256: sha });
        continue;
      }
      const why = sealed
        ? 'the setting asks for page-reported passes to be re-checked'
        : seal?.c === 'changed'
          ? 'its file changed since the mark'
          : seal?.c === 'missing'
            ? 'its file was missing when the marks were sealed'
            : 'its mark was never tied to the file';
      if (sealed) counts.recheckBySetting += 1;
      else if (seal?.c === 'changed') counts.recheckChanged += 1;
      else if (seal?.c === 'missing') counts.recheckMissing += 1;
      else counts.recheckUnsealed += 1;
      const ref = refOf(entry);
      if (!ref) counts.recheckNoAddress += 1;
      actions.push({ kind: 'recheck-pass', owner, entryId: entry.id, ref, why });
    }
    const byId = new Map(input.entries.map(entry => [entry.id, entry]));
    for (const [recordId, record] of Object.entries(input.register)) {
      if ((record.t ?? 0) <= since && since > 0) {
        counts.skippedOld += 1;
        continue;
      }
      if (SERVER_RECORD.test(recordId)) {
        counts.serverDecided += 1;
        actions.push({ kind: 'server-decided', owner, recordId });
        continue;
      }
      if (recordId.startsWith('rollout:')) continue;
      if (record.s === 'withheld') {
        counts.withheldKept += 1;
        actions.push({ kind: 'keep-withheld', owner, recordId });
        continue;
      }
      const entry = byId.get(recordId);
      const ref = entry ? refOf(entry) : null;
      counts.heldQueued += 1;
      if (!ref) counts.heldNoAddress += 1;
      actions.push({ kind: 'queue-held', owner, recordId, ref });
    }
  }
  return { actions, counts };
}

/** The register record id a rollout hold uses (the way back removes exactly these). */
export function rolloutRecordId(entryId: string): string {
  return `rollout:${entryId}`;
}

/** The register without the rollout's own holds (`undo`). */
export function withoutRolloutHolds<T>(entries: Readonly<Record<string, T>>): Record<string, T> {
  return Object.fromEntries(Object.entries(entries).filter(([id]) => !id.startsWith('rollout:')));
}
