/**
 * Play Series ("Season"): an ordered run of Day films for one Cast lead.
 * Each Day Cut is recorded as an episode; a season can be stitched into one reel.
 * Pure store helpers + thin browser persistence (same pattern as play-campaign).
 */

import { readBrowserValue, writeBrowserValue } from '../storage/browser-storage';
import { normalizeEpisodeDay, type EpisodeDay } from '../day/episode-snapshot';
import { dayWatchPlaylist } from '../day/planner';
import type { FilmPlaylistShot } from '../media/kind';

export const PLAY_SERIES_KEY = 'play-series-v1';
export const PLAY_SERIES_UPDATED_EVENT = 'play-series-updated';

export const PLAY_SERIES_MAX_SEASONS = 24;
export const PLAY_SERIES_MAX_EPISODES = 40;

export type PlaySeriesEpisode = {
  id: string;
  /** When the Day film was cut. */
  cutAt: number;
  filename: string;
  /** Gallery entry of the stamped film — required to stitch the episode. */
  galleryEntryId?: string;
  /** Theme label when the Day was a themed remix. */
  theme?: string;
  /** The Day's first finished still, for the season page. */
  posterUrl?: string;
  /** The Day's places in slot order (deduped) — "places visited" on the season page. */
  places?: string[];
  /** The Day's beats in slot order, short. */
  beats?: string[];
  /** The Day it was cut from — Open this Day again (day-episode-snapshot.ts). */
  day?: EpisodeDay;
};

export type PlaySeries = {
  id: string;
  characterId: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  /** Set when the user starts a new season; closed seasons stop receiving episodes. */
  closedAt?: number;
  episodes: PlaySeriesEpisode[];
  /** Gallery entry of the last stitched season reel. */
  stitchedEntryId?: string;
};

export type PlaySeriesStore = { version: 1; series: PlaySeries[] };

const EMPTY_STORE: PlaySeriesStore = { version: 1, series: [] };

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function normalizeEpisode(value: unknown): PlaySeriesEpisode | null {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const raw = value as Partial<PlaySeriesEpisode>;
  const id = text(raw.id, 80);
  const filename = text(raw.filename, 200);
  if (!id || !filename || typeof raw.cutAt !== 'number') {
    return null;
  }
  return {
    id,
    cutAt: raw.cutAt,
    filename,
    galleryEntryId: text(raw.galleryEntryId, 80) || undefined,
    theme: text(raw.theme, 60) || undefined,
    posterUrl: text(raw.posterUrl, 2048) || undefined,
    places: textList(raw.places, 8, 120),
    beats: textList(raw.beats, 8, 160),
    ...(raw.day ? { day: normalizeEpisodeDay(raw.day) } : {}),
  };
}

function textList(value: unknown, max: number, length: number): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const list = value
    .map(item => text(item, length))
    .filter(Boolean)
    .slice(0, max);
  return list.length > 0 ? list : undefined;
}

function normalizeSeries(value: unknown): PlaySeries | null {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const raw = value as Partial<PlaySeries>;
  const id = text(raw.id, 80);
  const characterId = text(raw.characterId, 80);
  if (!id || !characterId) {
    return null;
  }
  const episodes = (Array.isArray(raw.episodes) ? raw.episodes : [])
    .map(normalizeEpisode)
    .filter((entry): entry is PlaySeriesEpisode => entry !== null)
    .slice(-PLAY_SERIES_MAX_EPISODES);
  const createdAt = typeof raw.createdAt === 'number' ? raw.createdAt : 0;
  return {
    id,
    characterId,
    title: text(raw.title, 80) || 'Season',
    createdAt,
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : createdAt,
    closedAt: typeof raw.closedAt === 'number' ? raw.closedAt : undefined,
    episodes,
    stitchedEntryId: text(raw.stitchedEntryId, 80) || undefined,
  };
}

export function normalizePlaySeriesStore(value: unknown): PlaySeriesStore {
  if (!value || typeof value !== 'object') {
    return EMPTY_STORE;
  }
  const raw = value as Partial<PlaySeriesStore>;
  if (raw.version !== 1 || !Array.isArray(raw.series)) {
    return EMPTY_STORE;
  }
  const series = raw.series
    .map(normalizeSeries)
    .filter((entry): entry is PlaySeries => entry !== null)
    .slice(0, PLAY_SERIES_MAX_SEASONS);
  return { version: 1, series };
}

