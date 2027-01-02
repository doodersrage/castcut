import {
  normalizePhotoPose,
  normalizePoseCameraChoice,
  normalizePoseLookChoice,
  normalizeScenePoseSpec,
} from '@/lib/day/pose-guide';
import { normalizeSpokenLine, normalizeSpokenLineTone } from '../video/ltx25-renderer';
import { readBrowserValue, writeBrowserValue } from '../storage/browser-storage';
import {
  castHasPicture,
  castSyncSnapshot,
  getCharacter,
  loadCharacters,
  roleplaySessionIdForCast,
  type CharacterRecord,
} from '../character/os';
import { castBibleLook } from '../play/cast';
import { saveCharacterBio, upsertCharacterFromRoleplaySession } from '../play/cast';
import { withRoleplayLookPlateFromCast } from '../fitting/room';
import { resolvePlayLoopEntryCharacterId } from '../play/campaign';
import { loadSettingsCache, loadToolSettings, saveToolSettings } from '../settings/cache';
import { DEFAULT_ROLEPLAY_TOOL_CACHE, type RoleplayToolCache } from '../play/settings';
import {
  CUSTOM_ROLEPLAY_PERSONA_ID,
  getRoleplayArchetype,
  isRoleplayBioComplete,
  lastRoleplayStillImage,
  MAX_ROLEPLAY_CLIP_TAKES,
  MAX_ROLEPLAY_REJECTED_SCENES,
  capRoleplayStoryBeats,
  normalizeRoleplayCharacterName,
  normalizeRoleplayContent,
  normalizeRoleplayIsolateSubject,
  normalizeRoleplayPlayAs,
  normalizeRoleplayTone,
  parseRoleplayAllowGore,
  parseRoleplayBio,
  parseRoleplayScenes,
  normalizeRoleplayStoryFacts,
  ROLEPLAY_INTRO_SCENE_ID,
  type RoleplayBio,
  type RoleplayStoryBeat,
  type RoleplayStoryFacts,
} from './roleplay';
import {
  roleplayClipQueueResultPatch,
  roleplayStillQueueResultPatch,
  roleplayClipTakes,
  roleplayStillTakes,
  withoutUnsentStillTake,
  writingRoleplayStillIndex,
} from './roleplay-gallery-takes';
import { scheduleAfterCommit } from '../batch/schedule-after-commit';
import { normalizeStillPromptCheck } from '../still/prompt-audit';
import { castIdForStorySession, guardStoryForSession } from './session-guard';
import { storyHolds } from '../storage/record-list-sync';
import { isStoryListComplete, noteStoryListPartial } from '../storage/story-list-complete';
import { storyWithoutUnwrittenBeat } from './roleplay-story-write';
export const ROLEPLAY_LIBRARY_KEY = 'comfy-prompt-roleplay-library-v1';
export const ROLEPLAY_LIBRARY_UPDATED_EVENT = 'roleplay-library-updated';
export const MAX_ROLEPLAY_LIBRARY_SESSIONS = 24;

export type RoleplayLibrarySession = {
  id: string;
  createdAt: number;
  updatedAt: number;
  title: string;
  coverImageUrl?: string;
  beatCount: number;
  snapshot: RoleplayToolCache;
};

function notifyRoleplayLibraryUpdated(): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') {
    return;
  }
  window.dispatchEvent(new Event(ROLEPLAY_LIBRARY_UPDATED_EVENT));
}

function readString(value: unknown, max = 240): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function normalizeStoryBeat(value: unknown): RoleplayStoryBeat | null {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const record = value as Record<string, unknown>;
  const title = readString(record.title, 80);
  if (!title) {
    return null;
  }
  const blurb = readString(record.blurb, 400) || title;
  const id = readString(record.id, 80) || title;
  const at = typeof record.at === 'number' && Number.isFinite(record.at) ? record.at : Date.now();
  const beat: RoleplayStoryBeat = { id: id || title, title, blurb, at };
  if (record.kind === 'ending' || record.kind === 'plot') {
    beat.kind = record.kind;
  }
  if (typeof record.prompt === 'string' && record.prompt.trim()) {
    beat.prompt = record.prompt.trim().slice(0, 4000);
  }
  if (typeof record.promptId === 'string' && record.promptId.trim()) {
    beat.promptId = record.promptId.trim();
  }
  if (typeof record.imageUrl === 'string' && record.imageUrl.trim()) {
    beat.imageUrl = record.imageUrl.trim();
  }
  if (
    record.stillStatus === 'writing' ||
    record.stillStatus === 'queued' ||
    record.stillStatus === 'running' ||
    record.stillStatus === 'completed' ||
    record.stillStatus === 'error'
  ) {
    beat.stillStatus = record.stillStatus;
  }
  if (Array.isArray(record.stillTakes)) {
    beat.stillTakes = record.stillTakes
      .filter((take): take is NonNullable<RoleplayStoryBeat['stillTakes']>[number] =>
        Boolean(take && typeof take === 'object')
      )
      .slice(-8);
  }
  if (typeof record.stillTakeIndex === 'number' && Number.isInteger(record.stillTakeIndex)) {
    beat.stillTakeIndex = record.stillTakeIndex;
  }
  if (typeof record.clipPromptId === 'string' && record.clipPromptId.trim()) {
    beat.clipPromptId = record.clipPromptId.trim();
  }
  if (typeof record.clipUrl === 'string' && record.clipUrl.trim()) {
    beat.clipUrl = record.clipUrl.trim();
  }
  if (
    record.clipStatus === 'writing' ||
    record.clipStatus === 'queued' ||
    record.clipStatus === 'running' ||
    record.clipStatus === 'completed' ||
    record.clipStatus === 'error'
  ) {
    beat.clipStatus = record.clipStatus;
  }
  if (Array.isArray(record.clipTakes)) {
    beat.clipTakes = record.clipTakes
      .filter((take): take is NonNullable<RoleplayStoryBeat['clipTakes']>[number] =>
        Boolean(take && typeof take === 'object')
      )
      .slice(-MAX_ROLEPLAY_CLIP_TAKES);
  }
  if (typeof record.clipTakeIndex === 'number' && Number.isInteger(record.clipTakeIndex)) {
    beat.clipTakeIndex = record.clipTakeIndex;
  }
  const pose = normalizeScenePoseSpec(record.pose);
  if (pose) {
    beat.pose = pose;
  }
  if (typeof record.line === 'string' && record.line.trim()) {
    beat.line = normalizeSpokenLine(record.line);
  }
  if (record.lineFullFrame === true) beat.lineFullFrame = true;
  if (typeof record.narration === 'string' && record.narration.trim()) {
    beat.narration = record.narration.replace(/\s+/g, ' ').trim().slice(0, 140);
  }
  const lineTone = normalizeSpokenLineTone(record.lineTone);
  if (lineTone) beat.lineTone = lineTone;
  if (typeof record.clipRenderPromptId === 'string' && record.clipRenderPromptId.trim()) {
    beat.clipRenderPromptId = record.clipRenderPromptId.trim().slice(0, 160);
  }
  if (typeof record.extendJobId === 'string' && record.extendJobId.trim()) {
    beat.extendJobId = record.extendJobId.trim().slice(0, 80);
  }
  if (typeof record.replyLine === 'string' && record.replyLine.trim()) {
    beat.replyLine = normalizeSpokenLine(record.replyLine);
  }
  if (typeof record.suggestedLine === 'string' && record.suggestedLine.trim()) {
    beat.suggestedLine = normalizeSpokenLine(record.suggestedLine);
  }
  if (typeof record.poseLayout === 'string' && record.poseLayout.trim()) {
    beat.poseLayout = record.poseLayout.trim().slice(0, 40);
  }
  if (typeof record.poseVariant === 'number' && record.poseVariant > 0) {
    beat.poseVariant = Math.min(99, Math.floor(record.poseVariant));
  }
  const posePhoto = normalizePhotoPose(record.posePhoto);
  if (posePhoto) {
    beat.posePhoto = posePhoto;
  }
  const poseCamera = normalizePoseCameraChoice(record.poseCamera);
  if (poseCamera) {
    beat.poseCamera = poseCamera;
  }
  if (record.poseLead === 'left' || record.poseLead === 'right') {
    beat.poseLead = record.poseLead;
  }
  const poseLook = normalizePoseLookChoice(record.poseLook);
  if (poseLook) {
    beat.poseLook = poseLook;
  }
  // Without it a restored story would lose "write this scene's still again" on an edited scene.
  if (record.textEdited === true) {
    beat.textEdited = true;
  }
  if (record.stillWriteInterrupted === true) {
    beat.stillWriteInterrupted = true;
  }
  // A saved story used to come back without these: the next scene lost the continuity brief of
  // the one before it, and the pose / face checks and the picked take were forgotten.
  if (typeof record.stillBrief === 'string' && record.stillBrief.trim()) {
    beat.stillBrief = record.stillBrief.trim().slice(0, 600);
  }
  if (typeof record.poseGuideUrl === 'string' && record.poseGuideUrl.trim()) {
    beat.poseGuideUrl = record.poseGuideUrl.trim();
  }
  if (record.poseGuideExpect && typeof record.poseGuideExpect === 'object') {
    beat.poseGuideExpect = record.poseGuideExpect as RoleplayStoryBeat['poseGuideExpect'];
  }
  if (record.poseMatch && typeof record.poseMatch === 'object') {
    beat.poseMatch = record.poseMatch as RoleplayStoryBeat['poseMatch'];
  }
  if (record.faceMatch && typeof record.faceMatch === 'object') {
    beat.faceMatch = record.faceMatch as RoleplayStoryBeat['faceMatch'];
  }
  if (Array.isArray(record.angles)) {
    const angles = (record.angles as Array<Record<string, unknown>>)
      .filter(angle => angle && (angle.kind === 'face' || angle.kind === 'detail'))
      .map(angle => ({
        kind: angle.kind as 'face' | 'detail',
        imageUrl: readString(angle.imageUrl, 2048),
        for: readString(angle.for, 2048),
      }))
      .filter(angle => angle.imageUrl && angle.for)
      .slice(0, 4);
    if (angles.length) beat.angles = angles;
  }
  if (record.marksCheck && typeof record.marksCheck === 'object') {
    const marks = record.marksCheck as Record<string, unknown>;
    const imageUrl = readString(marks.imageUrl, 2048);
    if (imageUrl) {
      beat.marksCheck = {
        imageUrl,
        note: readString(marks.note, 300),
        ...(marks.repaired === true ? { repaired: true } : {}),
      };
    }
  }
  if (record.shotCut && typeof record.shotCut === 'object') {
    const cut = record.shotCut as Record<string, unknown>;
    const promptId = readString(cut.promptId, 160);
    if (promptId) beat.shotCut = { promptId, note: readString(cut.note, 300) };
  }
  if (record.stillTakePinned === true) {
    beat.stillTakePinned = true;
  }
  if (record.stillTakeAutoPicked === true) {
    beat.stillTakeAutoPicked = true;
  }
  const promptCheck = normalizeStillPromptCheck(record.promptCheck);
  if (promptCheck) {
    beat.promptCheck = promptCheck;
  }
  const referenceNote = readString(record.referenceNote, 600);
  if (referenceNote) {
    beat.referenceNote = referenceNote;
  }
  const castId = readString(record.castId, 120);
  if (castId) {
    beat.castId = castId;
  }
  return beat;
}

