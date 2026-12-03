/**
 * Day mood “Sport” — random sport + mid-action pose, filtered by time of day
 * (when that sport typically happens).
 */

import type { AthleticSport } from '@/lib/scene/athletic-sport-profiles';
import { getAthleticSportGuardrail, inferAthleticSport } from '@/lib/scene/athletic-sport-profiles';
import {
  CYCLING_DISCIPLINES,
  dayCyclingDisciplineLabel,
  listCyclingDisciplinePoses,
  listCyclingDisciplineSettings,
  listSportActionPoses,
  listSportActionSettings,
  type CyclingDiscipline,
} from '@/lib/scene/athletic-sport-actions';
import type { DaySlotId } from '@/lib/day/planner';
import { dayPartOf, isLateDaySlot, type DayPart } from '@/lib/day/parts';

/** Sports that commonly run in each Day slot (training / match windows). */
export const DAY_SLOT_SPORTS: Record<DayPart, readonly AthleticSport[]> = {
  morning: [
    'running',
    'yoga',
    'cycling',
    'triathlon',
    'golf',
    'track_field',
    'ski',
    'swimming',
    'surfing',
    'gym',
  ],
  afternoon: [
    'tennis',
    'basketball',
    'soccer',
    'baseball',
    'rugby',
    'track_field',
    'climbing',
    'fencing',
    'martial_arts',
    'golf',
    'gymnastics',
    'cycling',
    'volleyball',
    'swimming',
    'boxing',
    'surfing',
    'skateboarding',
  ],
  evening: [
    'basketball',
    'soccer',
    'tennis',
    'martial_arts',
    'climbing',
    'hockey',
    'gymnastics',
    'cycling',
    'fencing',
    'running',
    'ski',
    'volleyball',
    'boxing',
    'swimming',
    'gym',
    'skateboarding',
  ],
  night: [
    'hockey',
    'basketball',
    'fencing',
    'martial_arts',
    'climbing',
    'soccer',
    'boxing',
    'volleyball',
    'gym',
  ],
};

const SPORT_LABEL: Record<AthleticSport, string> = {
  triathlon: 'triathlon',
  track_field: 'track and field',
  cycling: 'cycling',
  martial_arts: 'martial arts',
  fencing: 'fencing',
  gymnastics: 'gymnastics',
  climbing: 'climbing',
  yoga: 'yoga',
  tennis: 'tennis',
  basketball: 'basketball',
  hockey: 'hockey',
  baseball: 'baseball',
  rugby: 'rugby',
  soccer: 'soccer',
  ski: 'ski',
  golf: 'golf',
  running: 'running',
  swimming: 'swimming',
  volleyball: 'volleyball',
  boxing: 'boxing',
  surfing: 'surfing',
  gym: 'gym strength training',
  skateboarding: 'skateboarding',
};

export function daySportLabel(sport: AthleticSport): string {
  return SPORT_LABEL[sport] ?? sport;
}

/**
 * What she wears on her feet for a sport (by label: "road cycling", "swimming", …). "sport
 * footwear" on every beat put sneakers on swimmers, surfers and yoga mats (live 2026-09-29).
 */
export function daySportFootwear(label: string | null | undefined): string {
  const l = String(label ?? '').toLowerCase();
  if (/swim|surf|yoga|gymnast|martial/.test(l)) return 'barefoot';
  if (/\bski\b/.test(l)) return 'ski boots';
  if (/cycl|biking|velodrome/.test(l)) return 'cycling shoes';
  if (/climb/.test(l)) return 'climbing shoes';
  if (/hockey/.test(l)) return 'ice skates';
  if (/skateboard/.test(l)) return 'skate shoes';
  if (/boxing/.test(l)) return 'boxing boots';
  if (/golf/.test(l)) return 'golf shoes';
  if (/tennis|basketball|volleyball|fencing/.test(l)) return 'court shoes';
  if (/running|track|triathlon/.test(l)) return 'running shoes';
  return 'sport footwear';
}

