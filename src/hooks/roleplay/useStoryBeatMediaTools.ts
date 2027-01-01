'use client';

import type { ClipRestyleChoice } from '@/lib/clip/restyle-open';
import { sayIfSceneGone } from '@/hooks/roleplay/story-page-left';
import { sharedLlmRequestBody } from '@/lib/llm/request-options';
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import { getCharacter } from '@/lib/character/os';
import { keepClipInGallery, keepStillInGallery } from '@/lib/clip/gallery-keep';
import { copyMovesForm, danceForm, lipSyncForm, requestRelight } from '@/lib/media/actions-client';
import { storyBeatKey } from '@/lib/play/pose-targets';
import {
  CLIP_JOBS_UPDATED_EVENT,
  orphanedClipJob,
  runClipJob,
  takeKeptClipJobs,
  type ClipJobBody,
  type ClipJobKeep,
  type KeptClip,
} from '@/lib/clip/clip-jobs-tracker';
import { CLIP_JOB_LABEL, type KeptClipJobTool } from '@/lib/clip/clip-jobs';
import { pushAppToast } from '@/lib/app/toast';
import { patchRoleplayStoryBeat, type RoleplayStoryBeat } from '@/lib/story/roleplay';
import { addRoleplayFixedTakePatch, roleplayStillTakes } from '@/lib/story/roleplay-gallery-takes';
import { sceneTakeNotAdded, sceneTakeNotSaved } from '@/lib/story/scene-take-notices';
import { SCENE_FULL, sceneFull, type SceneTakeKind } from '@/lib/story/scene-takes';
import { loadSettingsCache } from '@/lib/settings/cache';

export type StoryMediaTool =
  | 'finish'
  | 'realism'
  | 'restyle'
  | 'remove'
  | 'background'
  | 'motion'
  | 'moves'
  | 'dance'
  | 'lip-sync'
  | 'relight'
  | 'upscale';

export type StoryBeatMediaTools = {
  busy: { key: string; tool: StoryMediaTool } | null;
  finish: (beat: RoleplayStoryBeat) => Promise<string | null>;
  realism: (beat: RoleplayStoryBeat) => Promise<string | null>;
  /** Restyle (the look picked in ClipRestyleHost). */
  restyle: (beat: RoleplayStoryBeat, choice: ClipRestyleChoice) => Promise<string | null>;
  moves: (
    beat: RoleplayStoryBeat,
    video: Blob,
    options: { motion?: string; keepSound?: boolean; place?: string }
  ) => Promise<string | null>;
  dance: (
    beat: RoleplayStoryBeat,
    music: Blob,
    options: { style: string; amplitude: string; start?: number }
  ) => Promise<string | null>;
  lipSync: (beat: RoleplayStoryBeat, audio: Blob, audio2?: Blob | null) => Promise<string | null>;
  relight: (beat: RoleplayStoryBeat, look: string) => Promise<string | null>;
  upscale: (beat: RoleplayStoryBeat) => Promise<string | null>;
  /** A sketch rendered in the Sketch sheet joins the scene's takes, pinned. */
  applySketch: (beat: RoleplayStoryBeat, url: string) => Promise<string | null>;
};

/**
 * Story's finishing tools on a scene — the same four as Day's (useDaySlotMediaTools): Sharpen &
 * smooth its clip, Copy moves from a video onto its still, Lip-sync its still to a recording,
 * Relight its still. Clips replace the scene's clip; a relit still joins its takes, pinned (as
 * Fix an area does). Kept in the Gallery; one at a time.
 */
const stillOf = (latest: RoleplayStoryBeat) =>
  latest.stillStatus === 'completed' ? latest.imageUrl?.trim() || '' : '';

function needStill(latest: RoleplayStoryBeat): string {
  const stillUrl = stillOf(latest);
  if (!stillUrl) throw new Error('This scene has no still yet.');
  return stillUrl;
}

function finishedClipOf(latest: RoleplayStoryBeat): string {
  const clipUrl = latest.clipStatus === 'completed' ? latest.clipUrl?.trim() : '';
  if (!clipUrl) throw new Error('This scene has no finished clip.');
  return clipUrl;
}