function normalizeBio(value: unknown): RoleplayBio | undefined {
  if (!value || typeof value !== 'object') {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const name = readString(record.name, 80);
  const look = readString(record.look, 800) || readString(record.appearance, 800);
  const personality = readString(record.personality, 800) || readString(record.bio, 800);
  if (!name || !look || !personality) {
    return undefined;
  }
  return parseRoleplayBio(value);
}

export function roleplaySessionTitle(snapshot: RoleplayToolCache): string {
  const named = normalizeRoleplayCharacterName(snapshot.characterName);
  if (named) {
    return named;
  }
  const bioName = snapshot.bio?.name.trim();
  if (bioName) {
    return bioName;
  }
  if (snapshot.personaId === CUSTOM_ROLEPLAY_PERSONA_ID) {
    return snapshot.customPersona?.trim().slice(0, 40) || 'Custom roleplay';
  }
  return getRoleplayArchetype(snapshot.personaId)?.label ?? 'Untitled story';
}

export function roleplaySessionBeatCount(story: RoleplayStoryBeat[] | undefined): number {
  return (story ?? []).filter(beat => beat.id !== ROLEPLAY_INTRO_SCENE_ID).length;
}

export function roleplaySessionHasProgress(cache: RoleplayToolCache | undefined): boolean {
  if (!cache) {
    return false;
  }
  if (cache.bio?.name.trim() && cache.bio.look.trim()) {
    return true;
  }
  return (cache.story ?? []).some(beat => beat.title.trim());
}

export function normalizeRoleplayLibrarySnapshot(value: unknown): RoleplayToolCache | null {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const record = value as Record<string, unknown>;
  const story = Array.isArray(record.story)
    ? capRoleplayStoryBeats(
        record.story
          .map(entry => normalizeStoryBeat(entry))
          .filter((entry): entry is RoleplayStoryBeat => Boolean(entry))
      )
    : [];
  const bio = normalizeBio(record.bio);
  const storyFacts = normalizeRoleplayStoryFacts(record.storyFacts);
  const rejectedScenes = Array.isArray(record.rejectedScenes)
    ? parseRoleplayScenes(record.rejectedScenes).slice(-MAX_ROLEPLAY_REJECTED_SCENES)
    : [];
  return {
    personaId: readString(record.personaId, 80) || DEFAULT_ROLEPLAY_TOOL_CACHE.personaId,
    customPersona: readString(record.customPersona, 400) || undefined,
    characterName:
      normalizeRoleplayCharacterName(
        typeof record.characterName === 'string' ? record.characterName : undefined
      ) || undefined,
    extraHints: readString(record.extraHints, 800) || undefined,
    setting: readString(record.setting, 200) || undefined,
    tone: normalizeRoleplayTone(typeof record.tone === 'string' ? record.tone : undefined),
    content: normalizeRoleplayContent(
      typeof record.content === 'string' ? record.content : undefined
    ),
    playAs: normalizeRoleplayPlayAs(typeof record.playAs === 'string' ? record.playAs : undefined),
    referenceImageUrl: readString(record.referenceImageUrl, 2000) || undefined,
    referenceImageFilename: readString(record.referenceImageFilename, 240) || undefined,
    referenceOriginalUrl: readString(record.referenceOriginalUrl, 2000) || undefined,
    referenceOriginalFilename: readString(record.referenceOriginalFilename, 240) || undefined,
    isolateSubject: normalizeRoleplayIsolateSubject(record.isolateSubject),
    referenceIsolated: record.referenceIsolated === true,
    bio,
    story,
    ...(rejectedScenes.length > 0 ? { rejectedScenes } : {}),
    ...(storyFacts ? { storyFacts } : {}),
    autoQueue: record.autoQueue !== false,
    allowGore: parseRoleplayAllowGore(record.allowGore),
    activeSessionId: readString(record.activeSessionId, 80) || undefined,
    wardrobeId: readString(record.wardrobeId, 120) || undefined,
    wardrobeCategoryFilter:
      typeof record.wardrobeCategoryFilter === 'string'
        ? (record.wardrobeCategoryFilter as RoleplayToolCache['wardrobeCategoryFilter'])
        : undefined,
    customGarmentImageUrl: readString(record.customGarmentImageUrl, 2000) || undefined,
    customGarmentImageFilename: readString(record.customGarmentImageFilename, 240) || undefined,
    customGarmentDescription: readString(record.customGarmentDescription, 800) || undefined,
  };
}

export function normalizeRoleplayLibrarySession(value: unknown): RoleplayLibrarySession | null {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const record = value as Record<string, unknown>;
  const normalized = normalizeRoleplayLibrarySnapshot(record.snapshot ?? record);
  if (!normalized) {
    return null;
  }
  const id = readString(record.id, 80) || `roleplay-${crypto.randomUUID()}`;
  // A Cast's session never holds another Cast's scenes (story-session-guard.ts).
  const guarded = guardStoryForSession(normalized.story, id);
  const snapshot =
    guarded.story === normalized.story ? normalized : { ...normalized, story: guarded.story };
  if (!roleplaySessionHasProgress(snapshot)) {
    return null;
  }
  const createdAt =
    typeof record.createdAt === 'number' && Number.isFinite(record.createdAt)
      ? record.createdAt
      : Date.now();
  const updatedAt =
    typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt)
      ? record.updatedAt
      : createdAt;
  const cover = lastRoleplayStillImage(snapshot.story)?.url;
  return {
    id,
    createdAt,
    updatedAt,
    title: readString(record.title, 80) || roleplaySessionTitle(snapshot),
    ...(cover ? { coverImageUrl: cover } : {}),
    beatCount: roleplaySessionBeatCount(snapshot.story),
    snapshot: { ...snapshot, activeSessionId: id },
  };
}

