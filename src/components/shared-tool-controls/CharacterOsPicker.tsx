'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { Button, ButtonLink } from '@/components/ui/Button';
import { DangerAction } from '@/components/ui/clickables';
import { confirmLoss } from '@/components/ui/confirm-loss';
import { undoNotice } from '@/lib/app/undo-notice';
import { castRemoveQuestion, castRemoveUndoText } from '@/lib/character/cast-loss';
import {
  castRemoveQuestionFor,
  forgetCastWithStorySession,
  restoreCastWithStorySession,
} from '@/lib/character/cast-remove';
import { FieldLabel } from '@/components/ui/Field';
import PortraitTileStrip from '@/components/ui/PortraitTileStrip';
import {
  castLookPortraitTile,
  castPlateThumbUrl,
  castPlateTiles,
} from '@/lib/character/plate-thumb';
import { whenBrowserStorageReady } from '@/lib/storage/browser-storage';
import {
  addLookFromShared,
  applyCharacterRecord,
  applyCharacterRecordFresh,
  characterFromShared,
  characterHomeHref,
  getCharacter,
  getCharactersSnapshot,
  getServerCharactersSnapshot,
  looksOf,
  loraTriggerFromCharacter,
  subscribeCharacters,
  type CharacterRecord,
  renameActiveLook,
  upsertCharacter,
  uniqueCastName,
} from '@/lib/character/os';
import { prepareCharacterStore, switchCharacterLook } from '@/lib/character/hooks';
import { notePersonPickedCast } from '@/lib/storage/linked-cast';
import { castPickerOrder, castSourceScriptOf, isSupportingCast } from '@/lib/character/role';
import type { SharedToolSettings } from '@/lib/settings/cache';
import { APP_HAS_PLAY } from '@/lib/app/profile';
import { pushAppToast } from '@/lib/app/toast';

type CharacterOsPickerProps = {
  /**
   * Another Cast member was picked (before it is applied): Play passes followCastOutfitInSessions
   * so the previous person's look outfit leaves Outfit, Day and Story.
   */
  onCastChange?: (previous: CharacterRecord, next: CharacterRecord) => void;
  shared: SharedToolSettings;
  hints?: string;
  onApply: (patch: Partial<SharedToolSettings>) => void;
};

