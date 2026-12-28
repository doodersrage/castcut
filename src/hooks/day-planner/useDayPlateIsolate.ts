'use client';

import { shownPlateUrl } from '@/lib/gallery/shared-plate';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { loadComfyUiSettings } from '@/lib/comfyui/settings';
import {
  cacheBustIdentityMediaUrl,
  persistOwnedPlateImage,
  sessionPlateMediaId,
} from '@/lib/gallery/media-client';
import {
  dayPlateIsolatePending,
  dayPlateSourceKey,
  resolveDayPlateForIsolate,
  type DayPlate,
} from '@/lib/day/plate';
import {
  collectIsolateSourceUrls,
  isolateSubjectOnWhite,
  loadImageBlobFromUrls,
  normalizeIsolateSubject,
} from '@/lib/edit/isolate-subject';
import { UploadSourceRefused } from '@/lib/comfyui/image-upload';
import { resolveQueueInputImage } from '@/lib/queue/input-image';
import { scheduleAfterCommit } from '@/lib/batch/schedule-after-commit';
import type { DayToolCache } from '@/lib/play/settings';

type DayPlateIsolateCacheFields = Pick<
  DayToolCache,
  | 'isolateSubject'
  | 'referenceIsolated'
  | 'plateIsolateSourceKey'
  | 'plateIsolateFailedKey'
  | 'plateImageUrl'
  | 'plateImageFilename'
  | 'plateOriginalUrl'
  | 'plateOriginalFilename'
>;

