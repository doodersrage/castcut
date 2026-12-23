'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useGalleryHandoff } from '@/hooks/useGalleryHandoff';
import { loadComfyUiSettings } from '@/lib/comfyui/settings';
import {
  cacheBustIdentityMediaUrl,
  IDENTITY_MEDIA_URL,
  isIdentityMediaUrl,
} from '@/lib/gallery/media-client';
import {
  collectIsolateSourceUrls,
  isolateSubjectOnWhite,
  ISOLATE_QUEUE_BLOCKED_MESSAGE,
  loadImageBlobFromUrls,
} from '@/lib/edit/isolate-subject';
import { resolveQueueInputImage } from '@/lib/queue/input-image';
import { adultHeldIndexFromEntries } from '@/lib/gallery/adult-check';
import { loadComfyGallery } from '@/lib/gallery/comfyui-gallery';
import {
  lastRoleplayStillImage,
  normalizeRoleplayIsolateSubject,
  normalizeRoleplayPlayAs,
  type RoleplayStoryBeat,
} from '@/lib/story/roleplay';
import {
  finishStoryPhoto,
  sameStory,
  sayLatePhotoFailed,
  startStoryPhoto,
  storyPhotoIsOpen,
  type OpenStory,
  type StoryPhotoRun,
} from '@/lib/story/late-photo';
import { resolveLocalImageFile, scanStillWithVision } from '@/lib/vision/still-scan-client';
import type { SharedToolSettings } from '@/lib/settings/cache';
import type { RoleplayToolCache } from '@/lib/play/settings';

export type RoleplayReferenceApplyInput = {
  file?: File | null;
  imageUrl?: string;
  filename?: string;
  isolate?: boolean;
};

type UseRoleplayReferenceImageOptions = {
  mounted: boolean;
  story: RoleplayStoryBeat[];
  shared: Pick<
    SharedToolSettings,
    | 'model'
    | 'detail'
    | 'sessionLlmTemperature'
    | 'sessionAllowTemplateFallback'
    | 'sessionLlmModel'
    | 'sessionLlmVisionModel'
    | 'sessionLlmEnabled'
    | 'sessionLlmProvider'
    | 'sessionLlmApiKey'
  >;
  toolSettings: Pick<
    RoleplayToolCache,
    | 'activeSessionId'
    | 'playAs'
    | 'isolateSubject'
    | 'referenceImageUrl'
    | 'referenceImageFilename'
    | 'referenceOriginalUrl'
    | 'referenceOriginalFilename'
    | 'referenceIsolated'
    | 'extraHints'
  >;
  updateToolSettings: (partial: Partial<RoleplayToolCache>) => void;
  setError: (message: string | null) => void;
  openStoryRef: RefObject<OpenStory>;
};

type PhotoRun = StoryPhotoRun & { superseded?: boolean };

/** The photos being made for this story are not wanted any more. */
function supersede(runs: PhotoRun[], story: OpenStory): void {
  for (const run of runs) {
    if (sameStory(run.story, story)) run.superseded = true;
  }
}