export function loadRoleplayLibrary(): RoleplayLibrarySession[] {
  const raw = readBrowserValue<unknown>(ROLEPLAY_LIBRARY_KEY) ?? [];
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw
    .map(entry => normalizeRoleplayLibrarySession(entry))
    .filter((entry): entry is RoleplayLibrarySession => Boolean(entry))
    .sort((left, right) => right.updatedAt - left.updatedAt)
    .slice(0, MAX_ROLEPLAY_LIBRARY_SESSIONS);
}

export function saveRoleplayLibrary(sessions: RoleplayLibrarySession[]): void {
  if (sessions.length >= MAX_ROLEPLAY_LIBRARY_SESSIONS) noteStoryListPartial();
  writeBrowserValue(
    ROLEPLAY_LIBRARY_KEY,
    sessions
      .map(entry => normalizeRoleplayLibrarySession(entry))
      .filter((entry): entry is RoleplayLibrarySession => Boolean(entry))
      .sort((left, right) => right.updatedAt - left.updatedAt)
      .slice(0, MAX_ROLEPLAY_LIBRARY_SESSIONS)
  );
  notifyRoleplayLibraryUpdated();
}

/**
 * The draft as a library session. One without a bible (cleared on the Cast page) has the Cast's:
 * a bible written there since is not lost to Story's save. Only Clear bible removes one.
 */
export function snapshotRoleplaySession(
  cache: RoleplayToolCache,
  id?: string
): RoleplayLibrarySession | null {
  const snapshot = normalizeRoleplayLibrarySnapshot({
    ...cache,
    activeSessionId: id?.trim() || cache.activeSessionId,
  });
  if (!snapshot || !roleplaySessionHasProgress(snapshot)) {
    return null;
  }
  const sessionId = snapshot.activeSessionId?.trim() || `roleplay-${crypto.randomUUID()}`;
  const existing = loadRoleplayLibrary().find(entry => entry.id === sessionId);
  const now = Date.now();
  const bio = snapshot.bio ?? castOfStorySession(sessionId)?.bio;
  return normalizeRoleplayLibrarySession({
    id: sessionId,
    createdAt: existing?.createdAt ?? serverStories.get(sessionId)?.session.createdAt ?? now,
    updatedAt: now,
    title: roleplaySessionTitle({ ...snapshot, bio }),
    snapshot: { ...snapshot, bio, activeSessionId: sessionId },
  });
}

function sameStoryIgnoringTime(a: RoleplayLibrarySession, b: RoleplayLibrarySession): boolean {
  const strip = (session: RoleplayLibrarySession) =>
    JSON.stringify({ ...session, updatedAt: 0, snapshot: { ...session.snapshot } });
  return strip(a) === strip(b);
}

export function upsertRoleplayLibrarySession(
  session: RoleplayLibrarySession
): RoleplayLibrarySession {
  const normalized = normalizeRoleplayLibrarySession(session);
  if (!normalized) {
    return session;
  }
  // Unchanged but for the time: keep the stored copy. Story saved itself on every visit, and
  // stories now merge across devices by time — a fresh time on unchanged data would beat a real
  // edit made on another device.
  const library = loadRoleplayLibrary();
  const stored = library.find(entry => entry.id === normalized.id);
  if (stored && sameStoryIgnoringTime(stored, normalized)) {
    return stored;
  }
  const next = [normalized, ...library.filter(entry => entry.id !== normalized.id)].slice(
    0,
    MAX_ROLEPLAY_LIBRARY_SESSIONS
  );
  saveRoleplayLibrary(next);
  return normalized;
}

/** The Story session open now, as stored (read when an Undo runs; the page may be gone). */
export function storedStorySessionId(): string | undefined {
  return (
    loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE).activeSessionId?.trim() || undefined
  );
}

const hasScenes = (story: RoleplayStoryBeat[] | undefined) => Boolean(story?.length);

type SceneRef = Pick<RoleplayStoryBeat, 'id' | 'at'>;
const isSameScene = (a: SceneRef, b: SceneRef) => a.id === b.id && a.at === b.at;

/**
 * The listed story to show instead of this draft: one the person hasn't seen (none of the draft's
 * scenes are in it), while nothing in the draft is written yet. Null: the draft is right.
 */
export function listedStoryToShow(
  draft: Pick<RoleplayToolCache, 'activeSessionId' | 'story'>
): RoleplayLibrarySession | null {
  const listed = getRoleplayLibrarySession(draft.activeSessionId ?? '');
  const story = listed?.snapshot.story;
  if (!listed || !story || !hasScenes(story) || storyHolds(draft.story) === 2) return null;
  const seen = draft.story?.some(scene => story.some(entry => isSameScene(entry, scene)));
  return seen ? null : listed;
}

/** Another kit than the one Story opened with or filled in (noteStoryKitFilled). */
function hasPickedKit({ id, snapshot }: Pick<RoleplayLibrarySession, 'id' | 'snapshot'>): boolean {
  return Boolean(
    snapshot.wardrobeId &&
    openedStory?.sessionId === id &&
    snapshot.wardrobeId !== openedStory.snapshot?.wardrobeId
  );
}

/**
 * Clothes a person picked for the story: a photo or its words, which Story never puts in by itself,
 * or another kit.
 */
function hasPickedClothes({
  id,
  snapshot,
}: Pick<RoleplayLibrarySession, 'id' | 'snapshot'>): boolean {
  return Boolean(
    snapshot.customGarmentImageUrl ||
    snapshot.customGarmentImageFilename ||
    snapshot.customGarmentDescription ||
    hasPickedKit({ id, snapshot })
  );
}

/** Clothes picked in this draft that go as its listed story is shown instead (listedStoryToShow). */
export function losesPickedClothes(draft: RoleplayToolCache): boolean {
  const id = draft.activeSessionId?.trim() ?? '';
  const listed = getRoleplayLibrarySession(id)?.snapshot;
  return (
    hasPickedClothes({ id, snapshot: draft }) &&
    (
      [
        'customGarmentImageUrl',
        'customGarmentImageFilename',
        'customGarmentDescription',
        'wardrobeId',
      ] as const
    ).some(field => (draft[field]?.trim() || '') !== (listed?.[field] ?? ''))
  );
}

/**
 * A draft with no scene, no clothes picked (#1126) and just the bible Story made from its Cast:
 * opened, nothing written. Also the one made up while the Cast had none: the page still has it for
 * a moment after Undo.
 */
