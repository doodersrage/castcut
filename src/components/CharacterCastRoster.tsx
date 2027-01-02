'use client';

import ActionMenu, {
  ACTION_MENU_DANGER_ITEM_CLASS,
  ACTION_MENU_ITEM_CLASS,
} from '@/components/ui/ActionMenu';
import { castPlateThumbUrl } from '@/lib/character/plate-thumb';
import { useCastDressedThumbs } from '@/hooks/useCastDressedThumb';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/Button';
import { Tabs } from '@/components/ui/clickables';
import { EmptyState } from '@/components/ui/ViewState';
import { CastImportButton } from '@/components/cast/CastTransferControls';
import CastStillSection from '@/components/character/CastStillSection';
import { ToolLayout } from '@/components/ui/ToolPageShell';
import { whenBrowserStorageReady } from '@/lib/storage/browser-storage';
import { notePersonPickedCast } from '@/lib/storage/linked-cast';
import {
  applyCharacterRecord,
  characterHomeHref,
  getCharactersSnapshot,
  getServerCharactersSnapshot,
  looksOf,
  loraTriggerFromCharacter,
  subscribeCharacters,
  type CharacterRecord,
} from '@/lib/character/os';
import { migrateCharactersFromLegacy } from '@/lib/play/cast';
import { upsertCharacter } from '@/lib/character/os';
import {
  asLead,
  castGridShows,
  castSourceScriptOf,
  isSupportingCast,
  type CastFilmScope,
  type CastGridView,
} from '@/lib/character/role';
import { loadSceneScriptStore } from '@/lib/day/scene-script-store-client';
import { NEW_CAST_MEMBER_HREF, putDownActiveCast } from '@/lib/play/command-actions';
import { castRosterReadinessLine } from '@/lib/cast/home-status';
import { playCampaignHref, rosterFilmLead } from '@/lib/play/campaign';
import {
  listSavedIdentityBundles,
  loadSettingsCache,
  saveSharedSettings,
  SETTINGS_CACHE_UPDATED_EVENT,
} from '@/lib/settings/cache';
import { roleplaySessionsForCharacterSync } from '@/lib/story/roleplay-library';
import { confirmLoss } from '@/components/ui/confirm-loss';
import { undoNotice } from '@/lib/app/undo-notice';
import { castRemoveQuestion, castRemoveUndoText } from '@/lib/character/cast-loss';
import {
  castRemoveQuestionFor,
  forgetCastWithStorySession,
  restoreCastWithStorySession,
} from '@/lib/character/cast-remove';
import { TextInput } from '@/components/ui/Field';
import { BROWSER_STORAGE_HEALTH_EVENT } from '@/lib/storage/browser-storage';
import {
  COMFYUI_GALLERY_UPDATED_EVENT,
  getGalleryCache,
  initGalleryStore,
} from '@/lib/gallery/comfyui-gallery';

const EMPTY_GALLERY: ReturnType<typeof getGalleryCache> = [];

function subscribeGallery(onChange: () => void): () => void {
  window.addEventListener(COMFYUI_GALLERY_UPDATED_EVENT, onChange);
  window.addEventListener(BROWSER_STORAGE_HEALTH_EVENT, onChange);
  return () => {
    window.removeEventListener(COMFYUI_GALLERY_UPDATED_EVENT, onChange);
    window.removeEventListener(BROWSER_STORAGE_HEALTH_EVENT, onChange);
  };
}

function applyCharacter(character: CharacterRecord) {
  notePersonPickedCast();
  saveSharedSettings({
    ...loadSettingsCache().shared,
    ...applyCharacterRecord(character),
  });
}

