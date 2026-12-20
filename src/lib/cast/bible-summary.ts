import { normalizeCastMarks } from '@/lib/cast/marks';
import { resolveCastPlace } from '@/lib/cast/places';
import { normalizeCastProps } from '@/lib/cast/props';
import { normalizeCastSpeech } from '@/lib/cast/speech';
import type { CharacterRecord } from '@/lib/character/os';
import type { LocationRecord } from '@/lib/location/records';

export type CastBibleSectionId =
  | 'cast-bible-appearance'
  | 'cast-bible-marks'
  | 'cast-bible-places'
  | 'cast-bible-props'
  | 'cast-bible-voice'
  | 'cast-bible-speech'
  | 'cast-bible-relationships'
  | 'cast-bible-persona'
  | 'cast-bible-bible';

export type CastBibleSummaryInput = {
  character: CharacterRecord;
  voiceLine: string | null;
  partLabel: string | null;
  locations?: readonly LocationRecord[] | null;
  relationshipCount: number;
};

type BioFields = {
  name?: string;
  personality?: string;
  look?: string;
};

/** What an empty section says, the same in every section (Places says "Off" instead). */
export const NONE_YET = 'None yet';

function clip(raw: string | null | undefined, max: number): string {
  const clean = (raw ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
}

/**
 * One-line summaries for the nine Character bible sections (UI round 2, item 4).
 * Pure helper; reads only existing CharacterRecord fields (no Play-layer imports).
 */
export function buildCastBibleSummaries(
  input: CastBibleSummaryInput
): Record<CastBibleSectionId, string> {
  const { character, voiceLine, partLabel, locations, relationshipCount } = input;

  const appearance = clip(character.descriptor, 90) || NONE_YET;

  const marksList = normalizeCastMarks(character.marks) ?? [];
  const marks =
    marksList.length === 0
      ? NONE_YET
      : clip(
          `${marksList.length} mark${marksList.length === 1 ? '' : 's'} · ${marksList
            .slice(0, 3)
            .map(m => m.what)
            .join(', ')}`,
          90
        );

  const home = resolveCastPlace(character, 'home', locations);
  const work = resolveCastPlace(character, 'work', locations);
  const places = `Home: ${home ? home.label : 'Off'} · Work: ${work ? work.label : 'Off'}`;

  const propsList = normalizeCastProps(character.props) ?? [];
  const propsSummary =
    propsList.length === 0
      ? NONE_YET
      : clip(
          `${propsList.length} prop${propsList.length === 1 ? '' : 's'} · ${propsList
            .slice(0, 3)
            .map(p => p.name)
            .join(', ')}`,
          90
        );

  const voice = voiceLine || NONE_YET;

  const speechData = normalizeCastSpeech(character.speech) ?? {};
  const speechBits: string[] = [];
  const manner = clip(speechData.manner, 50);
  if (manner) speechBits.push(manner);
  const pronCount = speechData.pronunciations?.length ?? 0;
  if (pronCount > 0) speechBits.push(`${pronCount} pronunciation${pronCount === 1 ? '' : 's'}`);
  const phraseCount = speechData.catchphrases?.length ?? 0;
  if (phraseCount > 0) speechBits.push(`${phraseCount} line${phraseCount === 1 ? '' : 's'}`);
  const speech = speechBits.length > 0 ? speechBits.join(' · ') : NONE_YET;

  const relationships = relationshipCount > 0 ? `${relationshipCount} linked` : NONE_YET;

  const persona = partLabel || NONE_YET;

  const bio = (character as { bio?: BioFields }).bio;
  const bioBits = [clip(bio?.name, 40), clip(bio?.personality || bio?.look, 60)].filter(Boolean);
  const bible = bioBits.length > 0 ? bioBits.join(' · ') : NONE_YET;

  return {
    'cast-bible-appearance': appearance,
    'cast-bible-marks': marks,
    'cast-bible-places': places,
    'cast-bible-props': propsSummary,
    'cast-bible-voice': voice,
    'cast-bible-speech': speech,
    'cast-bible-relationships': relationships,
    'cast-bible-persona': persona,
    'cast-bible-bible': bible,
  };
}
