'use client';

import { useCallback, useRef, useState } from 'react';
import { getCharacter, loadCharacters, type CharacterRecord } from '@/lib/character/os';
import { DEFAULT_SCENE_TOOL_CACHE } from '@/lib/play/settings';
import { loadSettingsCache, loadToolSettings, saveToolSettings } from '@/lib/settings/cache';
import { loadDayBoard } from '@/lib/day/day-board-client';
import { landPlan, planRefusal, sayPlanNotLanded, startPlan } from '@/lib/day/late-take-client';
import { planTarget, type LateRefusal } from '@/lib/day/late-take';
import { sharedLlmRequestBody } from '@/lib/llm/request-options';
import { dayShortFingerprint } from '@/lib/day/day-as-short';
import { dayMoodTone, episodeSceneTail } from '@/lib/day/episode-writer';
import { SCENE_EDITOR_DEFAULT, checkWrittenScene } from '@/lib/day/scene-check';
import { episodeCastAbout } from '@/lib/day/episode-cast';
import { writerEditFor } from '@/lib/day/writer-edits';
import { normalizeSavedScenes, sceneWorkingBaseOf, upsertScene } from '@/lib/day/scenes';
import { addScriptPatch } from '@/lib/day/scene-scripts';
import { scriptsCacheOf } from '@/lib/day/scene-script-store';
import { applySceneScriptsPatch, loadSceneScriptStore } from '@/lib/day/scene-script-store-client';
import { saveDayAsShort } from '@/lib/day/scene-links';
import { normalizeDaySlots, type DaySlotId } from '@/lib/day/planner';
import {
  momentDialogueOutline,
  momentPeople,
  withMomentDialogue,
  type MomentPerson,
} from '@/lib/day/short-dialogue';

/** Writing the moments' scenes: how far, and what went wrong. */
export type ShortDialogueState = {
  writing: { done: number; of: number } | null;
  note: string | null;
};

const asPerson = (member: CharacterRecord | null | undefined): MomentPerson | null =>
  member?.name?.trim()
    ? {
        name: member.name.trim(),
        castId: member.id,
        ...(member.traits?.sex ? { sex: member.traits.sex } : {}),
      }
    : null;

/**
 * Write it, with dialogue (Step 5c): after the cards have their beats, each moment's scene is
 * written by the episode writer and put in its place in the short (short-dialogue.ts) — one at a
 * time, each kept as it lands, so Stop keeps what is written. The short is brought up to the
 * board first, so the scenes written are the cards'.
 */
