'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { loadFindingDecisions, type FindingDecision } from '@/lib/checks/finding-decisions';
import { Button } from '@/components/ui/Button';
import { scriptSummary } from '@/lib/day/scene-scripts';
import {
  scriptSceneLabel,
  type ParsedScript,
  type ScriptElement,
  type ScriptScene,
} from '@/lib/script/parse';
import {
  locationChoice,
  resolvePlaces,
  resolveSpeakers,
  type ScriptCastMember,
  type ScriptPlaceChoice,
} from '@/lib/day/script-cast';
import { sharedLocations, type LocationRecord } from '@/lib/location/records';
import { useCastIds } from '@/components/location/useLocations';
import type { SavedScript } from '@/lib/day/scene-scripts';
import { partDisplayName, recurringScriptParts } from '@/lib/day/script-new-cast';
import { castPickerOrder, isSupportingCast } from '@/lib/character/role';

export const NO_DECISIONS: FindingDecision[] = [];
let decisionsCache: { key: string; value: FindingDecision[] } | null = null;
/** The stored decisions, the same array while they are unchanged (useSyncExternalStore). */
export function decisionsSnapshot(): FindingDecision[] {
  const value = loadFindingDecisions();
  const key = JSON.stringify(value);
  if (decisionsCache?.key !== key) decisionsCache = { key, value };
  return decisionsCache.value;
}

export const PLACE_LABELS: Record<'home' | 'work' | 'elsewhere', string> = {
  home: 'At home',
  work: 'At work',
  elsewhere: 'Somewhere else (as written)',
};

/**
 * Who's who and where (M3 S3): speaking parts to Cast members, places to home / work or a
 * location record (M8 T2).
 */
