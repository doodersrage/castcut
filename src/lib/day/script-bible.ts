/**
 * A script's story bible (Script brief item 1, 2026-12-03): what the writer reads before every
 * scene — who each person is and how they talk, what has happened, what is still unresolved —
 * kept with the script, shared down a series ("Write the next one" starts from the episode
 * before's), readable and editable on Script. Each scene was written knowing only the scene
 * before's last lines and a short story-so-far; the bible is that, kept and grown.
 *
 * Drafted from the outline (the writer's `bible` step, or the Cast's own lines with the LLM off),
 * updated after each scene by the same small call that noted the story so far. Pure.
 */

import type { CastCharacterDraft } from '../cast/character-profile';

export type ScriptBible = {
  /** Who each person is and how they talk — one short paragraph or line each. */
  people: string;
  /** What has happened, oldest first: one entry a scene (the writer's note), or one per episode. */
  happened: string[];
  /** What is still unresolved — questions, promises, threads to pay off. */
  open: string;
};

export const BIBLE_PEOPLE_MAX = 1200;

/** The bible panel's title and its people field's label (ScriptBibleFields), named in notes. */
export const SCRIPT_BIBLE_TITLE = 'Story bible';
export const SCRIPT_BIBLE_TITLE_HINT = 'what the writer reads before every scene';
export const BIBLE_PEOPLE_LABEL = 'The people';
export const BIBLE_PEOPLE_LABEL_HINT = 'who they are, how they talk';
/**
 * How much of the writer's drafted people is read before they are fitted into BIBLE_PEOPLE_MAX
 * whole line by whole line (bibleAfterDraft): a draft cut at 1,200 here lost its last people
 * mid-line, and nobody was told (writer test review, 2026-12-16).
 */
export const BIBLE_DRAFT_PEOPLE_MAX = 4000;
export const BIBLE_OPEN_MAX = 600;
export const BIBLE_HAPPENED_ITEM_MAX = 400;
export const BIBLE_HAPPENED_MAX = 60;

/**
 * What a scene's prompt gets of it, at most (characters): about 600 tokens. The default local
 * writer (Mistral Nemo 12B in LM Studio) is loaded with an 8k context; a scene's prompt already
 * holds the system rules, an example scene (~800 tokens), the episode's outline (up to ~1,200
 * for 40 scenes) and room for the scene it writes (1,400) — this keeps the whole under ~5k.
 */
export const BIBLE_PROMPT_MAX = 2400;

const clean = (value: unknown, max: number) =>
  typeof value === 'string'
    ? value
        .replace(/[ \t]+/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
        .slice(0, max)
    : '';

/** A stored bible, well-formed; undefined when it holds nothing. */
export function normalizeScriptBible(value: unknown): ScriptBible | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  const people = clean(raw.people, BIBLE_PEOPLE_MAX);
  const open = clean(raw.open, BIBLE_OPEN_MAX);
  const happened = (Array.isArray(raw.happened) ? raw.happened : [])
    .map(entry => clean(entry, BIBLE_HAPPENED_ITEM_MAX).replace(/\s+/g, ' '))
    .filter(Boolean)
    .slice(-BIBLE_HAPPENED_MAX);
  return people || open || happened.length ? { people, happened, open } : undefined;
}

/**
 * The bible as a scene's prompt reads it, within `max` characters. What goes first when it is
 * too long: the oldest of what has happened (the scenes long past), then what is unresolved is
 * cut to its first part; who the people are goes last — a voice lost is worse than an old beat.
 */
export function scriptBibleForPrompt(
  bible: ScriptBible | undefined,
  max = BIBLE_PROMPT_MAX
): string {
  if (!bible) return '';
  const people = bible.people.trim();
  const open = bible.open.trim();
  const part = (title: string, body: string) => (body ? `${title}:\n${body}` : '');
  const assemble = (happened: readonly string[], unresolved: string, who: string) =>
    [
      part('The people', who),
      part('What has happened', happened.map(entry => `- ${entry}`).join('\n')),
      part('Unresolved', unresolved),
    ]
      .filter(Boolean)
      .join('\n\n');
  let happened = [...bible.happened];
  let text = assemble(happened, open, people);
  while (text.length > max && happened.length) {
    happened = happened.slice(1);
    text = assemble(happened, open, people);
  }
  if (text.length > max && open) {
    const room = Math.max(0, open.length - (text.length - max));
    text = assemble(happened, room > 40 ? `${open.slice(0, room).trimEnd()}…` : '', people);
  }
  if (text.length > max) {
    const room = Math.max(0, people.length - (text.length - max));
    text = assemble(happened, '', `${people.slice(0, room).trimEnd()}…`);
  }
  return text.slice(0, max);
}

