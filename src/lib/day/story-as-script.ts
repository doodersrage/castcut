/**
 * A Story as a script (Story brief item 1, "Take this to Script"; report 2026-12-10): the Story's
 * scenes as a script — a scene per Story scene, a heading read from where it happens, its text as
 * the action, the lead's line, the other person's reply and the narration as the Script sheet
 * writes them — with a planned shot for each and a Scene made from it, the Story still as its
 * kept take (and its clip). Nothing is rendered: a take's id is its Gallery entry's prompt id, so
 * it is the same Gallery entry. A copy: the Story is left as it is. Pure.
 *
 * The adult gate is the Gallery's own (gallery/adult-check.ts effectiveAdultCheck): a picture's
 * mark, or the strictest mark of any picture it was made from — never the Story card's copy. A
 * take the check still holds goes in as held (`checkingTakeIds`, never kept; at most two, all a
 * Scene can carry back to its card), a withheld one, or one with no Gallery entry, is left out.
 * Everything left out is listed in `notCarried`, to be said.
 */

import { parseScript, type ScriptScene } from '../script/parse';
import type { CameraShot } from '../pose/camera-shot';
import type { DayPart } from './parts';
import type { DaySlot, DayIntimateMix } from './planner';
import { momentHeadingPlace } from './day-as-short';
import { createScene, sceneOutfitOf, type SavedScene, type SceneTake } from './scenes';
import { createScript, type SavedScript } from './scene-scripts';
import type { ScriptBible } from './script-bible';
import { sceneShowsOthers, type PlannedShot } from './script-shots';
import { storyNarrationLine } from '../story/film';
import {
  lastCompletedRoleplayStillUrl,
  roleplayStillTakes,
  shownRoleplayStillTake,
} from '../story/roleplay-gallery-takes';
import {
  isRoleplayAdultContent,
  normalizeRoleplayContent,
  type RoleplayContentId,
  type RoleplayStoryBeat,
  type RoleplayTone,
} from '../story/roleplay';
import type { RoleplayToolCache } from '../play/settings';
import {
  adultParentLookup,
  effectiveAdultCheck,
  type AdultMarked,
  type AdultParentLookup,
} from '../gallery/adult-check';

/** A Gallery entry as the gate reads it. */
export type StoryGalleryEntry = AdultMarked & {
  status?: string;
  imageUrl?: string | null;
};

/** How the adult gate reads one picture. */
export type StoryPictureGate = 'clear' | 'held' | 'withheld' | 'missing';

/** A picture the script could not take, and why — said to the player. */
export type StoryNotCarried = {
  beatKey: string;
  title: string;
  what: 'still' | 'clip' | 'face close-up' | 'detail close-up';
  why:
    | 'withheld'
    | 'at the adult check'
    | 'not in the Gallery'
    | 'not stored'
    | 'its still was not taken'
    | 'made from another take';
};

export type StoryAsScript = {
  script: SavedScript;
  shots: PlannedShot[];
  scenes: SavedScene[];
  /** The lead's speaker key, for Who's who. */
  leadSpeaker: string;
  /** The Story scenes taken (`<beat id>@<at>`), in order — what "new scenes" are told from. */
  beatKeys: string[];
  /**
   * Each Story shot's Scene, by the key Cut gives it without its `story:` prefix
   * (`<beat>@<at>`, `<beat>@<at>#face`, `<beat>@<at>#detail`) — one target each.
   */
  sceneOfBeat: Record<string, string>;
  /** Where it came from, for the script's "from Story" note (not stored by this function). */
  fromStory: {
    sessionId?: string;
    title: string;
    tone?: RoleplayTone;
    content: RoleplayContentId;
  };
  /** Takes the adult check still holds: in `checkingTakeIds`, never kept. */
  held: number;
  notCarried: StoryNotCarried[];
};

export type StoryAsScriptRefusal =
  | { refused: 'empty' }
  | { refused: 'no-cast' }
  /** A still or clip still rendering: take it to Script once it's done. */
  | { refused: 'rendering'; titles: string[] }
  /** An adult Story while adult content is off. */
  | { refused: 'adult-off' }
  /** The script written did not read back as one scene per Story scene (a bug: say so). */
  | { refused: 'unreadable' };

