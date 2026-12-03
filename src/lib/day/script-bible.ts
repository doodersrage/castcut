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

export type ScriptBible = {
  /** Who each person is and how they talk — one short paragraph or line each. */
  people: string;
  /** What has happened, oldest first: one entry a scene (the writer's note), or one per episode. */
  happened: string[];
  /** What is still unresolved — questions, promises, threads to pay off. */
  open: string;
};

export const BIBLE_PEOPLE_MAX = 1200;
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

/**
 * A bible with nothing written by the LLM (it is off, or the draft didn't come back): who the
 * people are, from the Cast's own lines.
 */
export function scriptBibleFromCast(
  lead: string,
  cast: ReadonlyArray<{ name: string; about?: string }>
): ScriptBible {
  const people = [
    lead.trim(),
    ...cast.map(member =>
      member.about?.trim() ? `${member.name} — ${member.about.trim()}` : member.name
    ),
  ]
    .filter(Boolean)
    .join('\n');
  return { people: clean(people, BIBLE_PEOPLE_MAX), happened: [], open: '' };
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
    people: clean(people ?? text, BIBLE_PEOPLE_MAX),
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