export function loadPlaySeriesStore(): PlaySeriesStore {
  if (typeof window === 'undefined') {
    return EMPTY_STORE;
  }
  return normalizePlaySeriesStore(readBrowserValue(PLAY_SERIES_KEY));
}

export function savePlaySeriesStore(store: PlaySeriesStore): void {
  if (typeof window === 'undefined') {
    return;
  }
  writeBrowserValue(PLAY_SERIES_KEY, normalizePlaySeriesStore(store));
  if (typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new Event(PLAY_SERIES_UPDATED_EVENT));
  }
}

/** What `here` holds, then what only `more` has, newest first, while there is room. */
function withRoomFor<T>(here: T[], more: T[], max: number, at: (item: T) => number) {
  const newest = [...more].sort((a, b) => at(b) - at(a));
  const added = newest.slice(0, Math.max(0, max - here.length));
  return { list: [...here, ...added], leftOut: more.length - added.length };
}

/**
 * The seasons of a backup put beside the ones here (#675). Nothing here is dropped: a season or an
 * episode only here stays, and one only in the file is added while there is room. A season in both
 * keeps the episodes of both, and the title and dates of the copy changed last.
 */
export function mergePlaySeries(
  here: PlaySeriesStore,
  file: PlaySeriesStore
): { store: PlaySeriesStore; seasonsLeftOut: number; episodesLeftOut: number } {
  const inFile = new Map(file.series.map(entry => [entry.id, entry]));
  let episodesLeftOut = 0;
  const both = here.series.map(mine => {
    const theirs = inFile.get(mine.id);
    if (!theirs) return mine;
    const fileIsNewer = theirs.updatedAt > mine.updatedAt;
    const same = (a: PlaySeriesEpisode, b: PlaySeriesEpisode) =>
      a.id === b.id || (a.galleryEntryId !== undefined && a.galleryEntryId === b.galleryEntryId);
    const { list, leftOut } = withRoomFor(
      mine.episodes.map(
        entry => (fileIsNewer && theirs.episodes.find(other => same(entry, other))) || entry
      ),
      theirs.episodes.filter(other => !mine.episodes.some(entry => same(entry, other))),
      PLAY_SERIES_MAX_EPISODES,
      entry => entry.cutAt
    );
    episodesLeftOut += leftOut;
    return {
      ...(fileIsNewer ? theirs : mine),
      episodes: list.sort((a, b) => a.cutAt - b.cutAt),
    };
  });
  const mineIds = new Set(here.series.map(entry => entry.id));
  const { list, leftOut } = withRoomFor(
    both,
    file.series.filter(entry => !mineIds.has(entry.id)),
    PLAY_SERIES_MAX_SEASONS,
    entry => entry.createdAt
  );
  return { store: { version: 1, series: list }, seasonsLeftOut: leftOut, episodesLeftOut };
}

/** Short's seasons in the backup file (storage/studio-backup.ts registerBackupPart). */
export const PLAY_SERIES_BACKUP = {
  collect: loadPlaySeriesStore,
  restore: (data: unknown): string[] => {
    const file = normalizePlaySeriesStore(data);
    if (!file.series.length) return [];
    const { store, seasonsLeftOut, episodesLeftOut } = mergePlaySeries(loadPlaySeriesStore(), file);
    savePlaySeriesStore(store);
    const said = (count: number, what: string, limit: string) =>
      count
        ? [
            `${count} ${what}${count === 1 ? '' : 's'} from the file ${count === 1 ? 'wasn’t' : 'weren’t'} added: ${limit}, and the ones here stay.`,
          ]
        : [];
    return [
      ...said(seasonsLeftOut, 'season', `Short keeps ${PLAY_SERIES_MAX_SEASONS}`),
      ...said(episodesLeftOut, 'episode', `a season keeps ${PLAY_SERIES_MAX_EPISODES}`),
    ];
  },
};

/** All seasons for a Cast, newest first. */
export function seriesForCast(store: PlaySeriesStore, characterId: string): PlaySeries[] {
  const id = characterId.trim();
  return store.series
    .filter(entry => entry.characterId === id)
    .sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id));
}