/**
 * The Scene a taken Story scene became (index in the taken scenes; a close-up's with its kind).
 * Cut reads it back from the Story's link (cut-scripts.ts storyShotsPlayedAsScenes): an id
 * scheme both keep, never changed.
 */
export function storyBeatSceneId(
  scriptId: string,
  index: number,
  kind?: 'face' | 'detail'
): string {
  return `scene-${scriptId}-${index + 1}${kind ? `-${kind}` : ''}`;
}

/** A Story scene's key, as Cut keys its shot (`story:<beat>@<at>`). */
export function storyBeatKey(beat: Pick<RoleplayStoryBeat, 'id' | 'at'>): string {
  return `${beat.id}@${beat.at}`;
}

/**
 * The script's mood for a Story's rating: clean and PG-13 → Everyday; suggestive → Suggestive;
 * sultry and explicit → Intimate; raunchy → Intimate with Playful.
 */
export function storyContentMood(content: RoleplayContentId): {
  mood: 'everyday' | 'suggestive' | 'intimate';
  intimatePlayful?: true;
} {
  if (content === 'raunchy') return { mood: 'intimate', intimatePlayful: true };
  if (content === 'sultry' || content === 'explicit') return { mood: 'intimate' };
  if (content === 'suggestive') return { mood: 'suggestive' };
  return { mood: 'everyday' };
}

/**
 * The Gallery's word on one picture, found by prompt id (else by its picture URL), with the
 * entry's own prompt id — the id its take must have for marks and checks to find it.
 */
export function storyPictureGate(
  gallery: readonly StoryGalleryEntry[],
  ref: { promptId?: string | null; url?: string | null },
  parentOf: AdultParentLookup = adultParentLookup(gallery)
): { gate: StoryPictureGate; promptId?: string } {
  const id = ref.promptId?.trim();
  const url = ref.url?.trim();
  const entry =
    (id ? gallery.find(item => item.promptId?.trim() === id) : undefined) ??
    (url ? gallery.find(item => item.imageUrl?.trim() === url) : undefined);
  const promptId = entry?.promptId?.trim();
  if (!entry || !promptId || entry.status === 'error') return { gate: 'missing' };
  const state = effectiveAdultCheck(entry, parentOf)?.state;
  if (state === 'withheld') return { gate: 'withheld', promptId };
  // A legacy 'unchecked' mark waits for its re-check like a pending one (as Scene reads it).
  if (state === 'pending' || state === 'unchecked') return { gate: 'held', promptId };
  if (entry.status && entry.status !== 'completed') return { gate: 'held', promptId };
  return { gate: 'clear', promptId };
}

const TIME_WORDS: Array<[RegExp, DayPart, string]> = [
  [/\b(night|midnight|moonlit|moonlight|starlit|after dark|neon)\b/i, 'night', 'NIGHT'],
  [/\b(evening|dusk|sunset|twilight|golden hour)\b/i, 'evening', 'EVENING'],
  [/\b(morning|dawn|sunrise|breakfast)\b/i, 'morning', 'MORNING'],
];

/** The part of the day a Story scene's words name; DAY (afternoon) when they name none. */
export function storyBeatDayPart(text: string): { part: DayPart; heading: string } {
  for (const [re, part, heading] of TIME_WORDS) if (re.test(text)) return { part, heading };
  return { part: 'afternoon', heading: 'DAY' };
}

const OUTSIDE =
  /\b(beach|park|street|alley|garden|yard|pier|harbou?r|market|rooftop|terrace|balcony|pool|trail|forest|woods|field|lake|river|shore|square|plaza|court|track|stadium|campsite|patio|deck|bridge|boardwalk|promenade|outside|outdoors?)\b/i;

/** "at a corner table of a rain-lit café" → "corner table of a rain-lit café". */
const PLACE_RE =
  /\b(?:in|inside|at|on|by|near|across|through|outside)\s+(?:a|an|the|her|his|their)\s+([^,.;:!?]{3,60})/i;

