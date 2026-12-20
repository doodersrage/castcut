'use client';

import PictureArrivalNote from '@/components/media/PictureArrivalNote';
import { useState } from 'react';
import { DangerAction } from '@/components/ui/clickables';
import { loseWithUndo } from '@/components/ui/confirm-loss';
import { castUndoLoss } from '@/lib/character/cast-loss';
import { ChipButton, TextInput } from '@/components/ui/Field';
import { ToolSection } from '@/components/ui/ToolPageShell';
import {
  CAST_PLACE_CUSTOM_MAX,
  defaultPlaceDesign,
  HOME_DESIGNS,
  normalizeCastPlaces,
  PLACE_PHOTO_ROOMS,
  placePhotoKey,
  castPlaceNote,
  castPlaceInUseBy,
  castPlaceRefusal,
  changeCastPlace,
  saveCastPlace,
  saveCastPlacePhoto,
  WORK_DESIGNS,
  type CastPlaceKind,
} from '@/lib/cast/places';
import type { CharacterRecord } from '@/lib/character/os';
import { uploadComfyInputImage } from '@/lib/comfyui/image-upload';
import { useLocations } from '@/components/location/useLocations';
import { normalizeSavedScenes } from '@/lib/day/scenes';
import { loadSettingsCache } from '@/lib/settings/cache';

/** Every Scene, for the refusal when her own Location is in use (records.ts locationUsers). */
const savedScenes = () =>
  normalizeSavedScenes(
    (loadSettingsCache().tools as { scene?: { scenes?: unknown } }).scene?.scenes
  );

const KINDS: Array<{ kind: CastPlaceKind; title: string; rooms: string }> = [
  {
    kind: 'home',
    title: 'Home',
    rooms: 'bedroom, kitchen, living room, bathroom, hallway, balcony',
  },
  { kind: 'work', title: 'Work', rooms: 'desk, meeting room, office kitchen' },
];

/**
 * Cast → Places: the one home and one workplace every Day still in those rooms shows
 * (cast-places.ts). A design, their own words, or off; unset is a design picked for them.
 */
