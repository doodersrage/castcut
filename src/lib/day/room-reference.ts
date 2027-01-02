import { comfyInputViewUrl } from '@/lib/face/match-client';

const HEADING_WORDS = new Set([
  'int',
  'ext',
  'morning',
  'afternoon',
  'evening',
  'night',
  'day',
  'the',
  'scene',
]);
const placeWordsOf = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(word => word.length > 2 && !HEADING_WORDS.has(word));

/**
 * Whether a shot belongs in its script scene's room: its place words share one with the scene's
 * heading (its id, "ext-park-day"). s22 (2026-11-14): two hotel-suite shots still linked to the
 * park scene from an earlier draft of the script made the park's room a hotel suite, and every
 * park shot was sent it. An id with no place words in it (an older "scene-3"), or a shot with none, is not checked.
 */
export function sceneRoomFits(location: string | null | undefined, sceneId: string): boolean {
  const heading = placeWordsOf(sceneId);
  if (heading.length === 0) return true;
  const words = new Set(placeWordsOf(location ?? ''));
  if (words.size === 0) return true;
  return heading.some(word => words.has(word));
}

/** A script as the same-room check reads it: the shots it has now. */
export type RoomScript = { shots?: readonly { id?: string; madeSceneId?: string }[] };

type RoomShot = {
  id: string;
  keptTakeId?: string;
  takes: readonly { id: string; imageUrl: string; tier?: string }[];
  fromScript?: { scriptId: string; sceneId: string; shotId?: string };
  slot?: { location?: string; poseCamera?: { shot?: string } };
  createdAt?: number;
};

export type RoomReferenceTool = {
  scenes?: readonly RoomShot[];
  scriptRooms?: Record<string, string>;
  run?: { items?: readonly { sceneId: string }[] };
};

/** Why a shot's room wasn't compared (What it did, and the page's status). */
export const ROOM_NOT_COMPARED =
  'its room wasn’t compared — no other shot of its scene in this Short has a kept picture to compare with yet';

/**
 * What a take of `sceneId` is held against for the same room (still/room.ts): its script scene's
 * room photo (one room a scene), else the kept take of that scene's first shot that has one —
 * never the take's own Scene, and only a shot of the same Short: one of its run, else one the
 * script has now (`scriptOf`). A script keeps the Shots of every Short made from it, and an
 * earlier one's room was another room (2027-01-01). `'none'`: no such shot yet, said where the
 * take is. Null for a Scene not from a script, or one that isn't compared at all.
 */
export function roomReferenceOf(
  tool: RoomReferenceTool,
  sceneId: string,
  scriptOf?: (scriptId: string) => RoomScript | null | undefined
): { url: string } | 'none' | null {
  const scene = tool.scenes?.find(entry => entry.id === sceneId);
  const link = scene?.fromScript;
  if (!link?.scriptId || !link.sceneId) return null;
  // A shot still linked to another place's scene (an earlier draft): nothing to hold it against.
  if (!sceneRoomFits(scene?.slot?.location, link.sceneId)) return null;
  // A close-up shows too little of the place to judge: s24 (2026-11-15), its close-ups all in
  // the right place by eye, the check still said 12 of 18 were elsewhere (a blurred background).
  if (scene?.slot?.poseCamera?.shot === 'head') return null;
  const room = tool.scriptRooms?.[`${link.scriptId}|${link.sceneId}`];
  const photo = room ? comfyInputViewUrl(room) : null;
  if (photo) return { url: photo };
  const firstKept = (ofThisShort: (other: RoomShot) => boolean): string | undefined => {
    for (const other of tool.scenes ?? []) {
      if (other.id === sceneId || !ofThisShort(other)) continue;
      if (other.fromScript?.scriptId !== link.scriptId) continue;
      if (other.fromScript.sceneId !== link.sceneId) continue;
      if (!sceneRoomFits(other.slot?.location, link.sceneId)) continue;
      if (other.slot?.poseCamera?.shot === 'head') continue;
      const kept = other.takes.find(
        take => take.id === other.keptTakeId && take.tier !== 'preview'
      );
      if (kept?.imageUrl) return kept.imageUrl;
    }
    return undefined;
  };
  const inRun = new Set((tool.run?.items ?? []).map(item => item.sceneId));
  const ofRun = inRun.has(sceneId) ? firstKept(other => inRun.has(other.id)) : undefined;
  if (ofRun) return { url: ofRun };
  // A shot made on its own (or a run of a few): the shots its script has now, when it is one.
  const shots = scriptOf?.(link.scriptId)?.shots ?? [];
  // By the Shot made for it. By the shot's id only while it names none: an earlier Short's Shots
  // can carry the same ids.
  const shotIds = new Set(shots.flatMap(shot => (shot.id && !shot.madeSceneId ? [shot.id] : [])));
  const madeIds = new Set(shots.flatMap(shot => (shot.madeSceneId ? [shot.madeSceneId] : [])));
  const inScript = (shot: RoomShot) =>
    madeIds.has(shot.id) || Boolean(shot.fromScript?.shotId && shotIds.has(shot.fromScript.shotId));
  const ofScript = scene && inScript(scene) ? firstKept(inScript) : undefined;
  return ofScript ? { url: ofScript } : 'none';
}

/** {@link roomReferenceOf}'s picture; null with nothing to compare. */
export function roomReferenceFor(...args: Parameters<typeof roomReferenceOf>): string | null {
  const reference = roomReferenceOf(...args);
  return reference && reference !== 'none' ? reference.url : null;
}