/** A person the bible's start is built from: a Who's who Cast member (or the lead). */
export type ScriptBiblePerson = {
  name: string;
  /** What they are to the lead ("her sister"); none for the lead. */
  relation?: string;
  /** Their cast line (episode-cast.ts): used when they have no Character. */
  about?: string;
  /** Cast → Bible → Character (character-profile.ts castCharacterDraft). */
  character?: CastCharacterDraft;
};

/** The lead's share of the people text, and the least each other person gets (owner, Cast Q4). */
export const BIBLE_LEAD_SHARE = 450;
export const BIBLE_PERSON_MIN = 60;

/** The parts of a person's Character the writer may lose, in the order they go (owner, Cast Q4). */
export type BiblePersonCut =
  'history' | 'would never' | 'wants' | 'personality' | 'how they talk' | 'about';

/** A part ended as a sentence, unless it already ends with a stop, an ellipsis or a quote. */
const stop = (text: string) => (/[.!?…”]$/.test(text) ? text : `${text}.`);

const sentence = (text: string) => {
  const t = text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.;,]+$/, '');
  return t ? `${t[0]!.toUpperCase()}${t.slice(1)}` : '';
};

function cutTo(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, Math.max(1, max - 1)).replace(/\s+\S*$/, '');
  return `${cut.replace(/[\s,;:.—-]+$/, '')}…`;
}

/**
 * One person's line within `max` characters: their name, what they are to the lead, then their
 * Character. Too long: history goes first, then would never, then wants — each whole; personality
 * and how they talk are shortened last, at a word, with "…". With no Character, their cast line
 * as before. Never past `max`, and nothing ends mid-word (writer test, 2026-12-15).
 *
 * No sample lines: the writer test (2026-12-15, Nemo 12B) found the script writer copying them
 * word for word, so they go to Suggest a line only (reviewer's rule, set before the run).
 */
function personLine(
  person: ScriptBiblePerson,
  max: number
): { line: string; cut: BiblePersonCut[] } {
  const name = person.name.trim();
  const head = [name, person.relation?.trim()].filter(Boolean).join(' — ');
  const c = person.character ?? {};
  const hasCharacter = Boolean(c.personality || c.manner || c.wants || c.never || c.history);
  // No room past the name and what they are to the lead: those only.
  if (max < head.length + 12) {
    const present: BiblePersonCut[] = hasCharacter
      ? [
          ...(c.history ? (['history'] as const) : []),
          ...(c.never ? (['would never'] as const) : []),
          ...(c.wants ? (['wants'] as const) : []),
          ...(c.personality ? (['personality'] as const) : []),
          ...(c.manner ? (['how they talk'] as const) : []),
        ]
      : person.about?.trim()
        ? ['about']
        : [];
    return { line: head, cut: present };
  }
  if (!hasCharacter) {
    const about = person.about?.trim();
    // Their cast line already says what they are to the lead.
    const full = about ? `${name} — ${about}` : head;
    if (full.length <= max) return { line: full, cut: [] };
    return { line: about && max > name.length + 8 ? cutTo(full, max) : head, cut: ['about'] };
  }
  let personality = c.personality ? sentence(c.personality) : '';
  let manner = c.manner ? sentence(c.manner) : '';
  const drop = new Set<BiblePersonCut>();
  const build = () => {
    const parts = [
      personality ? stop(personality) : '',
      manner ? stop(`Talks: ${manner}`) : '',
      !drop.has('wants') && c.wants ? stop(`Wants: ${sentence(c.wants)}`) : '',
      !drop.has('would never') && c.never ? stop(`Would never: ${sentence(c.never)}`) : '',
      !drop.has('history') && c.history ? stop(`History: ${sentence(c.history)}`) : '',
    ].filter(Boolean);
    return [`${head}.`, ...parts].join(' ').replace(/\.\./g, '.');
  };
  const cut: BiblePersonCut[] = [];
  const order: Array<[BiblePersonCut, string | undefined]> = [
    ['history', c.history],
    ['would never', c.never],
    ['wants', c.wants],
  ];
  let line = build();
  for (const [part, present] of order) {
    if (line.length <= max) break;
    if (!present) continue;
    drop.add(part);
    cut.push(part);
    line = build();
  }
  if (line.length > max && personality) {
    const over = line.length - max;
    personality =
      personality.length - over >= 20 ? cutTo(personality, personality.length - over) : '';
    cut.push('personality');
    line = build();
  }
  if (line.length > max && manner) {
    const over = line.length - max;
    manner = manner.length - over >= 12 ? cutTo(manner, manner.length - over) : '';
    cut.push('how they talk');
    line = build();
  }
  // Still too long (a long name or relation): the name and what they are to the lead only.
  if (line.length > max) {
    if (personality && !cut.includes('personality')) cut.push('personality');
    if (manner && !cut.includes('how they talk')) cut.push('how they talk');
    line = head;
  }
  return { line, cut };
}

