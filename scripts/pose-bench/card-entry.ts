/**
 * Pose bench: what a report card cell plays. Shared by the capture (capture.mts) and the target
 * rebuild (pose-targets.mts), so both read one beat and setting.
 */
import { BUILT_IN_POSE_PACKS } from '../../src/lib/day/pose-packs';
import { POSE_LAYOUT_CUES } from '../../src/lib/pose/coaching';

export const PLACE = 'a sunny city park lawn beside a wide paved plaza';
const PARK_LAWN = 'a sunny city park lawn';

/** A card cell's beat and setting: a pose pack's entry for the layout, else its coaching cue. */
export function cardEntry(layout: string): { beat: string; setting: string } {
  for (const pack of BUILT_IN_POSE_PACKS) {
    for (const entry of pack.entries as Array<{
      layout?: string;
      beat?: string;
      setting?: string;
    }>) {
      if (entry.layout === layout && entry.beat)
        return { beat: entry.beat, setting: lyingSetting(entry.beat, entry.setting || PLACE) };
    }
  }
  const cue = POSE_LAYOUT_CUES[layout] ?? SPORT_CUE_FALLBACK[layout];
  if (!cue) throw new Error(`card: no beat for ${layout}`);
  return {
    beat: cue,
    setting: layout.startsWith('sport_')
      ? (SPORT_SETTINGS[layout] ?? 'a sports ground')
      : lyingSetting(cue, PLACE),
  };
}
/**
 * The app reads PLACE as a plaza, where there is nowhere to lie (scene/surface.ts): a lying beat
 * there is queued as sitting on a bench. Lying cells get the lawn alone.
 */
function lyingSetting(beat: string, setting: string): string {
  return setting === PLACE && /\b(?:lie|lies|lying)\b/i.test(beat) ? PARK_LAWN : setting;
}
/** Where each sport is played (cells with no pose pack entry). */
const SPORT_SETTINGS: Record<string, string> = {
  sport_block: 'a martial arts gym',
  sport_box: 'a boxing gym',
  sport_dunk: 'an outdoor basketball court',
  sport_forehand: 'a tennis court',
  sport_serve: 'a tennis court',
  sport_handstand: 'a gymnastics hall',
  sport_hurdle: 'an outdoor running track',
  sport_jump_shot: 'an indoor basketball court',
  sport_kick: 'a football pitch',
  sport_lunge: 'a gym floor',
  sport_overhead: 'a weight room',
  sport_pitch: 'a baseball diamond',
  sport_pullup: 'a gym with a pull-up bar',
  sport_pushup: 'a gym floor',
  sport_putt: 'a golf green',
  sport_skate: 'a skate park',
  sport_ski: 'a snowy ski slope',
  sport_slide: 'a baseball diamond',
  sport_spike: 'a beach volleyball court',
  sport_stick: 'a hockey rink',
  sport_swim: 'a swimming pool',
  sport_swing: 'a golf driving range',
  sport_throw: 'an athletics field',
};
/** Plain postures with no coaching cue: the app's own posture words (still-prompt.ts). */
const SPORT_CUE_FALLBACK: Record<string, string> = {
  crouch: 'crouches low on the plaza, knees deeply bent',
  kneel: 'kneels on the grass',
  lean: 'leans with her shoulder and hip against a lamp post beside her',
  lie: 'lies on her back on the grass, whole body horizontal',
  reach: 'reaches up high with one arm toward a branch',
  run: 'runs across the plaza mid-stride, one foot off the ground',
};