export function NamesAndPlaces({
  script,
  parsed,
  cast,
  locations,
  onCast,
  onPlace,
  onMakeCast,
  casting,
}: {
  locations: readonly LocationRecord[];
  script: SavedScript;
  parsed: ParsedScript;
  cast: readonly ScriptCastMember[];
  onCast: (speaker: string, castId: string | null | undefined) => void;
  onPlace: (place: string, choice: ScriptPlaceChoice | undefined) => void;
  /** Make recurring parts Cast members (script-new-cast.ts); absent without the LLM. */
  onMakeCast?: (speakers: string[]) => void;
  /** What making them is doing now ("Casting Tommy…"). */
  casting?: string | null;
}) {
  const speakers = resolveSpeakers(
    parsed.scenes.flatMap(scene => scene.speakers),
    cast,
    script.castMap
  );
  const places = resolvePlaces(
    parsed.scenes.map(scene => scene.place).filter(Boolean),
    script.placeMap,
    locations
  );
  // The choices: the leads, then this script's supporting parts (Cast brief item 5); a part's
  // own pick is always listed.
  const pickable = (picked: string | null | undefined) =>
    castPickerOrder(cast, {
      scriptId: script.id,
      leadId: script.castId,
      scripts: [script],
      keepIds: [picked],
    });
  // The Locations offered: a Cast member's own home and workplace are not (Cast item 4); the one a
  // place is already set to stays.
  const castIds = useCastIds();
  const listedFor = (keepId?: string) => sharedLocations(locations, castIds, keepId);
  const nameOf = (id: string | null | undefined) =>
    id === null ? 'Not in the Cast' : (cast.find(member => member.id === id)?.name ?? '');
  const recurring = onMakeCast ? recurringScriptParts(parsed, speakers) : [];
  // Film's Cast card on a script's row opens it here (/script?script=<id>#whos-who, Film item 3):
  // the section draws after the page has loaded, so the browser's own jump to it has passed.
  const whosWho = useRef<HTMLDivElement | null>(null);
  const hasSpeakers = speakers.length > 0;
  useEffect(() => {
    if (!hasSpeakers || window.location.hash !== '#whos-who') return;
    whosWho.current?.scrollIntoView({ block: 'start' });
  }, [hasSpeakers]);
  if (!speakers.length && !places.length) return null;
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {speakers.length ? (
        <div id="whos-who" ref={whosWho} className="scroll-mt-20" data-testid="script-speakers">
          <h4 className="type-caption mb-1 font-medium">Who&apos;s who</h4>
          {recurring.length || casting ? (
            <div
              className="type-caption mb-2 space-y-1 text-[var(--text-secondary)]"
              data-testid="script-recurring"
            >
              {recurring.length ? (
                <p>
                  Not in the Cast, and they come back:{' '}
                  {recurring
                    .map(part => `${partDisplayName(part.speaker)} (${part.lines} lines)`)
                    .join(', ')}
                  . Their shots show {cast.length ? 'the lead' : 'nobody'} in their place until they
                  have a face.
                </p>
              ) : null}
              <Button
                size="sm"
                variant="secondary"
                disabled={Boolean(casting) || !recurring.length}
                data-testid="script-make-cast"
                title="Your LLM reads their lines and casts them (sex, age, build, hair); each is made a Cast member, their plate is rendered, and the part is theirs. Never a child or a numbered extra."
                onClick={() => onMakeCast?.(recurring.map(part => part.speaker))}
              >
                {casting ??
                  `Make ${recurring.length === 1 ? partDisplayName(recurring[0]!.speaker) : `these ${recurring.length}`} Cast`}
              </Button>
            </div>
          ) : null}
          <ul className="space-y-1">
            {speakers.map(part => (
              <li
                key={part.speaker}
                className="flex flex-wrap items-center gap-2 text-sm"
                data-testid={`script-speaker-${part.speaker}`}
                data-status={part.status}
              >
                <span className="min-w-[6rem] font-medium">{part.speaker}</span>
                <select
                  aria-label={`Who plays ${part.speaker}`}
                  className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-base)] px-1 py-0.5 text-sm"
                  value={part.castId === null ? 'none' : (part.castId ?? '')}
                  onChange={event => {
                    const value = event.target.value;
                    onCast(part.speaker, value === 'none' ? null : value || undefined);
                  }}
                >
                  <option value="">Not known yet</option>
                  {pickable(part.castId).map(member => (
                    <option key={member.id} value={member.id}>
                      {isSupportingCast(member) ? `${member.name} (supporting)` : member.name}
                    </option>
                  ))}
                  <option value="none">Not in the Cast</option>
                </select>
                {part.status === 'suggested' ? (
                  <>
                    <span className="type-caption text-[var(--text-muted)]">
                      matched by {part.how} — confirm?
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      data-testid={`script-speaker-confirm-${part.speaker}`}
                      onClick={() => onCast(part.speaker, part.castId)}
                    >
                      Confirm
                    </Button>
                  </>
                ) : part.status === 'unknown' ? (
                  <span className="type-caption ui-status-danger">unknown</span>
                ) : (
                  <span className="type-caption text-[var(--text-muted)]">
                    {nameOf(part.castId)}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {places.length ? (
        <div data-testid="script-places">
          <h4 className="type-caption mb-1 font-medium">Where</h4>
          <ul className="space-y-1">
            {places.map(place => (
              <li
                key={place.place}
                className="flex flex-wrap items-center gap-2 text-sm"
                data-testid={`script-place-${place.place}`}
                data-status={place.status}
                data-choice={place.choice}
              >
                <span className="min-w-[6rem] font-medium">{place.place}</span>
                <select
                  aria-label={`Where ${place.place} is`}
                  className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-base)] px-1 py-0.5 text-sm"
                  value={place.choice}
                  onChange={event => onPlace(place.place, event.target.value as ScriptPlaceChoice)}
                >
                  {(Object.keys(PLACE_LABELS) as Array<keyof typeof PLACE_LABELS>).map(choice => (
                    <option key={choice} value={choice}>
                      {PLACE_LABELS[choice]}
                    </option>
                  ))}
                  {listedFor(place.locationId).length ? (
                    <optgroup label="Locations">
                      {listedFor(place.locationId).map(location => (
                        <option key={location.id} value={locationChoice(location.id)}>
                          {location.name}
                        </option>
                      ))}
                    </optgroup>
                  ) : null}
                </select>
                <span className="type-caption text-[var(--text-muted)]">
                  {place.status === 'suggested'
                    ? place.locationId
                      ? 'matched by name'
                      : 'as Castcut reads it'
                    : 'set by you'}
                  {place.room ? ` · ${place.room}` : ''}
                </span>
                {place.status === 'confirmed' ? (
                  <Button size="sm" variant="ghost" onClick={() => onPlace(place.place, undefined)}>
                    Reset
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

export function Element({ element }: { element: ScriptElement }) {
  const lines = element.text.split('\n');
  const body = lines.map((line, index) => (
    <span key={index}>
      {index ? <br /> : null}
      {line}
    </span>
  ));
  switch (element.kind) {
    case 'character':
      return <p className="mt-2 pl-[30%] font-medium uppercase">{element.text}</p>;
    case 'dialogue':
      return <p className="pl-[15%] pr-[15%]">{body}</p>;
    case 'parenthetical':
      return <p className="pl-[22%] italic text-[var(--text-muted)]">{element.text}</p>;
    case 'transition':
      return <p className="mt-2 text-right uppercase">{element.text}</p>;
    case 'centered':
      return <p className="mt-2 text-center">{element.text}</p>;
    case 'lyric':
      return <p className="pl-[15%] italic">{body}</p>;
    case 'note':
      return (
        <p className="mt-2 rounded bg-[var(--bg-muted)] px-2 py-1 type-caption text-[var(--text-muted)]">
          Note: {element.text}
        </p>
      );
    case 'section':
    case 'synopsis':
      return <p className="mt-2 type-caption text-[var(--text-muted)]">{element.text}</p>;
    case 'page-break':
      return <hr className="my-2 border-[var(--border-subtle)]" />;
    default:
      return <p className="mt-2">{body}</p>;
  }
}

export function SceneReading({
  scene,
  index,
  meta,
  children,
}: {
  scene: ScriptScene;
  index: number;
  /** A short status after the heading (an open script's coverage). */
  meta?: string;
  children?: ReactNode;
}) {
  const label = scriptSceneLabel(scene, index);
  // Its text and shots only while it is open (M6 V7): a feature script's 60 scenes, all drawn
  // though folded, put about 10,000 elements on the page and slowed every frame.
  const [open, setOpen] = useState(false);
  return (
    <details
      className="min-w-0 break-words rounded-[var(--radius-sm)] border border-[var(--border-subtle)] px-2 py-1"
      data-testid={`script-scene-${scene.id}`}
      onToggle={event => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer text-sm">
        <span className="font-medium">
          {scene.number ? `${scene.number}. ` : ''}
          {label}
        </span>
        <span className="type-caption ml-2 text-[var(--text-muted)]">
          {[
            scene.setting,
            scene.dayPart,
            scene.speakers.length ? scene.speakers.join(', ') : '',
            `lines ${scene.from}–${scene.to}`,
            meta,
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </summary>
      {open ? (
        <>
          <div className="mt-1 font-mono text-xs leading-relaxed">
            {scene.elements.map((element, at) => (
              <Element key={at} element={element} />
            ))}
          </div>
          {children}
        </>
      ) : null}
    </details>
  );
}

export function Reading({
  parsed,
  shotsFor,
  metaFor,
}: {
  parsed: ParsedScript;
  metaFor?: (scene: ScriptScene) => string;
  /** An open script's shot list under each scene (S4). */
  shotsFor?: (scene: ScriptScene, index: number) => ReactNode;
}) {
  return (
    <div className="space-y-2">
      {parsed.issues.length ? (
        <ul className="space-y-1" data-testid="script-issues">
          {parsed.issues.map((issue, at) => (
            <li key={at} className="type-caption ui-status-danger">
              Line {issue.line}: {issue.reason}
            </li>
          ))}
        </ul>
      ) : null}
      <p className="type-caption text-[var(--text-muted)]" data-testid="script-summary">
        {scriptSummary(parsed)}
      </p>
      <div className="space-y-1">
        {parsed.scenes.map((scene, index) => (
          <SceneReading
            // Two scenes can share an id ("KITCHEN" twice and "KITCHEN 2").
            key={`${scene.id}~${parsed.scenes.slice(0, index).filter(one => one.id === scene.id).length}`}
            scene={scene}
            index={index}
            meta={metaFor?.(scene)}
          >
            {shotsFor?.(scene, index)}
          </SceneReading>
        ))}
      </div>
    </div>
  );
}