/**
 * Where a Story scene happens, for its heading: the place its still's description names (Story
 * moves rooms between scenes), else the story's own setting, else HOME. A best reading — the
 * heading is the player's to change on Script.
 */
export function storyBeatPlace(
  beat: Pick<RoleplayStoryBeat, 'stillBrief' | 'blurb'>,
  setting = ''
): string {
  for (const text of [beat.stillBrief ?? '', beat.blurb ?? '']) {
    const match = PLACE_RE.exec(text);
    if (match?.[1]) {
      const place = momentHeadingPlace(match[1]).replace(/\s+(?:wearing|while|as|and)\b.*$/i, '');
      if (place.trim().length >= 3) return place.trim();
    }
  }
  const own = momentHeadingPlace(setting);
  return own.trim() || 'Home';
}

/** "INT. CAFÉ - NIGHT" for a Story scene: inside or out by the place it names. */
export function storyBeatHeading(
  beat: Pick<RoleplayStoryBeat, 'stillBrief' | 'blurb'>,
  setting = ''
): string {
  const place = storyBeatPlace(beat, setting);
  const { heading } = storyBeatDayPart(`${beat.stillBrief ?? ''} ${beat.blurb ?? ''} ${place}`);
  const name = place
    .replace(/\s+-\s+/g, ' ')
    .slice(0, 60)
    .toUpperCase();
  return `${OUTSIDE.test(place) ? 'EXT.' : 'INT.'} ${name} - ${heading}`;
}

