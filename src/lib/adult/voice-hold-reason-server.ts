/**
 * Is this media held only because the clip its voice came from is? Worked out from the account's
 * own records, for the account itself: every hold must come through a voice clip Cast → Voice kept,
 * and nothing else may be held. Any other hold, a record of another list, or anything that can't be
 * told is null, and the refusal then says what it always says.
 */
import {
  adultRefKeys,
  LINK_RECORD,
  normalizeAdultDerivedLinks,
  type AdultDerivedLink,
  type AdultHeldIndex,
  type AdultMediaRef,
} from '../gallery/adult-check';
import { ADULT_LINKS_KEY, readAdultHeldRegister } from '../sqlite/adult-held';
import { kvScopeForUser, readKv } from '../sqlite/kv';
import type { VoiceHold } from './voice-hold-reason';

/** A voice clip, a voice sample or a read line, as the app names each by its content. */
const VOICE_CLIP =
  /^castcut-(?:voice-anchor-([0-9a-f]{16})\.mp4|(?:voice|line|line-fit)-([0-9a-f]{16})\.wav)$/;

/** The keys a link names its voice clips by: their files, and their content. */
function voiceKeysOf(link: AdultDerivedLink): Set<string> {
  const keys = new Set<string>();
  for (const { a } of link.from ?? []) {
    let params: URLSearchParams;
    try {
      params = new URL(a ?? '', 'http://castcut.local').searchParams;
    } catch {
      continue;
    }
    const named = VOICE_CLIP.exec(params.get('filename') ?? '');
    const content = named?.[1] ?? named?.[2];
    if (!content || params.get('type') !== 'input') continue;
    for (const key of adultRefKeys({ url: a })) keys.add(key);
    for (const key of link.src) if (key.startsWith(`h:${content}`)) keys.add(key);
  }
  return keys;
}

export type VoiceHoldOf = (refs: readonly AdultMediaRef[]) => VoiceHold | null;

export function voiceHoldReader(
  userId: string | null | undefined,
  index: AdultHeldIndex
): VoiceHoldOf {
  const owner = userId?.trim() && userId !== '_global' ? userId.trim() : null;
  const scope = kvScopeForUser(owner);
  const load = () => ({
    entries: readAdultHeldRegister(owner).entries,
    links: normalizeAdultDerivedLinks(readKv(scope, ADULT_LINKS_KEY)).links,
  });
  let records: ReturnType<typeof load> | null = null;
  const held = (key: string) => (index.marksOf?.(key) ?? []).length > 0;

  /** The hold on these keys when only links put it there; null for any other. */
  function linkedHold(keys: ReadonlySet<string>, seen: ReadonlySet<string>): VoiceHold | null {
    const { entries, links } = (records ??= load());
    let found: VoiceHold | null = null;
    for (const [id, record] of Object.entries(entries)) {
      const names = [
        `e:${id}`,
        ...record.k,
        ...(record.p ? [`p:${record.p}`] : []),
        ...(record.h ? [`h:${record.h}`] : []),
      ];
      if (!names.some(key => keys.has(key))) continue;
      const linkId = id.startsWith(LINK_RECORD) && record.from ? id.slice(LINK_RECORD.length) : '';
      const link = linkId && Object.hasOwn(links, linkId) ? links[linkId] : undefined;
      if (!link || seen.has(linkId)) return null;
      const from = link.src.filter(held);
      const voices = voiceKeysOf(link);
      const next = new Set([...seen, linkId]);
      // What isn't a voice clip must itself be held only through one.
      if (from.length === 0) return null;
      if (!from.every(key => followsVoice(key, voices.has(key), next))) return null;
      if (record.s === 'withheld') found = 'withheld';
      else found ??= 'waiting';
    }
    return found;
  }
  /** A voice clip held only by what it was cut from, or media held only through one. */
  function followsVoice(key: string, voice: boolean, seen: ReadonlySet<string>): boolean {
    if ((index.marksOf?.(key) ?? []).some(mark => mark.owner && mark.owner !== scope)) return false;
    return voice ? onlyLinked(key) : linkedHold(new Set([key]), seen) !== null;
  }
  /** Held by links alone: its own check has nothing open. */
  function onlyLinked(key: string): boolean {
    const { entries } = (records ??= load());
    return Object.entries(entries)
      .filter(([, record]) => record.k.includes(key) || `h:${record.h}` === key)
      .every(([id, record]) => id.startsWith(LINK_RECORD) && Boolean(record.from));
  }

  return refs => {
    try {
      if (index.unreadable || !index.marks || !index.marksOf) return null;
      const holding = refs.filter(ref => index.held(ref));
      if (holding.length === 0) return null;
      // A hold of another list, or one the index works out itself, is another reason.
      if (holding.some(ref => index.marks!(ref).some(mark => mark.owner && mark.owner !== scope)))
        return null;
      let found: VoiceHold | null = null;
      for (const ref of holding) {
        const hold = linkedHold(new Set(adultRefKeys(ref)), new Set());
        if (!hold) return null;
        if (hold === 'withheld') found = 'withheld';
        else found ??= 'waiting';
      }
      return found;
    } catch {
      return null;
    }
  };
}