export function useShortDialogue(input: { character: CharacterRecord | null | undefined }) {
  const { character } = input;
  const [state, setState] = useState<ShortDialogueState>({ writing: null, note: null });
  const stopRef = useRef(false);

  const write = useCallback(
    async (premise: string) => {
      const castId = character?.id ?? '';
      const leadName = character?.name?.trim() ?? '';
      if (!castId || !leadName) return;
      // Another Short on the board by now: it isn't this one's idea, nor its dialogue.
      const started = startPlan(castId);
      if (planRefusal(started)) return;
      stopRef.current = false;
      // The board as Write it left it, its short brought up to it.
      let day = loadDayBoard();
      const synced = saveDayAsShort({
        day,
        castId,
        leadName,
        ...(day.shortLink ? { link: day.shortLink } : {}),
      });
      if (!('link' in synced)) {
        setState({
          writing: null,
          note: `Its dialogue wasn't written: ${synced.error}`,
        });
        return;
      }
      let link = synced.link;
      landPlan(started, () => ({ shortLink: link }), []);
      const target = { ...started, scriptId: link.scriptId };
      day = { ...day, shortLink: link };
      /** Each moment's line, on its card and on its Scene in the short. */
      const lineOf = (slotId: DaySlotId) => ({
        card:
          normalizeDaySlots(day.slots, day.dayLength)
            .find(slot => slot.id === slotId)
            ?.line?.trim() ?? '',
        scene:
          normalizeSavedScenes(loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).scenes)
            .find(
              scene => scene.fromScript?.scriptId === link.scriptId && scene.fromDaySlot === slotId
            )
            ?.slot.line?.trim() ?? '',
      });
      const linesThen = new Map(
        normalizeDaySlots(day.slots, day.dayLength).map(slot => [slot.id, lineOf(slot.id)])
      );
      const companions = day.allowCompanions === true;
      const partner = asPerson(
        day.partnerCharacterId ? getCharacter(day.partnerCharacterId) : null
      );
      const cast = loadCharacters();
      const castById = (id: string) => asPerson(cast.find(member => member.id === id)) ?? undefined;
      const peopleOf = (slot: Parameters<typeof momentPeople>[0]) =>
        momentPeople(slot, { companions, partner, castById });
      const script0 = loadSceneScriptStore().scripts.find(entry => entry.id === link.scriptId);
      const { outline, slotIds } = momentDialogueOutline({
        day,
        title: script0?.name ?? `${leadName}’s short`,
        logline: premise,
        peopleOf,
      });
      const castList = [
        ...new Map(
          slotIds
            .flatMap(id =>
              peopleOf(normalizeDaySlots(day.slots, day.dayLength).find(slot => slot.id === id)!)
            )
            .map(person => {
              // Who they are (looks, what they are to her, how they talk), as Write an episode has.
              const about = person.castId
                ? episodeCastAbout(getCharacter(person.castId), getCharacter(castId))
                : '';
              return [
                person.name,
                {
                  name: person.name,
                  ...(person.sex ? { sex: person.sex } : {}),
                  ...(about ? { about } : {}),
                },
              ];
            })
        ).values(),
      ];
      const llmBody = sharedLlmRequestBody(loadSettingsCache().shared);
      // Its mood's tone (the example the writer is shown); adult writing isn't asked here.
      const tone = dayMoodTone(day.dayMood);
      // Your latest rewrite of a written scene (writer-edits.ts): written the way you rewrite.
      const yourEdit = writerEditFor(
        loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).writerEdits,
        tone
      );
      const base = { lead: leadName, cast: castList, ...(tone ? { tone } : {}), ...llmBody };
      const post = async <T>(body: Record<string, unknown>): Promise<T> => {
        const response = await fetch('/api/script-episode', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ ...base, ...body }),
        });
        const data = (await response.json().catch(() => ({}))) as T & { error?: string };
        if (!response.ok) throw new Error(data.error ?? 'The LLM could not write it.');
        return data;
      };
      let before = '';
      // The scenes written so far: a line said there again is noted (scene-check.ts).
      const earlier: string[] = [];
      let failed = 0;
      let typed = 0;
      let changed = 0;
      // The lines written while its Short was off the board, and why it was.
      const missed = new Map<DaySlotId, string | undefined>();
      let refusal: LateRefusal | null = null;
      for (let index = 0; index < slotIds.length; index += 1) {
        if (stopRef.current) break;
        setState({ writing: { done: index, of: slotIds.length }, note: null });
        const slotId = slotIds[index]!;
        let text: string | null = null;
        try {
          const data = await post<{ text?: string }>({
            step: 'scene',
            outline,
            index,
            before,
            ...(yourEdit ? { yourEdit } : {}),
          });
          if (!data.text) throw new Error('The LLM could not write it.');
          // Checked by rule (and read by the editor when that's on), as Write an episode (scene-check.ts).
          text = (
            await checkWrittenScene({
              text: data.text,
              post,
              check: true,
              edit: SCENE_EDITOR_DEFAULT,
              summary: outline.scenes[index]?.summary,
              earlier,
            })
          ).text;
        } catch (error) {
          failed += 1;
          setState(current => ({
            ...current,
            note: error instanceof Error ? error.message : 'The LLM could not write it.',
          }));
          continue;
        }
        // Off the board by now: it goes into its own script and Scenes only.
        const away = planRefusal(target);
        // The settings can't be read just now: a save would replace them.
        if (away === 'unreadable') {
          failed += 1;
          continue;
        }
        if (away) refusal = away;
        else {
          day = loadDayBoard();
          // An idea's plan or an edit that isn't in the script yet goes there first: the link
          // written below says that the two are in step, and the script's old words came back.
          if (day.shortLink && dayShortFingerprint(day) !== day.shortLink.fingerprint) {
            const again = saveDayAsShort({ day, castId, leadName, link: day.shortLink });
            if (!('link' in again)) {
              failed += 1;
              continue;
            }
            link = again.link;
            landPlan(target, () => ({ shortLink: link }), []);
            day = { ...day, shortLink: link };
          }
          // Written for other words than the moment has now.
          if (planTarget(day, castId).words.get(slotId) !== target.words.get(slotId)) {
            changed += 1;
            continue;
          }
        }
        // A line typed meanwhile stays, and its scene with it.
        const [then, now] = [linesThen.get(slotId), lineOf(slotId)];
        if ((!away && now.card !== then?.card) || now.scene !== then?.scene) {
          typed += 1;
          continue;
        }
        // Kept as it lands, on the short as it is now (an edit made meanwhile included).
        const script = loadSceneScriptStore().scripts.find(entry => entry.id === link.scriptId);
        const sceneCache = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
        const scenes = normalizeSavedScenes(sceneCache.scenes);
        const slot = normalizeDaySlots(day.slots, day.dayLength).find(
          entry => entry.id === slotId
        )!;
        const result = script
          ? withMomentDialogue({
              script,
              scenes,
              slotId,
              written: text,
              castId,
              leadName,
              people: peopleOf(slot),
            })
          : null;
        if (!result) {
          failed += 1;
          continue;
        }
        applySceneScriptsPatch(
          addScriptPatch(scriptsCacheOf(loadSceneScriptStore()), result.script)
        );
        // The Scene open on Scene takes its new line in its page's working copy too, or that
        // page wrote its old one (none) back over it (2026-12-07).
        const saved = result.scenes.reduce((all, scene) => upsertScene(all, scene), scenes);
        const open = result.scenes.some(scene => scene.id === sceneCache.activeSceneId)
          ? saved.find(scene => scene.id === sceneCache.activeSceneId)
          : undefined;
        saveToolSettings('scene', {
          ...sceneCache,
          scenes: saved,
          ...(open ? { slots: [open.slot], workingBase: sceneWorkingBaseOf(open) } : {}),
        });
        // The card says her first line; the link moves with it, so the board doesn't write the
        // scene back over itself.
        missed.set(slotId, result.line);
        if (!away) {
          day = loadDayBoard();
          const slots = normalizeDaySlots(day.slots, day.dayLength).map(entry =>
            missed.has(entry.id) &&
            (entry.id === slotId || lineOf(entry.id).card === linesThen.get(entry.id)?.card)
              ? { ...entry, line: missed.get(entry.id) }
              : entry
          );
          missed.clear();
          link = {
            ...link,
            fingerprint: dayShortFingerprint({ ...day, slots }),
            syncedAt: result.script.updatedAt,
          };
          landPlan(target, () => ({ slots, shortLink: link }), []);
          day = { ...day, slots, shortLink: link };
        }
        before = episodeSceneTail(text);
        earlier.push(text);
      }
      const stopped = stopRef.current;
      if (refusal && missed.size)
        sayPlanNotLanded(target, refusal, 'its new lines are only in its script');
      setState({
        writing: null,
        note: failed
          ? `${failed} moment${failed === 1 ? '' : 's'} kept without dialogue — Write it again, or write ${failed === 1 ? 'it' : 'them'} on Script.`
          : stopped
            ? 'Stopped — the moments written so far keep their dialogue.'
            : [
                typed &&
                  `${typed} moment${typed === 1 ? ' keeps the line' : 's keep the lines'} you typed.`,
                changed &&
                  `${changed} moment${changed === 1 ? '' : 's'} changed meanwhile, so ${changed === 1 ? 'its' : 'their'} new dialogue wasn't kept.`,
              ]
                .filter(Boolean)
                .join(' ') || null,
      });
    },
    [character]
  );

  const stop = useCallback(() => {
    stopRef.current = true;
  }, []);

  return { ...state, write, stop };
}
