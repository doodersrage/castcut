/**
 * Pure report for Cut's spoken-line reader (#627).
 * Does NOT change what `stillLineOf` or `cutSpeakerOf` return — only reports:
 *   (a) still lines whose speaker could not be read whole (e.g. "Matéo", "Wren 2",
 *       "Matéo Ruiz", "Mary Anne Lane", or a name with no matching Cast), and
 *   (b) names shared by more than one Cast, with the voice Cut picks (the first in `people`).
 */
import type { CharacterRecord } from '@/lib/character/os';
import { cutSpeakerOf, type CutLineShot } from './cut-lines';
import { stillLineOf } from './still-lines';

export type UnreadSpeakerLine = {
  shotKey: string;
  /** Speaker name as written before `says:`. */
  name: string;
  text: string;
};

export type SharedSpeakerName = {
  name: string;
  usedId: string;
  usedName: string;
  count: number;
};

export type CutLineReport = {
  unread: UnreadSpeakerLine[];
  shared: SharedSpeakerName[];
};

/** Broad Unicode regex to capture the full name as written before `says: “…”`. */
const WRITTEN_SAYS = /([^\n.,;:!?“”"—–]+?)\s+says:\s+[“"](.+?)[”"]/u;

export function reportCutSpeakerLines(
  shots: readonly CutLineShot[],
  people: readonly Pick<CharacterRecord, 'id' | 'name'>[]
): CutLineReport {
  const unread: UnreadSpeakerLine[] = [];
  const sharedByLower = new Map<string, SharedSpeakerName>();

  for (const shot of shots) {
    if (shot.kind !== 'still' || shot.narrationUrl) continue;
    // A lead line on the still itself uses the lead's voice and never needs a caption lookup.
    if (shot.stillLine?.trim() || shot.spoken?.trim()) continue;

    const caption = shot.caption ?? '';
    const written = WRITTEN_SAYS.exec(caption);
    if (!written || !written[2]?.trim()) continue;

    const writtenName = written[1]!.trim();
    const text = written[2].trim().slice(0, 400);
    const said = stillLineOf(shot);

    if (!said || said.speaker.lead || said.speaker.name !== writtenName) {
      unread.push({ shotKey: shot.key, name: writtenName, text });
      continue;
    }

    const lower = said.speaker.name.toLowerCase();
    const matches = people.filter(member => member.name.trim().toLowerCase() === lower);
    if (matches.length === 0 || !cutSpeakerOf(said, { lead: undefined, people })) {
      unread.push({ shotKey: shot.key, name: writtenName, text });
      continue;
    }
    if (matches.length > 1 && !sharedByLower.has(lower)) {
      const first = matches[0]!;
      sharedByLower.set(lower, {
        name: writtenName,
        usedId: first.id,
        usedName: first.name,
        count: matches.length,
      });
    }
  }

  return { unread, shared: [...sharedByLower.values()] };
}

/** Plain sentence to show on Cut when any line couldn't be read or two Casts share a name. */
export function formatCutLineReport(report: CutLineReport): string | null {
  const parts: string[] = [];
  if (report.unread.length > 0) {
    const names = [...new Set(report.unread.map(item => item.name))];
    const count = report.unread.length;
    parts.push(
      `${count} ${count === 1 ? 'line' : 'lines'} couldn’t be read for ${names.join(', ')}.`
    );
  }
  for (const entry of report.shared) {
    parts.push(
      `${entry.count} Casts share the name ${entry.name}; used ${entry.usedName}’s voice.`
    );
  }
  return parts.length > 0 ? parts.join(' ') : null;
}