/**
 * Who the people are, built once when a script's bible starts (owner, Cast Q4), within
 * BIBLE_PEOPLE_MAX: the lead first (up to BIBLE_LEAD_SHARE), then everyone else in Who's who
 * order sharing the rest, at least BIBLE_PERSON_MIN each; when even that doesn't fit, the people
 * furthest down get their name and what they are to the lead only. Nobody is dropped. `shortened`
 * says whose Character the script's copy holds less of (the Cast itself is never changed).
 */
export function scriptPeopleFromCast(
  lead: string | ScriptBiblePerson,
  cast: readonly ScriptBiblePerson[]
): { people: string; shortened: Array<{ name: string; cut: BiblePersonCut[] }> } {
  const leadPerson = typeof lead === 'string' ? { name: lead } : lead;
  const leadName = leadPerson.name.trim();
  const own = cast.find(member => member.name.trim() === leadName);
  const leadFull: ScriptBiblePerson = { ...own, ...leadPerson, relation: undefined };
  const others = cast.filter(member => member.name.trim() && member.name.trim() !== leadName);
  const shortened: Array<{ name: string; cut: BiblePersonCut[] }> = [];
  const note = (name: string, cut: BiblePersonCut[]) => {
    if (cut.length) shortened.push({ name, cut });
  };
  // The lead with no Character and no cast line: just the name, as before.
  const leadOut = leadName ? personLine(leadFull, BIBLE_LEAD_SHARE) : { line: '', cut: [] };
  note(leadName, leadOut.cut);
  const newlines = others.length + (leadOut.line ? 0 : -1);
  let rest = BIBLE_PEOPLE_MAX - leadOut.line.length - Math.max(0, newlines);
  const minimal = others.map(person => personLine(person, 0).line);
  const lines: string[] = [];
  const cuts: BiblePersonCut[][] = [];
  const evenShare = others.length ? Math.floor(rest / others.length) : 0;
  if (evenShare >= BIBLE_PERSON_MIN) {
    // Each their share; what the short ones leave is shared again among the cut ones.
    const first = others.map(person => personLine(person, evenShare));
    // What the whole ones leave is shared among the cut ones (each line is then within its
    // share, so all of them together are within what is left: no cut mid-word at the end —
    // the writer test's "…across the continen", 2026-12-15).
    const wholeUsed = first.reduce(
      (sum, entry) => sum + (entry.cut.length ? 0 : entry.line.length),
      0
    );
    const cutCount = first.filter(entry => entry.cut.length).length;
    const share = cutCount ? Math.floor((rest - wholeUsed) / cutCount) : 0;
    others.forEach((person, i) => {
      const entry =
        first[i]!.cut.length && share > evenShare ? personLine(person, share) : first[i]!;
      lines.push(entry.line);
      cuts.push(entry.cut);
    });
  } else {
    // Too many for the minimum: from the top of Who's who, BIBLE_PERSON_MIN each while the
    // others' names still fit; the rest their name and what they are to the lead.
    others.forEach((person, i) => {
      const after = minimal.slice(i + 1).reduce((sum, line) => sum + line.length, 0);
      const room = rest - after;
      const entry =
        room >= BIBLE_PERSON_MIN ? personLine(person, BIBLE_PERSON_MIN) : personLine(person, 0);
      rest -= entry.line.length;
      lines.push(entry.line);
      cuts.push(entry.cut);
    });
  }
  others.forEach((person, i) => note(person.name.trim(), cuts[i]!));
  const people = [leadOut.line, ...lines].filter(Boolean).join('\n');
  return { people: clean(people, BIBLE_PEOPLE_MAX), shortened };
}

