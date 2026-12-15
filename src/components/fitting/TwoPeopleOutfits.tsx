'use client';

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import {
  getCharactersSnapshot,
  getServerCharactersSnapshot,
  subscribeCharacters,
  type CharacterRecord,
} from '@/lib/character/os';
import type { SavedScene } from '@/lib/day/scenes';
import type { DayDressPlateEntry } from '@/lib/day/dress-plate-cache';
import { loadDressPlates, subscribeDressPlates } from '@/lib/day/dress-plate-store';
import {
  runTwoPersonShots,
  shotLeadOutfit,
  twoPeopleOutfitNotes,
  twoPeoplePerson,
  type TwoPeoplePerson,
} from '@/lib/fitting/two-people';
import { fetchClothingLabels, humanizeClothingId } from '@/lib/wardrobe/clothing-catalog-client';

/**
 * Before a run of two-person shots (Outfit brief item 6): both people's dressed plates side by
 * side, what each wears, and advice when the two outfits nearly match or one person is a single
 * colour head to toe (fitting/two-people.ts). Advice only: it never blocks or changes the run.
 * A person with no dressed plate says so; nothing stands in for one. Folded on the phone.
 */
export default function TwoPeopleOutfits({
  lead,
  partner,
  leadShot,
  shots,
  folded = false,
  testId = 'two-people-outfits',
}: {
  lead: CharacterRecord;
  partner: CharacterRecord;
  /** What the shot itself dresses the lead in (else the lead's kept outfit from Outfit). */
  leadShot?: ReturnType<typeof shotLeadOutfit>;
  /** How many two-person shots the run has with this partner (unset: not said). */
  shots?: number;
  folded?: boolean;
  testId?: string;
}) {
  const json = useSyncExternalStore(
    subscribeDressPlates,
    () => JSON.stringify(loadDressPlates()),
    () => '[]'
  );
  const entries = useMemo(() => JSON.parse(json) as DayDressPlateEntry[], [json]);
  // Kit names, as the catalog has them (the id read as words until they load).
  const [labels, setLabels] = useState<ReadonlyMap<string, string | null>>(new Map());
  const label = (kitId: string) => labels.get(kitId) || humanizeClothingId(kitId);
  const people = [
    twoPeoplePerson({ character: lead, shot: leadShot ?? null, entries, kitLabel: label }),
    twoPeoplePerson({ character: partner, entries, kitLabel: label }),
  ] as const;
  const kitIds = people
    .map(person => person.outfit.kitId)
    .filter((id): id is string => Boolean(id))
    .join(',');
  useEffect(() => {
    if (!kitIds) return;
    let stopped = false;
    void fetchClothingLabels(kitIds.split(',')).then(found => {
      if (!stopped) setLabels(found);
    });
    return () => {
      stopped = true;
    };
  }, [kitIds]);
  const notes = twoPeopleOutfitNotes(
    { name: people[0].name, outfit: people[0].outfit },
    { name: people[1].name, outfit: people[1].outfit }
  );
  return (
    <details
      className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] px-2 py-1.5"
      open={!folded}
      data-testid={testId}
      data-notes={notes.length}
    >
      <summary
        className="type-caption cursor-pointer font-medium text-[var(--text-secondary)]"
        data-testid={`${testId}-summary`}
      >
        Who wears what: {people[0].name} and {people[1].name}
        {shots ? ` · ${shots} two-person shot${shots === 1 ? '' : 's'}` : ''}
        {notes.length ? ` · ${notes.length} note${notes.length === 1 ? '' : 's'}` : ''}
      </summary>
      <div className="mt-1.5 grid grid-cols-2 gap-2">
        <PersonPlate person={people[0]} role="lead" testId={`${testId}-lead`} />
        <PersonPlate person={people[1]} role="partner" testId={`${testId}-partner`} />
      </div>
      {notes.length ? (
        <ul className="mt-1.5 space-y-0.5" data-testid={`${testId}-notes`}>
          {notes.map(note => (
            <li
              key={`${note.kind}-${note.who ?? ''}`}
              className="type-caption ui-status-warning"
              role="note"
              data-kind={note.kind}
              data-testid={`${testId}-note`}
            >
              {note.text}
            </li>
          ))}
        </ul>
      ) : null}
      <p className="mt-1 type-caption text-[var(--text-muted)]">
        {notes.length ? 'Advice only: the run starts the same either way. ' : ''}
        Read from the kept outfits’ names and shoes, not from the pictures.
      </p>
    </details>
  );
}

