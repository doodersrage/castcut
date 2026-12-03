/**
 * A scene's screen direction (item 5 of the Short brief, reduced, 2026-12-03): which side of the
 * frame she is on in its two-person shots, so a shot rendered on its own keeps the line — her
 * alone looks toward where the other person stands, and a two-shot keeps her on her side. Shots
 * cut from one master keep their sides already (scene-master.ts); this is for the rest.
 *
 * Read, not set up: from the scene's first kept two-person still, the side her face was found on
 * (run-checks-server.ts). A later two-person take with her on the other side gets a note in its
 * checks ("crosses the line"), never a block. You can swap it per scene (`set`: never read over).
 * Pure.
 */
import type { DaySlot } from './planner';

export type ScreenSide = { lead: 'left' | 'right'; set?: true };

export const SCENE_SCRIPT_SIDES_MAX = 400;

const other = (side: 'left' | 'right') => (side === 'left' ? 'right' : 'left');

/** The key a scene's side is kept under: its script and script scene. */
export function screenSideKey(
  link: { scriptId?: string; sceneId?: string } | undefined
): string | null {
  return link?.scriptId && link.sceneId ? `${link.scriptId}|${link.sceneId}` : null;
}

/** A stored `scriptSides` map, well-formed. */
export function sceneScriptSides(value: unknown): Record<string, ScreenSide> {
  if (!value || typeof value !== 'object') return {};
  const out: Record<string, ScreenSide> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!/^[^|]{1,120}\|[^|]{1,160}$/.test(key)) continue;
    const side = raw as Partial<ScreenSide> | null;
    if (side?.lead !== 'left' && side?.lead !== 'right') continue;
    out[key] = { lead: side.lead, ...(side.set === true ? { set: true as const } : {}) };
  }
  return Object.fromEntries(Object.entries(out).slice(-SCENE_SCRIPT_SIDES_MAX));
}

/** Two people in the shot: she stands on one side, they on the other (script-shots.ts poseLead). */
export function slotIsTwoShot(slot: Pick<DaySlot, 'poseLead'>): boolean {
  return slot.poseLead === 'left' || slot.poseLead === 'right';
}

/** Her alone, turned to someone off frame (script-shots.ts: poseLook `partner`, no one beside). */
export function slotLooksOffFrame(slot: Pick<DaySlot, 'poseLead' | 'poseLook'>): boolean {
  return slot.poseLook === 'partner' && !slotIsTwoShot(slot);
}

/**
 * The shot as the scene's side has it: a two-shot with her on her side; her alone looking toward
 * the other side (where they stand). Anything else — no side yet, a wide of the place, a pose you
 * placed by hand (posePhoto) — as it is.
 */
export function slotWithScreenSide<
  S extends Pick<DaySlot, 'poseLead' | 'poseLook' | 'poseLookSide' | 'posePhoto'>,
>(slot: S, side: ScreenSide | undefined): S {
  if (!side || slot.posePhoto) return slot;
  if (slotIsTwoShot(slot))
    return slot.poseLead === side.lead ? slot : { ...slot, poseLead: side.lead };
  if (slotLooksOffFrame(slot)) {
    const toward = other(side.lead);
    return slot.poseLookSide === toward ? slot : { ...slot, poseLookSide: toward };
  }
  return slot;
}

/**
 * The side a kept two-person still says (its checks: her face found where the shot put her, or —
 * `crossesLine` — on the other side). Null when it says nothing (not two of them, not checked).
 */
export function screenSideOfTake(
  slot: Pick<DaySlot, 'poseLead'>,
  checks:
    | { face?: number; faceMiss?: boolean; faceSide?: 'left' | 'right'; crossesLine?: boolean }
    | undefined
): 'left' | 'right' | null {
  if (!slotIsTwoShot(slot) || !checks || checks.face === undefined) return null;
  // Where her face was found (run-checks-server.ts measures the other side when not on hers).
  if (checks.faceSide) return checks.faceSide;
  if (checks.crossesLine) return other(slot.poseLead!);
  return checks.faceMiss ? null : slot.poseLead!;
}

/** The scene's sides with a kept two-person still read in: only where none is kept yet. */
export function withScreenSideRead(
  sides: Readonly<Record<string, ScreenSide>> | undefined,
  key: string | null,
  read: 'left' | 'right' | null
): Record<string, ScreenSide> | null {
  if (!key || !read || sides?.[key]) return null;
  return { ...(sides ?? {}), [key]: { lead: read } };
}

/** Swapped by you (Short's card): kept as set, never read over. */
export function withScreenSideSwapped(
  sides: Readonly<Record<string, ScreenSide>> | undefined,
  key: string,
  current: 'left' | 'right'
): Record<string, ScreenSide> {
  return { ...(sides ?? {}), [key]: { lead: other(current), set: true } };
}