export function daySportIsBarefoot(label: string | null | undefined): boolean {
  return daySportFootwear(label) === 'barefoot';
}

function buildSportBeatLine(pose: string, label: string): string {
  const feet = daySportFootwear(label);
  const kit =
    feet === 'barefoot' ? `proper ${label} kit, barefoot` : `proper ${label} kit and ${feet}`;
  return `${pose} — ${label} athletic action in ${kit}, mid-play on a ${label} venue, Cast alone, never a sundress or soft fashion pin-up, never invent a second sport`;
}

/**
 * Sports for the extra slots on 6- and 8-still Days: late-morning club matches, golden-hour
 * sessions, after-work league games, and late-night training.
 */
const DAY_LATE_SLOT_SPORTS: Record<DayPart, readonly AthleticSport[]> = {
  morning: ['tennis', 'golf', 'swimming', 'climbing', 'volleyball', 'cycling', 'gym'],
  afternoon: ['soccer', 'baseball', 'volleyball', 'surfing', 'running', 'tennis', 'skateboarding'],
  evening: [
    'boxing',
    'martial_arts',
    'basketball',
    'fencing',
    'climbing',
    'hockey',
    'skateboarding',
  ],
  night: ['running', 'boxing', 'swimming', 'basketball', 'martial_arts', 'gym'],
};

/** Sports for a slot: late slots use {@link DAY_LATE_SLOT_SPORTS}. */
function sportsFor(slotId: DaySlotId | string): readonly AthleticSport[] {
  const part = dayPartOf(slotId);
  return isLateDaySlot(slotId) ? DAY_LATE_SLOT_SPORTS[part] : (DAY_SLOT_SPORTS[part] ?? []);
}

/** Beat lines for Suggest / diversify — pose first, sport named for wardrobe lock. */
export function buildDaySportBeatPresets(slotId: DaySlotId): string[] {
  const sports = sportsFor(slotId);
  const beats: string[] = [];
  for (const sport of sports) {
    if (sport === 'cycling') {
      for (const discipline of CYCLING_DISCIPLINES) {
        const label = dayCyclingDisciplineLabel(discipline);
        for (const pose of listCyclingDisciplinePoses(discipline)) {
          beats.push(buildSportBeatLine(pose, label));
        }
      }
      continue;
    }
    const label = daySportLabel(sport);
    for (const pose of listSportActionPoses(sport)) {
      beats.push(buildSportBeatLine(pose, label));
    }
  }
  return beats;
}

/** Venue / lighting lines matched to sports that fit this daypart. */
export function buildDaySportSettingPresets(slotId: DaySlotId): string[] {
  const sports = sportsFor(slotId);
  const settings: string[] = [];
  const seen = new Set<string>();
  for (const sport of sports) {
    const pool =
      sport === 'cycling' ? listSportActionSettings('cycling') : listSportActionSettings(sport);
    for (const setting of pool) {
      const key = setting.trim().toLowerCase();
      if (!key || seen.has(key)) {
        continue;
      }
      seen.add(key);
      settings.push(setting);
    }
  }
  return settings;
}

export const DAY_SLOT_SPORT_BEAT_PRESETS: Record<DayPart, string[]> = {
  morning: buildDaySportBeatPresets('morning'),
  afternoon: buildDaySportBeatPresets('afternoon'),
  evening: buildDaySportBeatPresets('evening'),
  night: buildDaySportBeatPresets('night'),
};

export const DAY_SLOT_SPORT_SETTING_PRESETS: Record<DayPart, string[]> = {
  morning: buildDaySportSettingPresets('morning'),
  afternoon: buildDaySportSettingPresets('afternoon'),
  evening: buildDaySportSettingPresets('evening'),
  night: buildDaySportSettingPresets('night'),
};

const lateSportPools = new Map<string, { beats: string[]; settings: string[] }>();

