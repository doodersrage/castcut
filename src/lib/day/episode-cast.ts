import type { CharacterRecord } from '@/lib/character/os';
import { normalizeCastCharacterProfile } from '@/lib/cast/character-profile';
import { dayPartnerNoun } from './partner';

/** One cast line's cap (the server keeps it too: script-episode-server.ts castFrom). */
export const EPISODE_CAST_ABOUT_MAX = 320;

/** Text cut to `max` characters at a word, with an ellipsis when it was cut. */
export function clipWords(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, Math.max(1, max - 1));
  const atWord = cut.replace(/\s+\S*$/, '');
  return `${(atWord.length >= max / 2 ? atWord : cut).replace(/[\s,;:.]+$/, '')}…`;
}

/** The first sentence of a personality, clipped: the cast line's short form of it. */
export function trimmedPersonality(text: string | undefined, max = 110): string {
  const clean = text?.replace(/\s+/g, ' ').trim() ?? '';
  if (!clean) return '';
  const first = /^.+?[.!?](?=\s|$)/.exec(clean)?.[0] ?? clean;
  return clipWords(first, max);
}

/**
 * Parts joined with "; " within `max`: while too long, the longest part that may shrink is cut
 * at a word (never below `min`); the order is kept. What is left over is cut off the end.
 */
function fitParts(parts: Array<{ text: string; shrink?: boolean }>, max: number): string {
  const min = 40;
  const texts = parts.map(part => part.text);
  const total = () => texts.join('; ').length;
  for (let guard = 0; guard < 20 && total() > max; guard += 1) {
    let longest = -1;
    for (let i = 0; i < texts.length; i += 1) {
      if (!parts[i]!.shrink || texts[i]!.length <= min) continue;
      if (longest < 0 || texts[i]!.length > texts[longest]!.length) longest = i;
    }
    if (longest < 0) break;
    const over = total() - max;
    texts[longest] = clipWords(texts[longest]!, Math.max(min, texts[longest]!.length - over));
  }
  return texts.join('; ').slice(0, max);
}

import { dayPartnerNoun } from './partner';

/**
 * The lead's possessive for "her best friend" (Cast item 1, 2026-12-15: a man lead's friend was
 * "her best friend"). The picked sex first, as agePhrase (appearance.ts) does: non-binary is
 * "their", whatever the description says. Only with no sex picked is the description read; an
 * unknown lead stays "her", the app's default lead.
 */
export function episodeLeadPossessive(
  lead: Pick<CharacterRecord, 'descriptor' | 'hints' | 'traits'>
): 'his' | 'her' | 'their' {
  const sex = lead.traits?.sex;
  if (sex === 'nonbinary') return 'their';
  if (sex === 'man') return 'his';
  if (sex === 'woman') return 'her';
  return dayPartnerNoun(lead) === 'man' ? 'his' : 'her';
}

/**
 * Who a Cast member is, in one line for the script writer (2026-11-08): the writer had only
 * names, so everyone sounded alike and the places were invented. From what the Cast already
 * keeps: how they look, what they are to the lead, what they carry. Pure.
 */
export function episodeCastAbout(
  member:
    | Pick<
        CharacterRecord,
        'id' | 'descriptor' | 'relationships' | 'props' | 'speech' | 'bio' | 'characterProfile'
      >
    | null
    | undefined,
  lead?: Pick<CharacterRecord, 'id' | 'relationships' | 'descriptor' | 'hints' | 'traits'> | null
): string {
  if (!member) return '';
  const parts: string[] = [];
  const looks = member.descriptor?.replace(/\s+/g, ' ').trim();
  if (looks) parts.push(looks.slice(0, 120));
  // What can be shortened to fit: the looks and, from the Character, the parts added below.
  const shrinkable = new Set<string>(looks ? [parts[0]!] : []);
  if (lead && lead.id !== member.id) {
    const kind =
      lead.relationships?.find(entry => entry.castId === member.id)?.kind ??
      member.relationships?.find(entry => entry.castId === lead.id)?.kind;
    if (kind) parts.push(`${episodeLeadPossessive(lead)} ${kind.replace('-', ' ')}`);
  }
  // Not the accent or a catchphrase: told them, the writer put dialect and the phrase at the head
  // of nearly every line he spoke (34 'Aye's in nine scenes). The voice reads the accent.
  const props = (member.props ?? [])
    .map(prop => prop.name.trim())
    .filter(Boolean)
    .slice(0, 2);
  if (props.length) parts.push(`has a ${props.join(' and a ')}`);
  // How they talk, as a manner (Cast → How they talk, for the writer): what makes their lines
  // theirs without dialect or a phrase to repeat.
  const manner = member.speech?.manner?.replace(/\s+/g, ' ').trim();
  if (manner) parts.push(`talks: ${manner.slice(0, 120)}`);
  // Who they are (Cast → Bible → Character, Cast item 1): a trimmed personality and what they
  // want. Not the history, the lines or "would never": those are the story bible's.
  const personality = trimmedPersonality(member.bio?.personality);
  const wants = normalizeCastCharacterProfile(member.characterProfile)?.wants;
  const added = [
    personality ? `personality: ${personality}` : '',
    wants ? `wants: ${clipWords(wants, 100)}` : '',
  ].filter(Boolean);
  for (const part of added) shrinkable.add(part);
  // Before the props: told who they are, the writer can do without what they carry.
  const propsAt = parts.findIndex(part => part.startsWith('has a '));
  if (propsAt >= 0) parts.splice(propsAt, 0, ...added);
  else parts.push(...added);
  return fitParts(
    parts.map(text => ({ text, shrink: shrinkable.has(text) })),
    EPISODE_CAST_ABOUT_MAX
  );
}

/**
 * What a Cast member is to the lead, in words ("his sister"), from either side's People in their
 * life: the story bible's start names it beside each person (script-bible.ts scriptPeopleFromCast).
 * The pronoun is the lead's own; with their sex unknown, "her" (the app's default lead).
 */
export function episodeCastRelation(
  member: Pick<CharacterRecord, 'id' | 'relationships'> | null | undefined,
  lead?: Pick<CharacterRecord, 'id' | 'relationships' | 'descriptor' | 'hints' | 'traits'> | null
): string {
  if (!member || !lead || lead.id === member.id) return '';
  const kind =
    lead.relationships?.find(entry => entry.castId === member.id)?.kind ??
    member.relationships?.find(entry => entry.castId === lead.id)?.kind;
  if (!kind) return '';
  return `${dayPartnerNoun(lead) === 'man' ? 'his' : 'her'} ${kind.replace('-', ' ')}`;
}
