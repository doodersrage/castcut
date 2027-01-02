'use client';

import WardrobePackButtons from '@/components/wardrobe/WardrobePackButtons';
import { useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Button } from '@/components/ui/Button';
import { loseWithUndo } from '@/components/ui/confirm-loss';
import { pushAppToast } from '@/lib/app/toast';
import { FieldLabel, SelectInput, TextArea } from '@/components/ui/Field';
import { accentFocusClass } from '@/components/ui/ToolPageShell';
import { CardAction, StepButton, Tabs } from '@/components/ui/clickables';
import UiIcon from '@/components/ui/UiIcon';
import ClothingTile, { CLOTHING_STRIP_CLASS } from '@/components/wardrobe/ClothingTile';
import FootwearField, { type FootwearFieldValue } from '@/components/wardrobe/FootwearField';
import UploadTile from '@/components/wardrobe/UploadTile';
import WardrobeKitPicker, {
  type WardrobeKitPickerKit,
  type WardrobeKitThumbState,
} from '@/components/wardrobe/WardrobeKitPicker';
import WearingCard from '@/components/wardrobe/WearingCard';
import ClothingEditorSheet, {
  type ClothingEditorTarget,
} from '@/components/wardrobe/ClothingEditorSheet';
import { resolveWardrobeGarmentThumbUrl } from '@/lib/wardrobe/garment-thumbs';
import WardrobeKitBrowser from '@/components/wardrobe/WardrobeKitBrowser';
import type { ToolAccent } from '@/lib/app/tool-theme';
import {
  findSavedFittingGarmentByFilename,
  loadSavedFittingGarments,
  restoreSavedFittingGarment,
  subscribeSavedFittingGarments,
  updateSavedFittingGarmentDescription,
  type SavedFittingGarment,
} from '@/lib/fitting/saved-garments';
import { DataListSkeleton } from '@/components/ui/ViewState';

type ClothingMode = 'kit' | 'photo';

function useSavedFittingGarments(): SavedFittingGarment[] {
  const json = useSyncExternalStore(
    subscribeSavedFittingGarments,
    () => JSON.stringify(loadSavedFittingGarments()),
    () => '[]'
  );
  return useMemo(() => JSON.parse(json) as SavedFittingGarment[], [json]);
}

/** First sentence of the vision description — enough to tell photos apart on the card. */
function describeGarment(description: string | undefined): string {
  const text = description?.trim() ?? '';
  const first = text.split(/(?<=[.!?])\s/)[0] ?? text;
  return first.length > 90 ? `${first.slice(0, 88).trimEnd()}…` : first;
}

export type ClothingPickerGarment = {
  uploading: boolean;
  scanStatus?: string | null;
  imageUrl?: string;
  imageFilename?: string;
  description?: string;
  onApply: (input: { file: File; asPackshot?: boolean }) => Promise<void>;
  onClear: () => void;
  onRescan: () => Promise<void>;
  onSave: () => void;
  onApplySaved: (garmentId: string) => void;
  onRemoveSaved: (garmentId: string) => void;
  onDescriptionChange?: (description: string) => void;
};

export type ClothingPickerProps = {
  accent?: ToolAccent;
  busy: boolean;
  /** Test-id prefix (`day`, `story`) — keeps the ids the old controls used. */
  testIdPrefix: string;
  garment: ClothingPickerGarment;
  kits: WardrobeKitPickerKit[];
  kitsReady: boolean;
  selectedKitId?: string;
  kitSize?: 'sm' | 'md';
  kitPickerTestId?: string;
  /** Above the kits (Outfit: clothing-type chips, favourites and recently tried). */
  kitsHeader?: ReactNode;
  onSelectKit: (wardrobeId: string) => void;
  onSwipeKit?: (delta: -1 | 1) => void;
  /** Clear the kit so the planner picks one (the old list picker's "Default" row). */
  onClearKit?: () => void;
  resolveKitThumb?: (kit: WardrobeKitPickerKit) => WardrobeKitThumbState;
  /** Clothing-type filter shown in the kit toolbar. */
  category?: {
    value: string;
    options: ReadonlyArray<{ value: string; label: string }>;
    onChange: (value: string) => void;
  };
  onError: (message: string) => void;
  /** "Now wearing" line with no kit (Day: the planner picks one; Outfit: pick one to try on). */
  emptyKitLabel?: string;
  /** Clear-kit button label (Day: the planner picks one instead). */
  clearKitLabel?: string;
  /** Footwear worn with the kit or photo. Shown when given. */
  footwear?: FootwearFieldValue;
};