function lateSportPool(slotId: DaySlotId | string): { beats: string[]; settings: string[] } {
  const key = String(slotId);
  let pool = lateSportPools.get(key);
  if (!pool) {
    pool = {
      beats: buildDaySportBeatPresets(slotId as DaySlotId),
      settings: buildDaySportSettingPresets(slotId as DaySlotId),
    };
    lateSportPools.set(key, pool);
  }
  return pool;
}

/** Sport beats for a slot (late slots get the later-hours sports). */
export function daySportBeatPresetsForSlot(slotId: DaySlotId | string): string[] {
  return isLateDaySlot(slotId)
    ? lateSportPool(slotId).beats
    : (DAY_SLOT_SPORT_BEAT_PRESETS[dayPartOf(slotId)] ?? []);
}

/** Sport venues for a slot (late slots get the later-hours sports). */
export function daySportSettingPresetsForSlot(slotId: DaySlotId | string): string[] {
  return isLateDaySlot(slotId)
    ? lateSportPool(slotId).settings
    : (DAY_SLOT_SPORT_SETTING_PRESETS[dayPartOf(slotId)] ?? []);
}

/**
 * Fashion / domestic settings that must not survive under Sport.
 * Do not ban asphalt/road alone — running/cycling venues legitimately use those words.
 * Surfing uses ocean/reef/point break (not the softcore “beach pin-up” word).
 */
export const DAY_SPORT_STALE_SETTING_RE =
  /\b(parking\s+garage|underpass|beach|shoreline|bedroom|hotel\s+room|café|cafe|bookstore|kitchen|living[- ]?room|floral|sundress|barefoot|headlights?|cobblestone\s+shoulder)\b/i;

/**
 * Pick one sport for the daypart, then a matching mid-action beat + venue pair
 * so Setting cannot drift to a road pin-up while Beat says tennis.
 */
export function pickDaySportScenePair(
  slotId: DaySlotId,
  options?: {
    usedBeats?: Set<string>;
    usedLocations?: Set<string>;
    random?: () => number;
  }
): { beat: string; setting: string; sport: AthleticSport } | null {
  const random = options?.random ?? Math.random;
  const sports = [...sportsFor(slotId)];
  if (sports.length === 0) {
    return null;
  }
  // Shuffle sports lightly so morning isn't always running.
  for (let i = sports.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    const tmp = sports[i]!;
    sports[i] = sports[j]!;
    sports[j] = tmp;
  }
  const usedBeats = options?.usedBeats ?? new Set<string>();
  const usedLocations = options?.usedLocations ?? new Set<string>();
  for (const sport of sports) {
    if (sport === 'cycling') {
      const pair = pickCyclingDisciplineScenePair({
        usedBeats,
        usedLocations,
        random,
      });
      if (pair) {
        return pair;
      }
      continue;
    }
    const label = daySportLabel(sport);
    const poses = listSportActionPoses(sport);
    const settings = listSportActionSettings(sport);
    if (poses.length === 0 || settings.length === 0) {
      continue;
    }
    const beatCandidates = poses.map(pose => buildSportBeatLine(pose, label));
    const unusedBeats = beatCandidates.filter(b => !usedBeats.has(b.toLowerCase()));
    const unusedSettings = settings.filter(s => !usedLocations.has(s.trim().toLowerCase()));
    const beatPool = unusedBeats.length > 0 ? unusedBeats : beatCandidates;
    const settingPool = unusedSettings.length > 0 ? unusedSettings : [...settings];
    const beat = beatPool[Math.floor(random() * beatPool.length)]!;
    const setting = settingPool[Math.floor(random() * settingPool.length)]!;
    return { beat, setting, sport };
  }
  return null;
}

