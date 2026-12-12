/**
 * Leads and supporting parts (Cast brief item 5). A part made a Cast member from a script's
 * Who's who ("Make … Cast") is a supporting part, and keeps the script it came from. Everyone else
 * is a lead: a record with no role (every record made before roles existed) reads as a lead, so
 * nothing leaves anyone's Cast grid.
 *
 * The Cast grid shows the leads first-hand and the supporting parts on a filter; Cast pickers list
 * the leads, then the supporting parts of the open script or film. Pure, and shared (no Play
 * imports): the film's scripts are handed in.
 */

export type CastRole = 'lead' | 'supporting';

/** The script a supporting part was made from: its id, the lead it is for, and its name then. */
export type CastSourceScript = { scriptId: string; castId?: string; name?: string };

/** The record fields this reads (os.ts CharacterRecord has them). */
export type CastRoleFields = { castRole?: CastRole; sourceScript?: CastSourceScript };

const MAX_ID = 200;
const MAX_NAME = 120;

function readId(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, MAX_ID) : '';
}

/** A stored role, or undefined for anything else (unset, malformed: a lead). */
export function normalizeCastRole(raw: unknown): CastRole | undefined {
  return raw === 'lead' || raw === 'supporting' ? raw : undefined;
}

/** A stored source script, or undefined when it names no script. */
export function normalizeCastSourceScript(raw: unknown): CastSourceScript | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  const scriptId = readId(value.scriptId);
  if (!scriptId) return undefined;
  const castId = readId(value.castId);
  const name = typeof value.name === 'string' ? value.name.trim().slice(0, MAX_NAME) : '';
  return { scriptId, ...(castId ? { castId } : {}), ...(name ? { name } : {}) };
}

/**
 * The record with its role fields read through their normalisers: malformed ones are dropped
 * (the key goes, so it reads as a lead), good ones kept as they are. A record with neither field
 * comes back as it was, the same object.
 */
export function normalizeCastRoleFields<T extends object>(record: T): T {
  const source = record as T & { castRole?: unknown; sourceScript?: unknown };
  if (!('castRole' in source) && !('sourceScript' in source)) return record;
  const { castRole: rawRole, sourceScript: rawSource, ...rest } = source;
  const castRole = normalizeCastRole(rawRole);
  const sourceScript = normalizeCastSourceScript(rawSource);
  const sameSource = sourceScript && JSON.stringify(sourceScript) === JSON.stringify(rawSource);
  if (castRole === rawRole && (rawSource === undefined || sameSource)) return record;
  return {
    ...rest,
    ...(castRole ? { castRole } : {}),
    ...(sourceScript ? { sourceScript } : {}),
  } as T;
}

/** Their role: supporting only when marked so; anything else (unset, malformed) is a lead. */
export function castRoleOf(record: { castRole?: unknown } | null | undefined): CastRole {
  return record?.castRole === 'supporting' ? 'supporting' : 'lead';
}

export function isSupportingCast(record: { castRole?: unknown } | null | undefined): boolean {
  return castRoleOf(record) === 'supporting';
}

/** Where a supporting part came from, read safely (old or malformed records: none). */
export function castSourceScriptOf(
  record: { sourceScript?: unknown } | null | undefined
): CastSourceScript | undefined {
  return normalizeCastSourceScript(record?.sourceScript);
}

/** The fields a Cast member made from a script's part gets: supporting, and the script. */
export function supportingPartFields(script: {
  id: string;
  castId?: string;
  name?: string;
}): Required<Pick<CastRoleFields, 'castRole'>> & Pick<CastRoleFields, 'sourceScript'> {
  const sourceScript = normalizeCastSourceScript({
    scriptId: script.id,
    castId: script.castId,
    name: script.name,
  });
  return { castRole: 'supporting', ...(sourceScript ? { sourceScript } : {}) };
}

/** "Make a lead": the record as a lead. The source script stays, as where they started. */
export function asLead<T extends CastRoleFields>(record: T): T {
  return { ...record, castRole: 'lead' };
}

/** A script as the film scope reads it (scene-scripts.ts SavedScript has these). */
export type CastScopeScript = {
  id: string;
  castId?: string;
  castMap?: Record<string, string | null> | undefined;
};

/**
 * The open script or film a list is for. `scriptId`: the open script (Who's who). Else the film
 * of `leadId` (the Cast on Film): every script for that lead.
 */
export type CastFilmScope = {
  leadId?: string | null;
  scriptId?: string | null;
  scripts?: readonly CastScopeScript[];
};

function mappedIn(script: CastScopeScript | undefined, id: string): boolean {
  return Boolean(script?.castMap && Object.values(script.castMap).includes(id));
}

/**
 * In this film: the open script's (or film's) lead, the parts its Who's who gives to Cast
 * members, and the supporting parts made from it. No script and no lead: nobody.
 */
export function castInFilm(
  record: { id: string; sourceScript?: unknown },
  scope: CastFilmScope
): boolean {
  const id = record.id;
  const scripts = scope.scripts ?? [];
  const source = castSourceScriptOf(record);
  const scriptId = scope.scriptId?.trim();
  if (scriptId) {
    const script = scripts.find(entry => entry.id === scriptId);
    const leadId = script?.castId ?? scope.leadId?.trim();
    return id === leadId || source?.scriptId === scriptId || mappedIn(script, id);
  }
  const leadId = scope.leadId?.trim();
  if (!leadId) return false;
  if (id === leadId || source?.castId === leadId) return true;
  return scripts.some(
    script => script.castId === leadId && (script.id === source?.scriptId || mappedIn(script, id))
  );
}

export type CastGridView = 'leads' | 'supporting' | 'film';

/** Whether a Cast card shows in a view of the grid (leads: the default). */
export function castGridShows(
  record: { id: string; castRole?: unknown; sourceScript?: unknown },
  view: CastGridView,
  scope: CastFilmScope
): boolean {
  if (view === 'film') return castInFilm(record, scope);
  return castRoleOf(record) === (view === 'supporting' ? 'supporting' : 'lead');
}

/**
 * A Cast picker's list: the leads (in the order given), then the supporting parts of the open
 * script or film. `keepIds` (the one picked now) are listed even when outside both, last, so a
 * picker never shows a choice it cannot name.
 */
export function castPickerOrder<
  T extends { id: string; castRole?: unknown; sourceScript?: unknown },
>(
  cast: readonly T[],
  scope: CastFilmScope & { keepIds?: ReadonlyArray<string | null | undefined> }
): T[] {
  const leads = cast.filter(member => !isSupportingCast(member));
  const supporting = cast.filter(member => isSupportingCast(member));
  const inFilm = supporting.filter(member => castInFilm(member, scope));
  const listed = new Set([...leads, ...inFilm].map(member => member.id));
  const keep = new Set((scope.keepIds ?? []).filter((id): id is string => Boolean(id)));
  const kept = supporting.filter(member => !listed.has(member.id) && keep.has(member.id));
  return [...leads, ...inFilm, ...kept];
}
