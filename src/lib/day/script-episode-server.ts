/**
 * Server: the episode writer's steps (/api/script-episode), one LLM call each — called by the
 * route for the page, and by the server's writer job (writer-job-server.ts) with the same bodies.
 */
import { apiError, apiJson } from '@/lib/api/response';
import { SCRIPT_READ_DIGEST_MAX, scriptReadMessages } from '@/lib/day/script-read';
import { REWRITE_INSTRUCTION_MAX, sceneRewriteMessages } from '@/lib/day/script-edit';
import { isNsfwGeneratorEnabledServer } from '@/lib/adult/nsfw-generator-env';
import {
  EPISODE_MINUTES_MAX,
  EPISODE_MINUTES_MIN,
  EPISODE_SCENES_MAX,
  episodeCritiqueMessages,
  episodeOutlineMessages,
  episodeOutlineTokens,
  episodeLengthScenes,
  normalizeEpisodeScenes,
  episodeSceneMessages,
  episodeReviseMessages,
  episodeStoryNoteMessages,
  episodeBibleMessages,
  EPISODE_ADULT_RULES,
  EPISODE_CRAFT_SCENE,
  normalizeEpisodeHeading,
  parseEpisodeCritique,
  parseEpisodeOutline,
  episodeOutlineReplyCount,
  episodeOutlineOverrun,
  parseEpisodeScene,
  type EpisodeCastMember,
  type EpisodeOutline,
} from '@/lib/day/episode-writer';
import { newCastPartMessages, parseNewCastPart, partCanBeCast } from '@/lib/day/script-new-cast';
import {
  BIBLE_PEOPLE_MAX,
  BIBLE_PROMPT_MAX,
  parseBibleDraft,
  parseSceneNote,
} from '@/lib/day/script-bible';
import { chatCompletion } from '@/lib/llm/client';
import { LLM_STEP_SLOT_WAIT_MS } from '@/lib/llm/backpressure';
import { WRITER_EDIT_CHARS } from '@/lib/day/writer-edits';
import {
  parseLlmRequestOptions,
  resolveRequestLlmEnabled,
  resolveRequestLlmEndpoint,
  resolveWriterLlmModel,
} from '@/lib/llm/request-options';

const text = (value: unknown, max: number) =>
  typeof value === 'string' ? value.trim().slice(0, max) : '';

function castFrom(value: unknown): EpisodeCastMember[] {
  return (Array.isArray(value) ? value : [])
    .slice(0, 12)
    .map(raw => (raw ?? {}) as Record<string, unknown>)
    .map(member => ({
      name: text(member.name, 40),
      ...(member.sex === 'woman' || member.sex === 'man' ? { sex: member.sex } : {}),
      ...(text(member.about, 320) ? { about: text(member.about, 320) } : {}),
    }))
    .filter(member => member.name);
}

/** A scene of the writer's the person rewrote (writer-edits.ts), held to its length. */
function editFrom(value: unknown): { written: string; kept: string } | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  const written = text(raw.written, WRITER_EDIT_CHARS);
  const kept = text(raw.kept, WRITER_EDIT_CHARS);
  return written && kept && written !== kept ? { written, kept } : undefined;
}

/** The outline as sent back for a scene, held to what the writer reads. */
export function outlineFrom(value: unknown): EpisodeOutline | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const scenes = (Array.isArray(raw.scenes) ? raw.scenes : [])
    .slice(0, EPISODE_SCENES_MAX)
    .map(entry => (entry ?? {}) as Record<string, unknown>)
    .map(scene => ({
      heading: normalizeEpisodeHeading(text(scene.heading, 120)),
      summary: text(scene.summary, 600),
      who: (Array.isArray(scene.who) ? scene.who : [])
        .map(name => text(name, 40))
        .filter(Boolean)
        .slice(0, 6),
    }))
    .filter(scene => scene.heading && scene.summary);
  return scenes.length
    ? { title: text(raw.title, 80) || 'Episode', logline: text(raw.logline, 400), scenes }
    : null;
}

/**
 * One step of writing an episode (Part 19 G3, episode-writer.ts), one LLM call a step:
 * - `{ step: 'outline', premise, lead, cast[], minutes, scenes?, tone? }` → `{ outline }` (scenes:
 *   a short's count, over the minutes)
 * - `{ step: 'scene', outline, index, lead, cast[], before?, tone? }` → `{ text }` (Fountain)
 */
