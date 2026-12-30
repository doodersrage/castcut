'use client';

import { useState } from 'react';
import dynamic from 'next/dynamic';
import { Button } from '@/components/ui/Button';
import { CardAction, StepButton } from '@/components/ui/clickables';
import type { ImageLightboxState } from '@/components/ui/ImageLightbox';
import { ToolSection } from '@/components/ui/ToolPageShell';
import { followLookOutfitInSessions } from '@/lib/cast/plate-switch';
import {
  backfillCastWardrobe,
  normalizeCastWardrobe,
  wearOutfitAgain,
  wornOutfitKey,
} from '@/lib/cast/wardrobe';
import { activeLook, getCharacter, type CharacterRecord } from '@/lib/character/os';
import { dayPartnerNoun } from '@/lib/day/partner';
import type { ComfyGalleryEntry } from '@/lib/gallery/comfyui-gallery-entry';
import {
  galleryEntryPrimaryThumbUrl,
  galleryEntryPrimaryViewUrl,
} from '@/lib/gallery/comfyui-gallery';

const ImageLightbox = dynamic(() => import('@/components/ui/ImageLightbox'), { ssr: false });
const OutfitTurnSheet = dynamic(() => import('@/components/character/OutfitTurnSheet'), {
  ssr: false,
});
const OutfitRunwayButton = dynamic(() => import('@/components/character/OutfitRunwayButton'), {
  ssr: false,
});

