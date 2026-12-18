'use client';

import { Button, ButtonLink } from '@/components/ui/Button';
import { DangerAction } from '@/components/ui/clickables';
import { loseWithUndo } from '@/components/ui/confirm-loss';
import { castUndoLoss } from '@/lib/character/cast-loss';
import { restoreCharacterLookPack } from '@/lib/play/cast';
import { MAX_LOOK_PACKS } from '@/lib/character/os';
import { pushAppToast } from '@/lib/app/toast';
import { ToolSection } from '@/components/ui/ToolPageShell';
import type { useCharacterHomeOrchestration } from '@/hooks/useCharacterHomeOrchestration';

type CharacterLookPacksSectionProps = Pick<
  ReturnType<typeof useCharacterHomeOrchestration>,
  | 'character'
  | 'savedLookPacks'
  | 'lookPackFileRef'
  | 'lookPackStatus'
  | 'importLookPack'
  | 'playCampaignHref'
  | 'go'
  | 'saveLookPack'
  | 'lookPackFittingHref'
  | 'lookPackDayHref'
  | 'downloadLookPackFile'
  | 'removeCharacterLookPack'
>;

export default function CharacterLookPacksSection({
  character,
  savedLookPacks,
  lookPackFileRef,
  lookPackStatus,
  importLookPack,
  playCampaignHref,
  go,
  saveLookPack,
  lookPackFittingHref,
  lookPackDayHref,
  downloadLookPackFile,
  removeCharacterLookPack,
}: CharacterLookPacksSectionProps) {
  if (!character) {
    return null;
  }

  return (
    <ToolSection
      title="Saved look packs"
      description="Save a look to reuse it, or share it as a file."
    >
      <input
        ref={lookPackFileRef}
        type="file"
        accept="application/json,.json"
        aria-label="Choose a JSON file"
        className="sr-only"
        onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) {
            importLookPack(file);
          }
        }}
      />
      <div className="mb-3 flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" onClick={() => lookPackFileRef.current?.click()}>
          Import look pack
        </Button>
        <ButtonLink href={playCampaignHref(character.id)} size="sm" variant="ghost">
          Start a film
        </ButtonLink>
      </div>
      {lookPackStatus ? (
        <p className="type-caption mb-3 text-[var(--text-muted)]">{lookPackStatus}</p>
      ) : null}
      {savedLookPacks.length === 0 ? (
        <p className="type-caption text-[var(--text-muted)]">
          No saved packs yet — import one, or save a look from Film’s look packs.
        </p>
      ) : (
        <ul className="ui-list">
          {savedLookPacks.map(entry => (
            <li key={entry.id} className="ui-list-row items-center">
              <div className="ui-list-primary min-w-0">
                <p className="type-heading">{entry.name}</p>
                <p className="type-caption text-[var(--text-muted)]">
                  {new Date(entry.savedAt).toLocaleDateString()}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    saveLookPack(entry.pack);
                    go(lookPackFittingHref(entry.pack));
                  }}
                >
                  Outfit
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    saveLookPack(entry.pack);
                    go(lookPackDayHref(entry.pack));
                  }}
                >
                  Short
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    downloadLookPackFile({
                      pack: entry.pack,
                      name: entry.name,
                      id: entry.id,
                    })
                  }
                >
                  Export
                </Button>
                <DangerAction
                  // Acts with Undo via loseWithUndo.
                  confirm={null}
                  onClick={() => {
                    const castId = character.id;
                    const snapshot = structuredClone(entry);
                    const index = savedLookPacks.findIndex(item => item.id === entry.id);
                    void loseWithUndo({
                      act: () => removeCharacterLookPack(castId, entry.id),
                      undo: () => {
                        const { outcome } = restoreCharacterLookPack(
                          castId,
                          snapshot,
                          Math.max(0, index)
                        );
                        if (outcome === 'full' || outcome === 'gone') {
                          pushAppToast({
                            text:
                              outcome === 'full'
                                ? `Couldn't put back look pack “${snapshot.name}”: ${character.name} has ${MAX_LOOK_PACKS} look packs, the most kept. Remove one first.`
                                : `Couldn't put back look pack “${snapshot.name}”: ${character.name} is no longer in the cast.`,
                            tone: 'danger',
                          });
                        }
                      },
                      ...castUndoLoss({
                        text: `Removed look pack “${entry.name}”`,
                        what: 'Remove',
                        lost: `the look pack “${entry.name}”`,
                        confirmLabel: 'Remove',
                        testId: 'cast-look-pack-remove-question',
                      }),
                    });
                  }}
                >
                  Remove
                </DangerAction>
              </div>
            </li>
          ))}
        </ul>
      )}
    </ToolSection>
  );
}