function cueOf(name: string, fallback: string): string {
  return (
    name
      .trim()
      .replace(/[^\p{L}\p{N} '-]/gu, '')
      .toUpperCase()
      .slice(0, 40) || fallback
  );
}

const flat = (value: string | undefined) => (value ?? '').replace(/\s+/g, ' ').trim();

/** One Story scene as the Script sheet writes a scene: heading, action, line, reply, narration. */
function storyBlock(input: {
  beat: RoleplayStoryBeat;
  setting: string;
  leadCue: string;
  otherCue: string;
  fallback: string;
}): string {
  const { beat } = input;
  const lines = [storyBeatHeading(beat, input.setting), ''];
  lines.push(flat(beat.blurb) || flat(beat.title) || input.fallback, '');
  const said = flat(beat.line);
  if (said) lines.push(input.leadCue, said, '');
  const reply = flat(beat.replyLine);
  if (reply) lines.push(input.otherCue, reply, '');
  // What Story's film says over the scene (a scene with no line): said here as her voice-over.
  const over = flat(storyNarrationLine(beat));
  if (over) lines.push(`${input.leadCue} (V.O.)`, over, '');
  return lines.join('\n');
}

const STILL_RENDERING = new Set(['writing', 'queued', 'running']);

/** The Story still a scene shows: its shown take when finished, else its last finished one. */
function shownStill(beat: RoleplayStoryBeat) {
  const shown = shownRoleplayStillTake(beat);
  if (shown?.stillStatus === 'completed' && shown.imageUrl?.trim()) return shown;
  return [...roleplayStillTakes(beat)]
    .reverse()
    .find(take => take.stillStatus === 'completed' && take.imageUrl?.trim());
}

function storableUrl(value: string | null | undefined): string {
  const url = (value ?? '').trim();
  return url && !url.startsWith('data:') && !url.startsWith('blob:') ? url.slice(0, 2048) : '';
}

/** The pose and camera picked on the Story card, as a Scene slot's. */
function poseFields(beat: RoleplayStoryBeat): Partial<DaySlot> {
  return {
    ...(beat.poseLayout ? { poseLayout: beat.poseLayout } : {}),
    ...(typeof beat.poseVariant === 'number' ? { poseVariant: beat.poseVariant } : {}),
    ...(beat.posePhoto ? { posePhoto: beat.posePhoto } : {}),
    ...(beat.poseCamera ? { poseCamera: beat.poseCamera } : {}),
    ...(beat.poseLead ? { poseLead: beat.poseLead } : {}),
    ...(beat.poseLook ? { poseLook: beat.poseLook } : {}),
  } as Partial<DaySlot>;
}

/** Why a picture the gate didn't clear is left out. */
const whyOf = (gate: StoryPictureGate): StoryNotCarried['why'] =>
  gate === 'withheld' ? 'withheld' : gate === 'held' ? 'at the adult check' : 'not in the Gallery';

/** Held takes a Scene carries back to its card (scenes.ts sceneWorkingPatch: a pair). */
const HELD_PER_SCENE = 2;

/**
 * The Story as a script, its planned shots and their Scenes — or why not. Each Story scene is one
 * script scene with one shot (its close-ups each a shot of their own), the Scene's kept take its
 * Story still, kept by hand (`keptBy: hand`: the player chose it on Story).
 */
export function storyAsScript(input: {
  story: Pick<
    RoleplayToolCache,
    | 'story'
    | 'setting'
    | 'tone'
    | 'content'
    | 'wardrobeId'
    | 'intimateMix'
    | 'activeSessionId'
    | 'customGarmentImageUrl'
    | 'customGarmentImageFilename'
    | 'customGarmentDescription'
    | 'footwear'
    | 'footwearImageUrl'
    | 'footwearImageFilename'
  >;
  castId: string;
  leadName: string;
  /** The lead is a man (his partner a woman unless the still says otherwise). */
  leadIsMan?: boolean;
  title: string;
  /** The Gallery as it is now: each picture's adult-check mark is read from it. */
  gallery: readonly StoryGalleryEntry[];
  /** Adult content is on (the page's flag; Script's writer, shots and runs check the server). */
  adultEnabled: boolean;
  /** Its story bible, when the caller has one (the caller builds it: PR 2). */
  bible?: ScriptBible | null;
  now?: number;
  /** The script's id (tests; else a new one). */
  id?: string;
}): StoryAsScript | StoryAsScriptRefusal {
  const castId = input.castId.trim();
  if (!castId) return { refused: 'no-cast' };
  // Every Story scene, a blank one too: one left out would read as "new" ever after.
  const beats = input.story.story ?? [];
  if (!beats.length) return { refused: 'empty' };
  const content = normalizeRoleplayContent(input.story.content);
  if (isRoleplayAdultContent(content) && !input.adultEnabled) return { refused: 'adult-off' };
  const rendering = beats.filter(
    beat =>
      STILL_RENDERING.has(String(shownRoleplayStillTake(beat)?.stillStatus ?? '')) ||
      STILL_RENDERING.has(String(beat.clipStatus ?? ''))
  );
  if (rendering.length) return { refused: 'rendering', titles: rendering.map(beat => beat.title) };

  const now = input.now ?? Date.now();
  const setting = input.story.setting ?? '';
  const parentOf = adultParentLookup(input.gallery);
  const gateOf = (ref: { promptId?: string | null; url?: string | null }) =>
    storyPictureGate(input.gallery, ref, parentOf);
  const leadCue = cueOf(input.leadName, input.leadIsMan ? 'HIM' : 'HER');
  const lead = input.leadIsMan ? 'man' : 'woman';
  const otherCueOf = (beat: RoleplayStoryBeat) => {
    const text = `${beat.prompt ?? ''} ${beat.blurb ?? ''}`;
    const noun =
      lead === 'woman'
        ? /\b(her girlfriend|two women|another woman|her female friend)\b/i.test(text)
          ? 'woman'
          : 'man'
        : /\b(his boyfriend|two men|another man|his male friend)\b/i.test(text)
          ? 'man'
          : 'woman';
    return noun === 'man' ? 'MAN' : 'WOMAN';
  };
  const titleOf = (beat: RoleplayStoryBeat, index: number) =>
    flat(beat.title) || `Scene ${index + 1}`;
  const blocks = beats.map((beat, index) =>
    storyBlock({
      beat,
      setting,
      leadCue,
      otherCue: otherCueOf(beat),
      fallback: `${titleOf(beat, index)}.`,
    })
  );
  const source =
    [`Title: ${flat(input.title) || 'A story'}`, '', ...blocks].join('\n').trimEnd() + '\n';
  const { mood: scriptMood, intimatePlayful } = storyContentMood(content);
  const created = createScript({
    castId,
    source,
    name: flat(input.title) || 'A story',
    now,
    ...(input.id ? { id: input.id } : {}),
    mood: scriptMood,
    ...(input.bible ? { bible: input.bible } : {}),
  });
  if (!created) return { refused: 'unreadable' };
  const parsed = parseScript(source);
  if (parsed.scenes.length !== beats.length) return { refused: 'unreadable' };

  // Who's who, confirmed: the lead is the Cast, the other person (an invented stranger on Story)
  // is not in the Cast.
  const castMap: Record<string, string | null> = { [leadCue]: castId };
  for (const beat of beats) if (flat(beat.replyLine)) castMap[otherCueOf(beat)] = null;
  const script: SavedScript = { ...created, castMap };

  const outfit = sceneOutfitOf(input.story as Record<string, unknown>);
  const shots: PlannedShot[] = [];
  const scenes: SavedScene[] = [];
  const notCarried: StoryNotCarried[] = [];
  const sceneOfBeat: Record<string, string> = {};
  let held = 0;

  beats.forEach((beat, index) => {
    const parsedScene: ScriptScene = parsed.scenes[index]!;
    const key = storyBeatKey(beat);
    const title = titleOf(beat, index);
    const leave = (what: StoryNotCarried['what'], why: StoryNotCarried['why']) =>
      notCarried.push({ beatKey: key, title, what, why });
    const place = storyBeatPlace(beat, setting);
    const { part } = storyBeatDayPart(`${beat.stillBrief ?? ''} ${beat.blurb ?? ''} ${place}`);
    const said = flat(beat.line);
    const over = said ? '' : flat(storyNarrationLine(beat));
    const company = Boolean(flat(beat.replyLine)) || sceneShowsOthers(parsedScene, [leadCue]);
    const slot = {
      id: part,
      label: title.slice(0, 40),
      location: place,
      sceneHints: flat(beat.blurb) || title,
      ...(said ? { line: said } : {}),
      ...(flat(beat.replyLine) ? { replyLine: flat(beat.replyLine) } : {}),
      ...(over ? { narration: over } : {}),
      ...(beat.lineTone ? { lineTone: beat.lineTone } : {}),
      ...(beat.lineFullFrame ? { lineFullFrame: true } : {}),
      ...(input.story.wardrobeId ? { wardrobeId: input.story.wardrobeId } : {}),
      ...poseFields(beat),
    } as DaySlot;
    const mood = {
      dayMood: scriptMood,
      ...(intimatePlayful ? { intimatePlayful: true } : {}),
      ...(input.story.intimateMix
        ? { intimateMix: input.story.intimateMix as DayIntimateMix }
        : {}),
      ...(company ? { allowCompanions: true } : {}),
    };

    const takes: SceneTake[] = [];
    const checking: string[] = [];
    const hold = (promptId: string, what: StoryNotCarried['what']) => {
      if (checking.length < HELD_PER_SCENE) {
        checking.push(promptId);
        held += 1;
      } else leave(what, 'at the adult check');
    };
    let keptTakeId: string | undefined;
    // The still Story shows, by the Gallery's own adult mark (and its sources').
    const take = shownStill(beat);
    const shownUrl = storableUrl(take?.framedUrl || take?.imageUrl);
    let stillGate: StoryPictureGate | undefined;
    if (take && !shownUrl) {
      stillGate = 'missing';
      leave('still', 'not stored');
    } else if (take) {
      const { gate, promptId } = gateOf({ promptId: take.promptId, url: take.imageUrl });
      stillGate = gate;
      if (gate === 'clear' && promptId) {
        const raw = storableUrl(take.imageUrl);
        const framed = storableUrl(take.framedUrl);
        takes.push({
          id: promptId,
          promptId,
          imageUrl: shownUrl,
          ...(raw && raw !== shownUrl ? { rawUrl: raw } : {}),
          ...(framed ? { framedUrl: framed } : {}),
          ...clipOf(beat, gateOf, why => leave('clip', why)),
          at: now + index,
        });
        keptTakeId = promptId;
      } else if (gate === 'held' && promptId) hold(promptId, 'still');
      else leave('still', whyOf(gate));
    }
    // No finished still (failed, or none made): a shot with no take, which a run renders.

    // The scene's other finished takes come along, unkept, each by its own mark.
    for (const other of roleplayStillTakes(beat)) {
      const same =
        take &&
        (other.promptId?.trim() || '') === (take.promptId?.trim() || '') &&
        (other.imageUrl?.trim() || '') === (take.imageUrl?.trim() || '');
      if (same || other.stillStatus !== 'completed') continue;
      const url = storableUrl(other.framedUrl || other.imageUrl);
      if (!url) {
        if (other.imageUrl?.trim()) leave('still', 'not stored');
        continue;
      }
      const { gate, promptId } = gateOf({ promptId: other.promptId, url: other.imageUrl });
      if (promptId && (takes.some(entry => entry.id === promptId) || checking.includes(promptId)))
        continue;
      if (gate === 'clear' && promptId)
        takes.push({ id: promptId, promptId, imageUrl: url, at: now + index });
      else if (gate === 'held' && promptId) hold(promptId, 'still');
      else leave('still', whyOf(gate));
    }

    const sceneId = parsedScene.id;
    const shotId = `${sceneId}-story`;
    const id = storyBeatSceneId(script.id, index);
    const scene = createScene({
      castId,
      name: title,
      id,
      slot,
      mood,
      ...(Object.keys(outfit).length ? { outfit } : {}),
      takes,
      fromScript: { scriptId: script.id, sceneId, shotId },
      now: now + index,
    });
    scenes.push({
      ...scene,
      ...(keptTakeId ? { keptTakeId, keptBy: { takeId: keptTakeId, by: 'hand' as const } } : {}),
      ...(checking.length ? { checkingTakeIds: checking } : {}),
    });
    sceneOfBeat[key] = id;
    const framing: CameraShot = beat.poseCamera?.shot ?? (said ? 'waist' : 'knees');
    shots.push({
      id: shotId,
      sceneId,
      purpose: said ? 'dialogue' : 'action',
      framing,
      who: said ? [leadCue] : [],
      ...(flat(beat.blurb) ? { action: flat(beat.blurb).slice(0, 400) } : {}),
      ...(said ? { line: said.slice(0, 400), speaker: leadCue } : {}),
      ...(!said && over ? { line: over.slice(0, 400), speaker: leadCue, offscreen: true } : {}),
      seconds: said ? 5 : 3,
      madeSceneId: id,
    });

    // Story's close-ups play in its film right after the scene (made from, and matched on, its
    // last finished still): each a shot of its own here — only when its still was taken.
    const keptImage = take?.imageUrl?.trim() ?? '';
    const filmStill = lastCompletedRoleplayStillUrl(beat) ?? '';
    for (const angle of beat.angles ?? []) {
      if (angle.for !== keptImage && angle.for !== filmStill) continue;
      const what = angle.kind === 'face' ? 'face close-up' : 'detail close-up';
      if (angle.for !== keptImage) {
        leave(what, 'made from another take');
        continue;
      }
      if (stillGate !== 'clear' || !keptTakeId) {
        leave(what, 'its still was not taken');
        continue;
      }
      const url = storableUrl(angle.imageUrl);
      if (!url) {
        leave(what, 'not stored');
        continue;
      }
      const { gate, promptId: angleId } = gateOf({ url: angle.imageUrl });
      if (gate !== 'clear' || !angleId) {
        leave(what, whyOf(gate));
        continue;
      }
      const angleShotId = `${sceneId}-${angle.kind}`;
      const angleSceneId = storyBeatSceneId(script.id, index, angle.kind);
      const angleScene = createScene({
        castId,
        name: `${title} · ${angle.kind === 'face' ? 'close-up' : 'detail'}`,
        id: angleSceneId,
        slot: { ...slot, poseCamera: { shot: 'head' } } as DaySlot,
        mood,
        ...(Object.keys(outfit).length ? { outfit } : {}),
        takes: [{ id: angleId, promptId: angleId, imageUrl: url, at: now + index }],
        fromScript: { scriptId: script.id, sceneId, shotId: angleShotId },
        now: now + index,
      });
      scenes.push({ ...angleScene, keptTakeId: angleId, keptBy: { takeId: angleId, by: 'hand' } });
      sceneOfBeat[`${key}#${angle.kind}`] = angleSceneId;
      shots.push({
        id: angleShotId,
        sceneId,
        purpose: 'insert',
        framing: 'head',
        who: angle.kind === 'face' ? [leadCue] : [],
        action:
          angle.kind === 'face'
            ? `Close on ${input.leadName.trim() || (input.leadIsMan ? 'him' : 'her')}'s face.`
            : `Close on ${input.leadIsMan ? 'his' : 'her'} hands and what they hold.`,
        seconds: 2,
        madeSceneId: angleSceneId,
      });
    }
  });

  return {
    script: { ...script, shots },
    shots,
    scenes,
    leadSpeaker: leadCue,
    beatKeys: beats.map(storyBeatKey),
    sceneOfBeat,
    fromStory: {
      ...(input.story.activeSessionId ? { sessionId: input.story.activeSessionId } : {}),
      title: flat(input.title) || 'A story',
      ...(input.story.tone ? { tone: input.story.tone } : {}),
      content,
    },
    held,
    notCarried,
  };
}

/**
 * The scene's finished clip on its kept take, when the Gallery clears it — by its own entry and,
 * for a voiced or extended copy, the render's too. A clip it doesn't clear is left out (a held
 * clip isn't carried back: a Scene holds takes, not clips) and said.
 */
function clipOf(
  beat: RoleplayStoryBeat,
  gateOf: (ref: { promptId?: string | null; url?: string | null }) => {
    gate: StoryPictureGate;
    promptId?: string;
  },
  leave: (why: StoryNotCarried['why']) => void
): Pick<SceneTake, 'clipUrl' | 'clipPromptId'> {
  if (beat.clipStatus !== 'completed' || !beat.clipUrl?.trim()) return {};
  const clipUrl = storableUrl(beat.clipUrl);
  if (!clipUrl) {
    leave('not stored');
    return {};
  }
  const ids = [beat.clipPromptId, beat.clipRenderPromptId]
    .map(id => id?.trim() ?? '')
    .filter(Boolean);
  const gates = ids.map(id => gateOf({ promptId: id }));
  const found = gates.filter(entry => entry.gate !== 'missing');
  const gate: StoryPictureGate = found.some(entry => entry.gate === 'withheld')
    ? 'withheld'
    : found.some(entry => entry.gate === 'held')
      ? 'held'
      : found.length
        ? 'clear'
        : 'missing';
  if (gate !== 'clear') {
    leave(whyOf(gate));
    return {};
  }
  const clipPromptId = beat.clipPromptId?.trim();
  return { clipUrl, ...(clipPromptId ? { clipPromptId } : {}) };
}

/**
 * A Scene made from a Story still that is still at the adult check: no kept take yet, and the
 * still waits in its `checkingTakeIds`. A run doesn't render over it while it waits; if the check
 * passes, the still becomes its kept take. A withheld still, one not in the Gallery, or a kept
 * take let go is an unmade shot, which a run renders like any other (Story 1 report §2,
 * 2026-12-10). Told by the shot it was made for (storyAsScript's `<scene>-story`, `-face`,
 * `-detail`).
 */
export function storySceneAwaitsCheck(
  scene: Pick<SavedScene, 'keptTakeId' | 'fromScript' | 'checkingTakeIds'>
): boolean {
  if (scene.keptTakeId) return false;
  if (!scene.checkingTakeIds?.length) return false;
  const link = scene.fromScript;
  if (!link?.sceneId || !link.shotId) return false;
  return ['story', 'face', 'detail'].some(kind => link.shotId === `${link.sceneId}-${kind}`);
}
