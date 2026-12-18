/**
 * Play's fields in the synced studio-extras payload (registered by play-features.ts). Same keys
 * and the same apply guards as when studio-extras owned them, so the stored payload is unchanged.
 */

import {
  collectFields,
  type StudioExtrasPayload,
  type StudioExtrasSection,
} from '../app/studio-extras';
import type { DayDressPlateEntry } from '../day/dress-plate-cache';
import { loadDressPlates, replaceDressPlates } from '../day/dress-plate-store';
import {
  loadSavedFittingGarments,
  replaceSavedFittingGarments,
  type SavedFittingGarment,
} from '../fitting/saved-garments';
import {
  clearPlayCampaignState,
  loadPlayCampaignState,
  savePlayCampaignState,
  type PlayCampaignState,
} from './campaign';
import { loadPlayMetrics, savePlayMetrics, type PlayMetrics } from './metrics';
import { loadMyPosePacks, replaceMyPosePacks } from '../pose/my-pose-packs';
import type { PosePack } from '../day/pose-packs';
import { loadAllDirections, replaceDirections } from '../director/store';
import { loadDayTemplates, replaceDayTemplates } from '../day/day-templates';

const PLAY_FIELDS = {
  playMetrics: loadPlayMetrics,
  playCampaignState: loadPlayCampaignState,
  fittingSavedGarments: loadSavedFittingGarments,
  dressPlates: loadDressPlates,
  /** "My packs" — Day slot poses saved as a pose pack. */
  myPosePacks: loadMyPosePacks,
  /** The Director's saved directions (every Cast member). */
  directorDirections: loadAllDirections,
  /** Short's templates: on every device and the phone. */
  dayTemplates: loadDayTemplates,
};

export const PLAY_STUDIO_EXTRAS_SECTION: StudioExtrasSection = {
  collect: () => collectFields(PLAY_FIELDS),
  fields: PLAY_FIELDS,
  apply: (payload: StudioExtrasPayload) => {
    const fittingSavedGarments = payload.fittingSavedGarments as SavedFittingGarment[] | undefined;
    if (fittingSavedGarments) {
      replaceSavedFittingGarments(fittingSavedGarments);
    }
    // An empty list from the server never empties a local one (see studio-extras).
    const dressPlates = payload.dressPlates as DayDressPlateEntry[] | undefined;
    if (dressPlates && (dressPlates.length > 0 || loadDressPlates().length === 0)) {
      replaceDressPlates(dressPlates);
    }
    const myPosePacks = payload.myPosePacks as PosePack[] | undefined;
    if (myPosePacks) {
      replaceMyPosePacks(myPosePacks);
    }
    if (Array.isArray(payload.directorDirections)) {
      replaceDirections(payload.directorDirections);
    }
    // Short's templates, merged record by record before they get here (record-list-sync); ones
    // kept only in this browser before they synced are merged in on its first pull
    // (holdsUnsyncedRecords), so an empty list here means every one was deleted.
    if (Array.isArray(payload.dayTemplates)) {
      replaceDayTemplates(payload.dayTemplates);
    }
    const playMetrics = payload.playMetrics as PlayMetrics | undefined;
    if (playMetrics) {
      savePlayMetrics(playMetrics);
    }
    if ('playCampaignState' in payload) {
      const state = payload.playCampaignState as PlayCampaignState | null | undefined;
      if (state) {
        savePlayCampaignState(state);
      } else {
        clearPlayCampaignState();
      }
    }
  },
};
