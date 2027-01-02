'use client';

/**
 * Cut overlays (cut-overlay.ts): the film's logo / watermark, and a shot's lower third and
 * picture-in-picture (the shot list's "Overlay…").
 */

import { useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { FilmCutOptionsValue } from '@/components/FilmCutOptionsControls';
import { Button } from '@/components/ui/Button';
import { CardAction, StepButton } from '@/components/ui/clickables';
import { OptionRow } from '@/components/cut/CutOptionParts';
import { ToolActionRow } from '@/components/ui/ToolPageShell';
import { OVERLAY_CORNERS, type OverlayCorner } from '@/lib/video/cut-overlay';
import type { CutShotEdit } from '@/lib/film/cut-plan';

const field =
  'rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-base)] px-2 py-1 text-[var(--text-primary)]';

/** A small picture as a data URL (overlays travel with the cut; kept under ~1.5 MB). */
async function pictureDataUrl(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) throw new Error('Pick a picture (PNG, JPEG or WebP).');
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1024 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  // PNG keeps a logo's transparency.
  return canvas.toDataURL('image/png');
}

function CornerSelect({
  value,
  onChange,
  disabled,
  label,
  testId,
}: {
  value: OverlayCorner;
  onChange: (corner: OverlayCorner) => void;
  disabled?: boolean;
  label: string;
  testId: string;
}) {
  return (
    <select
      aria-label={label}
      disabled={disabled}
      className={`${field} type-caption`}
      value={value}
      onChange={event => onChange(event.target.value as OverlayCorner)}
      data-testid={testId}
    >
      {OVERLAY_CORNERS.map(corner => (
        <option key={corner.id} value={corner.id}>
          {corner.label}
        </option>
      ))}
    </select>
  );
}

function PictureButton({
  label,
  variant = 'secondary',
  disabled,
  onPicked,
  onError,
  testId,
}: {
  label: string;
  variant?: 'secondary' | 'ghost';
  disabled?: boolean;
  onPicked: (url: string, name: string) => void;
  onError: (message: string) => void;
  testId: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <>
      {variant === 'secondary' ? (
        <StepButton
          type="button"
          size="sm"
          disabledReason={disabled ? 'Wait until this cut is ready.' : null}
          onClick={() => ref.current?.click()}
          testId={testId}
        >
          {label}
        </StepButton>
      ) : (
        <CardAction
          type="button"
          label={label}
          disabledReason={disabled ? 'Wait until this cut is ready.' : null}
          onClick={() => ref.current?.click()}
          testId={testId}
        />
      )}
      <input
        ref={ref}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="hidden"
        data-testid={`${testId}-file`}
        onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (!file) return;
          void pictureDataUrl(file)
            .then(url => onPicked(url, file.name))
            .catch(err =>
              onError(err instanceof Error ? err.message : 'Could not use that picture.')
            );
        }}
      />
    </>
  );
}

/** The film's logo / watermark. */
export function CutLogoControl({
  value,
  onChange,
  disabled,
  testIdPrefix,
}: {
  value: FilmCutOptionsValue;
  onChange: Dispatch<SetStateAction<FilmCutOptionsValue>>;
  disabled?: boolean;
  testIdPrefix: string;
}) {
  const [error, setError] = useState<string | null>(null);
  const logo = value.logoUrl?.trim();
  return (
    <div className="grid gap-2">
      <OptionRow label="Logo" hint="A logo or watermark over the whole film">
        <span className="min-w-0 flex-1 truncate type-caption text-[var(--text-primary)]">
          {logo ? value.logoName || 'A picture' : 'None'}
        </span>
        <PictureButton
          label={logo ? 'Change' : 'Add'}
          variant="ghost"
          disabled={disabled}
          testId={`${testIdPrefix}-logo`}
          onError={setError}
          onPicked={(url, name) => {
            setError(null);
            onChange(now => ({ ...now, logoUrl: url, logoName: name }));
          }}
        />
        {logo ? (
          <CardAction
            type="button"
            label="Remove"
            disabledReason={disabled ? 'Wait until this cut is ready.' : null}
            onClick={() => onChange({ ...value, logoUrl: undefined, logoName: undefined })}
          />
        ) : null}
      </OptionRow>
      {logo ? (
        <OptionRow label="Corner">
          <CornerSelect
            label="Logo corner"
            value={value.logoCorner ?? 'br'}
            disabled={disabled}
            onChange={corner => onChange({ ...value, logoCorner: corner })}
            testId={`${testIdPrefix}-logo-corner`}
          />
        </OptionRow>
      ) : null}
      {error ? <p className="type-caption text-[var(--tint-danger-text)]">{error}</p> : null}
    </div>
  );
}