export async function scriptEpisodeStep(body: Record<string, unknown>): Promise<Response> {
  const llm = parseLlmRequestOptions(body as Parameters<typeof parseLlmRequestOptions>[0]);
  if (!resolveRequestLlmEnabled(llm)) {
    return apiError('Writing an episode needs the LLM — turn it on in Settings → LLM.', 503);
  }
  const lead = text(body.lead, 40);
  // Casting a part (step 'part') reads its own lines; writing needs the lead. Asked of every step,
  // Make … Cast was refused every time (it sends no lead; live 2026-11-07).
  if (!lead && body.step !== 'part' && body.step !== 'read')
    return apiError('Pick the Cast lead first.', 400);
  const cast = castFrom(body.cast);
  const tone = text(body.tone, 60) || undefined;
  const call = (messages: ReturnType<typeof episodeOutlineMessages>, maxTokens: number) =>
    chatCompletion({
      messages,
      maxTokens,
      temperature: 0.7,
      model: resolveWriterLlmModel(llm),
      endpoint: resolveRequestLlmEndpoint(llm),
      usageContext: { route: 'script-episode' },
      // Wait for a free slot rather than fall back as busy at once.
      waitForSlotMs: LLM_STEP_SLOT_WAIT_MS,
    });
  // Adult writing only where the server allows adult content (PROMPT_NSFW_GENERATOR_ENABLED).
  const adult = body.adult === true;
  if (adult && !isNsfwGeneratorEnabledServer()) {
    return apiError('Adult writing is off on this server (its adult content setting).', 403);
  }
  try {
    if (body.step === 'outline') {
      const premise = text(body.premise, 2000);
      if (!premise) return apiError('Say what the episode is about.', 400);
      const minutes = Math.min(
        EPISODE_MINUTES_MAX,
        Math.max(EPISODE_MINUTES_MIN, Number(body.minutes) || 30)
      );
      // A short from Day asks for its scenes by count (its moments), not minutes.
      const scenes = normalizeEpisodeScenes(body.scenes);
      // Once more when the reply doesn't read as an outline (a 12B model, ~1 in 10: 2026-11-10).
      let outline: EpisodeOutline | null = null;
      let wrote = 0;
      const asked = episodeLengthScenes({ minutes, scenes });
      for (let attempt = 0; attempt < 2 && !outline; attempt += 1) {
        // 3,000 fit 24 scenes; a half hour's 40 ran past it and the outline was cut off.
        const reply = await call(
          episodeOutlineMessages({
            premise,
            lead,
            cast,
            minutes,
            scenes,
            tone,
            adult,
            series: text(body.series, 2400) || undefined,
            places: (Array.isArray(body.places) ? body.places : [])
              .map(place => text(place, 60))
              .filter(Boolean)
              .slice(0, 12),
          }),
          episodeOutlineTokens(asked)
        );
        outline = parseEpisodeOutline(reply);
        wrote = episodeOutlineReplyCount(reply);
      }
      if (!outline)
        return apiError('The model did not write an outline this time — try again.', 502);
      // More scenes than asked (past 40, the ending is left out): said on the sheet, with Again.
      const overrun = episodeOutlineOverrun(asked, wrote, outline.scenes.length);
      return apiJson({ outline, ...(overrun ? { overrun } : {}) });
    }
    if (body.step === 'scene') {
      const outline = outlineFrom(body.outline);
      const index = Math.round(Number(body.index));
      if (!outline || !Number.isFinite(index) || index < 0 || index >= outline.scenes.length) {
        return apiError('Send the outline and which scene to write.', 400);
      }
      const reply = await call(
        episodeSceneMessages({
          outline,
          index,
          lead,
          cast,
          before: text(body.before, 1200),
          story: text(body.story, 1600) || undefined,
          // The story bible (script-bible.ts), held to what a scene's prompt has room for.
          bible: text(body.bible, BIBLE_PROMPT_MAX) || undefined,
          tone,
          adult,
          yourEdit: editFrom(body.yourEdit),
        }),
        1400
      );
      const written = parseEpisodeScene(reply, outline.scenes[index]!.heading);
      if (!written) return apiError('The model did not write that scene — try again.', 502);
      return apiJson({ text: written });
    }
    if (body.step === 'rewrite') {
      // Rewrite this scene (Script brief item 3): to an instruction, with the story bible and the
      // scenes either side.
      const scene = text(body.scene, 8000);
      const instruction = text(body.instruction, REWRITE_INSTRUCTION_MAX);
      const heading =
        scene
          .split('\n')
          .find(line => line.trim())
          ?.trim() ?? '';
      if (!scene || !instruction || !heading) {
        return apiError('Send the scene and what to change.', 400);
      }
      const reply = await call(
        sceneRewriteMessages({
          scene,
          instruction,
          lead,
          cast,
          before: text(body.before, 8000) || undefined,
          after: text(body.after, 8000) || undefined,
          bible: text(body.bible, BIBLE_PROMPT_MAX) || undefined,
          craft: EPISODE_CRAFT_SCENE,
          ...(adult ? { adultRules: EPISODE_ADULT_RULES } : {}),
        }),
        1600
      );
      const written = parseEpisodeScene(reply, normalizeEpisodeHeading(heading));
      if (!written)
        return apiError('The model did not rewrite the scene this time — try again.', 502);
      return apiJson({ text: written });
    }
    if (body.step === 'read') {
      // The editor's read of the whole script (Script brief item 2): the reply, read on the page
      // against its own scenes (script-read.ts parseScriptRead).
      const digest = text(body.digest, SCRIPT_READ_DIGEST_MAX);
      if (!digest) return apiError('Send the script.', 400);
      const reply = await call(
        scriptReadMessages({
          title: text(body.title, 80) || 'Untitled',
          digest,
          bible: text(body.bible, BIBLE_PROMPT_MAX) || undefined,
        }),
        700
      );
      return apiJson({ text: (reply ?? '').slice(0, 6000) });
    }
    if (body.step === 'bible') {
      // The story bible drafted from the outline (Script brief item 1): its people and threads.
      const outline = outlineFrom(body.outline);
      if (!outline) return apiError('Send the outline.', 400);
      const reply = await call(
        episodeBibleMessages({
          outline,
          lead,
          cast,
          before: text(body.before, BIBLE_PROMPT_MAX) || undefined,
          castPeople: text(body.castPeople, BIBLE_PEOPLE_MAX) || undefined,
        }),
        500
      );
      const draft = parseBibleDraft(reply);
      if (!draft) return apiError('The model did not draft the bible this time — try again.', 502);
      return apiJson(draft);
    }
    if (body.step === 'note' && body.bible === true) {
      // The bible's note: what this scene made true, and what is unresolved after it.
      const scene = text(body.scene, 8000);
      if (!scene) return apiError('Send the scene.', 400);
      const reply = await call(
        episodeStoryNoteMessages({
          scene,
          story: text(body.story, 1600) || undefined,
          open: text(body.open, 600) || undefined,
          bible: true,
        }),
        320
      );
      const note = parseSceneNote(reply);
      return apiJson({
        text: note.happened,
        ...(note.open !== undefined ? { open: note.open } : {}),
      });
    }
    if (body.step === 'note') {
      // The story so far: what this scene made true, for the next ones (2026-11-08).
      const scene = text(body.scene, 8000);
      if (!scene) return apiError('Send the scene.', 400);
      const reply = await call(
        episodeStoryNoteMessages({ scene, story: text(body.story, 1600) || undefined }),
        220
      );
      const note = (reply ?? '')
        .replace(/<think>[\s\S]*?<\/think>/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 500);
      return apiJson({ text: note });
    }
    if (body.step === 'critique') {
      // The editor's read of a written scene: notes for the revision, or none.
      const scene = text(body.scene, 8000);
      if (!scene) return apiError('Send the scene.', 400);
      const reply = await call(
        episodeCritiqueMessages({
          scene,
          summary: text(body.summary, 600) || undefined,
          lead,
          cast,
        }),
        300
      );
      return apiJson({ notes: parseEpisodeCritique(reply) });
    }
    if (body.step === 'revise') {
      // A scene rewritten to fix its script notes (script-notes.ts).
      const scene = text(body.scene, 8000);
      const notes = (Array.isArray(body.notes) ? body.notes : [])
        .map(note => text(note, 300))
        .filter(Boolean)
        .slice(0, 6);
      const heading =
        scene
          .split('\n')
          .find(line => line.trim())
          ?.trim() ?? '';
      if (!scene || !notes.length || !heading) {
        return apiError('Send the scene and what to fix.', 400);
      }
      const reply = await call(episodeReviseMessages({ scene, notes, lead, cast, adult }), 1600);
      const written = parseEpisodeScene(reply, normalizeEpisodeHeading(heading));
      if (!written)
        return apiError('The model did not rewrite the scene this time — try again.', 502);
      return apiJson({ text: written });
    }
    if (body.step === 'part') {
      // A recurring part made a Cast member (script-new-cast.ts): how they look, from their lines.
      const speaker = text(body.speaker, 60);
      const excerpt = text(body.excerpt, 2000);
      if (!speaker || !excerpt) return apiError('Send the part and its lines.', 400);
      if (!partCanBeCast(speaker)) {
        return apiError('That part is not made a Cast member (a child, or a role).', 400);
      }
      const draft = parseNewCastPart(
        await call(
          newCastPartMessages({ speaker, excerpt, title: text(body.title, 120) || undefined }),
          200
        )
      );
      if (!draft) return apiError('The model did not say how they look — try again.', 502);
      return apiJson({ draft });
    }
    return apiError('Say which step: outline, scene, note, critique, revise or part.', 400);
  } catch (error) {
    return apiError(error instanceof Error ? error.message : 'Could not write the episode.', 502);
  }
}
