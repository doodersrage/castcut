'use client';

import { useEffect, useRef, useState, type RefObject } from 'react';
import { loadComfyUiSettings } from '@/lib/comfyui/settings';
import { IDENTITY_MEDIA_URL } from '@/lib/gallery/media-client';
import {
  collectIsolateSourceUrls,
  isolateSubjectOnWhite,
  ISOLATE_QUEUE_BLOCKED_MESSAGE,
  loadImageBlobFromUrls,
} from '@/lib/edit/isolate-subject';
import { resolveQueueInputImage } from '@/lib/queue/input-image';
import {
  finishStoryPhoto,
  sayLatePhotoFailed,
  startStoryPhoto,
  storyPhotoIsOpen,
  type OpenStory,
} from '@/lib/story/late-photo';
import { normalizeRoleplayIsolateSubject } from '@/lib/story/roleplay';
import type { SharedToolSettings } from '@/lib/settings/cache';
import type { RoleplayToolCache } from '@/lib/play/settings';

/** Phone Story: cuts the photo out by itself, as desk Story does. */
export function usePhonePhotoCutout({
  mounted,
  model,
  toolSettings,
  updateToolSettings,
  setError,
  openStoryRef,
}: {
  mounted: boolean;
  model: SharedToolSettings['model'];
  toolSettings: RoleplayToolCache;
  updateToolSettings: (patch: Partial<RoleplayToolCache>) => void;
  setError: (message: string | null) => void;
  openStoryRef: RefObject<OpenStory>;
}) {
  const [isolating, setIsolating] = useState(false);
  const autoIsolateAttemptedRef = useRef<OpenStory | false>(false);
  const isolateSubject = normalizeRoleplayIsolateSubject(toolSettings.isolateSubject);
  const referenceImageUrl = toolSettings.referenceImageUrl?.trim() || '';
  const referenceImageFilename = toolSettings.referenceImageFilename?.trim() || '';
  const referenceOriginalUrl = toolSettings.referenceOriginalUrl?.trim() || '';
  const referenceOriginalFilename = toolSettings.referenceOriginalFilename?.trim() || '';

  const openSessionId = toolSettings.activeSessionId || undefined;

  useEffect(() => {
    if (!mounted || isolating) {
      return;
    }
    if (!isolateSubject) {
      autoIsolateAttemptedRef.current = false;
      return;
    }
    if (toolSettings.referenceIsolated === true) {
      autoIsolateAttemptedRef.current = false;
      return;
    }
    const originalUrl = referenceOriginalUrl || referenceImageUrl;
    const originalFilename = referenceOriginalFilename || referenceImageFilename;
    if (!originalUrl && !originalFilename) {
      autoIsolateAttemptedRef.current = false;
      return;
    }
    const story = openStoryRef.current;
    // Once per story; and not in the pass that opens another one, which still has the last photo.
    if (autoIsolateAttemptedRef.current === story || story.sessionId !== openSessionId) {
      return;
    }
    autoIsolateAttemptedRef.current = story;
    const run = startStoryPhoto(story, toolSettings);
    setIsolating(true);
    void (async () => {
      try {
        const originalName = originalFilename || 'roleplay-ref.png';
        const comfyUrl = loadComfyUiSettings().apiUrl?.trim() || undefined;
        let sourceUrl = '';
        const blob = await loadImageBlobFromUrls(
          collectIsolateSourceUrls({
            imageUrl: originalUrl || IDENTITY_MEDIA_URL,
            filename: originalName,
            comfyUrl,
          }),
          url => {
            sourceUrl = url;
          }
        );
        const source = new File([blob], originalName, {
          type: blob.type || 'image/png',
          lastModified: Date.now(),
        });
        const originalUploaded = await resolveQueueInputImage({
          file: source,
          sourceUrl,
          filename: originalName,
          model,
        });
        const originalNameOnHost = originalUploaded?.filename?.trim() || originalName;
        const cutout = await isolateSubjectOnWhite(source, originalName);
        const cutoutUploaded = await resolveQueueInputImage({
          file: cutout,
          sourceUrl,
          filename: cutout.name,
          model,
        });
        const cutoutFilename = cutoutUploaded?.filename?.trim();
        if (!cutoutFilename) {
          throw new Error('Cut-out upload did not return a filename.');
        }
        const viewUrl =
          collectIsolateSourceUrls({ filename: cutoutFilename, comfyUrl }).find(url =>
            url.includes('/api/comfyui/view?')
          ) ?? '';
        await finishStoryPhoto({
          run,
          open: () => openStoryRef.current,
          updateToolSettings,
          file: cutout,
          filename: cutoutFilename,
          viewUrl,
          pageUrl: () => referenceImageUrl,
          madeFrom: originalUrl,
          fields: {
            playAs: 'photo',
            isolateSubject: true,
            referenceIsolated: true,
            referenceOriginalFilename: originalNameOnHost,
            referenceOriginalUrl: originalUrl || referenceOriginalUrl,
          },
        });
      } catch (err) {
        const message =
          err instanceof Error
            ? `${err.message} ${ISOLATE_QUEUE_BLOCKED_MESSAGE}`
            : ISOLATE_QUEUE_BLOCKED_MESSAGE;
        if (storyPhotoIsOpen(run, openStoryRef.current)) setError(message);
        else void sayLatePhotoFailed(message);
      } finally {
        setIsolating(false);
      }
    })();
  }, [
    isolateSubject,
    isolating,
    mounted,
    referenceImageFilename,
    referenceImageUrl,
    referenceOriginalFilename,
    referenceOriginalUrl,
    model,
    setError,
    toolSettings,
    openSessionId,
    openStoryRef,
    updateToolSettings,
  ]);
  return { isolating, autoIsolateAttemptedRef };
}