/** What a still tool made, beside the scene's stills as they are `now`. Throws if it has no room. */
function madeStillPatch(
  now: RoleplayStoryBeat,
  what: 'the upscaled one' | 'the relit one' | 'the sketch',
  kept: KeptClip,
  keep: ClipJobKeep
): Partial<RoleplayStoryBeat> {
  if (sceneFull(now, 'still')) throw notAdded(now, 'still', what, kept, keep);
  return addRoleplayFixedTakePatch(now, {
    promptId: kept.promptId ?? `${keep.kind}-${Date.now()}`,
    imageUrl: kept.url,
  });
}

/** What the card says instead: the scene got full while this one was made. */
function notAdded(
  now: RoleplayStoryBeat,
  kind: SceneTakeKind,
  what: string,
  kept: KeptClip,
  keep: ClipJobKeep
): Error {
  return new Error(
    sceneTakeNotAdded({
      title: now.title,
      kind,
      what,
      promptId: kept.promptId,
      saveAgain: async () => {
        const again =
          keep.media === 'still'
            ? await keepStillInGallery({ ...keep, url: kept.url })
            : await keepClipInGallery({ ...keep, url: kept.url });
        return again.promptId;
      },
    })
  );
}

/** How a job's result is filed in the Gallery: Upscale a still, the rest a clip. */
function storyJobKeep(
  tool: KeptClipJobTool,
  latest: RoleplayStoryBeat,
  prompt: string
): ClipJobKeep {
  return tool === 'upscale'
    ? { media: 'still', kind: 'upscale', prompt, tool: 'roleplay', sourcePromptId: latest.promptId }
    : {
        kind: tool,
        prompt,
        tool: 'roleplay',
        sourcePromptId: latest.clipPromptId ?? latest.promptId,
      };
}

/**
 * A job's result on the scene: an upscale joins its takes as they are `now`, pinned; a clip
 * becomes its clip. Throws if the scene has no room for it.
 */
function storyJobPatch(
  tool: KeptClipJobTool,
  latest: RoleplayStoryBeat,
  kept: KeptClip,
  now: RoleplayStoryBeat,
  keep: ClipJobKeep
): Partial<RoleplayStoryBeat> {
  if (tool === 'upscale') return madeStillPatch(now, 'the upscaled one', kept, keep);
  if (sceneFull(now, 'clip')) throw notAdded(now, 'clip', 'the new one', kept, keep);
  return keptClipPatch(latest, kept);
}

/** A kept clip as the scene's clip fields. */
function keptClipPatch(latest: RoleplayStoryBeat, kept: KeptClip): Partial<RoleplayStoryBeat> {
  return {
    clipUrl: kept.url,
    clipStatus: 'completed',
    clipPromptId: kept.promptId,
    clipRenderPromptId: latest.clipRenderPromptId ?? latest.clipPromptId,
  };
}