/** The season currently receiving episodes for a Cast (newest season that is not closed). */
export function activeSeriesForCast(
  store: PlaySeriesStore,
  characterId: string
): PlaySeries | null {
  const latest = seriesForCast(store, characterId)[0];
  return latest && latest.closedAt === undefined ? latest : null;
}

export type AddEpisodeInput = {
  characterId: string;
  characterName?: string;
  filename: string;
  galleryEntryId?: string;
  theme?: string;
  posterUrl?: string;
  places?: string[];
  beats?: string[];
  /** The Day it was cut from (dayEpisodeSnapshot). */
  day?: EpisodeDay;
  now: number;
  /** Injected for tests; defaults to crypto.randomUUID(). */
  newId?: () => string;
};

/**
 * Append a Day film to the Cast's active season, opening a new season when none is open.
 * Recording the same gallery entry twice is a no-op, so a retried Cut never double-counts.
 */
export function addSeriesEpisode(
  store: PlaySeriesStore,
  input: AddEpisodeInput
): { store: PlaySeriesStore; series: PlaySeries; episode: PlaySeriesEpisode; added: boolean } {
  const characterId = input.characterId.trim();
  const newId = input.newId ?? (() => crypto.randomUUID());
  const entryId = input.galleryEntryId?.trim() || undefined;

  let series = activeSeriesForCast(store, characterId);
  let others = store.series.filter(entry => entry.id !== series?.id);

  if (!series) {
    const seasonNumber = seriesForCast(store, characterId).length + 1;
    const name = input.characterName?.trim() || 'Cast';
    series = {
      id: newId(),
      characterId,
      title: `${name} · Season ${seasonNumber}`,
      createdAt: input.now,
      updatedAt: input.now,
      episodes: [],
    };
    others = store.series;
  }

  const existing = entryId
    ? series.episodes.find(episode => episode.galleryEntryId === entryId)
    : undefined;
  if (existing) {
    return { store, series, episode: existing, added: false };
  }

  const episode: PlaySeriesEpisode = {
    id: newId(),
    cutAt: input.now,
    filename: input.filename.trim(),
    galleryEntryId: entryId,
    theme: input.theme?.trim() || undefined,
    posterUrl: input.posterUrl?.trim() || undefined,
    places: textList(
      [...new Set((input.places ?? []).map(place => place.trim()).filter(Boolean))],
      8,
      120
    ),
    beats: textList(input.beats, 8, 160),
    ...(input.day ? { day: input.day } : {}),
  };
  const next: PlaySeries = {
    ...series,
    updatedAt: input.now,
    episodes: [...series.episodes, episode].slice(-PLAY_SERIES_MAX_EPISODES),
  };
  return {
    store: { version: 1, series: [next, ...others].slice(0, PLAY_SERIES_MAX_SEASONS) },
    series: next,
    episode,
    added: true,
  };
}

/** Close the Cast's open season so the next Day film starts a new one. */
export function closeActiveSeries(
  store: PlaySeriesStore,
  characterId: string,
  now: number
): PlaySeriesStore {
  const active = activeSeriesForCast(store, characterId);
  if (!active) {
    return store;
  }
  return {
    version: 1,
    series: store.series.map(entry =>
      entry.id === active.id ? { ...entry, closedAt: now, updatedAt: now } : entry
    ),
  };
}

export function removeSeriesEpisode(
  store: PlaySeriesStore,
  seriesId: string,
  episodeId: string,
  now: number
): PlaySeriesStore {
  return {
    version: 1,
    series: store.series.map(entry =>
      entry.id === seriesId
        ? {
            ...entry,
            updatedAt: now,
            episodes: entry.episodes.filter(episode => episode.id !== episodeId),
          }
        : entry
    ),
  };
}

export function recordSeriesStitch(
  store: PlaySeriesStore,
  seriesId: string,
  stitchedEntryId: string,
  now: number
): PlaySeriesStore {
  return {
    version: 1,
    series: store.series.map(entry =>
      entry.id === seriesId ? { ...entry, stitchedEntryId, updatedAt: now } : entry
    ),
  };
}

/** Gallery entry ids of a season's episodes, oldest first — the stitch order. */
export function seriesStitchEntryIds(series: PlaySeries): string[] {
  return [...series.episodes]
    .sort((a, b) => a.cutAt - b.cutAt)
    .map(episode => episode.galleryEntryId)
    .filter((id): id is string => Boolean(id));
}