export function useDayPlateIsolate(input: {
  mounted: boolean;
  model?: string | null;
  /** The active Cast — stamped on the isolated plate as its owner. */
  characterId?: string | null;
  basePlate: DayPlate | null;
  toolSettings: DayPlateIsolateCacheFields;
  updateToolSettings: (patch: Partial<DayToolCache>) => void;
  /** The user's own change of the switch (Core's updateSwitchesByHand). */
  updateSwitchesByHand: (patch: Partial<DayToolCache>) => void;
  setError: (message: string | null) => void;
}) {
  const {
    mounted,
    model,
    characterId,
    basePlate,
    toolSettings,
    updateToolSettings,
    updateSwitchesByHand,
    setError,
  } = input;
  const [isolateStatus, setIsolateStatus] = useState<string | null>(null);
  const [isolateBusy, setIsolateBusy] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const isolateGenRef = useRef(0);
  const autoIsolateAttemptedRef = useRef('');

  const isolateSubject = normalizeIsolateSubject(toolSettings.isolateSubject);
  const sourceKey = dayPlateSourceKey(basePlate);
  const isolateCache = useMemo(
    () => ({
      isolateSubject: toolSettings.isolateSubject,
      referenceIsolated: toolSettings.referenceIsolated,
      plateIsolateSourceKey: toolSettings.plateIsolateSourceKey,
      plateIsolateFailedKey: toolSettings.plateIsolateFailedKey,
      plateImageUrl: toolSettings.plateImageUrl,
      plateImageFilename: toolSettings.plateImageFilename,
      plateOriginalUrl: toolSettings.plateOriginalUrl,
      plateOriginalFilename: toolSettings.plateOriginalFilename,
    }),
    [
      toolSettings.isolateSubject,
      toolSettings.plateImageFilename,
      toolSettings.plateImageUrl,
      toolSettings.plateIsolateSourceKey,
      toolSettings.plateIsolateFailedKey,
      toolSettings.plateOriginalFilename,
      toolSettings.plateOriginalUrl,
      toolSettings.referenceIsolated,
    ]
  );
  const plate = useMemo(
    () =>
      resolveDayPlateForIsolate({
        basePlate,
        isolateSubject,
        cache: isolateCache,
      }),
    [basePlate, isolateCache, isolateSubject]
  );
  const isolatePending = dayPlateIsolatePending({
    basePlate,
    isolateSubject,
    cache: isolateCache,
  });
  const hasPlate = Boolean(plate?.filename?.trim() || plate?.imageUrl?.trim());
  const displayUrl = previewUrl || shownPlateUrl(plate?.imageUrl?.trim() ?? '') || null;

  const clearPreview = useCallback(() => {
    setPreviewUrl(previous => {
      if (previous?.startsWith('blob:')) {
        URL.revokeObjectURL(previous);
      }
      return null;
    });
  }, []);

  const applyIsolate = useCallback(
    async (options?: { isolate?: boolean }) => {
      if (!basePlate) {
        throw new Error('Add a plate first — Keep in Outfit or set a Cast look.');
      }
      const shouldIsolate = options?.isolate ?? isolateSubject;
      const originalUrl = basePlate.originalUrl?.trim() || basePlate.imageUrl?.trim() || '';
      const originalFilename =
        basePlate.originalFilename?.trim() || basePlate.filename?.trim() || '';
      if (!originalUrl && !originalFilename) {
        throw new Error('Plate has no image to isolate.');
      }

      isolateGenRef.current += 1;
      const gen = isolateGenRef.current;
      setIsolateBusy(true);
      setIsolateStatus(null);
      setError(null);
      if (originalUrl) {
        setPreviewUrl(previous => {
          if (previous?.startsWith('blob:') && previous !== originalUrl) {
            URL.revokeObjectURL(previous);
          }
          return originalUrl;
        });
      }

      try {
        const comfyUrl = loadComfyUiSettings().apiUrl?.trim() || undefined;
        const originalName = originalFilename || `day-plate-${Date.now()}.png`;
        // The address it is really read from: the first one may be gone.
        let sourceUrl = originalUrl;
        const sourceFile = await (async () => {
          const blob = await loadImageBlobFromUrls(
            collectIsolateSourceUrls({
              imageUrl: originalUrl,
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
        })();
        if (gen !== isolateGenRef.current) {
          return;
        }

        const originalUploaded = await resolveQueueInputImage({
          tool: 'day',
          file: sourceFile,
          sourceUrl,
          filename: originalName,
          model: model ?? undefined,
        });
        if (gen !== isolateGenRef.current) {
          return;
        }
        const uploadedOriginalFilename = originalUploaded?.filename?.trim() || originalName;
        const originalViewUrl =
          collectIsolateSourceUrls({
            filename: uploadedOriginalFilename,
            comfyUrl,
          }).find(url => url.includes('/api/comfyui/view?')) ?? '';
        const durableOriginal =
          originalUrl && !originalUrl.startsWith('blob:')
            ? originalUrl
            : originalViewUrl || originalUrl;

        let queueFilename = uploadedOriginalFilename;
        let queueUrl = durableOriginal;
        let isolated = false;
        let failed = false;

        if (!shouldIsolate) {
          const originalDurable = await persistOwnedPlateImage({
            madeFrom: sourceUrl,
            mediaId: sessionPlateMediaId('day'),
            file: sourceFile,
            filename: uploadedOriginalFilename,
          });
          if (gen !== isolateGenRef.current) {
            return;
          }
          queueUrl = originalDurable || durableOriginal;
        } else if (basePlate.isolated === true && dayPlateSourceKey(basePlate) === sourceKey) {
          queueFilename = basePlate.filename?.trim() || uploadedOriginalFilename;
          queueUrl = basePlate.imageUrl?.trim() || durableOriginal;
          isolated = true;
        } else {
          setIsolateStatus('Isolating subject on white…');
          try {
            const cutout = await isolateSubjectOnWhite(sourceFile, originalName);
            if (gen !== isolateGenRef.current) {
              return;
            }
            const cutoutUploaded = await resolveQueueInputImage({
              tool: 'day',
              file: cutout,
              sourceUrl,
              filename: cutout.name,
              model: model ?? undefined,
            });
            const cutoutFilename = cutoutUploaded?.filename?.trim();
            if (!cutoutFilename) {
              throw new Error('Cut-out upload did not return a filename.');
            }
            const cutoutDurable = await persistOwnedPlateImage({
              madeFrom: sourceUrl,
              mediaId: sessionPlateMediaId('day'),
              file: cutout,
              filename: cutoutFilename,
            });
            if (gen !== isolateGenRef.current) {
              return;
            }
            const cutoutPreview = URL.createObjectURL(cutout);
            setPreviewUrl(previous => {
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
            isolated = false;
            failed = true;
            setIsolateStatus(null);
            // Not a block: takes go on with the photo as it is (2026-12-03 — a Docker install
            // whose ComfyUI has no background-removal model had every take refused).
            setError(
              `The plate couldn't be cut out (${err instanceof Error ? err.message : 'no matte'}) — takes use the photo as it is, background and all.`
            );
            const originalDurable = await persistOwnedPlateImage({
              madeFrom: sourceUrl,
              mediaId: sessionPlateMediaId('day'),
              file: sourceFile,
              filename: uploadedOriginalFilename,
            });
            queueUrl = originalDurable || durableOriginal;
          }
        }

        if (gen !== isolateGenRef.current) {
          return;
        }

        // Not the switch itself: this also runs by itself when Short opens, and setIsolateSubject
        // saved a click before it called this.
        updateToolSettings({
          referenceIsolated: isolated,
          plateIsolateSourceKey: sourceKey,
          plateIsolateFailedKey: failed ? sourceKey : undefined,
          plateCharacterId: characterId?.trim() || undefined,
          plateOriginalFilename: uploadedOriginalFilename,
          plateOriginalUrl: durableOriginal,
          plateImageFilename: queueFilename,
          plateImageUrl: queueUrl,
        });
        if (!isolated && !queueUrl.startsWith('blob:')) {
          setPreviewUrl(cacheBustIdentityMediaUrl(queueUrl));
        }
        setIsolateStatus(isolated ? 'Subject isolated on white.' : null);
      } catch (err) {
        if (gen !== isolateGenRef.current) {
          return;
        }
        clearPreview();
        setIsolateStatus(null);
        throw err;
      } finally {
        if (gen === isolateGenRef.current) {
          setIsolateBusy(false);
        }
      }
    },
    [
      basePlate,
      characterId,
      clearPreview,
      isolateSubject,
      model,
      setError,
      sourceKey,
      updateToolSettings,
    ]
  );

  const setIsolateSubject = useCallback(
    (next: boolean) => {
      if (!next) {
        isolateGenRef.current += 1;
        autoIsolateAttemptedRef.current = '';
        const originalUrl =
          toolSettings.plateOriginalUrl?.trim() ||
          basePlate?.originalUrl?.trim() ||
          basePlate?.imageUrl?.trim() ||
          '';
        const originalFilename =
          toolSettings.plateOriginalFilename?.trim() ||
          basePlate?.originalFilename?.trim() ||
          basePlate?.filename?.trim() ||
          '';
        updateSwitchesByHand({
          isolateSubject: false,
          referenceIsolated: false,
          plateImageUrl: originalUrl || undefined,
          plateImageFilename: originalFilename || undefined,
        });
        if (originalUrl) {
          setPreviewUrl(cacheBustIdentityMediaUrl(originalUrl));
        } else {
          clearPreview();
        }
        setIsolateStatus(null);
        return;
      }
      updateSwitchesByHand({ isolateSubject: true });
      if (!basePlate) {
        return;
      }
      void applyIsolate({ isolate: true }).catch(err => {
        setError(err instanceof Error ? err.message : 'Could not isolate the plate.');
      });
    },
    [
      applyIsolate,
      basePlate,
      clearPreview,
      setError,
      toolSettings.plateOriginalFilename,
      toolSettings.plateOriginalUrl,
      updateSwitchesByHand,
    ]
  );

  useEffect(() => {
    if (!mounted || !basePlate || isolateBusy) {
      return;
    }
    if (!isolateSubject) {
      autoIsolateAttemptedRef.current = '';
      return;
    }
    if (!isolatePending) {
      autoIsolateAttemptedRef.current = '';
      return;
    }
    if (autoIsolateAttemptedRef.current === sourceKey) {
      return;
    }
    autoIsolateAttemptedRef.current = sourceKey;
    scheduleAfterCommit(() => {
      void applyIsolate({ isolate: true }).catch(err => {
        setError(err instanceof Error ? err.message : 'Could not isolate the plate.');
      });
    });
  }, [
    applyIsolate,
    basePlate,
    isolateBusy,
    isolatePending,
    isolateSubject,
    mounted,
    setError,
    sourceKey,
  ]);

  useEffect(() => {
    scheduleAfterCommit(() => {
      clearPreview();
      setIsolateStatus(null);
    });
  }, [clearPreview, sourceKey]);

  useEffect(() => {
    if (!displayUrl || previewUrl) {
      return;
    }
    if (!displayUrl.startsWith('blob:')) {
      scheduleAfterCommit(() => {
        setPreviewUrl(cacheBustIdentityMediaUrl(displayUrl));
      });
    }
  }, [displayUrl, previewUrl]);

  return {
    plate,
    hasPlate,
    isolateSubject,
    isolatePending,
    isolateBusy,
    isolateStatus,
    platePreviewUrl: displayUrl,
    setIsolateSubject,
    applyIsolate,
  };
}
