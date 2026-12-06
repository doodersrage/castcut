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
import {
  countFallback,
  llmFailureReason,
  newFallbackTally,
  type LlmFallbackTally,
} from '../llm/fallback-tally';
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
  /** Where the LLM gave up so far (the bible's draft, the scenes before): counted on from here. */
  fallbacks?: LlmFallbackTally[];
};

/** Where it got to: the scenes and notes written, the bible grown, and why it stopped early. */
export type EpisodeScenesState = {
  written: string[];
  notes: string[];
  bible: ScriptBible;
  error?: string;
  /**
   * Where the LLM gave up and the writer went on without it (no silent fallbacks): a rewrite
   * that failed (the scene kept as written), the editor's read skipped, a story note not added,
   * a second draft not written — how many and why (fallback-tally.ts).
   */
  fallbacks?: LlmFallbackTally[];
};

/** The writer's steps counted where the LLM can give up (as said, fallbackLine). */
export const WRITER_FALLBACK_STEPS = {
  revise: ['Scene checks', 'kept as written (not rewritten for its notes)', 'scene'],
  critique: ['The editor’s read', 'skipped', 'scene'],
  note: ['Story notes', 'not added to the story bible', 'scene'],
  second: ['Best of two', 'kept its first draft (no second)', 'scene'],
  bible: ['The story bible', 'started from the Cast', 'draft'],
} as const;

/** One more outcome of a writer step on a list of tallies (a new list). */
export function countWriterFallback(
  list: readonly LlmFallbackTally[] | undefined,
  step: keyof typeof WRITER_FALLBACK_STEPS,
  failed: unknown | null
): LlmFallbackTally[] {
  const [name, instead, unit] = WRITER_FALLBACK_STEPS[step];
  const all = [...(list ?? [])];
  const at = all.findIndex(tally => tally.step === name);
  const tally = countFallback(
    at >= 0 ? all[at]! : newFallbackTally(name, instead, unit),
    failed === null ? null : llmFailureReason(failed)
  );
  if (at >= 0) all[at] = tally;
  else all.push(tally);
  return all;
}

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
  let fallbacks = [...(input.fallbacks ?? [])];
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
      const keepError = error;
      const second = await writeOnce();
      fallbacks = countWriterFallback(
        fallbacks,
        'second',
        second ? null : new Error(error?.split(': ').slice(1).join(': ') || 'not written')
      );
      // The first draft stands: the scene isn't stopped for its second.
      error = keepError;
      if (second) text = betterScene([text, second], done);
    }
    if (!text) break;
    // Checked by rule (script-notes.ts), and read by the editor when asked: one rewrite for
    // what they find, kept if no worse (scene-check.ts).
    if (input.checkScenes || input.editScenes) {
      const of = `${index + 1} of ${outline.scenes.length}`;
      const checked = await checkWrittenScene({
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
      });
      text = checked.text;
      if (input.editScenes)
        fallbacks = countWriterFallback(fallbacks, 'critique', checked.failed?.critique ?? null);
      if (checked.asked)
        fallbacks = countWriterFallback(fallbacks, 'revise', checked.failed?.revise ?? null);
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
    }).catch(
      error =>
        ({ text: '', failed: error ?? new Error('failed') }) as {
          text: string;
          open?: string;
          failed?: unknown;
        }
    );
    fallbacks = countWriterFallback(
      fallbacks,
      'note',
      'failed' in note && note.failed
        ? note.failed
        : note.text?.trim()
          ? null
          : new Error('empty reply')
    );
    notes = [...notes.slice(0, index), note.text];
    bible = withSceneNote(
      { ...bible, happened: bible.happened.slice(0, input.seriesHappened + index) },
      { happened: note.text, ...(note.open !== undefined ? { open: note.open } : {}) }
    );
    deps.onScene?.({
      written: [...done],
      notes,
      bible,
      ...(fallbacks.length ? { fallbacks } : {}),
    });
  }
  return {
    written: done,
    notes,
    bible,
    ...(error ? { error } : {}),
    ...(fallbacks.length ? { fallbacks } : {}),
  };
}