export default function CastPlacesSection({
  character,
  onUpdated,
}: {
  character: CharacterRecord;
  onUpdated?: (character: CharacterRecord) => void;
}) {
  const places = normalizeCastPlaces(character.places) ?? {};
  // What each place is shows her own Location first (Cast item 4); the choices below still edit
  // the Cast record (the editor moves to her Location with the import).
  const locations = useLocations();
  const [drafts, setDrafts] = useState<Partial<Record<CastPlaceKind, string>>>({});
  // A change her own Location of that kind would hide (Cast item 4): refused while a Scene uses it.
  const [refused, setRefused] = useState<{ kind: CastPlaceKind; message: string } | null>(null);
  /** Save on the Cast record; her own Location of that kind, if any, gives way to it. */
  const change = (
    kind: CastPlaceKind,
    off: boolean,
    write: () => CharacterRecord | undefined
  ): boolean => {
    const result = changeCastPlace(character.id, kind, write, savedScenes());
    if (result.refusedBy) {
      setRefused({ kind, message: castPlaceRefusal(result.refusedBy, off) });
      return false;
    }
    setRefused(null);
    if (result.character) onUpdated?.(result.character);
    return true;
  };
  const save = (kind: CastPlaceKind, choice: Parameters<typeof saveCastPlace>[2]) => {
    change(kind, Boolean(choice && 'off' in choice), () =>
      saveCastPlace(character.id, kind, choice)
    );
  };
  const [photoBusy, setPhotoBusy] = useState<string | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const setPhoto = async (kind: CastPlaceKind, room: string, file: File | null) => {
    const key = placePhotoKey(kind, room);
    setPhotoError(null);
    if (!file) {
      const previous = character.placePhotos?.[key];
      if (!previous) return;
      const castId = character.id;
      void loseWithUndo({
        act: () => change(kind, false, () => saveCastPlacePhoto(castId, kind, room, null)),
        undo: () => saveCastPlacePhoto(castId, kind, room, previous),
        ...castUndoLoss({
          text: `Removed ${room} photo`,
          what: 'Remove',
          lost: `the ${room} photo link`,
          kept: 'The file stays in ComfyUI input.',
          confirmLabel: 'Remove',
          testId: 'cast-place-photo-remove-question',
        }),
      });
      return;
    }
    // Refused before the upload, not after it (the photo would be left unused).
    const usedBy = castPlaceInUseBy(character.id, kind, savedScenes());
    if (usedBy.length) {
      setRefused({ kind, message: castPlaceRefusal(usedBy, false) });
      return;
    }
    setPhotoBusy(key);
    try {
      const uploaded = await uploadComfyInputImage({ file });
      change(kind, false, () => saveCastPlacePhoto(character.id, kind, room, uploaded.name));
    } catch (error) {
      setPhotoError(error instanceof Error ? error.message : 'The photo could not be added.');
    } finally {
      setPhotoBusy(null);
    }
  };
  return (
    <ToolSection
      title="Places"
      description="Their home and workplace look the same in every Short still set there — same walls, floors and furniture, room to room."
      data-testid="cast-places-section"
    >
      <div className="space-y-5">
        {KINDS.map(({ kind, title, rooms }) => {
          const choice = places[kind];
          const designs = kind === 'home' ? HOME_DESIGNS : WORK_DESIGNS;
          const fallback = defaultPlaceDesign(character.id, kind);
          const pickedId =
            choice && 'design' in choice ? choice.design : choice ? null : fallback.id;
          const own = Boolean(choice && 'custom' in choice);
          const off = Boolean(choice && 'off' in choice);
          const draft = drafts[kind] ?? (choice && 'custom' in choice ? choice.custom : '');
          return (
            <div key={kind} className="space-y-2" data-testid={`cast-place-${kind}`}>
              <p className="text-sm font-medium text-[var(--text-primary)]">{title}</p>
              <div className="flex flex-wrap gap-2" role="group" aria-label={`${title} look`}>
                {designs.map(design => (
                  <ChipButton
                    key={design.id}
                    active={pickedId === design.id}
                    data-testid={`cast-place-${kind}-${design.id}`}
                    onClick={() => save(kind, { design: design.id })}
                  >
                    {design.label}
                  </ChipButton>
                ))}
                <ChipButton
                  active={own}
                  data-testid={`cast-place-${kind}-own`}
                  onClick={() => setDrafts(previous => ({ ...previous, [kind]: draft || ' ' }))}
                >
                  Own words
                </ChipButton>
                <ChipButton
                  active={off}
                  data-testid={`cast-place-${kind}-off`}
                  onClick={() => save(kind, { off: true })}
                >
                  Off
                </ChipButton>
              </div>
              {own || drafts[kind] !== undefined ? (
                <TextInput
                  value={draft.trimStart()}
                  maxLength={CAST_PLACE_CUSTOM_MAX}
                  aria-label={`${title} in your own words`}
                  placeholder={
                    kind === 'home'
                      ? 'a tiny attic flat with slanted ceilings, wood beams and plants'
                      : 'a busy newsroom with long shared desks and screens'
                  }
                  data-testid={`cast-place-${kind}-own-input`}
                  onChange={event =>
                    setDrafts(previous => ({ ...previous, [kind]: event.target.value }))
                  }
                  onBlur={() => {
                    const text = draft.trim();
                    if (text) save(kind, { custom: text });
                  }}
                />
              ) : null}
              <p
                className="type-caption text-[var(--text-muted)]"
                data-testid={`cast-place-${kind}-note`}
              >
                {castPlaceNote(character, kind, rooms, locations)}
              </p>
              {refused?.kind === kind ? (
                <p
                  className="type-caption text-[var(--tint-warning-text,var(--accent-text))]"
                  role="status"
                  data-testid={`cast-place-${kind}-refused`}
                >
                  {refused.message}
                </p>
              ) : null}
            </div>
          );
        })}
        <div className="space-y-2" data-testid="cast-place-photos">
          <p className="text-sm font-medium text-[var(--text-primary)]">Photos of their rooms</p>
          <p className="type-caption text-[var(--text-muted)]">
            A photo of a real room (no people in it): clothed Edit 2511 stills and adult solo stills
            set in that room are built around it — its furniture, colours and walls.
          </p>
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {PLACE_PHOTO_ROOMS.map(({ kind, room, label }) => {
              const key = placePhotoKey(kind, room);
              const photo = character.placePhotos?.[key];
              return (
                <li
                  key={key}
                  className="space-y-1"
                  data-testid={`cast-place-photo-${kind}-${room.replace(/\s+/g, '-')}`}
                >
                  <span className="type-label block">{label}</span>
                  {photo ? (
                    <>
                      {/* eslint-disable-next-line @next/next/no-img-element -- a ComfyUI input */}
                      <img
                        src={`/api/comfyui/view?${new URLSearchParams({ filename: photo, type: 'input' }).toString()}`}
                        alt={`${label} photo`}
                        className="aspect-[4/3] w-full rounded-lg object-cover"
                      />
                      <PictureArrivalNote
                        url={`/api/comfyui/view?${new URLSearchParams({ filename: photo, type: 'input' }).toString()}`}
                      />
                      <DangerAction
                        // Acts with Undo via loseWithUndo in setPhoto.
                        confirm={null}
                        onClick={() => void setPhoto(kind, room, null)}
                      >
                        Remove
                      </DangerAction>
                    </>
                  ) : (
                    <input
                      type="file"
                      accept="image/*"
                      disabled={photoBusy !== null}
                      aria-label={`${label} photo`}
                      className="block w-full text-xs"
                      onChange={event => void setPhoto(kind, room, event.target.files?.[0] ?? null)}
                    />
                  )}
                  {photoBusy === key ? (
                    <span className="type-caption text-[var(--text-muted)]">Adding…</span>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {photoError ? (
            <p className="type-caption ui-status-danger" role="alert">
              {photoError}
            </p>
          ) : null}
        </div>
      </div>
    </ToolSection>
  );
}
