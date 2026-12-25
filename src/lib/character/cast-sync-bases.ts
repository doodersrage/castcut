/**
 * This browser's side of #644: two browsers changing one Cast. Each Cast edited here keeps the
 * version the edits started from (os.ts `syncBases`) until the server has them; a push sends it
 * beside the data, and the answer, or the startup pull, says which fields both browsers changed.
 * Those are asked about on the Cast page. The questions themselves are not stored: a page closed
 * before the answer asks again from the starting version on its next load.
 */
import { pushSystemTrayMessage } from '../app/system-tray-messages';
import { withSuppressedDurableSyncPush } from '../storage/browser-storage';
import type { CastEdits, CastEditsMerged, CastPushReply } from '../storage/record-list-sync';
import {
  basesAfterReply,
  basesWithSent,
  getPart,
  putPart,
  samePart,
  type MergeClash,
  type MergeRecord,
} from '../storage/record-three-way';
import { forgetServerCopy, registerStoragePushCompanion } from '../storage/sync';
import { CAST_MERGE_RULES } from './cast-merge-fields';
import {
  characterHomeHref,
  readStore,
  writeStore,
  writeSyncBases,
  type CastSyncBases,
  type CharacterRecord,
} from './os';

const record = (character: CharacterRecord) => character as unknown as MergeRecord;
const records = (bases: readonly CharacterRecord[]) => bases as unknown as MergeRecord[];
const characters = (bases: readonly MergeRecord[]) => bases as unknown as CharacterRecord[];

type CastSyncState = {
  /** Per Cast: what both browsers changed, with the server's value. */
  clashes: Readonly<Record<string, readonly MergeClash[]>>;
  /** Casts the server has newer text for than this page shows. */
  newer: ReadonlySet<string>;
};
const NOTHING: CastSyncState = { clashes: {}, newer: new Set() };
let state = NOTHING;
const listeners = new Set<() => void>();
/** Casts whose tray notice was shown for the question now open. */
const announced = new Set<string>();

function setState(next: CastSyncState): void {
  state = next;
  for (const listener of listeners) listener();
}

/** Bookkeeping, not an edit: no push for it, and no time or record changes. */
function writeBases(change: (bases: CastSyncBases) => void): void {
  const store = readStore();
  const bases = { ...store.syncBases };
  change(bases);
  if (JSON.stringify(bases) === JSON.stringify(store.syncBases ?? {})) return;
  withSuppressedDurableSyncPush(() => writeSyncBases(bases));
}

function ask(id: string, clashes: readonly MergeClash[]): void {
  const next = { ...state.clashes };
  const character = readStore().characters.find(entry => entry.id === id);
  // The same text here by now: nothing to ask.
  const open = character
    ? clashes.filter(
        clash => !samePart(getPart(record(character), clash.path, CAST_MERGE_RULES), clash.value)
      )
    : [];
  if (open.length > 0) next[id] = open;
  else delete next[id];
  setState({ ...state, clashes: next });
  if (open.length === 0) {
    announced.delete(id);
  } else if (!announced.has(id)) {
    announced.add(id);
    pushSystemTrayMessage({
      text: `"${character!.name}" was also changed in another browser. Choose what to keep.`,
      href: characterHomeHref(id),
      actionLabel: 'Choose',
      ttlMs: 0,
    });
  }
}

/** A push of the Cast: the starting versions go with it, and it becomes one until it is answered. */
export function castPushCompanion(data: unknown): {
  fields: { castBases?: CastSyncBases };
  answered: (reply: unknown) => void;
} {
  const sent = new Map(
    ((data as { characters?: CharacterRecord[] })?.characters ?? []).map(entry => [entry.id, entry])
  );
  const castBases = Object.fromEntries(
    Object.entries(readStore().syncBases ?? {}).filter(([id]) => sent.has(id))
  );
  const ids = Object.keys(castBases);
  if (ids.length > 0) {
    writeBases(bases => {
      for (const id of ids) {
        bases[id] = characters(basesWithSent(records(bases[id] ?? []), record(sent.get(id)!)));
      }
    });
  }
  return {
    fields: ids.length > 0 ? { castBases } : {},
    answered: reply => {
      const cast = (reply as { cast?: CastPushReply } | null)?.cast;
      // A server from before this: the starting versions stay for one that knows them.
      if (!cast) return;
      const settled: string[] = [];
      writeBases(bases => {
        const now = new Map(readStore().characters.map(entry => [entry.id, entry]));
        for (const id of ids) {
          const character = now.get(id);
          if (!character || !bases[id]) continue;
          const next = basesAfterReply({
            bases: records(bases[id]),
            sent: record(sent.get(id)!),
            now: record(character),
            clashes: cast.clashes?.[id] ?? [],
            rules: CAST_MERGE_RULES,
          });
          if (!next) continue;
          settled.push(id);
          if (next.length > 0) bases[id] = characters(next);
          else delete bases[id];
        }
      });
      setState({ ...state, newer: new Set(cast.newer ?? []) });
      for (const id of settled) ask(id, cast.clashes?.[id] ?? []);
    },
  };
}

/** What the startup pull merges with: this browser's edited Casts against the server's. */
export function castEditsForPull(
  mine: readonly CharacterRecord[] | undefined,
  server: readonly CharacterRecord[] | undefined
): CastEdits {
  return {
    bases: (readStore().syncBases ?? {}) as unknown as CastEdits['bases'],
    mine,
    server,
    pull: true,
  };
}

/** After the pull was written: this page has the server's text, and asks about its clashes. */
export function castPullApplied({ clashes }: Pick<CastEditsMerged, 'clashes'>): void {
  setState({ ...state, newer: new Set() });
  for (const id of new Set([...Object.keys(state.clashes), ...Object.keys(clashes)])) {
    ask(id, clashes[id] ?? []);
  }
}

/**
 * The user's choice for one field. `mine`: the server's value counts as what this edit started
 * from, so the next push puts mine there. `other`: the server's value replaces it here. If the
 * server's changed again meanwhile, that push asks again.
 */
export function answerCastClash(id: string, clash: MergeClash, keep: 'mine' | 'other'): void {
  const store = readStore();
  const withTheirs = (character: CharacterRecord) =>
    putPart(
      record(character),
      clash.path,
      clash.value,
      CAST_MERGE_RULES
    ) as unknown as CharacterRecord;
  const bases = { ...store.syncBases };
  if (bases[id]) bases[id] = bases[id].map(withTheirs);
  if (keep === 'mine') {
    // The Cast didn't change, only what it is compared with: pushed all the same.
    forgetServerCopy('studio-extras');
    writeSyncBases(bases);
  } else {
    const characters = store.characters.map(entry =>
      entry.id === id ? { ...withTheirs(entry), updatedAt: Date.now() } : entry
    );
    writeStore({ ...store, characters }, bases);
  }
  const key = JSON.stringify(clash.path);
  ask(
    id,
    (state.clashes[id] ?? []).filter(open => JSON.stringify(open.path) !== key)
  );
}

export const subscribeCastSyncState = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const castSyncState = (): CastSyncState => state;

/** While the page is drawn on the server there is nothing to ask. */
export const serverCastSyncState = (): CastSyncState => NOTHING;

/** Test hook. */
export function resetCastSyncState(): void {
  announced.clear();
  setState(NOTHING);
}

registerStoragePushCompanion('studio-extras', castPushCompanion);