function isOnlyOpened(session: RoleplayLibrarySession): boolean {
  if (hasScenes(session.snapshot.story) || getRoleplayLibrarySession(session.id)) return false;
  if (hasPickedClothes(session)) return false;
  const cast = castOfStorySession(session.id);
  const made = cast && storyMadeFromCast(cast);
  if (!made) return false;
  const madeUp = bibleMadeFor({ ...cast, bio: undefined }) ?? undefined;
  return [made, { ...made, bio: madeUp }].some(
    draft =>
      JSON.stringify(normalizeRoleplayLibrarySnapshot(draft)?.bio) ===
      JSON.stringify(session.snapshot.bio)
  );
}

/** Saves the draft and its Cast whole, by saveOpenStory's rule on what is saved at all. */
export function persistRoleplayLibraryFromCache(
  cache: RoleplayToolCache
): { session: RoleplayLibrarySession; cache: RoleplayToolCache } | null {
  const session = snapshotRoleplaySession(cache);
  if (!session || isOnlyOpened(session)) return null;
  if (listedStoryToShow(session.snapshot) || isShownUnchanged(session)) return null;
  const saved = upsertRoleplayLibrarySession(session);
  upsertCharacterFromRoleplaySession(saved);
  return {
    session: saved,
    cache: { ...cache, ...saved.snapshot, activeSessionId: saved.id },
  };
}

/** A short mark of a story's scenes, bible and clothing photo: the same ones give the same mark. */
function writtenMark({ snapshot }: RoleplayLibrarySession): string {
  const text = JSON.stringify([
    snapshot.story,
    snapshot.bio,
    snapshot.customGarmentImageUrl,
    snapshot.customGarmentImageFilename,
    snapshot.customGarmentDescription,
  ]);
  let mark = 0;
  for (let at = 0; at < text.length; at += 1) mark = (mark * 31 + text.charCodeAt(at)) | 0;
  return `${text.length}-${mark}`;
}

/**
 * What the server has for the stories this browser's list lacks, as it answered this page (null:
 * nothing): the list keeps 24, the server all. The mark tells whether it was changed here (writtenMark).
 * In memory only: after a reload Story asks again.
 */
const serverStories = new Map<string, { session: RoleplayLibrarySession; mark: string } | null>();

/** Stories whose autosave has waited for the server and not run since. In memory only. */
const waitedStories = new Set<string>();

/** The server's answer. Returns the story for Story to show: none once its scenes were cleared here. */
export function noteServerStory(
  sessionId: string,
  found: RoleplayLibrarySession | null
): RoleplayLibrarySession | null {
  serverStories.set(sessionId, found && { session: found, mark: markOfDraft(found) });
  const listed = getRoleplayLibrarySession(sessionId);
  if (!found || !listed || hasScenes(listed.snapshot.story)) return found;
  // Cleared while this answer was on its way: one story, and the listed copy is the newer.
  if (listed.createdAt === found.createdAt && listed.updatedAt > found.updatedAt) return null;
  // Clothes picked before the answer are listed, without a scene (#1126): the real story goes there.
  return upsertRoleplayLibrarySession(found);
}

/** As a new page starts. */
export function resetServerStoriesForTests(): void {
  serverStories.clear();
  waitedStories.clear();
}

function markOfDraft(session: RoleplayLibrarySession): string {
  return writtenMark(snapshotRoleplaySession(storyDraftFromServer(session)) ?? session);
}

/**
 * The draft has scenes, and neither the list nor the server's answer says when its story was begun:
 * saved now it would look begun just now, and scenes cleared from it would come back (newerStory).
 */
export function storyWaitsForServer(
  draft: Pick<RoleplayToolCache, 'activeSessionId' | 'story'>
): boolean {
  const id = draft.activeSessionId?.trim();
  if (!id || storyHolds(draft.story) !== 2 || isStoryListComplete()) return false;
  const waits = !serverStories.has(id) && !hasScenes(getRoleplayLibrarySession(id)?.snapshot.story);
  if (waits) waitedStories.add(id);
  return waits;
}

function autosaveWaits(draft: RoleplayToolCache): boolean {
  if (storyWaitsForServer(draft)) return true;
  // A load has put newer scenes in the list and Story hasn't shown them yet.
  const id = draft.activeSessionId?.trim() ?? '';
  if (waitedStories.has(id) && newerSavedScenes(draft)) return true;
  // Caught up: from here on, fewer scenes than the list has are scenes taken out here.
  waitedStories.delete(id);
  return false;
}

/** As the server has it and not in the list: saving it would push another off the list. */
function isShownUnchanged(session: RoleplayLibrarySession): boolean {
  return (
    serverStories.get(session.id)?.mark === writtenMark(session) &&
    !hasPickedKit(session) &&
    !getRoleplayLibrarySession(session.id)
  );
}

/** For Story to open: a story the server has and this browser's list doesn't. */
export function storyDraftFromServer(session: RoleplayLibrarySession): RoleplayToolCache {
  const cast = castOfStorySession(session.id);
  return cast ? storyDraftForCast(session, cast) : applyRoleplayLibrarySession(session);
}

/** The saved story's scenes when it has all of the draft's, unchanged, and more; else null. */
export function newerSavedScenes(draft: RoleplayToolCache): RoleplayStoryBeat[] | null {
  const id = draft.activeSessionId ?? '';
  const server = getRoleplayLibrarySession(id) ?? serverStories.get(id)?.session;
  const theirs = server && snapshotRoleplaySession(storyDraftFromServer(server))?.snapshot;
  const ours = snapshotRoleplaySession(draft)?.snapshot;
  if (!theirs?.story || !ours?.story?.length || theirs.story.length <= ours.story.length)
    return null;
  if (JSON.stringify(theirs.bio) !== JSON.stringify(ours.bio)) return null;
  const has = new Set(theirs.story.map(scene => JSON.stringify(scene)));
  return ours.story.every(scene => has.has(JSON.stringify(scene))) ? theirs.story : null;
}

/** The open story if only the server has it: into the list, to take scenes out of it. */
function listServerStory(sessionId: string): RoleplayLibrarySession | null {
  const found = serverStories.get(sessionId);
  return found ? upsertRoleplayLibrarySession(found.session) : null;
}

function saveListedScenes(listed: RoleplayLibrarySession, story: RoleplayStoryBeat[]): void {
  if (story.length !== listed.snapshot.story?.length) {
    upsertRoleplayLibrarySession({
      ...listed,
      updatedAt: Math.max(Date.now(), listed.updatedAt + 1),
      snapshot: {
        ...listed.snapshot,
        story,
        ...(story.length === 0 ? { rejectedScenes: [] } : {}),
      },
    });
  }
}

/**
 * A scene that couldn't be written leaves the listed story too; the others stay. `sessionId` is
 * the story it was begun in; one that had no id yet is found by the scene.
 */
export function dropUnwrittenListedScene(sessionId: string | undefined, beat: SceneRef): void {
  const listed = sessionId
    ? getRoleplayLibrarySession(sessionId)
    : loadRoleplayLibrary().find(entry =>
        entry.snapshot.story?.some(scene => isSameScene(scene, beat))
      );
  if (listed) {
    saveListedScenes(listed, storyWithoutUnwrittenBeat(listed.snapshot.story ?? [], beat));
  }
}

/** How a scene's still or clip ended. */
export type SceneResult = {
  what: 'still' | 'clip';
  /** sent: its job number is `promptId`; failed: nothing was sent; waits: as before it began. */
  state: 'sent' | 'failed' | 'waits' | 'not asked';
  promptId?: string;
  /** The clip a "Continue" goes on from. */
  continues?: string;
  /** What was written for it. */
  words?: Pick<RoleplayStoryBeat, 'prompt' | 'stillBrief'>;
};

/**
 * The scene with the result of a job begun on it. Only its words, state, job number and take are
 * touched, and the take is worked out from the scene's own of now, so what was made there since
 * stays. 'full': it was filled meanwhile. Null: its text was changed, it has the result, or nothing
 * waits for it.
 */