function pickCyclingDisciplineScenePair(options: {
  usedBeats: Set<string>;
  usedLocations: Set<string>;
  random: () => number;
}): { beat: string; setting: string; sport: AthleticSport } | null {
  const disciplines = [...CYCLING_DISCIPLINES] as CyclingDiscipline[];
  for (let i = disciplines.length - 1; i > 0; i -= 1) {
    const j = Math.floor(options.random() * (i + 1));
    const tmp = disciplines[i]!;
    disciplines[i] = disciplines[j]!;
    disciplines[j] = tmp;
  }
  for (const discipline of disciplines) {
    const label = dayCyclingDisciplineLabel(discipline);
    const poses = listCyclingDisciplinePoses(discipline);
    const settings = listCyclingDisciplineSettings(discipline);
    if (poses.length === 0 || settings.length === 0) {
      continue;
    }
    const beatCandidates = poses.map(pose => buildSportBeatLine(pose, label));
    const unusedBeats = beatCandidates.filter(b => !options.usedBeats.has(b.toLowerCase()));
    const unusedSettings = settings.filter(s => !options.usedLocations.has(s.trim().toLowerCase()));
    const beatPool = unusedBeats.length > 0 ? unusedBeats : beatCandidates;
    const settingPool = unusedSettings.length > 0 ? unusedSettings : [...settings];
    return {
      beat: beatPool[Math.floor(options.random() * beatPool.length)]!,
      setting: settingPool[Math.floor(options.random() * settingPool.length)]!,
      sport: 'cycling',
    };
  }
  return null;
}

/** Infer sport from a Day beat/setting line for prompt guardrails. */
export function inferDaySportFromScene(
  beat?: string | null,
  setting?: string | null
): AthleticSport | null {
  // The beat's own sport first: "clearing a hurdle" on a "trail path with kicked gravel" read as
  // cycling (gravel) when the two were read together (night sweep, 2026-10-17).
  const fromBeat = beat?.trim() ? inferAthleticSport(beat) : null;
  if (fromBeat) return fromBeat;
  const haystack = [beat, setting].filter(Boolean).join(' · ');
  const fromHints = inferAthleticSport(haystack);
  if (fromHints) {
    return fromHints;
  }
  // Day Sport presets name the sport as "<label> athletic action" / "proper <label> kit".
  for (const sport of Object.keys(SPORT_LABEL) as AthleticSport[]) {
    const label = SPORT_LABEL[sport];
    const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const named = new RegExp(
      `\\b(?:proper\\s+${escaped}\\s+kit|${escaped}\\s+athletic action)\\b`,
      'i'
    );
    if (named.test(haystack)) {
      return sport;
    }
  }
  // Cycling disciplines still lock as cycling kit.
  if (
    /\b(?:road cycling|gravel cycling|mountain biking|cyclocross|track cycling)\s+athletic action\b/i.test(
      haystack
    )
  ) {
    return 'cycling';
  }
  return null;
}

/**
 * The venues for the sport a beat shows: the sports (or cycling disciplines) whose action the beat
 * opens with, else the sport the words name. A beat kept on the card takes its venue from these —
 * a golf putt drew a surf break and a fencing lunge a forest loop (overnight sweep, 2026-10-13).
 * Empty when the beat shows no known sport.
 */
export function daySportSettingsForBeat(beat: string | null | undefined): string[] {
  const text = beat?.trim().toLowerCase() ?? '';
  if (!text) return [];
  const opens = (poses: readonly string[]) =>
    poses.some(pose => pose.trim() && text.startsWith(pose.trim().toLowerCase()));
  const settings = new Set<string>();
  for (const discipline of CYCLING_DISCIPLINES) {
    if (opens(listCyclingDisciplinePoses(discipline))) {
      for (const setting of listCyclingDisciplineSettings(discipline)) settings.add(setting);
    }
  }
  for (const sport of Object.keys(SPORT_LABEL) as AthleticSport[]) {
    if (sport === 'cycling') continue;
    if (opens(listSportActionPoses(sport))) {
      for (const setting of listSportActionSettings(sport)) settings.add(setting);
    }
  }
  if (settings.size === 0) {
    const sport = inferDaySportFromScene(beat, null);
    if (sport) for (const setting of listSportActionSettings(sport)) settings.add(setting);
  }
  return [...settings];
}

