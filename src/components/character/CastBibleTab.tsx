'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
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

/** CastCharacterSection's anchor, inside the Character bible section. */
const WHO_THEY_ARE_ID = 'cast-bible-character';

/**
 * The part is only there once the folded Character bible section has opened, so the anchor's own
 * jump misses it: scroll to it once it renders (the way CharacterHomeSections lands on Voice).
 */
function scrollToWhoTheyAre(): void {
  let frames = 0;
  const step = () => {
    const part = document.getElementById(WHO_THEY_ARE_ID);
    if (part && part.getClientRects().length > 0) {
      part.scrollIntoView({ block: 'start' });
      return;
    }
    if (++frames < 60) window.requestAnimationFrame(step);
  };
  window.requestAnimationFrame(step);
}

type StickyOffsets = { top: number; scrollMargin: number };

/**
 * Where the jump row sticks and where a jumped-to section stops: just under the Cast tabs, which
 * are one row on a desk and can be two on a phone. Measured, so neither covers the other at any
 * width; until measured, the classes' fixed values stand in (one row of tabs).
 */
function useStickyOffsets(nav: React.RefObject<HTMLDivElement | null>): StickyOffsets | null {
  const [offsets, setOffsets] = useState<StickyOffsets | null>(null);
  useEffect(() => {
    const row = nav.current;
    const tabs = document.querySelector<HTMLElement>('.cast-tabs');
    if (!row || !tabs || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const tabsTop = Number.parseFloat(getComputedStyle(tabs).top) || 0;
      const top = Math.ceil(tabsTop + tabs.getBoundingClientRect().height + 4);
      const scrollMargin = Math.ceil(top + row.getBoundingClientRect().height + 8);
      setOffsets(previous =>
        previous && previous.top === top && previous.scrollMargin === scrollMargin
          ? previous
          : { top, scrollMargin }
      );
    };
    // Called once on observe, then on every size change (tabs wrapping onto two rows, rotation).
    const observer = new ResizeObserver(measure);
    observer.observe(tabs);
    observer.observe(row);
    return () => observer.disconnect();
  }, [nav]);
  return offsets;
}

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
  const navRef = useRef<HTMLDivElement>(null);
  const offsets = useStickyOffsets(navRef);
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
      <div
        ref={navRef}
        className="ui-sticky-surface sticky top-[6.75rem] z-10 max-w-full rounded-[var(--radius-md)] px-2 py-1.5"
        style={offsets ? { top: offsets.top } : undefined}
        data-testid="cast-bible-jump-bar"
      >
        <JumpRow
          testId="cast-bible-jump"
          // Who they are sits inside the Character bible card (owner: layout A): its jump opens
          // that section and lands on the part.
          onJump={id => {
            if (id !== WHO_THEY_ARE_ID) {
              onJumpSection(id as CastBibleSectionId);
              return;
            }
            onJumpSection('cast-bible-bible');
            scrollToWhoTheyAre();
          }}
          items={sections.flatMap(section => [
            ...(section.id === 'cast-bible-bible'
              ? [
                  {
                    id: WHO_THEY_ARE_ID,
                    label: 'Who they are',
                    testId: 'cast-bible-jump-character',
                  },
                ]
              : []),
            { id: section.id, label: section.jumpLabel, testId: section.jumpTestId },
          ])}
        />
      </div>
      {sections.map(section => (
        <div
          key={section.id}
          id={section.id}
          className="scroll-mt-44"
          style={offsets ? { scrollMarginTop: offsets.scrollMargin } : undefined}
        >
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