export default function CharacterOsPicker({
  shared,
  hints,
  onApply,
  onCastChange,
}: CharacterOsPickerProps) {
  const characters = useSyncExternalStore(
    subscribeCharacters,
    getCharactersSnapshot,
    getServerCharactersSnapshot
  );
  const [name, setName] = useState('');

  useEffect(() => {
    let cancelled = false;
    void whenBrowserStorageReady().then(() => {
      if (cancelled) {
        return;
      }
      prepareCharacterStore();
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const activeId = shared.activeCharacterId?.trim();
  const active = getCharacter(activeId) ?? characters.find(entry => entry.id === activeId);
  const looks = active ? looksOf(active) : [];
  const activeLookId = shared.activeLookId ?? active?.activeLookId;
  // The leads, then the supporting parts of this film (Cast brief item 5): the film is the lead's
  // on Film — a supporting part picked now stands for the lead its script is for.
  const filmLeadId = isSupportingCast(active) ? castSourceScriptOf(active)?.castId : activeId;
  const pickable = castPickerOrder(characters, { leadId: filmLeadId, keepIds: [activeId] });

  const applyId = (id: string) => {
    const character = characters.find(entry => entry.id === id);
    if (!character) {
      notePersonPickedCast();
      onApply({
        activeCharacterId: undefined,
        activeLookId: undefined,
        activeCharacterDescriptor: undefined,
        ipAdapterImageFilename: undefined,
        ipAdapterImageFilenames: undefined,
        ipAdapterImageUrl: undefined,
        ipAdapterComfyUrl: undefined,
        ipAdapterStrength: undefined,
        ipAdapterModelFilename: undefined,
        identityKind: undefined,
      });
      return;
    }
    // A different Cast: the clothes the previous one's look put into Outfit, Day and Story go.
    if (active && character.id !== activeId && onCastChange) {
      try {
        onCastChange(active, character);
      } catch (error) {
        console.error('CharacterOsPicker: failed to follow the Cast outfit', error);
        pushAppToast({
          text: `Switched to ${character.name || 'this Cast'}, but the previous Cast's outfit couldn't be cleared from Outfit, Short and Story — check the clothes before you queue.`,
          tone: 'warning',
          ttlMs: 12_000,
        });
      }
    }
    try {
      // A different Cast: its own face and wardrobe, nothing of the previous one's (fresh).
      // The Cast already active: keep its face lock and settings.
      notePersonPickedCast();
      onApply(
        character.id === activeId
          ? applyCharacterRecord(character)
          : applyCharacterRecordFresh(character)
      );
    } catch (error) {
      console.error('CharacterOsPicker: failed to apply character', error);
      pushAppToast({
        text: `${character.name || 'This Cast'}'s face and wardrobe couldn't be applied — only the name and description are set. Try picking it again.`,
        tone: 'warning',
        ttlMs: 12_000,
      });
      onApply({
        activeCharacterId: character.id,
        activeLookId: undefined,
        activeCharacterDescriptor: character.descriptor,
        ipAdapterImageFilename: undefined,
        ipAdapterImageFilenames: undefined,
        ipAdapterImageUrl: undefined,
        ipAdapterComfyUrl: undefined,
        identityKind: undefined,
      });
    }
  };

  const applyLookId = (lookId: string) => {
    if (!activeId) {
      return;
    }
    try {
      // Features follow the look's plate (Play: Outfit / Story — switchCastPlate), as on the
      // Cast page.
      const next = switchCharacterLook(activeId, lookId);
      if (next) {
        onApply(applyCharacterRecordFresh(next));
      }
    } catch (error) {
      console.error('CharacterOsPicker: failed to apply look', error);
      pushAppToast({
        text: "That look couldn't be applied — the previous look is still active.",
        tone: 'warning',
        ttlMs: 10_000,
      });
    }
  };

  const saveCurrent = () => {
    // With a Cast active the field names the LOOK. The typed text used to become the Cast's
    // name — renaming the character, and replacing any other Cast with that name.
    const resolvedName = active?.name || uniqueCastName(name);
    const record = characterFromShared(shared, {
      name: resolvedName,
      hints,
      notes: active?.notes,
    });
    if (activeId) {
      record.id = activeId;
    }
    upsertCharacter(record);
    if (active && name.trim()) {
      renameActiveLook(record.id, name);
    }
    const saved = getCharacter(record.id);
    notePersonPickedCast();
    onApply(saved ? applyCharacterRecordFresh(saved) : applyCharacterRecordFresh(record));
    setName('');
  };

  const saveLook = () => {
    if (!activeId) {
      saveCurrent();
      return;
    }
    // An unnamed look is numbered ("Look 3"); every one used to be called "New look".
    const next = addLookFromShared(activeId, shared, name.trim());
    if (next) {
      // Same Cast: keep its face lock and strength (the "fresh" apply dropped them).
      onApply(applyCharacterRecord(next));
    }
    setName('');
  };

  const saveRow = (
    <div className="flex flex-wrap gap-2">
      <input
        value={name}
        onChange={event => setName(event.target.value)}
        placeholder={active ? 'Name this look' : 'Name this character'}
        className="ui-input min-w-[10rem] flex-1 px-[var(--input-padding-x)] py-[var(--input-padding-y)] type-body"
        aria-label={active ? 'Look name' : 'Character name'}
      />
      <Button size="sm" variant="secondary" onClick={saveCurrent}>
        {activeId ? 'Update look' : 'Save character'}
      </Button>
      {activeId ? (
        <Button size="sm" variant="ghost" onClick={saveLook}>
          Save as new look
        </Button>
      ) : null}
    </div>
  );

  return (
    <div className="space-y-2">
      <FieldLabel>Character</FieldLabel>
      {/* Picked by picture: a dropdown hid the Cast behind a list of names. */}
      <PortraitTileStrip
        label="Active character"
        value={activeId ?? ''}
        onChange={applyId}
        testIdPrefix="cast-picker-character"
        tiles={[
          { id: '', label: 'None', title: 'None — session only', glyph: '–' },
          ...pickable.map(character => {
            const trigger = loraTriggerFromCharacter(character);
            const supporting = isSupportingCast(character) ? ' · supporting' : '';
            return {
              id: character.id,
              label: character.name,
              title: `${trigger ? `${character.name} · ${trigger}` : character.name}${supporting}`,
              thumb: castPlateThumbUrl(character) || undefined,
            };
          }),
        ]}
      />
      <div className="flex flex-wrap gap-2">
        {activeId ? (
          <>
            <ButtonLink
              href={characterHomeHref(activeId)}
              size="sm"
              variant="secondary"
              data-testid="cast-picker-open-home"
            >
              Open Cast page
            </ButtonLink>
            <DangerAction
              // Asks via confirmLoss(castRemoveQuestionFor), calls forgetCharacterRecord + Story delete, and offers Undo.
              confirm={null}
              title="Remove this Cast record (asks first)"
              onClick={async () => {
                try {
                  const name = active?.name?.trim() || 'this character';
                  const question = active
                    ? castRemoveQuestionFor(active)
                    : castRemoveQuestion({
                        name,
                        lookCount: 0,
                        hasBible: false,
                        hasVoice: false,
                        hasStorySession: false,
                      });
                  if (!(await confirmLoss(question))) {
                    return;
                  }
                  const snapshot = forgetCastWithStorySession(activeId);
                  notePersonPickedCast();
                  onApply({
                    activeCharacterId: undefined,
                    activeLookId: undefined,
                    activeCharacterDescriptor: undefined,
                    ipAdapterImageFilename: undefined,
                    ipAdapterImageFilenames: undefined,
                    ipAdapterImageUrl: undefined,
                    ipAdapterComfyUrl: undefined,
                    ipAdapterStrength: undefined,
                    ipAdapterModelFilename: undefined,
                    identityKind: undefined,
                  });
                  if (snapshot) {
                    undoNotice({
                      text: castRemoveUndoText(name),
                      undo: () => {
                        const restored = restoreCastWithStorySession(snapshot);
                        if (restored && snapshot.wasActive) {
                          notePersonPickedCast();
                          onApply(applyCharacterRecordFresh(restored));
                        }
                      },
                    });
                  }
                } catch (err) {
                  pushAppToast({
                    tone: 'danger',
                    text: err instanceof Error ? err.message : 'Could not remove this Cast record.',
                  });
                }
              }}
            >
              Remove from cast…
            </DangerAction>
          </>
        ) : null}
      </div>
      {active && looks.length > 0 ? (
        <div className="space-y-1.5">
          <FieldLabel>Look</FieldLabel>
          <PortraitTileStrip
            label="Active look"
            value={activeLookId ?? ''}
            onChange={applyLookId}
            testIdPrefix="cast-picker-look"
            // The Cast page's Looks tiles: each look's own plate, name and outfit lock. A look with
            // no plate is added to on the Cast page, so its box here only says so.
            tiles={castPlateTiles(active).map(tile =>
              castLookPortraitTile(tile, { placeholder: 'No plate' })
            )}
          />
        </div>
      ) : null}
      {/* Saving is occasional — keep it one click away instead of three controls up front. */}
      <details className="group" data-testid="cast-picker-save-look">
        <summary className="type-caption cursor-pointer text-[var(--text-muted)] hover:text-[var(--text-primary)]">
          {active ? 'Save or rename this look…' : 'Save these settings as a character…'}
        </summary>
        <div className="mt-2 space-y-2">
          {saveRow}
          {!activeId ? (
            <p className="type-caption text-[var(--text-muted)]">
              One record for face lock, wardrobe, looks, and LoRA. Generate,{' '}
              {APP_HAS_PLAY ? 'Story, ' : ''}Video, and gallery all stamp the active character.
            </p>
          ) : null}
        </div>
      </details>
    </div>
  );
}