/** Compact MOOD + wardrobe lock for Day Sport stills. */
export function buildDaySportPromptLocks(input: {
  beat?: string | null;
  setting?: string | null;
}): { moodLine: string; wardrobeLock: string | null } {
  const sport = inferDaySportFromScene(input.beat, input.setting);
  const label = sport ? daySportLabel(sport) : 'the named sport';
  const feet = daySportFootwear(sport ? label : null);
  const moodLine = `MOOD: sport still — mid-${label} athletic action only; follow the beat pose with committed limbs${feet === 'barefoot' ? ', barefoot' : ` and ${feet}`}; Cast alone in proper ${label} kit on a real ${label} venue; never a soft fashion pin-up, sundress, floral dress, ${feet === 'barefoot' ? 'beach pin-up' : 'barefoot beach portrait'}, parking-garage standing plate, or café walk; SETTING is the sport venue/lighting only.`;
  const wardrobeLock = sport
    ? `SPORT KIT (mandatory — discard Image 1 Keep clothes): ${getAthleticSportGuardrail(sport)} Never a sundress, floral dress, street clothes, sandals, or barefoot fashion look.`
    : 'SPORT KIT (mandatory — discard Image 1 Keep clothes): wear the correct sport-specific athletic kit and footwear for the beat action — never a sundress, floral dress, street clothes, sandals, or soft fashion look.';
  return { moodLine, wardrobeLock };
}

/** The sports Short's Sport writer may pick from (their ids and labels). */
export const DAY_SPORT_CHOICES: ReadonlyArray<{ id: AthleticSport; label: string }> = (
  Object.keys(SPORT_LABEL) as AthleticSport[]
).map(id => ({ id, label: SPORT_LABEL[id] }));

function sportWords(text: string | undefined): Set<string> {
  return new Set(
    (text ?? '')
      .toLowerCase()
      .split(/[^a-z]+/)
      .filter(word => word.length > 2)
  );
}

function nearest(options: readonly string[], hint: string | undefined): string | undefined {
  const want = sportWords(hint);
  let best: string | undefined = options[0];
  let bestScore = 0;
  for (const option of options) {
    const have = sportWords(option);
    let score = 0;
    for (const word of want) if (have.has(word)) score += 1;
    if (score > bestScore) {
      best = option;
      bestScore = score;
    }
  }
  return best;
}

/**
 * A Sport moment the writer planned — its sport, what she does, where — as the hand-tuned beat
 * Sport renders (its action pose and kit, buildSportBeatLine) and a venue of that sport: the pose
 * nearest the writer's action, the venue nearest its place. Null for a sport Sport doesn't know.
 */
export function daySportBeatFor(input: {
  sport: string;
  action?: string;
  place?: string;
}): { sport: AthleticSport; beat: string; setting: string } | null {
  const named = input.sport
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  const sport =
    DAY_SPORT_CHOICES.find(
      choice => choice.id === named || choice.label.toLowerCase().replace(/[\s-]+/g, '_') === named
    )?.id ?? inferAthleticSport(`${input.sport} ${input.action ?? ''}`);
  if (!sport) return null;
  if (sport === 'cycling') {
    const options = CYCLING_DISCIPLINES.flatMap(discipline =>
      listCyclingDisciplinePoses(discipline).map(pose => ({ discipline, pose }))
    );
    const pose = nearest(
      options.map(option => option.pose),
      input.action
    );
    const pick = options.find(option => option.pose === pose) ?? options[0];
    if (!pick) return null;
    const setting = nearest(listCyclingDisciplineSettings(pick.discipline), input.place);
    return {
      sport,
      beat: buildSportBeatLine(pick.pose, dayCyclingDisciplineLabel(pick.discipline)),
      setting: setting ?? '',
    };
  }
  const pose = nearest(listSportActionPoses(sport), input.action);
  if (!pose) return null;
  return {
    sport,
    beat: buildSportBeatLine(pose, daySportLabel(sport)),
    setting: nearest(listSportActionSettings(sport), input.place) ?? '',
  };
}
