'use client';

import { useSyncExternalStore } from 'react';
import { UI_LABELS } from '@/lib/app/ui-labels';
import { castPartLabel } from '@/lib/cast/home-status';
import { castRelationOf } from '@/lib/cast/relationships';
import { buildCastBibleSummaries, type CastBibleSectionId } from '@/lib/cast/bible-summary';
import {
  getCharactersSnapshot,
  getServerCharactersSnapshot,
  subscribeCharacters,
  type CharacterRecord,
} from '@/lib/character/os';
import { useLocations } from '@/components/location/useLocations';
import { JumpRow } from '@/components/ui/clickables';
import { CollapsibleSection } from '@/components/ui/CollapsibleSection';
import CastMarksSection from '@/components/character/CastMarksSection';
import CastPlacesSection from '@/components/character/CastPlacesSection';
import CastPropsSection from '@/components/character/CastPropsSection';
import CastRelationshipsSection from '@/components/character/CastRelationshipsSection';
import CastSpeechSection from '@/components/character/CastSpeechSection';
import CastVoiceSection from '@/components/character/CastVoiceSection';
import CharacterAppearanceSection from '@/components/character/CharacterAppearanceSection';
import CharacterBibleSection from '@/components/character/CharacterBibleSection';
import CharacterPersonaSection from '@/components/character/CharacterPersonaSection';

export default function CastBibleTab({
  character,
  voiceLine,
  onUpdated,
  openSignals,
  onJumpSection,
}: {
  character: CharacterRecord;
  voiceLine: string | null;
  onUpdated?: (character: CharacterRecord) => void;
  openSignals: Partial<Record<CastBibleSectionId, number>>;
  onJumpSection: (id: CastBibleSectionId) => void;
}) {
  const locations = useLocations();
  const allCharacters = useSyncExternalStore(
    subscribeCharacters,
    getCharactersSnapshot,
    getServerCharactersSnapshot
  );
  const others = allCharacters.filter(item => item.id !== character.id);
  const relationshipCount = others.filter(other => castRelationOf(character, other.id)).length;
  const summaries = buildCastBibleSummaries({
    character,
    voiceLine,
    partLabel: castPartLabel(character.personaId, character.customPersona),
    locations,
    relationshipCount,
  });

  const sections: Array<{
    id: CastBibleSectionId;
    jumpLabel: string;
    title: string;
    jumpTestId: string;
    body: React.ReactNode;
  }> = [
    {
      id: 'cast-bible-appearance',
      jumpLabel: 'Appearance',
      title: 'Appearance',
      jumpTestId: 'cast-bible-jump-appearance',
      body: <CharacterAppearanceSection character={character} onUpdated={onUpdated} />,
    },
    {
      id: 'cast-bible-marks',
      jumpLabel: 'Marks',
      title: 'Marks',
      jumpTestId: 'cast-bible-jump-marks',
      body: <CastMarksSection character={character} onUpdated={onUpdated} />,
    },
    {
      id: 'cast-bible-places',
      jumpLabel: 'Places',
      title: 'Places',
      jumpTestId: 'cast-bible-jump-places',
      body: <CastPlacesSection character={character} onUpdated={onUpdated} />,
    },
    {
      id: 'cast-bible-props',
      jumpLabel: 'Props',
      title: 'Props',
      jumpTestId: 'cast-bible-jump-props',
      body: <CastPropsSection character={character} onUpdated={onUpdated} />,
    },
    {
      id: 'cast-bible-voice',
      jumpLabel: 'Voice',
      title: UI_LABELS.castVoiceSection,
      jumpTestId: 'cast-bible-jump-voice',
      body: <CastVoiceSection character={character} onUpdated={onUpdated} />,
    },
    {
      id: 'cast-bible-speech',
      jumpLabel: 'How they talk',
      title: 'How they talk',
      jumpTestId: 'cast-bible-jump-speech',
      body: <CastSpeechSection character={character} onUpdated={onUpdated} />,
    },
    ...(others.length > 0
      ? [
          {
            id: 'cast-bible-relationships' as const,
            jumpLabel: 'People',
            title: 'People in their life',
            jumpTestId: 'cast-bible-jump-relationships',
            body: <CastRelationshipsSection character={character} onUpdated={onUpdated} />,
          },
        ]
      : []),
    {
      id: 'cast-bible-persona',
      jumpLabel: 'Part',
      title: 'Part',
      jumpTestId: 'cast-bible-jump-persona',
      body: <CharacterPersonaSection character={character} onUpdated={onUpdated} />,
    },
    {
      id: 'cast-bible-bible',
      jumpLabel: 'Character bible',
      title: character.bio ? `${character.bio.name} · character bible` : 'Character bible',
      jumpTestId: 'cast-bible-jump-bible',
      body: <CharacterBibleSection character={character} onUpdated={onUpdated} />,
    },
  ];

  return (
    <>
      {/* Sticky section nav under .cast-tabs; jumping expands the target section if collapsed. */}
      <div className="ui-sticky-surface sticky top-[6.75rem] z-10 max-w-full rounded-[var(--radius-md)] px-2 py-1.5">
        <JumpRow
          testId="cast-bible-jump"
          onJump={id => onJumpSection(id as CastBibleSectionId)}
          items={sections.map(section => ({
            id: section.id,
            label: section.jumpLabel,
            testId: section.jumpTestId,
          }))}
        />
      </div>
      {sections.map(section => (
        <div key={section.id} id={section.id} className="scroll-mt-44">
          <CollapsibleSection
            title={section.title}
            summary={summaries[section.id]}
            defaultOpen={false}
            persistKey={section.id}
            openSignal={openSignals[section.id]}
            testId={`${section.id}-collapsible`}
          >
            {section.body}
          </CollapsibleSection>
        </div>
      ))}
    </>
  );
}