function sceneWithResult(
  now: RoleplayStoryBeat | undefined,
  began: RoleplayStoryBeat,
  { what, state, promptId, continues, words }: SceneResult
): RoleplayStoryBeat | 'full' | null {
  const text = (beat: RoleplayStoryBeat) =>
    JSON.stringify([
      readString(beat.title, 80),
      readString(beat.blurb, 400),
      readString(beat.prompt, 4000),
    ]);
  if (!now || text(now) !== text(began)) return null;
  const isNew = (id: string | undefined) => !promptId || id?.trim() !== promptId;
  if (what === 'clip') {
    const takes = roleplayClipTakes(now);
    if (!takes.every(take => isNew(take.clipPromptId))) return null;
    const waits = now.clipStatus === 'writing' && !now.clipPromptId?.trim();
    if (state === 'waits') return waits ? { ...now, clipStatus: undefined } : null;
    const writing = takes.some(take => take.clipStatus === 'writing');
    if (!writing && !(state === 'sent' && takes.length > 0)) return null;
    const patch = roleplayClipQueueResultPatch(now, promptId, continues);
    return state === 'sent' && Object.keys(patch).length === 0 ? 'full' : { ...now, ...patch };
  }
  const takes = roleplayStillTakes(now);
  if (!takes.every(take => isNew(take.promptId))) return null;
  // Interrupted: the story was opened and left again while its words were written.
  const interrupted = now.stillStatus === 'error' && now.stillWriteInterrupted === true;
  const writing = writingRoleplayStillIndex(now) >= 0 || (interrupted && !now.promptId?.trim());
  if (!writing && !(state === 'sent' && takes.length > 0)) return null;
  const patch =
    state === 'waits'
      ? withoutUnsentStillTake(now)
      : state === 'not asked'
        ? { stillStatus: undefined }
        : roleplayStillQueueResultPatch(now, promptId);
  if (state === 'sent' && Object.keys(patch).length === 0) return 'full';
  return {
    ...now,
    ...(words
      ? {
          prompt: words.prompt,
          ...(words.stillBrief ? { stillBrief: words.stillBrief } : {}),
          textEdited: undefined,
          stillWriteInterrupted: undefined,
        }
      : {}),
    ...patch,
  };
}

/**
 * A job of a story that isn't open any more has ended: its result goes on its own scene in the
 * listed story, as that story is now. The story's time moves on by the least there is, so a change
 * made elsewhere since wins over this one. Whether it was saved; 'full': the scene has no room.
 */
export function saveListedSceneResult(
  sessionId: string | undefined,
  began: RoleplayStoryBeat,
  result: SceneResult
): boolean | 'full' {
  const withResult = (story: RoleplayStoryBeat[] | undefined) => {
    const now = story?.find(scene => isSameScene(scene, began));
    const next = sceneWithResult(now, began, result);
    if (next === 'full' || !next) return next;
    return story!.map(scene => (scene === now ? next : scene));
  };
  const library = loadRoleplayLibrary();
  const listed = library.find(entry =>
    sessionId
      ? entry.id === sessionId
      : entry.snapshot.story?.some(scene => isSameScene(scene, began))
  );
  const story = withResult(listed?.snapshot.story);
  if (!listed || !story) return false;
  if (story === 'full') return 'full';
  saveRoleplayLibrary(
    library.map(entry =>
      entry === listed
        ? { ...listed, updatedAt: listed.updatedAt + 1, snapshot: { ...listed.snapshot, story } }
        : entry
    )
  );
  // The story may have been opened from the list just before: the draft gets the result too.
  scheduleAfterCommit(() => {
    const draft = loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE);
    const opened = draft.activeSessionId === listed.id ? withResult(draft.story) : null;
    if (opened && opened !== 'full') saveToolSettings('roleplay', { ...draft, story: opened });
  });
  return true;
}

/**
 * A person took these scenes out of the open story (Start over, Undo last scene): they leave the
 * listed one too. Scenes the person hasn't seen stay, and Story shows them; true when there are any.
 */
export function clearListedScenes(
  sessionId: string | undefined,
  seen: readonly SceneRef[]
): boolean {
  const id = sessionId ?? '';
  const listed = getRoleplayLibrarySession(id) ?? listServerStory(id);
  if (!listed) return false;
  const kept = (listed.snapshot.story ?? []).filter(
    entry => !seen.some(scene => isSameScene(entry, scene))
  );
  saveListedScenes(listed, kept);
  if (kept.length > 0) notifyRoleplayLibraryUpdated();
  return kept.length > 0;
}

/** The Cast a Story session belongs to: its own record before a copy an older version made. */
export function castOfStorySession(sessionId: string): CharacterRecord | undefined {
  const owners = loadCharacters().filter(cast => roleplaySessionIdForCast(cast.id) === sessionId);
  return owners.find(cast => !cast.id.startsWith('char-rp-')) ?? owners[0];
}

export function castOfStoryWasRemoved(sessionId: string): boolean {
  return castSyncSnapshot().characterRemovedIds.some(
    id => roleplaySessionIdForCast(id) === sessionId
  );
}

/** Said of a Cast nobody has described yet, so that its story can open. */
const STAND_IN_PERSONALITY = 'to be discovered';

/**
 * A Cast with no bible takes the one its own story already holds. Never a stand-in one, and never
 * one written for another name.
 */
function storyBibleFills(cast: CharacterRecord, bio: RoleplayBio | undefined): boolean {
  const name = bio?.name?.trim().toLowerCase();
  return (
    !cast.bio &&
    isRoleplayBioComplete(bio) &&
    bio?.personality.trim() !== STAND_IN_PERSONALITY &&
    [cast.name, cast.characterName].some(own => own?.trim().toLowerCase() === name)
  );
}

/** What a Story save writes onto the session's Cast. Its looks and pictures stay the Cast's own. */
const STORY_CAST_FIELDS = [
  'bio',
  'characterName',
  'personaId',
  'customPersona',
  'setting',
  'tone',
  'content',
  'playAs',
] as const;

/**
 * The session a job is sent for, with what its Cast has now. The job began with older values, and
 * what was changed since would be lost (#920). The job's bible only where the Cast has none.
 */
export function withCastFieldsOfNow(session: RoleplayLibrarySession): RoleplayLibrarySession {
  const cast = castOfStorySession(session.id);
  if (!cast) return session;
  const own = Object.fromEntries(STORY_CAST_FIELDS.map(field => [field, cast[field]]));
  return {
    ...session,
    title: cast.name,
    snapshot: { ...session.snapshot, ...own, bio: cast.bio ?? session.snapshot.bio },
  };
}

/** Story's draft as the page opened it, or last saved it: null until the page has opened one. */
let openedStory: { sessionId: string | undefined; snapshot: RoleplayToolCache | null } | null =
  null;

/**
 * Story opened this draft (a link, a visit, a Cast switch): what is in it so far is not an edit.
 * Null: no draft is open, so a save keeps the Cast as it is.
 */
export function noteStoryOpened(draft: RoleplayToolCache | null): void {
  openedStory = draft && {
    sessionId: draft.activeSessionId?.trim() || undefined,
    snapshot: normalizeRoleplayLibrarySnapshot(draft),
  };
}

/** Story filled in the kit of the Cast's outfit by itself: not an edit either. */
export function noteStoryKitFilled(sessionId: string | undefined, wardrobeId: string): void {
  if (openedStory?.snapshot && openedStory.sessionId === sessionId) {
    openedStory = { ...openedStory, snapshot: { ...openedStory.snapshot, wardrobeId } };
  }
}

/**
 * Story's own save (the autosave, and the draft it leaves for another Cast's). A story that was
 * only opened is not listed, and one without a written scene never replaces a listed one the person
 * hasn't seen (listedStoryToShow): stories merge whole, by time. The Cast gets only what changed
 * since Story opened it: opening a page is not an edit, and the draft can hold stand-in text, a look
 * pack's setting, or an older bible than the Cast's (#643). The one gap it fills is a missing bible
 * (storyBibleFills). A story with no Cast yet is saved with one, as before; a Cast that was removed
 * meanwhile stays removed (#734).
 *
 * The autosave lists nothing while the server's answer is waited for (autosaveWaits): the draft is
 * stored all the same. A draft that is left for another Cast's is listed, so it can't be lost.
 */
