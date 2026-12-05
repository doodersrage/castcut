/**
 * Writing an episode's scenes (stage 1, jobs: the writer off the page): the loop the writer sheet
 * ran, shared — the page calls it with `fetch`, the server's writer job (writer-job-server.ts)
 * with the route's own steps, so it writes the same way either way. Each scene: written (one try
 * again; best of two when asked), checked by rule and read by the editor when asked (one rewrite,
 * kept if no worse), then its note grows the story bible for the scenes after it.
 *
 * Carries on from what is written: give it the scenes and notes so far. Pure but for `post`.
 */
import { episodeSceneTail, episodeStorySoFar, type EpisodeOutline } from './episode-writer';
import { betterScene, checkWrittenScene } from './scene-check';
import { scriptBibleForPrompt, withSceneNote, type ScriptBible } from './script-bible';

export type EpisodeWriterPost = <T>(body: Record<string, unknown>) => Promise<T>;

/** What the loop needs: the outline and how to write, and what is written so far. */
export type EpisodeScenesInput = {
  /** What every step is sent with: lead, cast, tone, the LLM settings, adult. */
  base: Record<string, unknown>;
  outline: EpisodeOutline;
  /** Scenes written so far (by outline index) and what each made true. */
  written: string[];
  notes: string[];
  bible: ScriptBible;
  /** What happened before this episode (a series): kept when its own scenes are written again. */
  seriesHappened: number;
  checkScenes: boolean;
  editScenes: boolean;
  bestOfTwo: boolean;
  /** One of your rewrites, to write the way you do (writer-edits.ts writerEditFor). */
  yourEdit?: unknown;
};

/** Where it got to: the scenes and notes written, the bible grown, and why it stopped early. */
export type EpisodeScenesState = {
  written: string[];
  notes: string[];
  bible: ScriptBible;
  error?: string;
};

export async function writeEpisodeScenes(
  input: EpisodeScenesInput,
  deps: {
    post: EpisodeWriterPost;
    /** What it is doing now ("Writing scene 3 of 12…"). */
    onStage?: (label: string) => void;
    /** After each scene: what is written so far (kept, so a stop or a restart loses nothing). */
    onScene?: (state: EpisodeScenesState) => void;
    /** Asked before each scene and draft: true stops it, keeping what is written. */
    stopped?: () => boolean;
  }
): Promise<EpisodeScenesState> {
  const { base, outline } = input;
  const post = deps.post;
  const stopped = deps.stopped ?? (() => false);
  const done = [...input.written];
  let notes = [...input.notes];
  let bible = input.bible;
  let error: string | undefined;
  for (let index = done.length; index < outline.scenes.length; index += 1) {
    if (stopped()) break;
    deps.onStage?.(`Writing scene ${index + 1} of ${outline.scenes.length}…`);
    const writeOnce = async (): Promise<string | null> => {
      // One try again: a small model sometimes writes nothing usable.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          return (
            await post<{ text: string }>({
              ...base,
              step: 'scene',
              outline,
              index,
              before: index > 0 ? episodeSceneTail(done[index - 1] ?? '') : '',
              // The story bible, held to what a scene's prompt has room for (script-bible.ts).
              bible: scriptBibleForPrompt(bible),
              yourEdit: input.yourEdit,
            })
          ).text;
        } catch (err) {
          if (attempt === 1) {
            error = `Scene ${index + 1}: ${err instanceof Error ? err.message : 'not written'} — Carry on tries it again.`;
          }
        }
      }
      return null;
    };
    let text = await writeOnce();
    // Best of two: a second draft, and the one with fewer notes kept (scene-check.ts).
    if (text && input.bestOfTwo && !stopped()) {
      deps.onStage?.(
        `Writing scene ${index + 1} of ${outline.scenes.length} again, to keep the better…`
      );
      const second = await writeOnce();
      if (second) text = betterScene([text, second], done);
    }
    if (!text) break;
    // Checked by rule (script-notes.ts), and read by the editor when asked: one rewrite for
    // what they find, kept if no worse (scene-check.ts).
    if (input.checkScenes || input.editScenes) {
      const of = `${index + 1} of ${outline.scenes.length}`;
      text = (
        await checkWrittenScene({
          text,
          post: body => post({ ...base, ...body }),
          check: input.checkScenes,
          edit: input.editScenes,
          summary: outline.scenes[index]!.summary,
          earlier: done,
          onStage: stage =>
            deps.onStage?.(
              stage === 'editing' ? `Reading scene ${of} as an editor…` : `Checking scene ${of}…`
            ),
        })
      ).text;
    }
    done.push(text);
    // What it made true, and what is unresolved now: the bible grows, for the scenes after it.
    const note = await post<{ text: string; open?: string }>({
      ...base,
      step: 'note',
      bible: true,
      scene: text,
      story: episodeStorySoFar(notes.slice(0, index)),
      open: bible.open,
    }).catch(() => ({ text: '' }) as { text: string; open?: string });
    notes = [...notes.slice(0, index), note.text];
    bible = withSceneNote(
      { ...bible, happened: bible.happened.slice(0, input.seriesHappened + index) },
      { happened: note.text, ...(note.open !== undefined ? { open: note.open } : {}) }
    );
    deps.onScene?.({ written: [...done], notes, bible });
  }
  return { written: done, notes, bible, ...(error ? { error } : {}) };
}