/** A shot's lower third, and a picture in a corner or full frame over part of it (a cutaway). */
export function CutShotOverlayEditor({
  edit,
  disabled,
  testId,
  onPatch,
  onPicture,
  onPickClip,
}: {
  edit: CutShotEdit | undefined;
  disabled?: boolean;
  testId: string;
  onPatch: (patch: Partial<CutShotEdit>) => void;
  /** A picture was read (after a wait, so it goes on the shot as it is by then). */
  onPicture: (url: string) => void;
  /** A moving cutaway: pick a clip (Cut's Gallery picker). */
  onPickClip?: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  return (
    <div
      className="mt-1 space-y-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] p-2"
      data-testid={testId}
    >
      <ToolActionRow>
        <input
          type="text"
          maxLength={60}
          disabled={disabled}
          placeholder="Lower third — a name or place"
          aria-label="Lower third"
          className={`${field} type-caption min-w-0 flex-1`}
          value={edit?.lowerThird ?? ''}
          onChange={event => onPatch({ lowerThird: event.target.value || undefined })}
          data-testid={`${testId}-lower`}
        />
        <input
          type="text"
          maxLength={60}
          disabled={disabled}
          placeholder="Smaller line (optional)"
          aria-label="Lower third, second line"
          className={`${field} type-caption min-w-0 flex-1`}
          value={edit?.lowerThirdSub ?? ''}
          onChange={event => onPatch({ lowerThirdSub: event.target.value || undefined })}
          data-testid={`${testId}-lower-sub`}
        />
      </ToolActionRow>
      <ToolActionRow>
        <PictureButton
          label={edit?.pipUrl ? 'Change the picture' : 'Picture in a corner or a cutaway'}
          disabled={disabled}
          testId={`${testId}-pip`}
          onError={setError}
          onPicked={url => {
            setError(null);
            onPicture(url);
          }}
        />
        {onPickClip ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={disabled}
            title="A moving cutaway: a clip from the Gallery, full frame over part of this shot while its sound carries on"
            data-testid={`${testId}-pip-clip`}
            onClick={onPickClip}
          >
            {edit?.pipKind === 'clip' ? 'Change the clip' : 'Clip from Gallery…'}
          </Button>
        ) : null}
        {edit?.pipUrl ? (
          <>
            <select
              aria-label="Where the picture shows"
              title="In a corner for the whole shot, or full frame over part of it (a cutaway — the shot's sound goes on)"
              disabled={disabled}
              className={`${field} type-caption`}
              value={edit.pipFull || edit.pipKind === 'clip' ? 'full' : 'corner'}
              data-testid={`${testId}-pip-mode`}
              onChange={event =>
                onPatch(
                  event.target.value === 'full'
                    ? {
                        pipFull: true,
                        pipFromSec: edit.pipFromSec ?? 1,
                        pipToSec: edit.pipToSec ?? 3,
                      }
                    : { pipFull: undefined, pipFromSec: undefined, pipToSec: undefined }
                )
              }
            >
              <option value="corner" disabled={edit.pipKind === 'clip'}>
                In a corner{edit.pipKind === 'clip' ? ' (pictures only)' : ''}
              </option>
              <option value="full">Full frame (a cutaway)</option>
            </select>
            {edit.pipFull ? (
              (['pipFromSec', 'pipToSec'] as const).map(fieldName => (
                <label
                  key={fieldName}
                  className="type-caption flex items-center gap-1 text-[var(--text-muted)]"
                >
                  {fieldName === 'pipFromSec' ? 'from' : 'to'}
                  <input
                    type="number"
                    min={0}
                    max={600}
                    step={0.1}
                    disabled={disabled}
                    aria-label={
                      fieldName === 'pipFromSec'
                        ? 'Cutaway starts (seconds into the shot)'
                        : 'Cutaway ends (seconds into the shot)'
                    }
                    className={`${field} type-caption !w-16`}
                    value={edit[fieldName] ?? (fieldName === 'pipFromSec' ? 1 : 3)}
                    data-testid={`${testId}-pip-${fieldName === 'pipFromSec' ? 'from' : 'to'}`}
                    onChange={event =>
                      onPatch({ [fieldName]: Math.max(0, Number(event.target.value) || 0) })
                    }
                  />
                  s
                </label>
              ))
            ) : (
              <CornerSelect
                label="Corner"
                value={edit.pipCorner ?? 'tr'}
                disabled={disabled}
                onChange={corner => onPatch({ pipCorner: corner })}
                testId={`${testId}-pip-corner`}
              />
            )}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={disabled}
              onClick={() =>
                onPatch({
                  pipUrl: undefined,
                  pipCorner: undefined,
                  pipFull: undefined,
                  pipFromSec: undefined,
                  pipToSec: undefined,
                  pipKind: undefined,
                })
              }
            >
              Remove picture
            </Button>
          </>
        ) : null}
      </ToolActionRow>
      {error ? <p className="type-caption text-[var(--tint-danger-text)]">{error}</p> : null}
    </div>
  );
}