function PersonPlate({
  person,
  role,
  testId,
}: {
  person: TwoPeoplePerson;
  role: 'lead' | 'partner';
  testId: string;
}) {
  const dressHref = `/fitting?character=${encodeURIComponent(person.id)}`;
  return (
    <figure
      className="min-w-0 space-y-1"
      data-testid={testId}
      data-plate={person.plate ? 'yes' : 'no'}
      data-from={person.from}
    >
      {person.plate ? (
        // eslint-disable-next-line @next/next/no-img-element -- ComfyUI proxy URL
        <img
          src={person.plate.url}
          alt={`${person.name}'s dressed plate`}
          className="aspect-[3/4] w-full max-w-40 rounded-lg border border-[var(--border-subtle)] bg-white object-cover object-top"
          data-testid={`${testId}-plate`}
        />
      ) : (
        <div
          className="type-caption flex aspect-[3/4] w-full max-w-40 items-center justify-center rounded-lg border border-dashed border-[var(--border-subtle)] p-2 text-center text-[var(--text-muted)]"
          data-testid={`${testId}-no-plate`}
        >
          No dressed plate yet
        </div>
      )}
      <figcaption className="type-caption min-w-0">
        <span className="block font-medium">{person.name}</span>
        <span className="block text-[var(--text-muted)]" data-testid={`${testId}-words`}>
          {person.from === 'none'
            ? role === 'lead'
              ? 'No outfit picked yet: each scene picks one when the run starts.'
              : `No kept outfit: each still dresses ${person.name} anew.`
            : `${person.words}${person.from === 'shot' ? ' (picked for these shots)' : ' (kept in Outfit)'}`}
        </span>
        {person.from !== 'none' && !person.plate ? (
          <span className="block text-[var(--text-muted)]">
            {role === 'lead'
              ? 'The first still in this outfit dresses the plate first.'
              : `Two-person stills describe ${person.name}’s outfit in words.`}
          </span>
        ) : null}
        {role === 'partner' && (person.from === 'none' || !person.plate) ? (
          <Link className="ui-text-link" href={dressHref}>
            Dress {person.name} in Outfit
          </Link>
        ) : null}
      </figcaption>
    </figure>
  );
}

/** At most this many partners get a pair each (a film has one partner a script, mostly). */
const RUN_PAIRS_MAX = 3;

/**
 * A run's pairs, before it starts: one per Cast partner its two-person shots show, the lead in
 * what the first of those shots gives them. Nothing for a run with no Cast partner in frame.
 */
export function RunTwoPeopleOutfits({
  run,
  scenes,
  folded,
}: {
  run: { castId: string; items: ReadonlyArray<{ sceneId: string; include: boolean }> };
  scenes: readonly SavedScene[];
  folded?: boolean;
}) {
  const characters = useSyncExternalStore(
    subscribeCharacters,
    getCharactersSnapshot,
    getServerCharactersSnapshot
  );
  const byId = new Map(characters.map(character => [character.id, character]));
  const lead = byId.get(run.castId);
  if (!lead) return null;
  const shots = runTwoPersonShots(run, scenes, id => id !== lead.id && byId.has(id));
  const partners = [...new Set(shots.map(shot => shot.partnerId))].slice(0, RUN_PAIRS_MAX);
  if (!partners.length) return null;
  return (
    <div className="space-y-1.5" data-testid="run-two-people">
      {partners.map(partnerId => {
        const mine = shots.filter(shot => shot.partnerId === partnerId);
        const first = scenes.find(scene => scene.id === mine[0]!.sceneId);
        return (
          <TwoPeopleOutfits
            key={partnerId}
            lead={lead}
            partner={byId.get(partnerId)!}
            leadShot={first ? shotLeadOutfit(first) : null}
            shots={mine.length}
            {...(folded ? { folded } : {})}
          />
        );
      })}
    </div>
  );
}

/**
 * Short's pair, before Render the short: the lead in the short's outfit (a clothing photo, else
 * the kit set for every moment; else what Outfit kept) beside the Cast partner of its two-person
 * moments. Nothing when the moments are solo or the partner is an invented stranger.
 */
export function CastPairOutfits({
  leadId,
  partnerId,
  leadShot,
  folded,
}: {
  leadId: string;
  partnerId: string;
  leadShot?: ReturnType<typeof shotLeadOutfit>;
  folded?: boolean;
}) {
  const characters = useSyncExternalStore(
    subscribeCharacters,
    getCharactersSnapshot,
    getServerCharactersSnapshot
  );
  const lead = characters.find(character => character.id === leadId);
  const partner =
    partnerId !== leadId ? characters.find(character => character.id === partnerId) : undefined;
  if (!lead || !partner) return null;
  return (
    <TwoPeopleOutfits
      lead={lead}
      partner={partner}
      leadShot={leadShot ?? null}
      testId="short-two-people"
      {...(folded ? { folded } : {})}
    />
  );
}