/** A season can be stitched once at least two episodes have a stamped gallery film. */
export function canStitchSeries(series: PlaySeries | null | undefined): boolean {
  return Boolean(series) && seriesStitchEntryIds(series as PlaySeries).length >= 2;
}

export function seriesSummaryLabel(series: PlaySeries): string {
  const count = series.episodes.length;
  return `${series.title} · ${count} ${count === 1 ? 'episode' : 'episodes'}`;
}

/** Record a Day cut against the browser store. Returns the season + episode, or null off-browser. */
export function recordDayFilmEpisode(
  input: Omit<AddEpisodeInput, 'now'> & { now?: number }
): { series: PlaySeries; episode: PlaySeriesEpisode; added: boolean } | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const result = addSeriesEpisode(loadPlaySeriesStore(), {
    ...input,
    now: input.now ?? Date.now(),
  });
  if (result.added) {
    savePlaySeriesStore(result.store);
  }
  return { series: result.series, episode: result.episode, added: result.added };
}

/**
 * Title card for the next Day cut of a Cast: their name over "Season N · Episode M", counting
 * the episode this cut is about to become (a new season when none is open).
 */
export function nextDayFilmTitleCard(
  store: PlaySeriesStore,
  characterId: string,
  characterName: string
): { title: string; subtitle: string } {
  const all = seriesForCast(store, characterId);
  const active = activeSeriesForCast(store, characterId);
  const season = active ? all.length : all.length + 1;
  const episode = active ? active.episodes.length + 1 : 1;
  return {
    title: characterName.trim() || 'Untitled',
    subtitle: `Season ${season} · Episode ${episode}`,
  };
}

/** "Season N" for the Cast's current season (the one the last cut landed in). */
export function currentSeasonLabel(store: PlaySeriesStore, characterId: string): string {
  const all = seriesForCast(store, characterId);
  return all.length > 0 ? `Season ${all.length}` : 'Season 1';
}

/** Day poster subtitle: the season the latest cut was filed under (browser store). */
export function dayPosterSubtitle(characterId: string | undefined): string {
  if (!characterId || typeof window === 'undefined') {
    return 'A day in the life';
  }
  return currentSeasonLabel(loadPlaySeriesStore(), characterId);
}

/** Distinct places across a season's episodes, in first-visit order. */
export function seasonPlaces(series: PlaySeries): string[] {
  const seen = new Map<string, string>();
  for (const episode of series.episodes) {
    for (const place of episode.places ?? []) {
      const key = place.toLowerCase();
      if (!seen.has(key)) seen.set(key, place);
    }
  }
  return [...seen.values()];
}

/** How long each "Previously on" shot holds (a clip plays its first seconds). */
export const PREVIOUSLY_ON_SHOT_SEC = 2;

/**
 * "Previously on" for the next episode (2026-10-14): up to three shots from the season's last
 * episode — its first, middle and last finished shot, clips over stills — each held
 * {@link PREVIOUSLY_ON_SHOT_SEC}, the first captioned. Empty when there is no earlier episode
 * in an open season (a first episode has nothing to recap).
 */
export function previouslyOnShots(
  store: PlaySeriesStore,
  characterId: string,
  characterName: string
): FilmPlaylistShot[] {
  const active = activeSeriesForCast(store, characterId);
  const last = active?.episodes.at(-1);
  if (!last?.day) return [];
  const shots = dayWatchPlaylist(last.day.stills, last.day.slots).filter(
    shot => !shot.url.startsWith('data:')
  );
  if (shots.length === 0) return [];
  const picks = [...new Set([0, Math.floor((shots.length - 1) / 2), shots.length - 1])]
    .map(index => shots[index]!)
    .slice(0, 3);
  const name = characterName.trim() || 'last time';
  return picks.map((shot, index) => ({
    ...shot,
    key: `previously-${index}`,
    holdSec: PREVIOUSLY_ON_SHOT_SEC,
    holdFixed: true,
    ...(shot.kind === 'clip' ? { trimStartSec: 0, trimEndSec: PREVIOUSLY_ON_SHOT_SEC } : {}),
    ...(index === 0
      ? { title: `Previously on ${name}`, caption: `Previously on ${name}…` }
      : { captionless: true }),
  }));
}
