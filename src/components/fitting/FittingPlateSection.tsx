'use client';

import type { OutfitMainAction } from '@/lib/fitting/outfit-main-action';
import PictureArrivalNote from '@/components/media/PictureArrivalNote';
import { useState } from 'react';
import UploadButton from '@/components/ui/UploadButton';
import PlateStanceNudge from '@/components/character/PlateStanceNudge';
import { Button, ButtonLink } from '@/components/ui/Button';
import { CardAction } from '@/components/ui/clickables';
import { ChipButton } from '@/components/ui/Field';
import { ToolSection } from '@/components/ui/ToolPageShell';
import { galleryPickPath } from '@/lib/gallery/handoff';
import { cacheBustIdentityMediaUrl, IDENTITY_MEDIA_URL } from '@/lib/gallery/media-client';

export type FittingPlateApplyReferenceInput = {
  file?: File | null;
  imageUrl?: string;
  filename?: string;
  isolate?: boolean;
};

export type FittingPlateToolSettingsPatch = {
  isolateSubject?: boolean;
  referenceIsolated?: boolean;
  referenceImageFilename?: string;
  referenceImageUrl?: string;
};

export type FittingPlateSectionProps = {
  busy: boolean;
  referenceUploading: boolean;
  isolateSubject: boolean;
  hasReference: boolean;
  isolateStatus: string | null;
  referencePreviewUrl: string | null;
  referenceImageFilename: string;
  referenceImageUrl: string;
  referenceOriginalFilename: string;
  referenceOriginalUrl: string;
  onUpdateToolSettings: (patch: FittingPlateToolSettingsPatch) => void;
  onSetReferencePreviewUrl: (url: string | null) => void;
  onSetIsolateStatus: (status: string | null) => void;
  onApplyReference: (input: FittingPlateApplyReferenceInput) => Promise<void>;
  onClearReference: () => void;
  onError: (message: string) => void;
  /** The Cast whose active look plate this is (its stance note). */
  characterId?: string | null;
  /** Outfit's one solid button (outfit-main-action.ts): Upload plate is solid when picked. */
  mainAction?: OutfitMainAction | null;
};

export default function FittingPlateSection({
  mainAction = null,
  busy,
  referenceUploading,
  isolateSubject,
  hasReference,
  isolateStatus,
  referencePreviewUrl,
  referenceImageFilename,
  referenceImageUrl,
  referenceOriginalFilename,
  referenceOriginalUrl,
  onUpdateToolSettings,
  onSetReferencePreviewUrl,
  onSetIsolateStatus,
  onApplyReference,
  onClearReference,
  onError,
  characterId,
}: FittingPlateSectionProps) {
  // Only say "cleared" after the player cleared it here — a fresh session has nothing to clear.
  const [justCleared, setJustCleared] = useState(false);
  const upload = (file: File) => {
    setJustCleared(false);
    void onApplyReference({ file }).catch(err => {
      onError(err instanceof Error ? err.message : 'Could not upload that photo.');
    });
  };
  return (
    <ToolSection
      title="Plate"
      description="The picture every try-on starts from."
      data-testid="fitting-plate"
    >
      <div className="flex flex-wrap gap-2">
        <ChipButton
          title="Cuts the person out onto white, so the photo’s room and clothes don’t leak into the shots"
          active={isolateSubject}
          disabled={busy || referenceUploading}
          onClick={() => {
            const next = !isolateSubject;
            if (!next) {
              onUpdateToolSettings({
                isolateSubject: false,
                referenceIsolated: false,
                referenceImageFilename: referenceOriginalFilename || referenceImageFilename,
                referenceImageUrl: referenceOriginalUrl || referenceImageUrl,
              });
              if (referenceOriginalUrl || referenceImageUrl) {
                onSetReferencePreviewUrl(
                  cacheBustIdentityMediaUrl(referenceOriginalUrl || referenceImageUrl)
                );
              }
              onSetIsolateStatus(null);
              return;
            }
            onUpdateToolSettings({ isolateSubject: next });
            const originalUrl = referenceOriginalUrl || referenceImageUrl;
            const originalFilename = referenceOriginalFilename || referenceImageFilename;
            if (!originalUrl && !originalFilename) {
              return;
            }
            void onApplyReference({
              imageUrl: originalUrl || IDENTITY_MEDIA_URL,
              filename: originalFilename || 'fitting-ref.png',
              isolate: next,
            }).catch(err => {
              onError(err instanceof Error ? err.message : 'Could not update the reference.');
            });
          }}
        >
          Cut out background
        </ChipButton>
      </div>
      {isolateStatus ? (
        <p className="type-caption mt-2 text-[var(--text-muted)]">{isolateStatus}</p>
      ) : null}
      {referencePreviewUrl ? (
        <div className="mt-3 space-y-2">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={referencePreviewUrl}
            alt="Fitting plate"
            className="max-h-64 rounded-[var(--radius-md)] border border-[var(--border-subtle)] object-contain"
          />
          <PictureArrivalNote url={referencePreviewUrl} testId="fitting-plate-arrival" />
          <PlateStanceNudge characterId={characterId} />
          <div className="flex flex-wrap items-center gap-2">
            <UploadButton
              ariaLabel="Upload plate photo"
              label="Replace"
              variant="secondary"
              disabled={busy || referenceUploading}
              onFile={upload}
            />
            <ButtonLink href={galleryPickPath('fitting')} variant="secondary" size="sm">
              From Gallery
            </ButtonLink>
            {hasReference ? (
              <CardAction
                label="Clear"
                disabledReason={busy ? 'Wait for the current step to finish.' : null}
                onClick={() => {
                  setJustCleared(true);
                  onClearReference();
                }}
              />
            ) : null}
          </div>
        </div>
      ) : (
        <div
          className="mt-3 rounded-[var(--radius-md)] border border-dashed border-[var(--border-strong)] px-4 py-6 text-center"
          data-testid="fitting-plate-empty"
        >
          <p className="text-sm text-[var(--text-muted)]">
            {justCleared ? 'Plate cleared.' : 'No plate yet.'} Use a photo of the Cast lead — or
            extract a look in Look.
          </p>
          <div className="mt-3 flex flex-wrap justify-center gap-2">
            <UploadButton
              ariaLabel="Upload plate photo"
              label="Upload plate"
              variant={mainAction === 'upload-plate' ? 'primary' : 'secondary'}
              disabled={busy || referenceUploading}
              onFile={upload}
            />
            <ButtonLink href={galleryPickPath('fitting')} variant="secondary" size="sm">
              From Gallery
            </ButtonLink>
          </div>
        </div>
      )}
    </ToolSection>
  );
}
