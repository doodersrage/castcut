/**
 * Day slots and Story beats on the Queue page: which job renders which slot / beat (its label and
 * link), and keeping them pointed at a job "Run next" resubmitted. Registered by play-features.ts.
 */

import { UI_LABELS } from '../app/ui-labels';
import type { DaySlot, DaySlotStill } from '../day/planner';
import type { SavedScene, SceneJob } from '../day/scenes';
import type { RoleplayStoryBeat } from '../story/roleplay';
import { galleryToolHrefForEntry } from '../gallery/tool-href';
import type { QueueJobDescriber, QueueJobLabeller } from '../queue/job-context';
import { loadSettingsCache, loadToolSettings, saveToolSettings } from '../settings/cache';
import { DEFAULT_DAY_TOOL_CACHE } from './settings';

export type PlayJobRef =
  | { tool: 'day'; slotLabel: string; kind: 'still' | 'clip' }
  | { tool: 'scene'; name: string; kind: 'still' | 'clip' }
  | { tool: 'story'; index: number; title: string; kind: 'still' | 'clip'; retry: boolean };

/** Prompt id → the Day slot / Story beat it renders. */
export type PlayJobIndex = Map<string, PlayJobRef>;

export function buildPlayJobIndex(input: {
  daySlots?: DaySlot[];
  dayStills?: DaySlotStill[];
  story?: RoleplayStoryBeat[];
  /** Scene (day/scenes.ts): the jobs it queued, its scenes' takes and the take on its card. */
  scene?: {
    jobLog?: SceneJob[];
    scenes?: SavedScene[];
    activeSceneId?: string;
    stills?: DaySlotStill[];
  };
}): PlayJobIndex {
  const index: PlayJobIndex = new Map();
  const labels = new Map((input.daySlots ?? []).map(slot => [slot.id, slot.label]));
  for (const still of input.dayStills ?? []) {
    const slotLabel = labels.get(still.slotId) ?? still.slotId;
    if (still.promptId?.trim())
      index.set(still.promptId.trim(), { tool: 'day', slotLabel, kind: 'still' });
    if (still.clipPromptId?.trim()) {
      index.set(still.clipPromptId.trim(), { tool: 'day', slotLabel, kind: 'clip' });
    }
  }
  (input.story ?? []).forEach((beat, beatIndex) => {
    const title = beat.title?.trim() || 'Scene';
    const takes = beat.stillTakes ?? [];
    takes.forEach((take, takeIndex) => {
      const id = take.promptId?.trim();
      if (id)
        index.set(id, {
          tool: 'story',
          index: beatIndex,
          title,
          kind: 'still',
          retry: takeIndex > 0,
        });
    });
    if (beat.promptId?.trim() && !index.has(beat.promptId.trim())) {
      index.set(beat.promptId.trim(), {
        tool: 'story',
        index: beatIndex,
        title,
        kind: 'still',
        retry: takes.length > 1,
      });
    }
    for (const take of beat.clipTakes ?? []) {
      const id = take.clipPromptId?.trim();
      if (id) index.set(id, { tool: 'story', index: beatIndex, title, kind: 'clip', retry: false });
    }
    if (beat.clipPromptId?.trim() && !index.has(beat.clipPromptId.trim())) {
      index.set(beat.clipPromptId.trim(), {
        tool: 'story',
        index: beatIndex,
        title,
        kind: 'clip',
        retry: false,
      });
    }
  });
  // Scene after Day: a scene's take sent to a Day slot was still rendered on Scene.
  const scene = input.scene;
  const sceneRef = (id: string | undefined, name: string, kind: 'still' | 'clip') => {
    const key = id?.trim();
    if (key) index.set(key, { tool: 'scene', name, kind });
  };
  for (const job of scene?.jobLog ?? []) sceneRef(job.promptId, job.scene, job.kind);
  // (Straight from the settings: a damaged backup may hold something else than these lists, #782.)
  const shots = Array.isArray(scene?.scenes) ? scene.scenes.filter(Boolean) : [];
  for (const saved of shots) {
    for (const take of Array.isArray(saved.takes) ? saved.takes : []) {
      sceneRef(take.promptId, saved.name, 'still');
      sceneRef(take.clipPromptId, saved.name, 'clip');
    }
  }
  const open = shots.find(entry => entry.id === scene?.activeSceneId);
  if (open) {
    for (const still of scene?.stills ?? []) {
      sceneRef(still.promptId, open.name, 'still');
      sceneRef(still.twoTakes?.promptId, open.name, 'still');
      sceneRef(still.clipPromptId, open.name, 'clip');
    }
  }
  return index;
}