export function useRoleplayReferenceImage({
  mounted,
  story,
  shared,
  toolSettings,
  updateToolSettings,
  setError,
  openStoryRef,
}: UseRoleplayReferenceImageOptions) {
  const [referencePreviewUrl, setReferencePreviewUrl] = useState<string | null>(null);
  const [referenceUploading, setReferenceUploading] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [isolateStatus, setIsolateStatus] = useState<string | null>(null);
  /** The photos being made: a newer one replaces another for the same story only. */
  const runsRef = useRef<PhotoRun[]>([]);
  const autoIsolateAttemptedRef = useRef<OpenStory | false>(false);

  const playAs = normalizeRoleplayPlayAs(toolSettings.playAs);
  const referenceImageUrl = toolSettings.referenceImageUrl?.trim() || '';
  const referenceImageFilename = toolSettings.referenceImageFilename?.trim() || '';
  const hasReferenceImage = Boolean(referenceImageUrl || referenceImageFilename);
  // Not one still waiting for its picture check, withheld, or made from one that is.
  // The Gallery is read once per story change, and only when there is a still to ask about.
  const lastStill = useMemo(
    () =>
      lastRoleplayStillImage(story, url =>
        adultHeldIndexFromEntries(loadComfyGallery()).held({ url })
      ),
    [story]
  );
  const isolateSubject = normalizeRoleplayIsolateSubject(toolSettings.isolateSubject);
  const referenceOriginalUrl = toolSettings.referenceOriginalUrl?.trim() || '';
  const referenceOriginalFilename = toolSettings.referenceOriginalFilename?.trim() || '';
  const photoReady = playAs !== 'photo' || hasReferenceImage;
  const displayReferenceUrl = referencePreviewUrl || referenceImageUrl;

  const clearReferencePreview = useCallback(() => {
    setReferencePreviewUrl(current => {
      if (current?.startsWith('blob:')) {
        URL.revokeObjectURL(current);
      }
      return null;
    });
  }, []);

  // Another story opened: the last one's photo, and what was said of it, go with it.
  const openSessionId = toolSettings.activeSessionId || undefined;
  const shownStoryRef = useRef<OpenStory | null>(null);
  useEffect(() => {
    const shown = shownStoryRef.current;
    shownStoryRef.current = openStoryRef.current;
    if (!shown || shown === openStoryRef.current) return;
    clearReferencePreview();
    setIsolateStatus(null);
  }, [clearReferencePreview, openSessionId, openStoryRef]);

  const applyReference = useCallback(
    async (input: RoleplayReferenceApplyInput) => {
      const imageUrl = input.imageUrl?.trim() || '';
      const file = input.file ?? null;
      if (!file && !imageUrl && !input.filename?.trim()) {
        throw new Error('Choose a photo or a gallery still first.');
      }
      const shouldIsolate = input.isolate ?? isolateSubject;
      const run: PhotoRun = startStoryPhoto(openStoryRef.current, toolSettings);
      supersede(runsRef.current, run.story);
      runsRef.current.push(run);
      const superseded = () => run.superseded === true;
      const isLatest = () => runsRef.current.at(-1) === run;
      const isOpen = () => storyPhotoIsOpen(run, openStoryRef.current);
      setReferenceUploading(true);
      setIsolateStatus(null);
      setError(null);
      const localPreview = file ? URL.createObjectURL(file) : imageUrl || null;
      if (localPreview) {
        setReferencePreviewUrl(previous => {
          if (previous?.startsWith('blob:') && previous !== localPreview) {
            URL.revokeObjectURL(previous);
          }
          return localPreview;
        });
      }
      try {
        const originalName = input.filename || file?.name || `roleplay-ref-${Date.now()}.png`;
        const comfyUrl = loadComfyUiSettings().apiUrl?.trim() || undefined;
        let sourceUrl = imageUrl;
        const sourceFile =
          file ??
          (await (async () => {
            const blob = await loadImageBlobFromUrls(
              collectIsolateSourceUrls({
                imageUrl,
                filename: originalName,
                comfyUrl,
              }),
              url => {
                sourceUrl = url;
              }
            );
            return new File([blob], originalName, {
              type: blob.type || 'image/png',
              lastModified: Date.now(),
            });
          })());
        if (superseded()) {
          return;
        }
        const originalUploaded = await resolveQueueInputImage({
          file: sourceFile,
          sourceUrl,
          filename: originalName,
          model: shared.model,
        });
        if (superseded()) {
          return;
        }
        const originalFilename = originalUploaded?.filename?.trim();
        if (!originalFilename) {
          throw new Error('Upload did not return a filename.');
        }
        const incomingDurable =
          imageUrl && !imageUrl.startsWith('blob:') && !isIdentityMediaUrl(imageUrl)
            ? imageUrl
            : '';
        const originalViewUrl =
          collectIsolateSourceUrls({
            filename: originalFilename,
            comfyUrl,
          }).find(url => url.includes('/api/comfyui/view?')) ?? '';
        const originalUrl = incomingDurable || originalViewUrl || imageUrl;

        const viewUrlOf = (filename: string) =>
          collectIsolateSourceUrls({ filename, comfyUrl }).find(url =>
            url.includes('/api/comfyui/view?')
          ) ?? '';
        let cutout: File | null = null;
        let cutoutFilename = '';
        if (shouldIsolate) {
          if (isOpen()) setIsolateStatus('Isolating subject on white…');
          try {
            const made = await isolateSubjectOnWhite(sourceFile, originalName);
            if (superseded()) {
              return;
            }
            const uploaded = await resolveQueueInputImage({
              file: made,
              sourceUrl,
              filename: made.name,
              model: shared.model,
            });
            cutoutFilename = uploaded?.filename?.trim() ?? '';
            if (!cutoutFilename) {
              throw new Error('Cut-out upload did not return a filename.');
            }
            cutout = made;
          } catch (err) {
            if (superseded()) {
              return;
            }
            const message =
              err instanceof Error
                ? `${err.message} ${ISOLATE_QUEUE_BLOCKED_MESSAGE}`
                : ISOLATE_QUEUE_BLOCKED_MESSAGE;
            if (isOpen()) {
              setIsolateStatus(null);
              setError(message);
            } else {
              void sayLatePhotoFailed(message);
            }
          }
        }

        const isolated = cutout !== null;
        const cutoutPreview = cutout ? URL.createObjectURL(cutout) : '';
        let shownUrl = '';
        const done = await finishStoryPhoto({
          run,
          open: () => openStoryRef.current,
          superseded,
          updateToolSettings: patch => {
            shownUrl = patch.referenceImageUrl ?? '';
            updateToolSettings(patch);
          },
          file: cutout ?? sourceFile,
          filename: cutout ? cutoutFilename : originalFilename,
          viewUrl: cutout
            ? viewUrlOf(cutoutFilename)
            : originalUrl.startsWith('blob:')
              ? originalViewUrl
              : originalUrl,
          pageUrl: () => cutoutPreview || originalUrl,
          madeFrom: imageUrl,
          fields: {
            playAs: 'photo',
            isolateSubject: shouldIsolate,
            referenceOriginalFilename: originalFilename,
            referenceOriginalUrl: originalUrl.startsWith('blob:')
              ? incomingDurable || originalViewUrl
              : originalUrl,
            referenceIsolated: isolated,
          },
        });
        if (done !== 'open') {
          if (cutoutPreview) URL.revokeObjectURL(cutoutPreview);
          return;
        }
        if (cutoutPreview || !shownUrl.startsWith('blob:')) {
          const preview = cutoutPreview || cacheBustIdentityMediaUrl(shownUrl);
          setReferencePreviewUrl(previous => {
            if (previous?.startsWith('blob:') && previous !== preview) {
              URL.revokeObjectURL(previous);
            }
            return preview;
          });
        }
        setIsolateStatus(isolated ? 'Subject isolated on white.' : null);
      } catch (err) {
        if (superseded()) {
          return;
        }
        if (!isOpen()) {
          void sayLatePhotoFailed(
            err instanceof Error ? err.message : 'Could not isolate that photo.'
          );
          return;
        }
        clearReferencePreview();
        setIsolateStatus(null);
        throw err;
      } finally {
        if (isLatest()) {
          setReferenceUploading(false);
        }
        runsRef.current = runsRef.current.filter(other => other !== run);
      }
    },
    [
      clearReferencePreview,
      isolateSubject,
      openStoryRef,
      setError,
      shared.model,
      toolSettings,
      updateToolSettings,
    ]
  );

  const clearReference = useCallback(() => {
    // One still being made for this story must not bring a photo back.
    supersede(runsRef.current, openStoryRef.current);
    clearReferencePreview();
    setIsolateStatus(null);
    updateToolSettings({
      playAs: 'text',
      referenceImageUrl: '',
      referenceImageFilename: '',
      referenceOriginalUrl: '',
      referenceOriginalFilename: '',
      referenceIsolated: false,
    });
  }, [clearReferencePreview, openStoryRef, updateToolSettings]);

  const applyGalleryHandoff = useCallback(
    (handoff: {
      file: File | null;
      previewUrl: string | null;
      payload: { imageFilename?: string; imageUrl?: string };
    }) => {
      void applyReference({
        file: handoff.file,
        imageUrl: handoff.previewUrl || handoff.payload.imageUrl,
        filename: handoff.payload.imageFilename,
      }).catch(err => {
        setError(err instanceof Error ? err.message : 'Could not use that still.');
      });
    },
    [applyReference, setError]
  );

  // Once the page knows which story is open.
  useGalleryHandoff('roleplay', applyGalleryHandoff, { ready: mounted });

  const scanWithVision = useCallback(async () => {
    const preview = referencePreviewUrl || referenceImageUrl;
    if (!preview && !referenceImageFilename) {
      setError('Add a photo first.');
      return;
    }
    setScanning(true);
    setError(null);
    try {
      const image = await resolveLocalImageFile(null, preview, 'roleplay-photo.png');
      const prompt = await scanStillWithVision({
        image,
        purpose: 'roleplay-photo',
        model: shared.model,
        detail: shared.detail,
        extraHints: toolSettings.extraHints?.trim() || undefined,
        shared,
      });
      updateToolSettings({ extraHints: prompt });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Vision scan failed.');
    } finally {
      setScanning(false);
    }
  }, [
    referenceImageFilename,
    referenceImageUrl,
    referencePreviewUrl,
    setError,
    shared,
    toolSettings.extraHints,
    updateToolSettings,
  ]);

  useEffect(() => {
    if (!mounted || playAs !== 'photo' || referenceUploading) {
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
    void applyReference({
      imageUrl: originalUrl || IDENTITY_MEDIA_URL,
      filename: originalFilename || 'roleplay-ref.png',
      isolate: true,
    }).catch(err => {
      setError(err instanceof Error ? err.message : 'Could not isolate that photo.');
    });
  }, [
    applyReference,
    isolateSubject,
    mounted,
    openSessionId,
    openStoryRef,
    playAs,
    referenceImageFilename,
    referenceImageUrl,
    referenceOriginalFilename,
    referenceOriginalUrl,
    referenceUploading,
    setError,
    toolSettings.referenceIsolated,
  ]);

  return {
    playAs,
    referencePreviewUrl,
    setReferencePreviewUrl,
    referenceUploading,
    scanning,
    isolateStatus,
    setIsolateStatus,
    referenceImageUrl,
    referenceImageFilename,
    hasReferenceImage,
    referenceOriginalUrl,
    referenceOriginalFilename,
    isolateSubject,
    photoReady,
    lastStill,
    displayReferenceUrl,
    clearReference,
    applyReference,
    scanWithVision,
  };
}