export function saveOpenStory(
  draft: RoleplayToolCache,
  { autosave = false }: { autosave?: boolean } = {}
): { session: RoleplayLibrarySession; cast: CharacterRecord | undefined } | null {
  const story = snapshotRoleplaySession(draft);
  if (!story || listedStoryToShow(story.snapshot)) {
    return null;
  }
  const cast = castOfStorySession(story.id);
  const removed = !cast && castOfStoryWasRemoved(story.id);
  // A Cast made in Story takes its story along when it is removed. The open draft stays.
  // One still waiting for the server was never listed: it is another's, and is kept.
  const neverListed = Boolean(castIdForStorySession(story.id)) && waitedStories.has(story.id);
  if (removed && !neverListed && !getRoleplayLibrarySession(story.id)) {
    return null;
  }
  // What was changed in the bible or a setting still goes to the Cast.
  const notListed =
    (autosave && autosaveWaits(draft)) || isOnlyOpened(story) || isShownUnchanged(story);
  if (notListed && (!cast || openedStory?.sessionId !== story.id)) {
    return null;
  }
  const session = notListed ? story : upsertRoleplayLibrarySession(story);
  // Another session than the one opened: the person picked it in the story library.
  if (!cast || (openedStory && openedStory.sessionId !== session.id)) {
    const saved = removed ? undefined : upsertCharacterFromRoleplaySession(session);
    // What was typed since the Cast was removed is still to be saved to it, should it come back.
    if (!removed || openedStory?.sessionId !== session.id) {
      noteStoryOpened(session.snapshot);
    }
    return { session, cast: saved };
  }
  const opened = openedStory?.snapshot;
  const edited = openedStory
    ? STORY_CAST_FIELDS.filter(
        field =>
          JSON.stringify(session.snapshot[field]) !== JSON.stringify(opened?.[field]) ||
          (field === 'bio' && storyBibleFills(cast, session.snapshot.bio))
      )
    : [];
  // Story turns to From photo by itself for a Cast with a plate.
  const castEdits = edited.filter(
    field => !(field === 'playAs' && session.snapshot.playAs === 'photo' && castHasPicture(cast))
  );
  if (castEdits.length === 0) {
    return notListed ? null : { session, cast };
  }
  const kept = Object.fromEntries(
    STORY_CAST_FIELDS.filter(field => !castEdits.includes(field)).map(field => [field, cast[field]])
  );
  const renamed = castEdits.includes('bio') || castEdits.includes('characterName');
  const saved = upsertCharacterFromRoleplaySession({
    ...session,
    title: renamed ? session.title : cast.name,
    snapshot: { ...session.snapshot, ...kept },
  });
  noteStoryOpened(session.snapshot);
  return { session, cast: saved };
}

/**
 * Before another draft is written over the open one outside Story ("Continue" on a Cast page): what
 * its autosave held back is listed now. One that is listed already has its edits; the draft may
 * even be the older, so it isn't written over it.
 */
export function saveDraftHeldBack(draft: RoleplayToolCache): void {
  const id = draft.activeSessionId?.trim();
  if (!id || !hasScenes(draft.story) || newerSavedScenes(draft)) return;
  if (hasScenes(getRoleplayLibrarySession(id)?.snapshot.story) && !waitedStories.has(id)) return;
  saveOpenStory(draft);
}

export function deleteRoleplayLibrarySession(id: string): void {
  const key = id.trim();
  if (!key) {
    return;
  }
  saveRoleplayLibrary(loadRoleplayLibrary().filter(entry => entry.id !== key));
}

export function getRoleplayLibrarySession(id: string): RoleplayLibrarySession | null {
  const key = id.trim();
  if (!key) {
    return null;
  }
  return loadRoleplayLibrary().find(entry => entry.id === key) ?? null;
}

export function applyRoleplayLibrarySession(session: RoleplayLibrarySession): RoleplayToolCache {
  const snapshot = normalizeRoleplayLibrarySnapshot(session.snapshot) ?? session.snapshot;
  return {
    ...DEFAULT_ROLEPLAY_TOOL_CACHE,
    ...snapshot,
    activeSessionId: session.id,
  };
}

export function startNewRoleplaySession(current: RoleplayToolCache): RoleplayToolCache {
  return {
    ...DEFAULT_ROLEPLAY_TOOL_CACHE,
    personaId: current.personaId,
    customPersona: current.customPersona,
    // Name lock is per draft — keep it blank so the writer can invent a new one.
    characterName: '',
    extraHints: current.extraHints,
    setting: current.setting,
    tone: current.tone,
    content: current.content,
    playAs: current.playAs,
    referenceImageUrl: current.referenceImageUrl,
    referenceImageFilename: current.referenceImageFilename,
    referenceOriginalUrl: current.referenceOriginalUrl,
    referenceOriginalFilename: current.referenceOriginalFilename,
    isolateSubject: current.isolateSubject,
    referenceIsolated: current.referenceIsolated,
    autoQueue: current.autoQueue,
    allowGore: current.allowGore,
    // Explicit clears — updateToolSettings shallow-merges, so omitted keys keep the old story.
    bio: undefined,
    story: [],
    rejectedScenes: [],
    storyFacts: undefined,
    activeSessionId: undefined,
  };
}

export type RoleplayContinueFromCast =
  | { ok: true; session: RoleplayLibrarySession; cache: RoleplayToolCache }
  | {
      ok: false;
      reason: 'not-roleplay-character' | 'session-missing';
      message: string;
    };

/** Stable Roleplay library session id for a Cast character id. */
export function roleplayLibraryIdForCharacter(characterId: string): string | null {
  const key = characterId.trim();
  if (!key) {
    return null;
  }
  if (key.startsWith('char-rp-')) {
    const sessionId = key.slice('char-rp-'.length).trim();
    return sessionId || null;
  }
  return `cast-${key}`;
}

/**
 * Story entry Cast: same as play-loop entry (query wins, else active Cast).
 */
export function resolveStoryEntryCharacterId(options: {
  queryCharacterId?: string | null;
  activeCharacterId?: string | null;
}): string | null {
  return resolvePlayLoopEntryCharacterId(options);
}

/** True when the live Story draft is not already the Cast-linked library session. */
export function shouldSyncRoleplaySessionToCharacter(
  characterId: string,
  activeSessionId?: string | null
): boolean {
  const expected = roleplayLibraryIdForCharacter(characterId);
  if (!expected) {
    return false;
  }
  return (activeSessionId?.trim() || '') !== expected;
}

/** The bible Story opens with for a Cast: their own, with what is missing made up. */
function bibleMadeFor(character: CharacterRecord): RoleplayBio | null {
  const name =
    character.characterName?.trim() || character.bio?.name?.trim() || character.name?.trim() || '';
  if (!name) return null;
  const catchphrase = character.bio?.catchphrase?.trim();
  return {
    name,
    look:
      castBibleLook(character) ||
      character.descriptor?.trim() ||
      character.looks?.[0]?.descriptor?.trim() ||
      'a character',
    personality: character.bio?.personality?.trim() || STAND_IN_PERSONALITY,
    ...(catchphrase ? { catchphrase } : {}),
  };
}