/** Labels for the jobs a Play index knows (Day · Evening · Robin; Story · beat 3 “…” · retry). */
export function playJobLabeller(index: PlayJobIndex): QueueJobLabeller {
  return (entry, castName) => {
    const ref = entry.promptId ? index.get(entry.promptId.trim()) : undefined;
    if (!ref) return null;
    const cast = castName?.trim();
    const href = galleryToolHrefForEntry({
      tool: ref.tool === 'story' ? 'roleplay' : ref.tool,
      characterId: entry.characterId,
    });
    if (ref.tool === 'scene') {
      return {
        label: ['Shot', ref.name, ref.kind === 'clip' ? 'clip' : null, cast]
          .filter(Boolean)
          .join(' · '),
        href,
        openLabel: 'Open in Shot',
        source: 'scene',
      };
    }
    if (ref.tool === 'day') {
      return {
        label: ['Short', ref.slotLabel, ref.kind === 'clip' ? 'clip' : null, cast]
          .filter(Boolean)
          .join(' · '),
        href,
        openLabel: 'Open in Short',
        source: 'day',
      };
    }
    return {
      label: [
        'Story',
        `${UI_LABELS.storyChoice} ${ref.index + 1} “${ref.title}”`,
        ref.kind === 'clip' ? 'clip' : ref.retry ? 'retry' : null,
        cast,
      ]
        .filter(Boolean)
        .join(' · '),
      href,
      openLabel: 'Open in Story',
      source: 'story',
    };
  };
}

/**
 * After a job is resubmitted under a new prompt id, point the Day slot / Story beat that was
 * waiting on it at the new id. Returns null when nothing referenced the old id.
 */
export function repointPlayJobIds(input: {
  dayStills?: DaySlotStill[];
  story?: RoleplayStoryBeat[];
  from: string;
  to: string;
}): { dayStills?: DaySlotStill[]; story?: RoleplayStoryBeat[] } | null {
  const { from, to } = input;
  let changed = false;
  const swap = (value: string | undefined) => {
    if (value?.trim() === from) {
      changed = true;
      return to;
    }
    return value;
  };
  const dayStills = input.dayStills?.map(still => ({
    ...still,
    promptId: swap(still.promptId),
    clipPromptId: swap(still.clipPromptId),
  }));
  const story = input.story?.map(beat => ({
    ...beat,
    promptId: swap(beat.promptId),
    clipPromptId: swap(beat.clipPromptId),
    ...(beat.stillTakes
      ? { stillTakes: beat.stillTakes.map(take => ({ ...take, promptId: swap(take.promptId) })) }
      : {}),
    ...(beat.clipTakes
      ? {
          clipTakes: beat.clipTakes.map(take => ({
            ...take,
            clipPromptId: swap(take.clipPromptId),
          })),
        }
      : {}),
    ...(beat.poseGuideExpect?.promptId === from
      ? { poseGuideExpect: { ...beat.poseGuideExpect, promptId: to } }
      : {}),
  }));
  return changed ? { dayStills, story } : null;
}

export const PLAY_QUEUE_JOB_DESCRIBER: QueueJobDescriber = {
  labeller: () => {
    const tools = loadSettingsCache().tools;
    // A Short's cards and stills as its short has them (a slim copy keeps only their ids, and
    // leaves stills to its Scenes' kept takes; Step 5f part 3): read through the board's store.
    const day = tools.day ? loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE) : undefined;
    return playJobLabeller(
      buildPlayJobIndex({
        daySlots: day?.slots,
        dayStills: day?.stills,
        story: tools.roleplay?.story,
        scene: tools.scene,
      })
    );
  },
  repoint: (from, to) => {
    const tools = loadSettingsCache().tools;
    const repointed = repointPlayJobIds({
      dayStills: tools.day ? loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE).stills : undefined,
      story: tools.roleplay?.story,
      from,
      to,
    });
    if (repointed?.dayStills) saveToolSettings('day', { stills: repointed.dayStills });
    if (repointed?.story) saveToolSettings('roleplay', { story: repointed.story });
  },
};