/**
 * One Clothing tool for Day / Story: a catalog outfit kit or your own clothing photo, chosen with
 * a mode switch, shown on the same "now wearing" card and the same 3:4 tiles. The two were always
 * exclusive (a photo turns kits off) but used to render as two unrelated forms.
 */
export default function ClothingPicker({
  accent = 'teal',
  busy,
  testIdPrefix,
  garment,
  kits,
  kitsReady,
  selectedKitId,
  kitSize = 'md',
  kitPickerTestId,
  kitsHeader,
  onSelectKit,
  onSwipeKit,
  onClearKit,
  resolveKitThumb,
  category,
  onError,
  emptyKitLabel,
  clearKitLabel,
  footwear,
}: ClothingPickerProps) {
  const savedGarments = useSavedFittingGarments();
  const hasPhoto = Boolean(garment.imageUrl?.trim());
  // Follows the photo unless the player switched tabs themselves.
  const [pickedMode, setPickedMode] = useState<ClothingMode | null>(null);
  const [browseSavedOpen, setBrowseSavedOpen] = useState(false);
  const mode: ClothingMode = pickedMode ?? (hasPhoto ? 'photo' : 'kit');
  const photoBusy = busy || garment.uploading;
  const savedActive = findSavedFittingGarmentByFilename(garment.imageFilename);
  const alreadySaved = Boolean(savedActive?.id);
  // The clothing editor: a saved piece in place, or a catalog kit as a copy.
  const [editing, setEditing] = useState<ClothingEditorTarget | null>(null);
  const selectedKit = selectedKitId ? kits.find(kit => kit.id === selectedKitId) : undefined;

  const applyFile = (file: File, asPackshot: boolean) => {
    void garment.onApply({ file, asPackshot }).catch(err => {
      onError(
        err instanceof Error
          ? err.message
          : asPackshot
            ? 'Could not upload that packshot.'
            : 'Could not upload that clothing photo.'
      );
    });
  };

  return (
    <div className="space-y-3" data-testid={`${testIdPrefix}-clothing-picker`}>
      <Tabs<ClothingMode>
        size="sm"
        aria-label="Clothing source"
        value={mode}
        onChange={setPickedMode}
        options={[
          { value: 'kit', label: 'Outfit kit' },
          { value: 'photo', label: 'My photo' },
        ]}
      />

      {mode === 'kit' ? (
        <div className="space-y-2.5">
          {hasPhoto ? (
            <div
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2"
              data-testid={`${testIdPrefix}-byo-active`}
            >
              <p className="type-caption text-[var(--text-secondary)]">
                Your clothing photo is on, so kits are paused.
              </p>
              <StepButton
                size="sm"
                disabledReason={photoBusy ? 'Wait for the current step to finish.' : null}
                onClick={garment.onClear}
              >
                Wear a kit instead
              </StepButton>
            </div>
          ) : null}
          {hasPhoto ? null : kitsHeader}
          {hasPhoto ? null : kits.length > 0 ? (
            <WardrobeKitPicker
              kits={kits}
              selectedId={selectedKitId}
              disabled={!kitsReady || busy || hasPhoto}
              size={kitSize}
              testId={kitPickerTestId}
              emptyLabel={emptyKitLabel ?? 'No kit picked — the planner chooses one.'}
              onSelect={onSelectKit}
              onSwipe={onSwipeKit}
              resolveThumb={resolveKitThumb}
              cardAction={
                <>
                  {selectedKit && !hasPhoto ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      title="Change its picture, name, description or tags — saved as your own copy"
                      className="shrink-0"
                      data-testid={`${testIdPrefix}-edit-kit`}
                      onClick={() =>
                        setEditing({
                          kind: 'catalog',
                          id: selectedKit.id,
                          label: selectedKit.label,
                          thumbUrl: resolveWardrobeGarmentThumbUrl(selectedKit.id),
                        })
                      }
                    >
                      Edit a copy
                    </Button>
                  ) : null}
                  {onClearKit && selectedKitId && !hasPhoto ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      aria-label={clearKitLabel ?? 'Clear kit — let the planner pick'}
                      title={clearKitLabel ?? 'Clear kit — let the planner pick'}
                      className="shrink-0 px-1.5"
                      onClick={onClearKit}
                    >
                      <UiIcon name="close" size={14} />
                    </Button>
                  ) : null}
                </>
              }
              toolbarExtra={
                category ? (
                  <SelectInput
                    aria-label="Clothing type"
                    value={category.value}
                    disabled={!kitsReady || busy}
                    className={`w-full sm:w-auto sm:max-w-[15rem] ${accentFocusClass(accent)}`}
                    onChange={event => category.onChange(event.target.value)}
                  >
                    {category.options.map(option => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </SelectInput>
                ) : null
              }
            />
          ) : (
            <DataListSkeleton rows={3} label="Loading outfit kits" />
          )}
        </div>
      ) : (
        <div className="space-y-3" data-testid={`${testIdPrefix}-custom-garment`}>
          {hasPhoto ? (
            <div className="space-y-1.5">
              <WearingCard
                thumbUrl={garment.imageUrl}
                title="Your clothing photo"
                meta={describeGarment(garment.description) || 'Used as Image 2 for every still'}
                end={
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={photoBusy}
                    aria-label="Remove clothing photo"
                    title="Remove photo"
                    className="shrink-0 px-1.5"
                    onClick={garment.onClear}
                  >
                    <UiIcon name="close" size={14} />
                  </Button>
                }
              />
              <div className="flex flex-wrap items-center gap-1 px-1">
                <CardAction
                  label={alreadySaved ? 'Saved' : 'Save for later'}
                  disabledReason={
                    photoBusy
                      ? 'Wait for the current step to finish.'
                      : alreadySaved
                        ? 'Already saved.'
                        : null
                  }
                  testId={`${testIdPrefix}-save-garment`}
                  onClick={() => {
                    try {
                      garment.onSave();
                    } catch (err) {
                      onError(
                        err instanceof Error ? err.message : 'Could not save that clothing photo.'
                      );
                    }
                  }}
                />
                {savedActive ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={photoBusy}
                    title="Change its picture, name, description or tags"
                    data-testid={`${testIdPrefix}-edit-garment`}
                    onClick={() => setEditing({ kind: 'saved', garment: savedActive })}
                  >
                    Edit
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={photoBusy}
                  title="Read the photo again"
                  onClick={() => {
                    void garment.onRescan().catch(err => {
                      onError(err instanceof Error ? err.message : 'Vision scan failed.');
                    });
                  }}
                >
                  Rescan
                </Button>
                {garment.uploading || garment.scanStatus ? (
                  <span
                    className="type-caption text-[var(--text-muted)]"
                    data-testid={`${testIdPrefix}-garment-scan-status`}
                  >
                    {garment.scanStatus || 'Working on clothing photo…'}
                  </span>
                ) : null}
              </div>
            </div>
          ) : (
            <WearingCard emptyLabel="No photo yet — upload one, or reuse a saved one below." />
          )}

          <div className="grid gap-2 sm:grid-cols-2">
            <UploadTile
              title={hasPhoto ? 'Replace with a worn photo' : 'Worn photo'}
              hint="Someone wearing it — we cut the clothes out."
              ariaLabel="Upload clothing photo to extract a packshot"
              disabled={photoBusy}
              onFile={file => applyFile(file, false)}
            />
            <UploadTile
              title={hasPhoto ? 'Replace with a packshot' : 'Packshot'}
              hint="Just the clothes on a plain background."
              ariaLabel="Upload a ready clothing packshot"
              testId={`${testIdPrefix}-upload-ready-packshot`}
              disabled={photoBusy}
              onFile={file => applyFile(file, true)}
            />
          </div>

          {!hasPhoto && (garment.uploading || garment.scanStatus) ? (
            <p
              className="type-caption text-[var(--text-muted)]"
              data-testid={`${testIdPrefix}-garment-scan-status`}
            >
              {garment.scanStatus || 'Working on clothing photo…'}
            </p>
          ) : null}

          {savedGarments.length > 0 ? (
            <div className="space-y-1" data-testid={`${testIdPrefix}-saved-garments`}>
              <div className="flex items-center justify-between gap-2">
                <p className="type-caption text-[var(--text-muted)]">
                  Saved photos · {savedGarments.length}
                </p>
                <CardAction
                  label="Browse"
                  disabledReason={photoBusy ? 'Wait for the current step to finish.' : null}
                  testId={`${testIdPrefix}-browse-saved-garments`}
                  onClick={() => setBrowseSavedOpen(true)}
                />
              </div>
              <WardrobeKitBrowser
                open={browseSavedOpen}
                kits={savedGarments.map(entry => ({
                  id: entry.id,
                  label: entry.label,
                  group: entry.description,
                }))}
                selectedId={
                  savedGarments.find(
                    entry =>
                      garment.imageFilename?.trim() === entry.imageFilename ||
                      garment.imageUrl?.trim() === entry.imageUrl
                  )?.id
                }
                disabled={photoBusy}
                title="Browse my clothing photos"
                description={`${savedGarments.length} saved photo${savedGarments.length === 1 ? '' : 's'} — search, then tap one to wear it.`}
                searchPlaceholder="Search — dress, denim, red, swimsuit…"
                thumbFit="contain"
                resolveThumb={kit => ({
                  url: savedGarments.find(entry => entry.id === kit.id)?.imageUrl ?? null,
                })}
                onSelect={id => {
                  try {
                    garment.onApplySaved(id);
                  } catch (err) {
                    onError(
                      err instanceof Error
                        ? err.message
                        : 'Could not use that saved clothing photo.'
                    );
                  }
                }}
                onClose={() => setBrowseSavedOpen(false)}
              />
              <div className={CLOTHING_STRIP_CLASS}>
                {savedGarments.map(entry => {
                  const active =
                    garment.imageFilename?.trim() === entry.imageFilename ||
                    garment.imageUrl?.trim() === entry.imageUrl;
                  return (
                    <ClothingTile
                      key={entry.id}
                      label={entry.label}
                      thumbUrl={entry.imageUrl}
                      selected={active}
                      disabled={photoBusy}
                      size={kitSize}
                      fit="contain"
                      onSelect={() => {
                        try {
                          garment.onApplySaved(entry.id);
                        } catch (err) {
                          onError(
                            err instanceof Error
                              ? err.message
                              : 'Could not use that saved clothing photo.'
                          );
                        }
                      }}
                      onRemove={() => {
                        const snapshot = structuredClone(entry);
                        const index = loadSavedFittingGarments().findIndex(
                          item => item.id === entry.id
                        );
                        void loseWithUndo({
                          act: () => garment.onRemoveSaved(entry.id),
                          undo: () => {
                            if (
                              restoreSavedFittingGarment(snapshot, Math.max(0, index)) === 'full'
                            ) {
                              pushAppToast({
                                text: `Couldn’t put “${entry.label}” back: the saved garments list is full.`,
                                tone: 'danger',
                              });
                            }
                          },
                          text: `Removed “${entry.label}”`,
                          ask: {
                            what: 'Remove',
                            lost: [`saved garment “${entry.label}”`],
                            kept: 'The image file stays in ComfyUI input.',
                            confirmLabel: 'Remove',
                            testId: 'saved-garment-remove-question',
                          },
                        });
                      }}
                    />
                  );
                })}
              </div>
            </div>
          ) : null}
          <WardrobePackButtons
            kind="clothing"
            count={savedGarments.length}
            disabled={photoBusy}
            testIdPrefix={testIdPrefix}
          />

          {hasPhoto && garment.onDescriptionChange ? (
            <label className="block space-y-1.5">
              <FieldLabel>What the model is told</FieldLabel>
              <TextArea
                data-testid={`${testIdPrefix}-garment-description`}
                rows={2}
                value={garment.description ?? ''}
                disabled={photoBusy}
                className={accentFocusClass(accent)}
                placeholder="Vision fills this from your photo — edit if needed"
                onBlur={() =>
                  updateSavedFittingGarmentDescription(garment.imageFilename, garment.description)
                }
                onChange={event => garment.onDescriptionChange?.(event.target.value)}
              />
            </label>
          ) : null}
        </div>
      )}
      <ClothingEditorSheet
        target={editing}
        onClose={() => setEditing(null)}
        testId={`${testIdPrefix}-clothing-editor`}
        onSaved={saved => {
          // Worn at once: the edited piece (a catalog copy turns the photo mode on).
          setPickedMode('photo');
          try {
            garment.onApplySaved(saved.id);
          } catch (err) {
            onError(err instanceof Error ? err.message : 'Could not wear the edited clothing.');
          }
        }}
      />
      {footwear ? (
        <FootwearField
          {...footwear}
          disabled={busy}
          tileSize={kitSize}
          accent={accent}
          testIdPrefix={testIdPrefix}
          onError={onError}
        />
      ) : null}
    </div>
  );
}