/** Rebuild a Roleplay library session from Cast fields when the library entry aged out. */
export function synthesizeRoleplaySessionFromCharacter(
  characterId: string
): RoleplayLibrarySession | null {
  const key = characterId.trim();
  if (!key) {
    return null;
  }
  const sessionId = roleplayLibraryIdForCharacter(key);
  if (!sessionId) {
    return null;
  }
  const character = getCharacter(key);
  if (!character) {
    return null;
  }
  const bio = bibleMadeFor(character);
  if (!bio) {
    return null;
  }
  const cache: RoleplayToolCache = {
    ...DEFAULT_ROLEPLAY_TOOL_CACHE,
    // Cast → Story should queue stills/clips; Play Make defaults autoQueue off elsewhere.
    autoQueue: true,
    activeSessionId: sessionId,
    characterName: bio.name,
    bio,
    personaId: character.personaId || DEFAULT_ROLEPLAY_TOOL_CACHE.personaId,
    customPersona: character.customPersona,
    setting: character.setting,
    tone: character.tone ?? DEFAULT_ROLEPLAY_TOOL_CACHE.tone,
    content: character.content ?? DEFAULT_ROLEPLAY_TOOL_CACHE.content,
    playAs: character.playAs ?? DEFAULT_ROLEPLAY_TOOL_CACHE.playAs,
  };
  const withPlate = withRoleplayLookPlateFromCast(cache, character);
  const snapshot = normalizeRoleplayLibrarySnapshot(withPlate);
  if (!snapshot || !roleplaySessionHasProgress(snapshot)) {
    return null;
  }
  const now = Date.now();
  return normalizeRoleplayLibrarySession({
    id: sessionId,
    createdAt: now,
    updatedAt: now,
    title: roleplaySessionTitle(snapshot),
    snapshot: { ...snapshot, activeSessionId: sessionId },
  });
}

/** Overlay Cast bible / persona onto a Story cache so Cast remains the source of truth. */
export function withRoleplayCacheFromCastCharacter(
  cache: RoleplayToolCache,
  character: CharacterRecord | null | undefined
): RoleplayToolCache {
  if (!character) {
    return cache;
  }
  // Another Cast's story: its next save would put this bible on that Cast.
  if (
    castIdForStorySession(cache.activeSessionId) &&
    cache.activeSessionId?.trim() !== roleplayLibraryIdForCharacter(character.id)
  ) {
    return cache;
  }
  const next: RoleplayToolCache = { ...cache };
  if (character.bio && isRoleplayBioComplete(character.bio)) {
    const look = castBibleLook(character) ?? character.bio.look;
    next.bio = look === character.bio.look ? character.bio : { ...character.bio, look };
    next.characterName = character.bio.name;
  } else if (character.characterName?.trim() || character.name?.trim()) {
    next.characterName =
      character.characterName?.trim() || character.name.trim() || cache.characterName;
  }
  // The Part is the Cast's, not the Story tool's: a Cast without one clears the previous
  // Cast's Part instead of inheriting it.
  next.personaId = character.personaId?.trim() || undefined;
  if (character.customPersona?.trim()) {
    next.customPersona = character.customPersona.trim();
  } else if (character.personaId !== CUSTOM_ROLEPLAY_PERSONA_ID) {
    next.customPersona = undefined;
  }
  if (character.tone) {
    next.tone = character.tone;
  }
  if (character.content) {
    next.content = character.content;
  }
  if (character.setting?.trim()) {
    next.setting = character.setting.trim();
  }
  if (character.playAs) {
    next.playAs = character.playAs;
  }
  return next;
}

/**
 * When a stored story last changed, after only its bible did (from the Cast page). Stories merge
 * whole, by this time: "now" put this browser's scenes over ones added since in another browser
 * (#671). A moment after this copy's own time, the bible reaches the browsers that have the same
 * scenes, and a copy with newer ones still wins. Its older bible does no harm there: Story opens
 * with the Cast's.
 */
const storyTimeForBible = (stored: RoleplayLibrarySession): number => stored.updatedAt + 1;

/** Keep the Cast-linked Story library session in sync after a Cast bible edit. */
export function syncRoleplayLibraryBioFromCharacter(character: CharacterRecord): void {
  const sessionId = roleplayLibraryIdForCharacter(character.id);
  if (!sessionId || !character.bio || !isRoleplayBioComplete(character.bio)) {
    return;
  }
  const existing = getRoleplayLibrarySession(sessionId);
  if (!existing) {
    return;
  }
  upsertRoleplayLibrarySession({
    ...existing,
    updatedAt: storyTimeForBible(existing),
    title: character.bio.name,
    snapshot: {
      ...existing.snapshot,
      bio: character.bio,
      characterName: character.bio.name,
      personaId: character.personaId ?? existing.snapshot.personaId,
      customPersona: character.customPersona ?? existing.snapshot.customPersona,
      activeSessionId: sessionId,
    },
  });
}

const bibleText = (value: unknown) => JSON.stringify(normalizeBio(value) ?? null);

/**
 * The open story's bible and its Cast's, as they are when a new one is asked for. The answer: has a
 * person changed either since? The open one saved onto its Cast, or the Cast's shown in Story, is
 * no change.
 */
export function watchOpenBible(cast: CharacterRecord | undefined): () => boolean {
  const open = () => bibleText(loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE).bio);
  const before = [open(), bibleText(cast?.bio)];
  return () => {
    const now = [open()];
    if (cast) now.push(bibleText(getCharacter(cast.id)?.bio));
    return now.some(text => !before.includes(text));
  };
}

/**
 * A new bible asked for in Story that was ready after Story was left goes to the Cast it was asked
 * for, if that Cast still has the bible it had then.
 */
export function saveLateBible(
  asked: CharacterRecord,
  bio: RoleplayBio
): 'saved' | 'changed' | 'gone' {
  const now = getCharacter(asked.id);
  if (!now) return 'gone';
  if (bibleText(now.bio) !== bibleText(asked.bio)) return 'changed';
  const saved = saveCharacterBio(asked.id, bio);
  if (!saved) return 'gone';
  syncRoleplayLibraryBioFromCharacter(saved);
  return 'saved';
}

/**
 * Clear the bible Story holds open for a Cast (Cast → Clear bible): when Story is on that Cast's
 * session, or on no session while that Cast is the active one. Matched by the active Cast alone,
 * Story left on this Cast while another was picked on Film kept the bible, and its next autosave
 * wrote it back onto the Cast. The scenes stay: Start over in Story clears them.
 */
export function clearStorySessionBioForCast(characterId: string): void {
  const id = characterId.trim();
  if (!id) return;
  const cache = loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE);
  const sessionId = cache.activeSessionId?.trim();
  const onThisCast = sessionId
    ? sessionId === roleplayLibraryIdForCharacter(id)
    : loadSettingsCache().shared.activeCharacterId?.trim() === id;
  if (!onThisCast) return;
  saveToolSettings('roleplay', { ...cache, bio: undefined });
}

export type StoryBioSnapshot = {
  characterId: string;
  /** Story open on this Cast: its bible, story summary, and how many scenes it has. */
  open?: { bio?: RoleplayBio; storyFacts?: RoleplayStoryFacts; scenes: number };
  /** The bible and story summary of the Cast's saved story. */
  saved?: { sessionId: string; bio?: RoleplayBio; storyFacts?: RoleplayStoryFacts };
};

/** The bible the Cast's story holds, open and saved, taken before Clear bible for its Undo. */
export function snapshotStoryBioForCast(characterId: string): StoryBioSnapshot {
  const id = characterId.trim();
  const snapshot: StoryBioSnapshot = { characterId: id };
  if (!id) return snapshot;
  const cache = loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE);
  const sessionId = cache.activeSessionId?.trim();
  const onThisCast = sessionId
    ? sessionId === roleplayLibraryIdForCharacter(id)
    : loadSettingsCache().shared.activeCharacterId?.trim() === id;
  if (onThisCast) {
    snapshot.open = {
      bio: structuredClone(cache.bio),
      ...(cache.storyFacts !== undefined ? { storyFacts: structuredClone(cache.storyFacts) } : {}),
      scenes: cache.story?.length ?? 0,
    };
  }
  const linkedId = roleplayLibraryIdForCharacter(id);
  const existing = linkedId ? getRoleplayLibrarySession(linkedId) : null;
  if (existing) {
    snapshot.saved = {
      sessionId: existing.id,
      bio: structuredClone(existing.snapshot.bio),
      ...(existing.snapshot.storyFacts !== undefined
        ? { storyFacts: structuredClone(existing.snapshot.storyFacts) }
        : {}),
    };
  }
  return snapshot;
}