export default function CharacterCastRoster() {
  const router = useRouter();
  const [detailsId, setDetailsId] = useState<string | null>(null);
  // Plates whose file is gone (deleted media, another machine's copy) — shown as "No plate".
  const [missingPlates, setMissingPlates] = useState<ReadonlySet<string>>(() => new Set());
  // Her dressed (a dress plate's) picture on the card; a broken one falls back to the plate.
  const [missingDressed, setMissingDressed] = useState<Set<string>>(() => new Set());
  const [activeCharacterId, setActiveCharacterId] = useState('');
  const characters = useSyncExternalStore(
    subscribeCharacters,
    getCharactersSnapshot,
    getServerCharactersSnapshot
  );

  useEffect(() => {
    let cancelled = false;
    const readActive = () =>
      setActiveCharacterId(loadSettingsCache().shared.activeCharacterId || '');
    void whenBrowserStorageReady().then(() => {
      if (cancelled) {
        return;
      }
      migrateCharactersFromLegacy({
        bundles: listSavedIdentityBundles(),
        roleplaySessions: roleplaySessionsForCharacterSync(),
      });
      readActive();
    });
    window.addEventListener(SETTINGS_CACHE_UPDATED_EVENT, readActive);
    return () => {
      cancelled = true;
      window.removeEventListener(SETTINGS_CACHE_UPDATED_EVENT, readActive);
    };
  }, []);

  const filmLead = rosterFilmLead(characters, activeCharacterId);

  // Leads and supporting parts (Cast brief item 5): the grid shows the leads; supporting parts
  // (made from a script's Who's who) and the film's people are a filter away. A record with no
  // role is a lead, so nobody made before roles leaves the grid.
  const [pickedView, setView] = useState<CastGridView>('leads');
  // The film open on Film: the active Cast's (a supporting part's: the lead its script is for),
  // with its scripts' Who's who. None picked on Film: no film is open, so "In this film" is greyed.
  const onFilm = activeCharacterId
    ? characters.find(entry => entry.id === activeCharacterId)
    : undefined;
  const filmLeadId = isSupportingCast(onFilm) ? castSourceScriptOf(onFilm)?.castId : onFilm?.id;
  // With no film open, "In this film" is greyed: a view picked before the film went shows the leads.
  const view: CastGridView = pickedView === 'film' && !filmLeadId ? 'leads' : pickedView;
  const filmScope = useMemo<CastFilmScope>(
    () => ({ leadId: filmLeadId, scripts: loadSceneScriptStore().scripts }),
    // The scripts are read again when the Cast changes (a part made Cast changes both).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [filmLeadId, characters]
  );
  const viewCounts = useMemo(() => {
    const count = (of: CastGridView) =>
      characters.filter(character => castGridShows(character, of, filmScope)).length;
    return { leads: count('leads'), supporting: count('supporting'), film: count('film') };
  }, [characters, filmScope]);

  // Each Cast's films (a badge on the card) — from the Gallery, read once it's loaded.
  const gallery = useSyncExternalStore(subscribeGallery, getGalleryCache, () => EMPTY_GALLERY);
  useEffect(() => {
    void initGalleryStore();
  }, []);
  const filmCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const entry of gallery) {
      if (entry.derivedKind === 'film' && entry.status === 'completed' && entry.characterId) {
        counts.set(entry.characterId, (counts.get(entry.characterId) ?? 0) + 1);
      }
    }
    return counts;
  }, [gallery]);

  // Search and sort once the roster is more than a glance.
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<'recent' | 'name'>('recent');
  const searchable = characters.length > 4;
  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const inView = characters.filter(character => castGridShows(character, view, filmScope));
    const matching = needle
      ? inView.filter(character =>
          [character.name, character.descriptor].some(text => text?.toLowerCase().includes(needle))
        )
      : inView;
    return matching.sort((a, b) =>
      sort === 'name'
        ? (a.name ?? '').localeCompare(b.name ?? '')
        : (b.updatedAt ?? 0) - (a.updatedAt ?? 0)
    );
  }, [characters, query, sort, view, filmScope]);
  const dressedThumbs = useCastDressedThumbs(shown);
  // The search says how many the current tab holds ("Search 3 leads").
  const viewCount = viewCounts[view];
  const searchPlaceholder =
    view === 'supporting'
      ? `Search ${viewCount} supporting part${viewCount === 1 ? '' : 's'}`
      : view === 'film'
        ? `Search ${viewCount} ${viewCount === 1 ? 'person' : 'people'} in this film`
        : `Search ${viewCount} lead${viewCount === 1 ? '' : 's'}`;

  const forgetCharacter = async (id: string) => {
    const character = characters.find(entry => entry.id === id);
    const name = character?.name?.trim() || 'this character';
    const question = character
      ? castRemoveQuestionFor(character)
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
    const snapshot = forgetCastWithStorySession(id);
    if (snapshot) {
      undoNotice({
        text: castRemoveUndoText(name),
        undo: () => {
          restoreCastWithStorySession(snapshot);
        },
      });
    }
    if (detailsId === id) {
      setDetailsId(null);
    }
  };

  // "Make a lead": a supporting part joins the leads (its source script stays, as where they began).
  const makeLead = (id: string) => {
    const character = characters.find(entry => entry.id === id);
    if (!character || !isSupportingCast(character)) return;
    upsertCharacter(asLead(character));
  };

  // Film's create form shows while no Cast is picked: put the current one down and open it there.
  const startNewCharacter = () => {
    putDownActiveCast();
    router.push(NEW_CAST_MEMBER_HREF);
  };

  const applyAndStartFilm = (id: string) => {
    const character = characters.find(entry => entry.id === id);
    if (!character) {
      return;
    }
    applyCharacter(character);
    router.push(playCampaignHref(id));
  };

  const applyAndOpenHome = (id: string) => {
    const character = characters.find(entry => entry.id === id);
    if (!character) {
      return;
    }
    applyCharacter(character);
    router.push(characterHomeHref(id));
  };

  const applyAndTryOn = (id: string) => {
    const character = characters.find(entry => entry.id === id);
    if (!character) {
      return;
    }
    applyCharacter(character);
    router.push(`/fitting?character=${encodeURIComponent(id)}`);
  };

  const applyAndPlanDay = (id: string) => {
    const character = characters.find(entry => entry.id === id);
    if (!character) {
      return;
    }
    applyCharacter(character);
    router.push(`/day?character=${encodeURIComponent(id)}`);
  };

  const applyAndGenerate = (id: string) => {
    const character = characters.find(entry => entry.id === id);
    if (!character) {
      return;
    }
    applyCharacter(character);
    router.push('/character');
  };

  return (
    <ToolLayout
      accent="sky"
      width="full"
      title="Characters"
      description="Everyone you make films with."
      // The page's own actions in its header (they were a "Film loop" card and a "Cast files"
      // section of their own — 2026-11-05).
      headerActions={
        <div className="flex flex-wrap items-center gap-2">
          {filmLead ? (
            <Button
              size="sm"
              variant="primary"
              data-testid="cast-roster-start-film"
              onClick={() => applyAndStartFilm(filmLead.id)}
            >
              {`Start a film with ${filmLead.name?.trim() || 'this character'}`}
            </Button>
          ) : null}
          {characters.length > 0 ? (
            <Button
              size="sm"
              variant="secondary"
              data-testid="cast-roster-new-character"
              onClick={startNewCharacter}
            >
              New character
            </Button>
          ) : null}
          <CastImportButton />
        </div>
      }
    >
      {characters.length === 0 ? (
        <EmptyState
          icon="catalog"
          title="No characters yet"
          description="A Cast lead is the person your films follow. Create one on Film — or save one from Story."
          action={{ label: 'Create a Cast lead', href: '/play?new=1' }}
        />
      ) : (
        <section className="space-y-3" data-testid="cast-roster" aria-label="Roster">
          <Tabs
            size="sm"
            aria-label="Show"
            testId="cast-roster-views"
            value={view}
            onChange={setView}
            options={[
              {
                value: 'leads',
                label: 'Leads',
                count: viewCounts.leads,
                testId: 'cast-roster-view-leads',
              },
              {
                value: 'supporting',
                label: 'Supporting',
                count: viewCounts.supporting,
                testId: 'cast-roster-view-supporting',
              },
              {
                value: 'film',
                label: 'In this film',
                count: viewCounts.film,
                testId: 'cast-roster-view-film',
                disabledReason: filmLeadId ? null : 'Open a film on the Film page first.',
              },
            ]}
          />
          {searchable ? (
            <div className="flex flex-wrap items-center gap-2">
              <TextInput
                type="search"
                value={query}
                onChange={event => setQuery(event.target.value)}
                placeholder={searchPlaceholder}
                aria-label="Search characters"
                className="max-w-xs"
                data-testid="cast-roster-search"
              />
              <select
                className="ui-select h-9 w-auto"
                value={sort}
                aria-label="Sort characters"
                data-testid="cast-roster-sort"
                onChange={event => setSort(event.target.value === 'name' ? 'name' : 'recent')}
              >
                <option value="recent">Recently changed</option>
                <option value="name">Name</option>
              </select>
            </div>
          ) : null}
          <ul className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4">
            {shown.map(character => {
              const looks = looksOf(character);
              const trigger = loraTriggerFromCharacter(character);
              const detailsOpen = detailsId === character.id;
              const plateUrl = missingPlates.has(character.id)
                ? undefined
                : castPlateThumbUrl(character);
              const dressedUrl = missingDressed.has(character.id)
                ? ''
                : dressedThumbs.get(character.id) || '';
              const cardUrl = dressedUrl || plateUrl;
              const films = filmCounts.get(character.id) ?? 0;
              const readiness = castRosterReadinessLine({
                lookCount: looks.length,
                hasPlate: Boolean(plateUrl),
                trigger,
                loraCount: character.loraLibraryIds?.length ?? 0,
              });
              return (
                <li
                  key={character.id}
                  className="ui-card flex min-w-0 flex-col overflow-hidden"
                  data-testid={`cast-roster-card-${character.id}`}
                >
                  {/* The plate fills the card; a click opens their page. */}
                  <Button
                    variant="plain"
                    aria-label={`Open ${character.name}`}
                    className="relative block aspect-[3/4] w-full overflow-hidden bg-[var(--bg-muted)]"
                    onClick={() => applyAndOpenHome(character.id)}
                  >
                    {cardUrl ? (
                      <span
                        className="block h-full w-full"
                        data-testid={`cast-roster-plate-${character.id}`}
                        data-dressed={dressedUrl ? 'true' : undefined}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element -- cast plate preview */}
                        <img
                          src={cardUrl}
                          alt=""
                          className="h-full w-full object-cover object-top"
                          onError={() =>
                            dressedUrl
                              ? setMissingDressed(previous => new Set(previous).add(character.id))
                              : setMissingPlates(previous => new Set(previous).add(character.id))
                          }
                        />
                      </span>
                    ) : (
                      <span
                        className="flex h-full w-full flex-col items-center justify-center gap-1 border-b border-dashed border-[var(--border-subtle)] text-center"
                        data-testid={`cast-roster-no-plate-${character.id}`}
                      >
                        <span className="text-3xl font-semibold text-[var(--text-muted)]">
                          {(character.name?.trim() || '?').slice(0, 1).toUpperCase()}
                        </span>
                        <span className="type-caption text-[var(--tint-warning-text,var(--text-muted))]">
                          No plate
                        </span>
                      </span>
                    )}
                    {films ? (
                      <span
                        className="absolute bottom-1.5 left-1.5 rounded bg-black/65 px-1.5 py-0.5 text-[11px] text-white"
                        data-testid={`cast-roster-films-${character.id}`}
                      >
                        ▶ {films} {films === 1 ? 'film' : 'films'}
                      </span>
                    ) : null}
                    {character.id === activeCharacterId ? (
                      <span className="absolute right-1.5 top-1.5 rounded bg-[var(--accent)] px-1.5 py-0.5 text-[11px] font-medium text-white">
                        On Film
                      </span>
                    ) : null}
                  </Button>
                  <div className="min-w-0 flex-1 space-y-0.5 px-3 pt-2">
                    <p className="type-heading truncate">{character.name}</p>
                    {isSupportingCast(character) ? (
                      <p
                        // Wraps, never cut off: a long script name takes a second line.
                        className="type-caption break-words text-[var(--text-muted)]"
                        data-testid={`cast-roster-supporting-${character.id}`}
                      >
                        {castSourceScriptOf(character)?.name
                          ? `Supporting · from ${castSourceScriptOf(character)!.name}`
                          : 'Supporting'}
                      </p>
                    ) : null}
                    <p
                      className={
                        readiness.noPlate
                          ? 'type-caption truncate text-[var(--tint-warning-text,var(--text-muted))]'
                          : 'type-caption truncate text-[var(--text-muted)]'
                      }
                      data-testid={`cast-roster-readiness-${character.id}`}
                    >
                      {readiness.line}
                    </p>
                    {character.descriptor && !detailsOpen ? (
                      <p className="type-caption line-clamp-1" title={character.descriptor}>
                        {character.descriptor}
                      </p>
                    ) : null}
                  </div>
                  {detailsOpen ? (
                    <div
                      className="mx-3 mt-2 space-y-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-muted)]/40 px-3 py-2"
                      data-testid={`cast-roster-details-${character.id}`}
                    >
                      {character.descriptor ? (
                        <div>
                          <p className="type-overline text-[var(--text-muted)]">Look</p>
                          <p className="type-caption text-[var(--text-secondary)]">
                            {character.descriptor}
                          </p>
                        </div>
                      ) : null}
                      {character.hints?.trim() ? (
                        <div>
                          <p className="type-overline text-[var(--text-muted)]">Hints</p>
                          <p className="type-caption text-[var(--text-secondary)]">
                            {character.hints.trim()}
                          </p>
                        </div>
                      ) : null}
                      {character.bio?.personality?.trim() || character.bio?.look?.trim() ? (
                        <div>
                          <p className="type-overline text-[var(--text-muted)]">Story bio</p>
                          <p className="type-caption text-[var(--text-secondary)]">
                            {[character.bio?.look?.trim(), character.bio?.personality?.trim()]
                              .filter(Boolean)
                              .join(' · ')}
                          </p>
                        </div>
                      ) : null}
                      {character.lockedWardrobeId?.trim() ? (
                        <p className="type-caption text-[var(--text-muted)]">
                          Wardrobe lock · {character.lockedWardrobeId.trim()}
                        </p>
                      ) : null}
                      {!character.descriptor &&
                      !character.hints?.trim() &&
                      !character.bio?.personality?.trim() &&
                      !character.bio?.look?.trim() &&
                      !character.lockedWardrobeId?.trim() ? (
                        <p className="type-caption text-[var(--text-muted)]">
                          No identity notes yet — open home to add looks and plates.
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                  <div className="flex flex-wrap items-center gap-1.5 p-3 pt-2">
                    <Button
                      size="sm"
                      variant="primary"
                      data-testid={`cast-roster-open-home-${character.id}`}
                      onClick={() => applyAndOpenHome(character.id)}
                    >
                      Open
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      data-testid={`cast-roster-start-film-${character.id}`}
                      onClick={() => applyAndStartFilm(character.id)}
                    >
                      Start a film
                    </Button>
                    {/* One clear action plus the next step; the rest in a menu (7 buttons per
                        card read as clutter — UI review 2026-10-15). */}
                    {/* Portaled: the card clips (overflow-hidden for its plate), and the panel opening
                        under the card's bottom row was cut off whole — the ⋯ seemed to do nothing. */}
                    <ActionMenu
                      portal
                      label="⋯"
                      caret={false}
                      summaryAriaLabel={`More for ${character.name}`}
                      summaryClassName="ui-btn-ghost ui-btn-sm"
                      testId={`cast-roster-more-${character.id}`}
                    >
                      {isSupportingCast(character) ? (
                        <button
                          type="button"
                          className={ACTION_MENU_ITEM_CLASS}
                          data-testid={`cast-roster-make-lead-${character.id}`}
                          onClick={() => makeLead(character.id)}
                        >
                          Make a lead
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className={ACTION_MENU_ITEM_CLASS}
                        onClick={() => applyAndTryOn(character.id)}
                      >
                        Try on outfits
                      </button>
                      <button
                        type="button"
                        className={ACTION_MENU_ITEM_CLASS}
                        onClick={() => applyAndPlanDay(character.id)}
                      >
                        Open Short
                      </button>
                      <button
                        type="button"
                        className={ACTION_MENU_ITEM_CLASS}
                        onClick={() => applyAndGenerate(character.id)}
                      >
                        Generate a picture
                      </button>
                      <button
                        type="button"
                        className={ACTION_MENU_ITEM_CLASS}
                        data-testid={`cast-roster-details-toggle-${character.id}`}
                        aria-expanded={detailsOpen}
                        onClick={() =>
                          setDetailsId(current => (current === character.id ? null : character.id))
                        }
                      >
                        {detailsOpen ? 'Hide details' : 'Details'}
                      </button>
                      <button
                        type="button"
                        className={ACTION_MENU_DANGER_ITEM_CLASS}
                        onClick={() => forgetCharacter(character.id)}
                      >
                        Remove from cast…
                      </button>
                    </ActionMenu>
                  </div>
                </li>
              );
            })}
            <li>
              <Button
                variant="plain"
                className="flex aspect-[3/4] w-full flex-col items-center justify-center gap-1 rounded-[var(--radius-lg)] border-2 border-dashed border-[var(--border-default)] text-[var(--text-muted)] hover:border-[var(--accent-border)] hover:text-[var(--text-primary)]"
                data-testid="cast-roster-new-card"
                onClick={startNewCharacter}
              >
                <span aria-hidden className="text-3xl">
                  +
                </span>
                <span className="type-label">New character</span>
              </Button>
            </li>
          </ul>
          {shown.length === 0 ? (
            <p
              className="type-caption text-[var(--text-muted)]"
              data-testid="cast-roster-view-empty"
            >
              {query.trim()
                ? `No one here matches “${query}”.`
                : view === 'supporting'
                  ? 'No supporting parts yet. Who’s who on a script makes them (Make … Cast).'
                  : view === 'film'
                    ? 'No one in this film yet.'
                    : 'No leads. Supporting parts are under Supporting; Make a lead moves one here.'}
            </p>
          ) : null}
          <p className="type-caption text-[var(--text-muted)]">
            Import moves a character from another install, or brings back a backup (Export is on
            each character&apos;s page) — picture, looks, bible, story and short; stills stay in the
            gallery they were made in.
          </p>
        </section>
      )}
      <div className="mt-6">
        <CastStillSection castPicker />
      </div>
    </ToolLayout>
  );
}
