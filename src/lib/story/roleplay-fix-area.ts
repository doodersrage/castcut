'use client';

/**
 * "Fix an area" on a Story beat's shown still — the dialog target desk Story and the phone
 * Story share: the still as shown, its ComfyUI output and graph, the adult gate when the Story
 * is adult, and "Use this" (the fix joins the beat's takes, pinned; the Gallery gets an entry).
 */

import type { MutableRefObject } from 'react';
import { storyRatingNeedsAdultSafeguards } from '@/lib/adult/adult-appearance-gate';
import { loadComfyGallery } from '@/lib/gallery/comfyui-gallery';
import type { FixAreaTarget } from '@/lib/edit/fix-area-client';
import { findGalleryEntryForStill, recordFixAreaInGallery } from '@/lib/edit/fix-area-gallery';
import { patchRoleplayStoryBeat, type RoleplayStoryBeat } from '@/lib/story/roleplay';
import { addRoleplayFixedTakePatch } from '@/lib/story/roleplay-gallery-takes';
import { isInGallery, sceneTakeNotAdded } from '@/lib/story/scene-take-notices';
import { sceneFull } from '@/lib/story/scene-takes';
import { comfyViewUrlForStill, isComfyViewUrl } from '@/lib/comfyui/still-comfy-url';

export function buildStoryFixAreaTarget(input: {
  beat: RoleplayStoryBeat;
  storyRef: MutableRefObject<RoleplayStoryBeat[]>;
  /** The Story's content rating (adult Stories gate the takes). */
  content: Parameters<typeof storyRatingNeedsAdultSafeguards>[0];
  updateToolSettings: (patch: { story: RoleplayStoryBeat[] }) => void;
}): FixAreaTarget | null {
  const { beat, storyRef, content, updateToolSettings } = input;
  const latest =
    storyRef.current.find(entry => entry.id === beat.id && entry.at === beat.at) ?? beat;
  const shown = latest.stillStatus === 'completed' ? latest.imageUrl?.trim() : '';
  // The card's menu says why on a full scene.
  if (!shown || sceneFull(latest, 'still')) return null;
  const gallery = loadComfyGallery();
  const takeUrl = comfyViewUrlForStill({ promptId: latest.promptId }, gallery);
  const comfyUrl = isComfyViewUrl(shown) ? shown : takeUrl;
  const parent = findGalleryEntryForStill(gallery, {
    promptId: latest.promptId,
    comfyUrl,
  });
  return {
    displayUrl: shown,
    comfyUrl,
    graphUrl: takeUrl,
    workflowJson: parent?.workflowJson ?? null,
    galleryEntryId: parent?.id ?? null,
    title: latest.title,
    adult:
      storyRatingNeedsAdultSafeguards(content) || parent?.adultCheck ? { clothed: false } : null,
    onUse: async result => {
      const current =
        storyRef.current.find(entry => entry.id === latest.id && entry.at === latest.at) ?? null;
      if (!current || current.promptId !== latest.promptId) {
        throw new Error('The scene changed while the fix rendered — nothing was replaced.');
      }
      if (sceneFull(current, 'still')) {
        // The fix stays in the dialog. The Gallery keeps one of it, however often it is used.
        if (!isInGallery(result.promptId)) await recordFixAreaInGallery(parent, result);
        const { promptId } = result;
        const what = 'the fixed one';
        throw new Error(sceneTakeNotAdded({ title: current.title, kind: 'still', what, promptId }));
      }
      void recordFixAreaInGallery(parent, result);
      updateToolSettings({
        story: patchRoleplayStoryBeat(
          storyRef.current,
          current,
          addRoleplayFixedTakePatch(current, {
            promptId: result.promptId,
            imageUrl: result.imageUrl,
          })
        ),
      });
    },
  };
}
