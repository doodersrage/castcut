'use client';

import { plateUrl, shownPlateUrl } from '@/lib/gallery/shared-plate';
import { sourcesOf } from '@/lib/media/file-source';
import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { photoIsOfOpenStory, watchPhotoStory } from '@/lib/story/late-photo';
import { useGalleryHandoff } from '@/hooks/useGalleryHandoff';
import { loadComfyUiSettings } from '@/lib/comfyui/settings';
import {
  cacheBustIdentityMediaUrl,
  IDENTITY_MEDIA_URL,
  isIdentityMediaUrl,
  persistOwnedPlateImage,
  sessionPlateMediaId,
} from '@/lib/gallery/media-client';
import {
  collectIsolateSourceUrls,
  isolateSubjectOnWhite,
  ISOLATE_QUEUE_BLOCKED_MESSAGE,
  loadImageBlobFromUrls,
} from '@/lib/edit/isolate-subject';
import { UploadSourceRefused } from '@/lib/comfyui/image-upload';
import { resolveQueueInputImage } from '@/lib/queue/input-image';
import { adultHeldIndexFromEntries } from '@/lib/gallery/adult-check';
import { loadComfyGallery } from '@/lib/gallery/comfyui-gallery';
import {
  lastRoleplayStillImage,
  normalizeRoleplayIsolateSubject,
  normalizeRoleplayPlayAs,
  type RoleplayStoryBeat,
} from '@/lib/story/roleplay';
import { resolveLocalImageFile, scanStillWithVision } from '@/lib/vision/still-scan-client';
import type { SharedToolSettings } from '@/lib/settings/cache';
import type { RoleplayToolCache } from '@/lib/play/settings';

export type RoleplayReferenceApplyInput = {
  file?: File | null;
  imageUrl?: string;
  filename?: string;
  isolate?: boolean;
  /** The page began it by itself. */
  auto?: boolean;
};

type UseRoleplayReferenceImageOptions = {
  mounted: boolean;
  story: RoleplayStoryBeat[];
  shared: Pick<
    SharedToolSettings,
    | 'activeCharacterId'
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
  /** The session Story is on now (useStorySessionGuard). */
  sessionRef?: MutableRefObject<string | undefined>;
  setError: (message: string | null) => void;
};

