/**
 * The chooser's two versions of a shot side by side (Scene revision design, step 3): a pending
 * edit (SavedScene.pendingEdit) and the saved shot, field by field — the line, place, time, beat,
 * outfit, mood… — each marked when the two differ. Pure; the panel is SceneVersionChoice.tsx.
 */
import type { DaySlot } from './planner';
import type { SavedScene, ScenePendingEdit, ScenePendingFrom } from './scenes';

export type SceneVersionRow = {
  key: string;
  label: string;
  /** This page's (the pending edit's) value, as shown; '' when none. */
  page: string;
  saved: string;
  differs: boolean;
};

type ShotSide = Pick<
  ScenePendingEdit,
  'slot' | 'outfit' | 'dayMood' | 'dayWeather' | 'partnerCharacterId' | 'allowCompanions'
>;

const flat = (value: unknown) =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';

const PART_NAMES: Record<string, string> = {
  morning: 'Morning',
  afternoon: 'Afternoon',
  evening: 'Evening',
  night: 'Night',
};

function timeOf(slot: DaySlot): string {
  const part = slot.timeOfDay ?? slot.id;
  return PART_NAMES[part] ?? flat(part);
}

/** The fields shown one by one; anything else in the slot is "Other details". */
const SHOWN_SLOT_KEYS = new Set([
  'id',
  'label',
  'timeOfDay',
  'location',
  'sceneHints',
  'line',
  'replyLine',
  'poseLayout',
  'poseCamera',
  'lookId',
  'wardrobeId',
]);

function restOf(slot: DaySlot): string {
  const record = slot as Record<string, unknown>;
  return JSON.stringify(
    Object.keys(record)
      .filter(key => !SHOWN_SLOT_KEYS.has(key) && record[key] !== undefined)
      .sort()
      .map(key => [key, record[key]])
  );
}

/**
 * The rows to show: the line, place, time and beat always; the reply, pose, camera, look, outfit,
 * mood, weather, people and other details when either version has them. Pure.
 */
export function sceneVersionRows(saved: ShotSide, page: ShotSide): SceneVersionRow[] {
  const rows: SceneVersionRow[] = [];
  const add = (key: string, label: string, a: string, b: string, always = false) => {
    if (!always && !a && !b) return;
    rows.push({ key, label, page: a, saved: b, differs: a !== b });
  };
  const p = page.slot;
  const s = saved.slot;
  add('line', 'Line', flat(p.line), flat(s.line), true);
  add('place', 'Place', flat(p.location) || flat(p.label), flat(s.location) || flat(s.label), true);
  add('time', 'Time', timeOf(p), timeOf(s), true);
  add('beat', 'Beat', flat(p.sceneHints), flat(s.sceneHints), true);
  add('reply', 'Reply', flat(p.replyLine), flat(s.replyLine));
  add('pose', 'Pose', flat(p.poseLayout), flat(s.poseLayout));
  const camera = (slot: DaySlot) =>
    [
      slot.poseCamera?.shot,
      slot.poseCamera?.height,
      slot.poseCamera?.direction,
      slot.poseCamera?.lens,
    ]
      .map(flat)
      .filter(Boolean)
      .join(' · ');
  add('camera', 'Camera', camera(p), camera(s));
  add('look', 'Look', flat(p.lookId), flat(s.lookId));
  const outfit = (side: ShotSide) =>
    flat(side.outfit?.customGarmentDescription) ||
    flat(side.slot.wardrobeId) ||
    (side.outfit?.customGarmentImageUrl ? 'Clothing photo' : '');
  add('outfit', 'Outfit', outfit(page), outfit(saved));
  add('mood', 'Mood', flat(page.dayMood), flat(saved.dayMood));
  add('weather', 'Weather', flat(page.dayWeather), flat(saved.dayWeather));
  const people = (side: ShotSide) =>
    [side.partnerCharacterId ? 'a Cast partner' : '', side.allowCompanions ? 'others in frame' : '']
      .filter(Boolean)
      .join(', ');
  add('people', 'People', people(page), people(saved));
  const otherPage = restOf(p);
  const otherSaved = restOf(s);
  if (otherPage !== otherSaved) {
    rows.push({
      key: 'other',
      label: 'Other details',
      page: 'Changed',
      saved: 'As saved',
      differs: true,
    });
  }
  return rows;
}

/** Where the waiting version was made, as the chooser says it. */
export function pendingFromLabel(from: ScenePendingFrom): string {
  return from === 'short'
    ? 'its Short card'
    : from === 'script'
      ? 'the Script page'
      : from === 'phone'
        ? 'the phone'
        : 'the Shot page';
}

/** The scenes with two versions waiting, for a list ("What next", the Short card's badge). */
export function scenesWithTwoVersions<T extends Pick<SavedScene, 'pendingEdit'>>(
  scenes: readonly T[]
): T[] {
  return scenes.filter(scene => scene.pendingEdit);
}
