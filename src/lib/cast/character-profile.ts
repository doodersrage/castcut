/**
 * Who a Cast member is, for the writers (Cast item 1, 2026-12-15): sample lines, history, what
 * they want and what they would never do or say. Kept on the Cast record as `characterProfile`
 * (declared in play/cast.ts), read only through normalizeCastCharacterProfile. The Character
 * section on Cast → Bible shows these beside the personality (bio.personality) and manner
 * (speech.manner), which stay where they were. Never read by still or clip prompts.
 *
 * Pure (no storage): the writers' server code reads it too; saving is play/cast.ts
 * saveCastCharacterProfile.
 *
 * Stored-data rules (saved-data-changes): optional; no field means "nothing written". An older
 * version keeps the field it does not know (character-os normalizeCharacterRecord keeps unknown
 * fields), so going back loses nothing.
 */

import type { CharacterRecord } from '../character/os';

export type CastCharacterProfile = {
  /** How they sound, in their own words: up to three short lines. */
  sampleLines?: string[];
  history?: string;
  wants?: string;
  /** What they would never do or say. */
  never?: string;
};

export const CHARACTER_SAMPLE_LINES_MAX = 3;
export const CHARACTER_SAMPLE_LINE_CHARS = 120;
export const CHARACTER_HISTORY_MAX = 600;
export const CHARACTER_WANTS_MAX = 300;
export const CHARACTER_NEVER_MAX = 300;

function clean(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max).trim() : '';
}

/** Trimmed, capped, empty parts dropped; undefined when nothing is left (or not an object). */
export function normalizeCastCharacterProfile(raw: unknown): CastCharacterProfile | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const sampleLines = [
    ...new Set(
      (Array.isArray(record.sampleLines) ? record.sampleLines : [])
        .map(line => clean(line, CHARACTER_SAMPLE_LINE_CHARS).replace(/^["“]+|["”]+$/g, ''))
        .filter(Boolean)
    ),
  ].slice(0, CHARACTER_SAMPLE_LINES_MAX);
  const history = clean(record.history, CHARACTER_HISTORY_MAX);
  const wants = clean(record.wants, CHARACTER_WANTS_MAX);
  const never = clean(record.never, CHARACTER_NEVER_MAX);
  const next: CastCharacterProfile = {
    ...(sampleLines.length ? { sampleLines } : {}),
    ...(history ? { history } : {}),
    ...(wants ? { wants } : {}),
    ...(never ? { never } : {}),
  };
  return Object.keys(next).length ? next : undefined;
}

/**
 * The record's field tidied whenever a Cast record is normalised (registered by play/features.ts).
 * Nothing left — including the `{}` a Clear stores — removes the key.
 */
export function normalizeCharacterProfileField(character: CharacterRecord): CharacterRecord {
  if (!('characterProfile' in character)) return character;
  const profile = normalizeCastCharacterProfile(character.characterProfile);
  if (profile) return { ...character, characterProfile: profile };
  const { characterProfile: _dropped, ...rest } = character;
  void _dropped;
  return rest as CharacterRecord;
}

/**
 * What a change to the personality would lose: the current text when there is one and the new
 * text differs (replaced or cleared); null when nothing would be lost. Every personality the
 * record holds counts as the user's: the app can't tell who wrote it (owner, 2026-12-10).
 */
export function personalityLoss(
  current: string | null | undefined,
  next: string | null | undefined
): string | null {
  const before = current?.replace(/\s+/g, ' ').trim() ?? '';
  const after = next?.replace(/\s+/g, ' ').trim() ?? '';
  return before && before !== after ? before : null;
}

/** The Character's parts the Suggest answer can fill: the four above plus personality and manner. */
export type CastCharacterDraft = CastCharacterProfile & { personality?: string; manner?: string };

export type CastCharacterFieldKey = keyof CastCharacterDraft;

/** Every part, as printed on the Character sheet (all six). */
export const CAST_CHARACTER_FIELD_KEYS: readonly CastCharacterFieldKey[] = [
  'personality',
  'manner',
  'sampleLines',
  'history',
  'wants',
  'never',
];

/**
 * What Suggest may fill (review, 2026-12-15): the personality and the four new parts. Not the
 * manner — Suggest reads it as context; it is How they talk's own field, edited only there.
 */
export type CastCharacterFillKey = Exclude<CastCharacterFieldKey, 'manner'>;
export const CAST_CHARACTER_FILL_KEYS: readonly CastCharacterFillKey[] = [
  'personality',
  'sampleLines',
  'history',
  'wants',
  'never',
];

function isEmptyPart(value: string | string[] | undefined): boolean {
  return Array.isArray(value) ? value.every(line => !line.trim()) : !value?.trim();
}

export function sameCharacterPart(
  a: string | string[] | undefined,
  b: string | string[] | undefined
): boolean {
  const flat = (value: string | string[] | undefined) =>
    (Array.isArray(value) ? value.join('\n') : (value ?? '')).replace(/\s+/g, ' ').trim();
  return flat(a) === flat(b);
}

/**
 * Suggest fills empty parts only (owner, Cast Q6). `filled` is the Character with the empty parts
 * filled from the suggestion; `wouldReplace` lists the parts the user wrote that the suggestion
 * would change. Those are replaced only after the user says yes (`withReplaced`).
 */