/** No other bible since Clear bible was asked about, on the Cast or in the story open on them. */
export function isBibleAskedAbout(snapshot: StoryBioSnapshot, bio: RoleplayBio): boolean {
  const text = (value: unknown) => JSON.stringify(normalizeBio(value) ?? value);
  const open = snapshotStoryBioForCast(snapshot.characterId).open;
  return (
    text(getCharacter(snapshot.characterId)?.bio) === text(bio) &&
    [undefined, text(bio), text(snapshot.open?.bio)].includes(text(open?.bio))
  );
}

/**
 * Undo of Clear bible. "replaced" when there is a new bible since, on the Cast or in the story open
 * on them (that one is kept); "gone" when the Cast member is.
 */
export function undoClearBible(
  snapshot: StoryBioSnapshot,
  bio: RoleplayBio
): { outcome: 'restored'; character: CharacterRecord } | { outcome: 'replaced' | 'gone' } {
  const id = snapshot.characterId;
  const cast = getCharacter(id);
  const { open, saved } = snapshotStoryBioForCast(id);
  // The one Story makes up for a Cast without a bible, or the old one again, is no new one.
  const text = (value: unknown) => JSON.stringify(normalizeBio(value) ?? value);
  const known = [text(bio), text(cast && bibleMadeFor({ ...cast, bio: undefined }))];
  // A story saved since the clear has its bible looked at too.
  const savedSince = snapshot.saved ? undefined : saved;
  if ([cast?.bio, open?.bio, savedSince?.bio].some(now => now && !known.includes(text(now)))) {
    return { outcome: 'replaced' };
  }
  const character = saveCharacterBio(id, bio);
  if (!character) return { outcome: 'gone' };
  // Where the story had none, and in one opened or saved since the clear, it is this one: Story's
  // save would put the made-up one back.
  const put = <T extends { bio?: RoleplayBio }>(story: T | undefined) =>
    story && { ...story, bio: story.bio ?? bio };
  restoreStoryBioForCast({
    characterId: id,
    open: put(snapshot.open ?? (open && { ...open, bio })),
    saved: put(snapshot.saved ?? (savedSince && { ...savedSince, bio })),
  });
  return { outcome: 'restored', character };
}

/** Only the bible goes back. The scenes stay as they are now. */
export function restoreStoryBioForCast(snapshot: StoryBioSnapshot): void {
  const saved = getRoleplayLibrarySession(snapshot.saved?.sessionId ?? '');
  if (saved) {
    upsertRoleplayLibrarySession({
      ...saved,
      updatedAt: storyTimeForBible(saved),
      snapshot: {
        ...saved.snapshot,
        bio: snapshot.saved?.bio,
        ...(snapshot.saved?.storyFacts !== undefined
          ? { storyFacts: snapshot.saved.storyFacts }
          : {}),
      },
    });
  }
  if (snapshot.open) {
    const cache = loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE);
    const sessionId = cache.activeSessionId?.trim();
    const onThisCast = sessionId
      ? sessionId === roleplayLibraryIdForCharacter(snapshot.characterId)
      : loadSettingsCache().shared.activeCharacterId?.trim() === snapshot.characterId;
    if (onThisCast) {
      saveToolSettings('roleplay', {
        ...cache,
        bio: snapshot.open.bio,
        ...(snapshot.open.storyFacts !== undefined ? { storyFacts: snapshot.open.storyFacts } : {}),
      });
    }
  }
}

/** Clear bible on the Cast-linked Story library session after Cast Clear bible. */
export function clearRoleplayLibraryBioFromCharacter(character: CharacterRecord): void {
  const sessionId = roleplayLibraryIdForCharacter(character.id);
  if (!sessionId) {
    return;
  }
  const existing = getRoleplayLibrarySession(sessionId);
  if (!existing) {
    return;
  }
  upsertRoleplayLibrarySession({
    ...existing,
    updatedAt: storyTimeForBible(existing),
    snapshot: {
      ...existing.snapshot,
      bio: undefined,
    },
  });
}

/** The draft Story opens for a Cast: its story, with the Cast's own bible, Part and picture. */
function storyDraftForCast(
  session: RoleplayLibrarySession,
  character: CharacterRecord
): RoleplayToolCache {
  return withRoleplayLookPlateFromCast(
    withRoleplayCacheFromCastCharacter(
      { ...applyRoleplayLibrarySession(session), autoQueue: true },
      character
    ),
    character
  );
}

function storyMadeFromCast(character: CharacterRecord): RoleplayToolCache | null {
  const session = synthesizeRoleplaySessionFromCharacter(character.id);
  return session && storyDraftForCast(session, character);
}

/** Continue in Roleplay from any Cast character — synthesize from Cast when the library session is gone. */
export function resolveRoleplayContinueFromCharacter(
  characterId: string
): RoleplayContinueFromCast {
  const key = characterId.trim();
  if (!key) {
    return {
      ok: false,
      reason: 'not-roleplay-character',
      message: 'Pick a Cast character before continuing in Roleplay.',
    };
  }
  const character = getCharacter(key);
  if (!character) {
    return {
      ok: false,
      reason: 'session-missing',
      message:
        'That Cast character is not in this browser. Open Cast to pick another, or start Story fresh.',
    };
  }
  const sessionId = roleplayLibraryIdForCharacter(key);
  if (sessionId) {
    const session = getRoleplayLibrarySession(sessionId);
    if (session) {
      return { ok: true, session, cache: storyDraftForCast(session, character) };
    }
  }
  const synthesized = synthesizeRoleplaySessionFromCharacter(key);
  if (synthesized) {
    // Not saved: opening writes nothing. This browser may not have the Cast's story yet, and an
    // empty one saved now would replace it everywhere.
    return { ok: true, session: synthesized, cache: storyDraftForCast(synthesized, character) };
  }
  return {
    ok: false,
    reason: 'session-missing',
    message:
      'Not enough Cast bio to continue in Story. Add a look or descriptor on Cast, or open Story and write a bio.',
  };
}

/** Library plus the live Roleplay draft so Cast sees a bio that has not flushed yet. */
export function roleplaySessionsForCharacterSync(): RoleplayLibrarySession[] {
  const library = loadRoleplayLibrary();
  const live = snapshotRoleplaySession(loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE));
  if (!live) {
    return library;
  }
  return [live, ...library.filter(entry => entry.id !== live.id)];
}

/** Shelve the current session, then return a blank draft that will get a new library id. */
export function archiveAndStartNewRoleplaySession(current: RoleplayToolCache): {
  archived: RoleplayLibrarySession | null;
  next: RoleplayToolCache;
} {
  const archived = persistRoleplayLibraryFromCache(current)?.session ?? null;
  return { archived, next: startNewRoleplaySession(current) };
}

/**
 * Branch the story at a scene (Part 18 R5): the story as it is now kept in the library, and a new
 * story that has its scenes up to and including `atIndex` — "what if she says no" written from
 * there, the original untouched. The new one gets its own id when it is saved.
 */
export function branchRoleplayStory(
  current: RoleplayToolCache,
  atIndex: number
): { archived: RoleplayLibrarySession | null; next: Partial<RoleplayToolCache> } | null {
  const story = current.story ?? [];
  if (atIndex < 0 || atIndex >= story.length) return null;
  const archived = persistRoleplayLibraryFromCache(current)?.session ?? null;
  return {
    archived,
    next: {
      story: story.slice(0, atIndex + 1),
      rejectedScenes: [],
      // A new story: saved under a new id, the original stays as it was.
      activeSessionId: undefined,
    },
  };
}
