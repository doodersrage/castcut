/**
 * What a Short's seasons use in the Gallery (#691): each episode's film, the still it shows, and
 * the stills and clips of the Day it was cut from (Open this Day again needs them). Seasons live
 * only in this browser, so the server's lookup (gallery-usage-server.ts) can't name them: the
 * browser adds these places to its answer (gallery/usage-client.ts).
 *
 * An episode's film goes by its entry id, not its file name: files of two films can share a name.
 * The stitched reel isn't listed: it is made from the episodes, and nothing is made from it.
 */
import type { GalleryUseRecord } from '../gallery/usage';
import { referenceValuesIn } from './gallery-references';
import { loadPlaySeriesStore, type PlaySeriesEpisode, type PlaySeriesStore } from './series';

function episodeRefs(episode: PlaySeriesEpisode): string[] {
  return referenceValuesIn([episode.galleryEntryId, episode.posterUrl, episode.day?.stills]);
}

/** One place per episode, by the season's title. */
export function seasonUseRecords(store: PlaySeriesStore): GalleryUseRecord[] {
  return store.series.flatMap(season =>
    season.episodes.flatMap((episode, index): GalleryUseRecord[] => {
      const refs = episodeRefs(episode);
      return refs.length
        ? [
            {
              kind: 'reference',
              label: `${season.title}, episode ${index + 1}`,
              href: `/characters/${encodeURIComponent(season.characterId)}?media=films`,
              refs,
            },
          ]
        : [];
    })
  );
}

/** The registered source for the "where it's used" answer: this browser's seasons now. */
export function playSeasonUses(): GalleryUseRecord[] {
  return seasonUseRecords(loadPlaySeriesStore());
}

/** The registered source for the cap and Archive & purge. */
export function playSeasonReferences(): string[] {
  return loadPlaySeriesStore().series.flatMap(season => season.episodes.flatMap(episodeRefs));
}