export function fillEmptyCharacterParts(
  current: CastCharacterDraft,
  suggestion: CastCharacterDraft
): { filled: CastCharacterDraft; wouldReplace: CastCharacterFillKey[] } {
  const filled: CastCharacterDraft = { ...current };
  const wouldReplace: CastCharacterFillKey[] = [];
  for (const key of CAST_CHARACTER_FILL_KEYS) {
    const offered = suggestion[key];
    if (isEmptyPart(offered)) continue;
    if (isEmptyPart(current[key])) {
      (filled as Record<string, unknown>)[key] = offered;
    } else if (!sameCharacterPart(current[key], offered)) {
      wouldReplace.push(key);
    }
  }
  return { filled, wouldReplace };
}

export function withReplaced(
  filled: CastCharacterDraft,
  suggestion: CastCharacterDraft,
  keys: readonly CastCharacterFillKey[]
): CastCharacterDraft {
  const next: CastCharacterDraft = { ...filled };
  for (const key of keys) (next as Record<string, unknown>)[key] = suggestion[key];
  return next;
}

/** The Character as it stands on a Cast record: the four parts plus personality and manner. */
export function castCharacterDraft(
  character: Pick<CharacterRecord, 'characterProfile' | 'bio' | 'speech'>
): CastCharacterDraft {
  const profile = normalizeCastCharacterProfile(character.characterProfile) ?? {};
  const personality = character.bio?.personality?.trim();
  const manner = character.speech?.manner?.trim();
  return {
    ...(personality ? { personality } : {}),
    ...(manner ? { manner } : {}),
    ...profile,
  };
}

/** bio.personality's cap (parseRoleplayBio), and speech.manner's: cast/speech.ts CAST_MANNER_MAX is this one. */
export const CHARACTER_PERSONALITY_MAX = 800;
export const CHARACTER_MANNER_MAX = 120;

/** A Character as sent to or from the server (Suggest): capped like what the Cast stores. */
export function normalizeCastCharacterDraft(raw: unknown): CastCharacterDraft {
  const record =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const personality = clean(record.personality, CHARACTER_PERSONALITY_MAX);
  const manner = clean(record.manner, CHARACTER_MANNER_MAX);
  return {
    ...(personality ? { personality } : {}),
    ...(manner ? { manner } : {}),
    ...normalizeCastCharacterProfile(record),
  };
}

/** Plain-text labels for the Character's parts (Character sheet print, the replace question). */
export const CAST_CHARACTER_LABELS: Record<CastCharacterFieldKey, string> = {
  personality: 'Personality',
  manner: 'How they talk',
  sampleLines: 'Sample lines',
  history: 'History',
  wants: 'Wants',
  never: 'Would never',
};

/** The Character as label / text pairs for the printed Character sheet; empty parts are left out. */
export function castCharacterSheetNotes(
  character: Pick<CharacterRecord, 'characterProfile' | 'bio' | 'speech'>
): Array<[string, string]> {
  const draft = castCharacterDraft(character);
  const notes: Array<[string, string]> = [];
  for (const key of CAST_CHARACTER_FIELD_KEYS) {
    const value = draft[key];
    const text = Array.isArray(value) ? value.map(line => `“${line}”`).join('\n') : value;
    if (text?.trim()) notes.push([CAST_CHARACTER_LABELS[key], text.trim()]);
  }
  return notes;
}

/** The Story writer's Character block, at most (characters): ~150 tokens beside the bio. */
export const STORY_CHARACTER_MAX = 600;

/**
 * The lead's Character for Story's scene writer (Cast item 1): how they talk, what they want and
 * would never do, two sample lines marked as how they sound, their history. The personality is
 * not here (the bio has it). Too long: history goes first, then the second line, would never,
 * wants, the first line. '' when there is nothing. Read only by the scenes call
 * (roleplay-generator.ts generateRoleplayScenes), never a still or clip prompt.
 */
export function castCharacterStoryBlock(raw: unknown, max = STORY_CHARACTER_MAX): string {
  const draft = normalizeCastCharacterDraft(raw);
  const lines = (draft.sampleLines ?? []).slice(0, 2);
  const drop = new Set<string>();
  let keep = lines.length;
  const build = () => {
    const body = [
      draft.manner ? `- Talks: ${draft.manner}` : '',
      !drop.has('wants') && draft.wants ? `- Wants: ${draft.wants}` : '',
      !drop.has('never') && draft.never ? `- Would never: ${draft.never}` : '',
      keep
        ? `- How they sound — don’t reuse these words: ${lines
            .slice(0, keep)
            .map(line => `“${line}”`)
            .join(' / ')}`
        : '',
      !drop.has('history') && draft.history ? `- History: ${draft.history}` : '',
    ].filter(Boolean);
    return body.length
      ? `Who they are (from their Cast — keep to it; it is not what happens next):\n${body.join('\n')}`
      : '';
  };
  const steps = [
    () => drop.add('history'),
    () => (keep = Math.min(keep, 1)),
    () => drop.add('never'),
    () => drop.add('wants'),
    () => (keep = 0),
  ];
  let text = build();
  for (const step of steps) {
    if (text.length <= max) break;
    step();
    text = build();
  }
  return text.slice(0, max);
}
