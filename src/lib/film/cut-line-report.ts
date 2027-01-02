/**
 * What Cut made of the lines other people say on stills (#627). Only reports: which lines are read
 * and in whose voice stays as it is (still-lines.ts, cut-lines.ts), so an old cut keeps its sound.
 */
import type { CharacterRecord } from '@/lib/character/os';
import type { CutLineShot } from './cut-lines';
import { stillLineOf } from './still-lines';

type Person = Pick<CharacterRecord, 'id' | 'name'>;

export type CutLineReport = {
  /** Lines with no voice at all: the name before "says:" can't be read. */
  silent: Array<{ shotKey: string; name: string }>;
  /** Lines read under a part of the name ("Ruiz" for "Matéo Ruiz"), so not in that Cast's voice. */
  otherVoice: Array<{ shotKey: string; name: string; readAs: string }>;
  /** Names more than one Cast has, as the lines give them. */
  shared: Array<{ name: string; count: number }>;
};

/** The words before the first `says: “…”`, and the line. */
const WRITTEN_SAYS = /([^\n“”"]*?)\s*\bsays:\s*[“"](.+?)[”"]/u;
/** A name no Cast has: the capitalised words (and numbers) right before "says:". */
const NAME_AT_END = /\p{Lu}[\p{L}\p{N}'’-]*(?: (?:\p{Lu}[\p{L}\p{N}'’-]*|\p{N}+|\([^)]*\)))*$/u;

/** The longest Cast name the words end with; "then Wren" ends with Wren, "Darwren" doesn't. */
function castNameAtEnd(words: string, people: readonly Person[]): string | undefined {
  const lower = words.toLowerCase();
  return people
    .map(person => person.name.trim())
    .filter(name => {
      if (!name || !lower.endsWith(name.toLowerCase())) return false;
      const before = words.slice(0, words.length - name.length);
      return !/[\p{L}\p{N}'’-]$/u.test(before);
    })
    .sort((left, right) => right.length - left.length)[0];
}

export function reportCutLines(
  shots: readonly CutLineShot[],
  people: readonly Person[]
): CutLineReport {
  const report: CutLineReport = { silent: [], otherVoice: [], shared: [] };
  for (const shot of shots) {
    // The lead's own line is on the still itself; narration takes the place of a line.
    if (shot.kind !== 'still' || shot.narrationUrl) continue;
    if (shot.stillLine?.trim() || shot.spoken?.trim()) continue;
    const written = WRITTEN_SAYS.exec(shot.caption ?? '');
    const text = written?.[2]?.trim().slice(0, 400);
    if (!written || !text) continue;
    const words = written[1]!.trimEnd();
    const castName = castNameAtEnd(words, people);
    const said = stillLineOf(shot);
    const readAs = said && !said.speaker.lead && said.text === text ? said.speaker.name : undefined;
    if (!readAs) {
      const name = castName ?? NAME_AT_END.exec(words)?.[0] ?? '';
      report.silent.push({ shotKey: shot.key, name });
      continue;
    }
    // Someone who isn't in Cast is read in a stand-in voice, as always: nothing to report.
    if (!castName) continue;
    const given = readAs.toLowerCase();
    // "Then Wren" is looked up whole, so it finds no Wren either.
    if (given !== castName.toLowerCase()) {
      report.otherVoice.push({ shotKey: shot.key, name: castName, readAs });
      continue;
    }
    const count = people.filter(person => person.name.trim().toLowerCase() === given).length;
    if (count > 1 && !report.shared.some(entry => entry.name.toLowerCase() === given)) {
      report.shared.push({ name: castName, count });
    }
  }
  return report;
}

const lines = (count: number) => `${count} ${count === 1 ? 'line' : 'lines'}`;
const namesOf = (entries: ReadonlyArray<{ name: string }>): string => {
  const names = [...new Set(entries.map(entry => entry.name).filter(Boolean))];
  return names.length > 1
    ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
    : (names[0] ?? '');
};

/** The report in plain words, or null when every line is read in the right voice. */
export function cutLineReportText({ silent, otherVoice, shared }: CutLineReport): string | null {
  const parts: string[] = [];
  if (silent.length) {
    const names = namesOf(silent);
    parts.push(
      `${lines(silent.length)}${names ? ` of ${names}` : ''} ${silent.length === 1 ? 'has' : 'have'} no voice in this film: Cut can’t read the name.`
    );
  }
  if (otherVoice.length) {
    parts.push(
      `${lines(otherVoice.length)} of ${namesOf(otherVoice)} ${otherVoice.length === 1 ? 'isn’t' : 'aren’t'} in their own voice: Cut read only part of the name.`
    );
  }
  for (const { name, count } of shared) {
    parts.push(
      `${count} of your Cast are called ${name}: the lines are in the voice of the one saved last.`
    );
  }
  return parts.length ? parts.join(' ') : null;
}
