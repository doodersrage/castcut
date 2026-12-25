import { galleryAdultHoldState, heldGalleryPromptIds } from '@/lib/gallery/adult-check';
import { galleryEntryPrimaryViewUrl, loadComfyGallery } from '@/lib/gallery/comfyui-gallery';
import { mergeRoleplayStoryStills, type RoleplayStoryBeat } from '@/lib/story/roleplay';

/**
 * A scene a job changed after its page was left, brought up to date with the Gallery as it is now.
 * In a story that isn't open, a clip is noted by its job; its card fills in when Story opens.
 */
export function settledLateScene(beat: RoleplayStoryBeat, isOpen: boolean): RoleplayStoryBeat {
  const gallery = loadComfyGallery();
  const merged = mergeRoleplayStoryStills(
    [beat],
    gallery.map(entry => ({
      promptId: entry.promptId,
      status: entry.status,
      imageUrl: galleryEntryPrimaryViewUrl(entry),
      adultCheck: entry.adultCheck?.state,
    }))
  ).story[0]!;
  if (isOpen) return merged;
  const byJob = heldGalleryPromptIds(gallery);
  const noted = <Clip extends Pick<RoleplayStoryBeat, 'clipPromptId' | 'clipUrl' | 'clipStatus'>>(
    clip: Clip
  ): Clip => {
    const id = clip.clipPromptId?.trim();
    if (!id || !byJob.has(id)) return clip;
    const mark = gallery.find(entry => entry.promptId?.trim() === id)?.adultCheck;
    const { clipUrl: _address, ...rest } = clip;
    return {
      ...rest,
      clipStatus: galleryAdultHoldState(mark) === 'withheld' ? 'error' : 'running',
    } as Clip;
  };
  const scene = noted(merged);
  return scene.clipTakes ? { ...scene, clipTakes: scene.clipTakes.map(noted) } : scene;
}