/** "A", "A and B", "A, B and C". */
function andList(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/**
 * What the writer sheet says when the script's copy of the people was shortened, or some of the
 * writer's people were left out, to fit the people text (BIBLE_PEOPLE_MAX, 1,200 characters —
 * not said on screen); '' when neither. Up to two sentences, each only when it applies (reviewer's
 * wording, 2026-12-16). Nobody is left out without being named or counted here.
 */
export function scriptPeopleShortenedNote(
  shortened: ReadonlyArray<{ name: string; cut: readonly BiblePersonCut[] }>,
  /** How many of the writer's people didn't fit (withDraftedPeople `left`). */
  left = 0,
  /** Their names, each once (withDraftedPeople `leftNames`). */
  leftNames: readonly string[] = [],
  /** How many of them gave no name (withDraftedPeople `leftUnnamed`). */
  leftUnnamed = 0
): string {
  const sentences: string[] = [];
  if (shortened.length) {
    const who = andList(shortened.map(entry => `${entry.name} (${entry.cut.join(', ')})`));
    sentences.push(
      `To fit, this script’s ${SCRIPT_BIBLE_TITLE} holds less about ${who}. ${
        shortened.length === 1 ? 'Their Cast page is unchanged.' : 'Their Cast pages are unchanged.'
      }`
    );
  }
  if (left > 0) {
    const names = leftNames.filter(Boolean);
    const listed = names.length
      ? `: ${names.join(', ')}${leftUnnamed > 0 ? ` and ${leftUnnamed} more` : ''}`
      : '';
    sentences.push(
      `The writer suggested ${left} more ${left === 1 ? 'person' : 'people'}, but the ${SCRIPT_BIBLE_TITLE} had no room${listed}. To add them, shorten “${BIBLE_PEOPLE_LABEL}” in the ${SCRIPT_BIBLE_TITLE}.`
    );
  }
  return sentences.join(' ');
}

/**
 * A bible with nothing written by the LLM (it is off, or the draft didn't come back): who the
 * people are, from the Cast's own lines (scriptPeopleFromCast).
 */
export function scriptBibleFromCast(
  lead: string | ScriptBiblePerson,
  cast: readonly ScriptBiblePerson[]
): ScriptBible {
  return { people: scriptPeopleFromCast(lead, cast).people, happened: [], open: '' };
}

/**
 * The bible's people after the LLM's draft (owner, Cast Q3: "may add to it, never discards or
 * overwrites what I wrote on the Cast"): the Cast's lines first and whole, then the draft's lines
 * for people who are not Cast. A draft line that starts with a Cast member's name is theirs
 * already and left out; "none" is no one.
 */
export function withDraftedPeople(
  castPeople: string,
  castNames: readonly string[],
  draft: string
): {
  people: string;
  added: number;
  saidNone: boolean;
  left: number;
  leftNames: string[];
  leftUnnamed: number;
} {
  const names = castNames.map(name => name.trim().toLowerCase()).filter(Boolean);
  const startsWithCast = (line: string) => {
    const lower = line.replace(/^[\s*•\-–—\d.)]+/, '').toLowerCase();
    // Not someone whose name only begins like theirs ("Anaïs", "Ana-Lucia") or who is told by them
    // ("Ana’s mother"): dropped as the Cast's own, nobody was told (2026-12-22).
    return names.some(
      name =>
        lower.startsWith(name) &&
        !/^(?:\p{L}|-\p{L}|['’](?:s\b|\s))/u.test(lower.slice(name.length))
    );
  };
  const isNone = (line: string) =>
    /^(none|n\/a|nobody|no one)\b[.!]?$/i.test(line.replace(/^[-*•]\s*/, ''));
  const lines = draft
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);
  const saidNone = lines.some(isNone);
  // Whole lines only (review, 2026-12-15): a line that doesn't fit is left out and counted, never
  // cut mid-sentence.
  let people = castPeople.trim();
  let added = 0;
  let left = 0;
  let leftUnnamed = 0;
  const leftNames: string[] = [];
  const personLines = lines.filter(
    line => !isNone(line) && !startsWithCast(line) && !isDraftHeading(line)
  );
  for (const line of personLines) {
    const next = people ? `${people}\n${line}` : line;
    if (next.length > BIBLE_PEOPLE_MAX) {
      left += 1;
      const name = draftedPersonName(line);
      if (!name) leftUnnamed += 1;
      else if (!leftNames.some(entry => entry.toLowerCase() === name.toLowerCase())) {
        leftNames.push(name);
      }
      continue;
    }
    people = next;
    added += 1;
  }
  return { people, added, saidNone, left, leftNames, leftUnnamed };
}

/** A heading in the draft ("People:", "**Others:**"): not a person, never kept or counted. */
function isDraftHeading(line: string): boolean {
  return /^[\s*•#\-–—]*[^:]{1,40}:[\s*]*$/.test(line);
}

/**
 * Who a drafted people line is about, for saying they were left out: its first words before a
 * bracket, a colon, a comma, a semicolon, an en or em dash (with or without spaces) or a hyphen
 * with spaces ("Mary-Jane" stays whole) — "- Mr. Andersson (an old man …" → "Mr. Andersson".
 * At most 5 words, then "…"; '' when there is none.
 */
export function draftedPersonName(line: string): string {
  const text = line
    .replace(/^[\s*•\-–—\d.)#]+/, '')
    .replace(/\*\*/g, '')
    .trim();
  const name = text
    .split(/\s*(?:\(|[–—]|\s-\s|:|,|;)/)[0]!
    .trim()
    .replace(/[.\s]+$/, '');
  if (!name) return '';
  const words = name.split(/\s+/);
  return words.length <= 5 ? name : `${words.slice(0, 5).join(' ')}…`;
}

/** What a scene's note adds: what it made true (appended), what is unresolved now (replaced). */
export function withSceneNote(
  bible: ScriptBible,
  note: { happened?: string; open?: string }
): ScriptBible {
  const happened = clean(note.happened, BIBLE_HAPPENED_ITEM_MAX).replace(/\s+/g, ' ');
  const open = note.open === undefined ? bible.open : clean(note.open, BIBLE_OPEN_MAX);
  return {
    ...bible,
    happened: happened ? [...bible.happened, happened].slice(-BIBLE_HAPPENED_MAX) : bible.happened,
    open,
  };
}

/**
 * The bible the next episode starts from ("Write the next one"): its people as they are, what
 * the episode before left unresolved, and what happened in it in one line — the scene-by-scene
 * notes folded into the episode's own summary when it has one.
 */
export function nextEpisodeBible(
  before: ScriptBible | undefined,
  episode: { name: string; summary?: string }
): ScriptBible | undefined {
  if (!before) return undefined;
  // Episodes before this one, each already a line; this one's scenes, folded into its own.
  const isEpisode = (entry: string) => entry.startsWith('In “');
  const earlier = before.happened.filter(isEpisode);
  const ownScenes = before.happened.filter(entry => !isEpisode(entry));
  const line = clean(episode.summary, BIBLE_HAPPENED_ITEM_MAX).replace(/\s+/g, ' ');
  const body = line || ownScenes.slice(-3).join(' ');
  const folded = body ? `In “${episode.name}”: ${body}`.slice(0, BIBLE_HAPPENED_ITEM_MAX) : '';
  return {
    people: before.people,
    happened: [...earlier, ...(folded ? [folded] : [])].slice(-BIBLE_HAPPENED_MAX),
    open: before.open,
  };
}

/**
 * The writer's reply to "draft the bible" (its people and what is unresolved), read leniently:
 * `PEOPLE:` and `UNRESOLVED:` sections, else the whole reply as the people.
 */
export function parseBibleDraft(
  reply: string | null | undefined
): Pick<ScriptBible, 'people' | 'open'> | null {
  const text = plainReply(reply);
  if (!text) return null;
  const people = /PEOPLE:\s*([\s\S]*?)(?:\n\s*UNRESOLVED:|$)/i.exec(text)?.[1];
  const open = /UNRESOLVED:\s*([\s\S]*)$/i.exec(text)?.[1];
  return {
    people: clean(people ?? text, BIBLE_DRAFT_PEOPLE_MAX),
    open: clean(open ?? '', BIBLE_OPEN_MAX),
  };
}

/**
 * The writer's note after a scene: what it made true and — new with the bible — what is
 * unresolved now. `HAPPENED:` / `UNRESOLVED:`; a plain reply (the note as before) is what
 * happened, unresolved left as it was.
 */
export function parseSceneNote(reply: string | null | undefined): {
  happened: string;
  open?: string;
} {
  const text = plainReply(reply);
  const happened = /HAPPENED:\s*([\s\S]*?)(?:\n\s*UNRESOLVED:|$)/i.exec(text)?.[1];
  const open = /UNRESOLVED:\s*([\s\S]*)$/i.exec(text)?.[1];
  return {
    // One entry of plain sentences: the writer's own bullets ("- Jonah… - Mara…") folded in.
    happened: clean(
      (happened ?? text)
        .split('\n')
        .map(line => line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim())
        .filter(Boolean)
        .map(line => (/[.!?…]$/.test(line) ? line : `${line}.`))
        .join(' '),
      BIBLE_HAPPENED_ITEM_MAX
    ).replace(/\s+/g, ' '),
    ...(open !== undefined ? { open: clean(open, BIBLE_OPEN_MAX) } : {}),
  };
}

/**
 * A reply as plain text: no thinking, no markdown emphasis or headings ("**PEOPLE:**", "## People")
 * — the local writer formats its sections that way, and the unresolved threads were read twice.
 */
function plainReply(reply: string | null | undefined): string {
  return (reply ?? '')
    .replace(/<think>[\s\S]*?<\/think>/g, '')
    .replace(/\*\*|__/g, '')
    .replace(/^#{1,6}\s*/gm, '')
    .trim();
}

/**
 * The bible as it stood before one scene (Rewrite this scene): what has happened holds a line for
 * each scene the writer wrote, the script's last; this scene's line and the ones after it are left
 * out, so a rewrite of scene 3 doesn't know what scene 5 reveals. A bible with fewer lines than
 * the script has scenes (an imported script, edited by hand) is kept whole.
 */
export function scriptBibleBeforeScene(
  bible: ScriptBible,
  sceneIndex: number,
  sceneCount: number
): ScriptBible {
  if (bible.happened.length < sceneCount || sceneIndex < 0 || sceneIndex >= sceneCount)
    return bible;
  return {
    ...bible,
    happened: bible.happened.slice(0, bible.happened.length - (sceneCount - sceneIndex)),
  };
}

/**
 * A new script's bible once the LLM's draft is back (or not). A series' next episode (`series`)
 * as before: the draft's people replace the episode before's. Otherwise the Cast's lines stay
 * first and whole, and the draft only adds people who are not Cast (withDraftedPeople). `failed`
 * is what the fallback count is told (no silent fallbacks): the error, or a draft that answered
 * nothing. A draft counts as answered only if it added a line, said "none", or filled what is
 * unresolved (review, 2026-12-15): lines that only repeat the Cast are not an answer. `left` is
 * how many of its people didn't fit.
 */
export function bibleAfterDraft(input: {
  start: ScriptBible;
  series: boolean;
  castNames: readonly string[];
  draft: { people?: string; open?: string } | null;
  failed: unknown | null;
}): {
  bible: ScriptBible;
  failed: unknown | null;
  left: number;
  leftNames: string[];
  leftUnnamed: number;
} {
  const people = input.draft?.people?.trim() ?? '';
  const open = input.draft?.open?.trim() ?? '';
  const merged = input.series
    ? null
    : withDraftedPeople(input.start.people, input.castNames, people);
  // A series' draft replaces the people: fitted whole line by whole line too, and whoever
  // doesn't fit is counted and named — never cut off at 1,200 mid-line.
  const fitted = input.series && people ? withDraftedPeople('', [], people) : null;
  const answered = merged ? merged.added > 0 || merged.saidNone || Boolean(open) : Boolean(people);
  return {
    bible: {
      people: merged ? merged.people : (fitted?.people ?? '') || input.start.people,
      happened: input.start.happened,
      open: open || input.start.open,
    },
    failed: input.failed ?? (answered ? null : new Error('empty reply')),
    left: (merged ?? fitted)?.left ?? 0,
    leftNames: (merged ?? fitted)?.leftNames ?? [],
    leftUnnamed: (merged ?? fitted)?.leftUnnamed ?? 0,
  };
}