function when(at: number): string {
  return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/**
 * Cast home → Wardrobe (cast-wardrobe.ts): every outfit a Day still was made in, newest first,
 * with a still to know it by. Wear again makes it the current look's outfit — Outfit, Day and
 * Story follow, as on a look switch.
 */
export default function CastWardrobeSection({
  character,
  entries,
  onUpdated,
}: {
  character: CharacterRecord;
  entries: ReadonlyArray<ComfyGalleryEntry>;
  onUpdated?: (character: CharacterRecord) => void;
}) {
  const [note, setNote] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<ImageLightboxState | null>(null);
  const [turn, setTurn] = useState<{ clipUrl: string; title: string } | null>(null);
  const wardrobe = normalizeCastWardrobe(character.wardrobe) ?? [];
  const hasDayStills = entries.some(
    entry => entry.characterId === character.id && entry.tool === 'image-prompt'
  );
  if (!wardrobe.length && !hasDayStills) return null;
  const findEarlier = () => {
    const count = backfillCastWardrobe(character.id, entries);
    const next = getCharacter(character.id);
    if (next) onUpdated?.(next);
    setNote(
      count
        ? `${count} outfit${count === 1 ? '' : 's'} in the wardrobe. Outfits that were only described come back as words.`
        : 'No earlier outfits found in this Cast’s Short stills.'
    );
  };
  const currentKey =
    wornOutfitKey(activeLook(character).keptOutfit ?? {}) ||
    activeLook(character).lockedWardrobeId ||
    '';
  /** The full-size picture of an outfit (the lightbox), else its thumbnail. */
  const fullFor = (promptIds: string[]) => {
    for (const id of promptIds) {
      const entry = entries.find(item => item.promptId === id);
      const url = entry
        ? galleryEntryPrimaryViewUrl(entry) || galleryEntryPrimaryThumbUrl(entry)
        : null;
      if (url) return url;
    }
    return null;
  };
  const openOutfit = (key: string) => {
    const shown = wardrobe.flatMap(item => {
      const url = fullFor(item.promptIds) ?? item.pictureUrl ?? null;
      return url ? [{ key: item.key, url }] : [];
    });
    setLightbox({
      images: shown.map(item => item.url),
      index: Math.max(
        0,
        shown.findIndex(item => item.key === key)
      ),
      title: `${character.name} · wardrobe`,
    });
  };

  const thumbFor = (promptIds: string[]) => {
    for (const id of promptIds) {
      const entry = entries.find(item => item.promptId === id);
      const url = entry ? galleryEntryPrimaryThumbUrl(entry) : null;
      if (url) return url;
    }
    return null;
  };

  return (
    <ToolSection
      title="Wardrobe"
      description={`What ${character.name} has worn in Short, newest first. Wear again puts an outfit back on the current look — Outfit, Short and Story follow.`}
      data-testid="cast-wardrobe-section"
    >
      {note ? <p className="type-caption mb-2 text-[var(--text-secondary)]">{note}</p> : null}
      {hasDayStills ? (
        <Button
          size="sm"
          variant="ghost"
          className="mb-2"
          data-testid="cast-wardrobe-backfill"
          onClick={findEarlier}
        >
          Find earlier outfits
        </Button>
      ) : null}
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
        {wardrobe.map(item => {
          const thumb = thumbFor(item.promptIds) ?? item.pictureUrl ?? null;
          const current = item.key === currentKey;
          return (
            <li
              key={item.key}
              className="space-y-1.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] p-2"
              data-testid={`cast-wardrobe-${item.key}`}
            >
              {thumb ? (
                <Button
                  variant="plain"
                  type="button"
                  className="block w-full cursor-zoom-in rounded-[var(--radius-sm)] border-0 bg-transparent p-0 transition hover:brightness-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-ring)]"
                  aria-label={`Open ${item.label} full size`}
                  title="View larger"
                  data-testid={`cast-wardrobe-${item.key}-open`}
                  onClick={() => openOutfit(item.key)}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element -- ComfyUI / gallery thumbs */}
                  <img
                    src={thumb}
                    alt={item.label}
                    loading="lazy"
                    className="aspect-[3/4] w-full rounded-[var(--radius-sm)] object-cover"
                  />
                </Button>
              ) : (
                <div className="flex aspect-[3/4] w-full items-center justify-center rounded-[var(--radius-sm)] bg-[var(--bg-subtle)] type-caption text-[var(--text-muted)]">
                  No still kept
                </div>
              )}
              {item.runwayUrl ? (
                <video
                  src={item.runwayUrl}
                  className="aspect-[3/4] w-full rounded-[var(--radius-sm)] bg-black object-cover"
                  controls
                  loop
                  muted
                  playsInline
                  preload="metadata"
                  data-testid={`cast-wardrobe-${item.key}-runway-video`}
                />
              ) : null}
              {item.runwayUrl ? (
                <button
                  type="button"
                  className="ui-text-link type-caption"
                  data-testid={`cast-wardrobe-${item.key}-turn`}
                  title="Drag to turn them around — every angle is a frame of the runway clip"
                  onClick={() => setTurn({ clipUrl: item.runwayUrl!, title: item.label })}
                >
                  Turn around
                </button>
              ) : null}
              <p className="truncate text-sm text-[var(--text-primary)]" title={item.label}>
                {item.label}
              </p>
              {fullFor(item.promptIds) || item.pictureUrl ? (
                <OutfitRunwayButton
                  character={character}
                  outfitKey={item.key}
                  imageUrl={fullFor(item.promptIds) || item.pictureUrl!}
                  man={dayPartnerNoun(character) === 'man'}
                  onDone={next => onUpdated?.(next)}
                  onStatus={setNote}
                />
              ) : null}
              <p className="type-caption text-[var(--text-muted)]">
                {item.outfit.footwear ? `${item.outfit.footwear} · ` : ''}
                last {when(item.lastAt)}
                {item.count > 1 ? ` · ${item.count} shorts` : ''}
              </p>
              {current ? (
                <CardAction label="Wearing now" disabledReason="Already wearing this outfit." />
              ) : (
                <StepButton
                  size="sm"
                  onClick={() => {
                    const result = wearOutfitAgain(character.id, item.key);
                    if (!result) return;
                    followLookOutfitInSessions(
                      character.id,
                      result.previous,
                      activeLook(result.character).keptOutfit,
                      { record: result.character }
                    );
                    onUpdated?.(result.character);
                    setNote(`${item.label} is ${character.name}'s outfit again.`);
                  }}
                >
                  Wear again
                </StepButton>
              )}
            </li>
          );
        })}
      </ul>
      {turn ? (
        <OutfitTurnSheet
          open
          onClose={() => setTurn(null)}
          clipUrl={turn.clipUrl}
          title={turn.title}
        />
      ) : null}
      {lightbox ? (
        <ImageLightbox
          state={lightbox}
          onClose={() => setLightbox(null)}
          onIndexChange={index =>
            setLightbox(current => (current ? { ...current, index } : current))
          }
        />
      ) : null}
    </ToolSection>
  );
}