export function useRoleplayReferenceImage({
  mounted,
  story,
  shared,
  toolSettings,
  updateToolSettings,
  sessionRef,
  setError,
}: UseRoleplayReferenceImageOptions) {
  const [referencePreviewUrl, setReferencePreviewUrl] = useState<string | null>(null);
  const [referenceUploading, setReferenceUploading] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [isolateStatus, setIsolateStatus] = useState<string | null>(null);
  const isolateGenRef = useRef(0);
  const autoIsolateAttemptedRef = useRef(false);

  const playAs = normalizeRoleplayPlayAs(toolSettings.playAs);
  const referenceImageUrl = plateUrl(
    toolSettings.referenceImageUrl,
    toolSettings.referenceImageFilename
  );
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
  const referenceOriginalUrl = plateUrl(
    toolSettings.referenceOriginalUrl,
    toolSettings.referenceOriginalFilename
  );
  const referenceOriginalFilename = toolSettings.referenceOriginalFilename?.trim() || '';
  const photoReady = playAs !== 'photo' || hasReferenceImage;
  const displayReferenceUrl = referencePreviewUrl || shownPlateUrl(referenceImageUrl);

  const clearReferencePreview = useCallback(() => {
    setReferencePreviewUrl(current => {
      if (current?.startsWith('blob:')) {
        URL.revokeObjectURL(current);
      }
      return null;
    });
  }, []);

  const applyReference = useCallback(
    async (input: RoleplayReferenceApplyInput) => {
      const imageUrl = input.imageUrl?.trim() || '';
      const file = input.file ?? null;
      if (!file && !imageUrl && !input.filename?.trim()) {
        throw new Error('Choose a photo or a gallery still first.');
      }
      const shouldIsolate = input.isolate ?? isolateSubject;
      isolateGenRef.current += 1;
      const gen = isolateGenRef.current;
      setReferenceUploading(true);
      setIsolateStatus(null);
      setError(null);
      const localPreview = file ? URL.createObjectURL(file) : imageUrl || null;
      const name = input.filename?.trim() || file?.name || 'the one you picked';
      const isAnotherStory = watchPhotoStory(sessionRef, input.auto ? undefined : name);
      /** Another photo came after it, or another story was opened: nothing of it is used. */
      const isLate = () => {
        if (gen !== isolateGenRef.current) return true;
        if (!isAnotherStory()) return false;
        clearReferencePreview();
        setIsolateStatus(null);
        // The open story's own photo may still have to be cut out.
        autoIsolateAttemptedRef.current = false;
        return true;
      };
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
        // A file's own source, never the address a form still holds from another picture.
        let sourceUrl = file ? (sourcesOf(file)[0] ?? '') : imageUrl;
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
        if (isLate()) {
          return;
        }
        const originalUploaded = await resolveQueueInputImage({
          file: sourceFile,
          sourceUrl,
          filename: originalName,
          model: shared.model,
        });
        if (isLate()) {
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

        let queueFilename = originalFilename;
        let queueUrl = originalUrl;
        let isolated = false;

        if (!shouldIsolate) {
          const originalDurable = await persistOwnedPlateImage({
            madeFrom: sourceUrl,
            mediaId: sessionPlateMediaId('story'),
            file: sourceFile,
            filename: originalFilename,
          });
          if (isLate()) {
            return;
          }
          queueUrl = originalDurable || originalUrl;
        } else {
          setIsolateStatus('Isolating subject on white…');
          try {
            const cutout = await isolateSubjectOnWhite(sourceFile, originalName);
            if (isLate()) {
              return;
            }
            const cutoutUploaded = await resolveQueueInputImage({
              file: cutout,
              sourceUrl,
              filename: cutout.name,
              model: shared.model,
            });
            const cutoutFilename = cutoutUploaded?.filename?.trim();
            if (!cutoutFilename) {
              throw new Error('Cut-out upload did not return a filename.');
            }
            const cutoutDurable = await persistOwnedPlateImage({
              madeFrom: sourceUrl,
              mediaId: sessionPlateMediaId('story'),
              file: cutout,
              filename: cutoutFilename,
            });
            if (isLate()) {
              return;
            }
            const cutoutPreview = URL.createObjectURL(cutout);
            setReferencePreviewUrl(previous => {
              if (previous?.startsWith('blob:') && previous !== cutoutPreview) {
                URL.revokeObjectURL(previous);
              }
              return cutoutPreview;
            });
            queueFilename = cutoutFilename;
            queueUrl = cutoutDurable || cutoutPreview;
            isolated = true;
          } catch (err) {
            // Refused because of the picture itself: the page keeps what it has.
            if (err instanceof UploadSourceRefused) throw err;
            if (isLate()) return;
            isolated = false;
            setIsolateStatus(null);
            setError(
              err instanceof Error
                ? `${err.message} ${ISOLATE_QUEUE_BLOCKED_MESSAGE}`
                : ISOLATE_QUEUE_BLOCKED_MESSAGE
            );
            const originalDurable = await persistOwnedPlateImage({
              madeFrom: sourceUrl,
              mediaId: sessionPlateMediaId('story'),
              file: sourceFile,
              filename: originalFilename,
            });
            queueUrl = originalDurable || originalUrl;
          }
        }

        if (isLate()) {
          return;
        }
        if (isolated && localPreview?.startsWith('blob:')) {
          URL.revokeObjectURL(localPreview);
        }
        updateToolSettings({
          playAs: 'photo',
          isolateSubject: shouldIsolate,
          referenceOriginalFilename: originalFilename,
          referenceOriginalUrl: originalUrl.startsWith('blob:')
            ? incomingDurable || originalViewUrl
            : originalUrl,
          referenceImageFilename: queueFilename,
          referenceImageUrl: queueUrl,
          referenceIsolated: isolated,
          referenceCharacterId: shared.activeCharacterId?.trim() || undefined,
        });
        if (!isolated && !queueUrl.startsWith('blob:')) {
          setReferencePreviewUrl(cacheBustIdentityMediaUrl(queueUrl));
        }
        setIsolateStatus(isolated ? 'Subject isolated on white.' : null);
      } catch (err) {
        if (isLate()) {
          return;
        }
        clearReferencePreview();
        setIsolateStatus(null);
        throw err;
      } finally {
        if (gen === isolateGenRef.current) {
          setReferenceUploading(false);
        }
      }
    },
    [
      clearReferencePreview,
      isolateSubject,
      sessionRef,
      setError,
      shared.activeCharacterId,
      shared.model,
      updateToolSettings,
    ]
  );

  const clearReference = useCallback(() => {
    clearReferencePreview();
    updateToolSettings({
      playAs: 'text',
      referenceImageUrl: '',
      referenceImageFilename: '',
      referenceOriginalUrl: '',
      referenceOriginalFilename: '',
      referenceIsolated: false,
    });
  }, [clearReferencePreview, updateToolSettings]);

  const applyGalleryHandoff = useCallback(
    (handoff: {
      file: File | null;
      previewUrl: string | null;
      payload: { imageFilename?: string; imageUrl?: string };
    }) => {
      void applyReference({
        file: handoff.file,
        imageUrl: handoff.payload.imageUrl || handoff.previewUrl || undefined,
        filename: handoff.payload.imageFilename,
      }).catch(err => {
        setError(err instanceof Error ? err.message : 'Could not use that still.');
      });
    },
    [applyReference, setError]
  );

  useGalleryHandoff('roleplay', applyGalleryHandoff);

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
    if (!photoIsOfOpenStory(sessionRef, toolSettings.activeSessionId)) return;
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
    if (autoIsolateAttemptedRef.current) {
      return;
    }
    autoIsolateAttemptedRef.current = true;
    void applyReference({
      imageUrl: originalUrl || IDENTITY_MEDIA_URL,
      filename: originalFilename || 'roleplay-ref.png',
      isolate: true,
      auto: true,
    }).catch(err => {
      setError(err instanceof Error ? err.message : 'Could not isolate that photo.');
    });
  }, [
    applyReference,
    isolateSubject,
    mounted,
    playAs,
    referenceImageFilename,
    referenceImageUrl,
    referenceOriginalFilename,
    referenceOriginalUrl,
    referenceUploading,
    sessionRef,
    setError,
    toolSettings.activeSessionId,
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