export function useStoryBeatMediaTools({
  storyRef,
  updateToolSettings,
}: {
  storyRef: MutableRefObject<RoleplayStoryBeat[]>;
  updateToolSettings: (patch: { story: RoleplayStoryBeat[] }) => void;
}): StoryBeatMediaTools {
  const [busy, setBusy] = useState<StoryBeatMediaTools['busy']>(null);
  const busyRef = useRef(false);

  const latestOf = useCallback(
    (beat: RoleplayStoryBeat) =>
      storyRef.current.find(entry => entry.id === beat.id && entry.at === beat.at) ?? null,
    [storyRef]
  );

  const run = useCallback(
    async (
      beat: RoleplayStoryBeat,
      tool: StoryMediaTool,
      /** Ends with what goes on the scene, given the scene as it is then. */
      work: (
        latest: RoleplayStoryBeat
      ) => Promise<(now: RoleplayStoryBeat) => Partial<RoleplayStoryBeat>>
    ): Promise<string | null> => {
      const latest = latestOf(beat);
      if (!latest) return 'This scene is gone.';
      const kind = tool === 'upscale' || tool === 'relight' ? 'still' : 'clip';
      if (sceneFull(latest, kind)) return SCENE_FULL[kind];
      if (busyRef.current) return 'Another finishing job is running — one at a time.';
      busyRef.current = true;
      setBusy({ key: storyBeatKey(latest), tool });
      try {
        const patch = await work(latest);
        sayIfSceneGone(storyRef, latest);
        const now = latestOf(beat) ?? latest;
        updateToolSettings({ story: patchRoleplayStoryBeat(storyRef.current, now, patch(now)) });
        return null;
      } catch (error) {
        return error instanceof Error ? error.message : 'That did not work.';
      } finally {
        busyRef.current = false;
        setBusy(null);
      }
    },
    [latestOf, storyRef, updateToolSettings]
  );

  /**
   * A long finishing pass as a background job (Sharpen & smooth, Make more realistic, Copy moves,
   * Dance, Lip-sync, Upscale): the jobs tray follows it; its result is kept in the Gallery and put
   * on the scene — also after a reload (below).
   */
  const sceneJob = useCallback(
    (
      beat: RoleplayStoryBeat,
      tool: KeptClipJobTool,
      build: (latest: RoleplayStoryBeat) => { body: ClipJobBody; source: string }
    ) =>
      run(beat, tool, async latest => {
        const { body, source } = build(latest);
        const label = `${CLIP_JOB_LABEL[tool]} · ${latest.title}`;
        const keep = storyJobKeep(tool, latest, label);
        const kept = await runClipJob({
          tool,
          body,
          keep,
          owner: { feature: 'story', ref: storyBeatKey(latest) },
          source,
          label,
        });
        return now => storyJobPatch(tool, latest, kept, now, keep);
      }),
    [run]
  );

  const finish = useCallback(
    (beat: RoleplayStoryBeat) =>
      sceneJob(beat, 'finish', latest => {
        const clipUrl = finishedClipOf(latest);
        return { body: { clipUrl }, source: clipUrl };
      }),
    [sceneJob]
  );
  const realism = useCallback(
    (beat: RoleplayStoryBeat) =>
      sceneJob(beat, 'realism', latest => {
        const clipUrl = finishedClipOf(latest);
        return { body: { clipUrl }, source: clipUrl };
      }),
    [sceneJob]
  );
  const restyle = useCallback(
    (beat: RoleplayStoryBeat, choice: ClipRestyleChoice) =>
      sceneJob(beat, 'restyle', latest => {
        const clipUrl = finishedClipOf(latest);
        return {
          body: { clipUrl, ...choice, ...sharedLlmRequestBody(loadSettingsCache().shared) },
          source: clipUrl,
        };
      }),
    [sceneJob]
  );

  // A job that outlived the page: its scene shows busy while it runs, and gets the result once
  // kept — if the scene still has what the job started from.
  const [orphan, setOrphan] = useState<StoryBeatMediaTools['busy']>(null);
  useEffect(() => {
    const sync = () => {
      takeKeptClipJobs('story', entry => {
        const beat = storyRef.current.find(item => storyBeatKey(item) === entry.owner?.ref);
        if (!beat) return false;
        // An upscale joins the scene's stills, so any of them may be the one it was made from.
        const from =
          entry.tool === 'upscale'
            ? roleplayStillTakes(beat).map(take => take.imageUrl)
            : entry.tool === 'finish' || entry.tool === 'realism' || entry.tool === 'restyle'
              ? [beat.clipUrl]
              : [stillOf(beat)];
        if (entry.kept && (!entry.source || from.some(url => url?.trim() === entry.source))) {
          try {
            const patch = storyJobPatch(entry.tool, beat, entry.kept, beat, entry.keep);
            updateToolSettings({ story: patchRoleplayStoryBeat(storyRef.current, beat, patch) });
          } catch (error) {
            // The card that started it is gone: said in a notice.
            pushAppToast({
              text: error instanceof Error ? error.message : 'That did not work.',
              tone: 'warning',
            });
          }
        } else if (entry.kept && !entry.kept.promptId) {
          const isStill = entry.tool === 'upscale';
          const keptUrl = entry.kept.url;
          sceneTakeNotSaved({
            title: beat.title,
            kind: isStill ? 'still' : 'clip',
            what: isStill ? 'the upscaled still' : 'the new clip',
            saveAgain: async () => {
              const again =
                entry.keep.media === 'still'
                  ? await keepStillInGallery({ ...entry.keep, url: keptUrl })
                  : await keepClipInGallery({ ...entry.keep, url: keptUrl });
              return again.promptId;
            },
          });
        }
        return true;
      });
      const running = orphanedClipJob('story');
      setOrphan(running?.owner ? { key: running.owner.ref, tool: running.tool } : null);
    };
    sync();
    window.addEventListener(CLIP_JOBS_UPDATED_EVENT, sync);
    return () => window.removeEventListener(CLIP_JOBS_UPDATED_EVENT, sync);
  }, [storyRef, updateToolSettings]);

  const moves = useCallback(
    (
      beat: RoleplayStoryBeat,
      video: Blob,
      options: { motion?: string; keepSound?: boolean; place?: string; seat?: string }
    ) =>
      sceneJob(beat, 'moves', latest => {
        const stillUrl = needStill(latest);
        const cast = latest.castId ? getCharacter(latest.castId) : undefined;
        return {
          body: copyMovesForm({
            video,
            stillUrl,
            look: (cast?.descriptor || cast?.hints || '').trim(),
            place:
              options.place?.trim() ||
              loadSettingsCache().tools.roleplay?.setting?.trim() ||
              undefined,
            motion: options.motion?.trim() || undefined,
            seat: options.seat?.trim() || undefined,
            keepSound: options.keepSound,
          }),
          source: stillUrl,
        };
      }),
    [sceneJob]
  );

  const dance = useCallback(
    (
      beat: RoleplayStoryBeat,
      music: Blob,
      options: { style: string; amplitude: string; start?: number }
    ) =>
      sceneJob(beat, 'dance', latest => {
        const stillUrl = needStill(latest);
        return { body: danceForm({ music, stillUrl, ...options }), source: stillUrl };
      }),
    [sceneJob]
  );

  const lipSync = useCallback(
    (beat: RoleplayStoryBeat, audio: Blob, audio2?: Blob | null) =>
      sceneJob(beat, 'lip-sync', latest => {
        const stillUrl = needStill(latest);
        return {
          body: lipSyncForm({
            audio,
            audio2,
            stillUrl,
            prompt:
              `${latest.title}. ${latest.blurb}`.slice(0, 300) +
              ' The person talks to the camera, natural expressions and small head movements.',
          }),
          source: stillUrl,
        };
      }),
    [sceneJob]
  );

  const relight = useCallback(
    (beat: RoleplayStoryBeat, look: string) =>
      run(beat, 'relight', async latest => {
        const stillUrl = stillOf(latest);
        if (!stillUrl) throw new Error('This scene has no still yet.');
        const url = await requestRelight(stillUrl, look);
        const keep = {
          media: 'still' as const,
          kind: 'relight' as const,
          prompt: `Relight · ${latest.title}`,
          tool: 'roleplay' as const,
          sourcePromptId: latest.promptId,
        };
        const kept = await keepStillInGallery({ ...keep, url });
        return now => madeStillPatch(now, 'the relit one', kept, keep);
      }),
    [run]
  );

  const applySketch = useCallback(
    async (beat: RoleplayStoryBeat, url: string): Promise<string | null> => {
      const latest = latestOf(beat);
      if (!latest) return 'This scene is gone.';
      const keep = {
        media: 'still' as const,
        kind: 'sketch' as const,
        prompt: `Sketch · ${latest.title}`,
        tool: 'roleplay' as const,
        sourcePromptId: latest.promptId,
      };
      const kept = await keepStillInGallery({ ...keep, url });
      sayIfSceneGone(storyRef, latest);
      const now = latestOf(beat) ?? latest;
      try {
        const patch = madeStillPatch(now, 'the sketch', kept, keep);
        updateToolSettings({ story: patchRoleplayStoryBeat(storyRef.current, now, patch) });
        return null;
      } catch (error) {
        return error instanceof Error ? error.message : 'That did not work.';
      }
    },
    [latestOf, storyRef, updateToolSettings]
  );

  const upscale = useCallback(
    (beat: RoleplayStoryBeat) =>
      sceneJob(beat, 'upscale', latest => {
        const stillUrl = needStill(latest);
        return { body: { stillUrl, target: '4k' }, source: stillUrl };
      }),
    [sceneJob]
  );

  return {
    busy: busy ?? orphan,
    finish,
    realism,
    restyle,
    moves,
    dance,
    lipSync,
    relight,
    upscale,
    applySketch,
  };
}
