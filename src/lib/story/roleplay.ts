import { ROLEPLAY_ARCHETYPES, type RoleplayArchetype } from './roleplay-archetypes';
import { parseSpokenLine } from '../audio/spoken-line';
import type { SpokenLineTone } from '../video/ltx25-renderer';
import { lastCompletedRoleplayStillUrl } from './roleplay-gallery-takes';
import {
  POSE_GUIDE_ACTION_LOCK,
  POSE_GUIDE_ARCHIVE_BENT_LOCK,
  POSE_GUIDE_CABINET_DRAWER_LOCK,
  POSE_GUIDE_CHAIR_BENT_LOCK,
  POSE_GUIDE_DOGGY_LOCK,
  POSE_GUIDE_DRAWER_AFTERGLOW_LOCK,
  POSE_GUIDE_EDIT_PROMPT_LINE,
  POSE_GUIDE_PIANO_ORAL_LOCK,
  POSE_GUIDE_WALL_CONTACT_LOCK,
  POSE_GUIDE_WALL_STANDING_LOCK,
  poseGuidePromptBlock,
  withPoseGuideEditPrompt,
  type PoseGuideStylePreference,
} from '@/lib/pose/guide-prompt';
import { sceneNamesUnknownGarment } from '@/lib/play/rapid-duo-recipe';
import {
  isLegacyAdultMetaBlurb,
  intimateTextDefaultsToNude,
  intimateTextImpliesAct,
  intimateTextImpliesCabinetDrawer,
  intimateTextImpliesSurfaceBent,
  intimateTextMentionsWardrobe,
  reinforceIntimateStillPrompt,
  modernizeStoredIntimateWording,
} from '@/lib/adult/intimate-prompt-clarify';
import {
  parseSocialLayout,
  normalizeScenePoseSpec,
  parseIntimateLayout,
  type IntimateLayout,
  type PhotoPose,
  type PoseCameraChoice,
  type PoseLookChoice,
  type ScenePoseSpec,
} from '@/lib/day/pose-guide';
import type { SessionLoraStrengthOverrides } from '@/lib/lora/stack';
import type { StillPromptCheck } from '@/lib/still/prompt-audit';
import type {
  StoryFaceMatch,
  StoryPoseGuideExpect,
  StoryPoseMatch,
  StoryRealismCheck,
} from '@/lib/story/roleplay-pose-check';
import { loadComfyUiSettings } from '@/lib/comfyui/settings';
import {
  DEFAULT_RENDER_REALISM_MODE,
  normalizeRenderRealismMode,
  type RenderRealismMode,
} from '@/lib/engine/render-realism';
import {
  IMPLIED_NUDITY_COVERAGE_LINE,
  IMPLIED_NUDITY_DUO_COVERAGE_LINE,
  suggestiveBeatIsImpliedNudity,
} from '../wardrobe/clothed-coverage';

export type RoleplayTone =
  | 'silly'
  | 'cinematic'
  | 'cozy'
  | 'chaotic'
  | 'noir'
  | 'romantic'
  | 'horror'
  | 'deadpan'
  | 'epic'
  | 'dreamy'
  | 'gritty'
  | 'melancholy';

export type RoleplayContentId = 'clean' | 'pg13' | 'suggestive' | 'sultry' | 'explicit' | 'raunchy';

export type RoleplayContentGroup = 'sfw' | 'adult';

export type RoleplayPlayAs = 'text' | 'photo';

export type RoleplayBio = {
  name: string;
  look: string;
  personality: string;
  catchphrase?: string;
};

export type RoleplaySceneKind = 'plot' | 'ending';

export type RoleplayScene = {
  id: string;
  title: string;
  blurb: string;
  kind?: RoleplaySceneKind;
  /** Structured pose from the scene writer — outranks the text read when drawing Image 3. */
  pose?: ScenePoseSpec;
  /** The writer's suggested spoken line (spoken-line.ts) — offered, never used until picked. */
  suggestedLine?: string;
  /**
   * The story job the writer gave this card (Story brief item 5): escalate, complicate, a quiet
   * beat or a turn. Mid-story hands only; unset on openings, endings, built-in cards and scenes
   * played before it existed.
   */
  direction?: RoleplaySceneDirection;
};

/** The four jobs a mid-story hand's cards do, one each (Story brief item 5). */
export const ROLEPLAY_SCENE_DIRECTIONS = ['escalate', 'complicate', 'quiet', 'turn'] as const;
export type RoleplaySceneDirection = (typeof ROLEPLAY_SCENE_DIRECTIONS)[number];

export function parseRoleplaySceneDirection(value: unknown): RoleplaySceneDirection | undefined {
  const text = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!text) return undefined;
  if ((ROLEPLAY_SCENE_DIRECTIONS as readonly string[]).includes(text)) {
    return text as RoleplaySceneDirection;
  }
  if (text.startsWith('quiet')) return 'quiet';
  if (text.startsWith('escalat')) return 'escalate';
  if (text.startsWith('complicat')) return 'complicate';
  if (text.startsWith('turn') || text.startsWith('head for')) return 'turn';
  return undefined;
}

export type RoleplayStillStatus = 'writing' | 'queued' | 'running' | 'completed' | 'error';

export type RoleplayStillTake = {
  promptId?: string;
  imageUrl?: string;
  stillStatus?: RoleplayStillStatus;
  /**
   * The adult-appearance gate holds this take (adult-appearance-gate.ts): `checking` while the
   * vision model is asked, `withheld` when it did not read as clearly adult — no image either way.
   */
  adultHold?: 'checking' | 'withheld';
  /**
   * A picked waist-up / close-up shot cut from this take (pose/shot-reframe.ts): shown as its
   * `imageUrl` from then on — the gallery sync keeps it over the rendered still.
   */
  framedUrl?: string;
  /** Pose / face checks of this take, so switching takes shows (and ranks by) its scores. */
  poseMatch?: StoryPoseMatch;
  faceMatch?: StoryFaceMatch;
  realism?: StoryRealismCheck;
};

export type RoleplayClipTake = {
  clipPromptId?: string;
  clipUrl?: string;
  clipStatus?: RoleplayStillStatus;
};

export type RoleplayStoryBeat = RoleplayScene & {
  at: number;
  /**
   * The Cast whose Story this scene belongs to (stamped on write, see story-session-guard.ts).
   * A scene stamped for another Cast is never saved into this Cast's session.
   */
  castId?: string;
  prompt?: string;
  promptId?: string;
  imageUrl?: string;
  stillStatus?: RoleplayStillStatus;
  /** All still takes for this beat; `promptId` / `imageUrl` / `stillStatus` mirror the shown take. */
  stillTakes?: RoleplayStillTake[];
  stillTakeIndex?: number;
  /** The player picked the shown take — never switch it automatically. */
  stillTakePinned?: boolean;
  /** Set when the shown take was switched to automatically for a better pose / face match. */
  stillTakeAutoPicked?: boolean;
  /**
   * What the lead says in this scene's clip (cast-voice.ts / ltx25-renderer withSpokenLine): set,
   * Animate makes a talking clip on LTX-2.5.
   */
  line?: string;
  /** The film's voice-over over this scene (Narrate); unset = its first sentence. */
  narration?: string;
  /** The talking clip keeps the whole still instead of starting chest-up. */
  lineFullFrame?: boolean;
  /** How the line is said (Whisper, Excited…); unset = natural. */
  lineTone?: SpokenLineTone;
  /** A "Make it 30 s" job still running for this clip (picked up again after a reload). */
  extendJobId?: string;
  /** The ComfyUI job that rendered the clip, once a voiced / extended copy replaced it. */
  clipRenderPromptId?: string;
  /** Two-person scenes: what the other person answers (one-shot conversation). */
  replyLine?: string;
  /** I2V / extend clip queued from this beat. */
  clipPromptId?: string;
  clipUrl?: string;
  clipStatus?: RoleplayStillStatus;
  /** All clip takes for this beat; `clipPromptId` / `clipUrl` / `clipStatus` mirror the shown take. */
  clipTakes?: RoleplayClipTake[];
  clipTakeIndex?: number;
  /** Image 3 pose guide sent with the latest still (ComfyUI view URL), for the beat preview. */
  poseGuideUrl?: string;
  /** Keypoints of that guide, tied to the take's prompt id — what the pose check compares. */
  poseGuideExpect?: StoryPoseGuideExpect;
  /** DWPose check of the shown still against its guide. */
  poseMatch?: StoryPoseMatch;
  /**
   * The Cast's marks (glasses, tattoos…) checked on the shown still (useStoryMarksCheck): what
   * was found, and whether a repair pass replaced the picture. Keyed by the checked image.
   */
  marksCheck?: { imageUrl: string; note: string; repaired?: boolean };
  /**
   * A picked waist-up / close-up shot on Qwen-Image 2.1 (useStoryShotReframe): whether the take
   * `promptId` was cut to it, or why it was kept as rendered. Said on the card for that take.
   */
  shotCut?: { promptId: string; note: string };
  /**
   * Close-ups of the shown still (film-angles-client.ts): a face close-up and a detail, cut in
   * right after the scene's shot while `for` is still the shown image.
   */
  angles?: Array<{ kind: 'face' | 'detail'; imageUrl: string; for: string }>;
  /** Pose picked on the beat card (a layout or posture id); unset = the writer's / text's pose. */
  poseLayout?: string;
  /** "Try another" count for this beat's pose guide. */
  poseVariant?: number;
  /** Pose read from the player's own photo — drawn exactly instead of the layout. */
  posePhoto?: PhotoPose;
  /** Camera picked on the beat card (unset = the angle the pose implies). */
  poseCamera?: PoseCameraChoice;
  /** Two-person poses: which side the Cast lead stands on. */
  poseLead?: 'left' | 'right';
  /** Where the Cast looks (unset = as the pose draws it). */
  poseLook?: PoseLookChoice;
  /** Face-recognition match of the shown (solo) still against the reference photo. */
  faceMatch?: StoryFaceMatch;
  /** How real the shown still looks (the realism question, 0–10). */
  realism?: StoryRealismCheck;
  /**
   * What the still showed (outfit, place, light), from the scene writer's own description —
   * fed to the next still so a Story doesn't jump wardrobe or location between beats.
   */
  stillBrief?: string;
  /**
   * The player rewrote this scene's text after it joined the reel and its still has not been
   * written again yet: the stored prompt is gone and any shown still is from the earlier text.
   */
  textEdited?: boolean;
  /** Its still was being written when the page closed (story-beat-edit: releaseInterruptedStoryWrites). */
  stillWriteInterrupted?: boolean;
  /** What the queue-time prompt check fixed / found on the latest still (still-prompt-audit). */
  promptCheck?: StillPromptCheck;
  /** A reference picture of the latest still was not what its slot expects (reference-check.ts). */
  referenceNote?: string;
};

const STILL_BRIEF_MAX = 360;

/**
 * Lines the queue adds to a clean or PG-13 still that say how to draw it, not what happens: the
 * two-figure line ("TWO PEOPLE in this photo: she and the man from the scene — …") and the
 * story's place leading a scene that names none ("The place: …." on its own line, or "Replace
 * the scene with the place: … — " before the scene). Neither is an all-caps label, so the brief
 * skips them by name: two different duo beats of one story share the whole two-figure line.
 */
const STORY_QUEUE_ONLY_LINE_RE = /^(?:TWO PEOPLE in this photo:|The place:)/;
const STORY_PLACE_LEAD_RE = /\b(Replace the scene with\s+)the place:.*?\s[—–]\s+/i;

/**
 * Continuity brief from a still prompt: the scene writer's description before any lock / cue
 * lines the queue appended (those start with an ALL-CAPS label or "Image N"), capped short.
 */
export function roleplayStillBrief(prompt: string | null | undefined): string {
  const lines = String(prompt ?? '')
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);
  const description: string[] = [];
  for (const line of lines) {
    if (STORY_QUEUE_ONLY_LINE_RE.test(line)) {
      continue;
    }
    if (
      /^(?:[A-Z][A-Z0-9 /&-]{2,}:|Image \d|Match (?:Image|the beat)|Final still must)/.test(line)
    ) {
      break;
    }
    description.push(line.replace(STORY_PLACE_LEAD_RE, '$1'));
  }
  // Reinforcers also append locks inline (`… HEADCOUNT LOCK: …`) — stop at the first label.
  const text = (
    description.join(' ').split(/\s(?=[A-Z][A-Z0-9/&-]{2,}(?: [A-Z0-9/&-]+)*:)/)[0] ?? ''
  )
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length <= STILL_BRIEF_MAX) {
    return text;
  }
  const cut = text.slice(0, STILL_BRIEF_MAX);
  const sentenceEnd = cut.lastIndexOf('. ');
  return (
    sentenceEnd > STILL_BRIEF_MAX * 0.5 ? cut.slice(0, sentenceEnd + 1) : `${cut.trimEnd()}…`
  ).trim();
}

/**
 * Continuity line for the next still: the most recent earlier beat's brief, and the rule that
 * wardrobe / hair / place / light carry over unless this beat changes them. Empty on the first
 * still or when no earlier still has a brief.
 */
export function formatRoleplayContinuityCue(
  story: RoleplayStoryBeat[] | undefined,
  current?: { id?: string; title?: string } | null,
  /**
   * The writer handed the previous still back word for word: say what continues (outfit, place,
   * light) without quoting any still.
   */
  options?: { withoutPreviousText?: boolean }
): string {
  const previous = [...(story ?? [])]
    .reverse()
    .find(
      beat =>
        beat.stillBrief?.trim() &&
        !(current?.id && beat.id === current.id) &&
        !(current?.title && beat.title === current.title)
    );
  if (!previous?.stillBrief) {
    return '';
  }
  // The previous still may say nothing about clothes (a fallback prompt, a close-up): then the
  // writer invented a new outfit (a floral dress → sequins → a blazer in three beats, live
  // 2026-10-05). Name the last outfit any earlier still described.
  const withoutText = options?.withoutPreviousText === true;
  // The retry also skips an earlier still's text: it carries that still's place (live 2026-12-17:
  // 2 of 3 retries moved her to the place that earlier still named).
  const outfitSource =
    withoutText || storyPromptNamesClothes(previous.stillBrief)
      ? null
      : [...(story ?? [])]
          .reverse()
          .find(
            beat =>
              beat !== previous &&
              beat.stillBrief?.trim() &&
              !(current?.id && beat.id === current.id) &&
              storyPromptNamesClothes(beat.stillBrief)
          );
  return [
    withoutText ? '' : `Previous still (continuity): ${previous.stillBrief.trim()}`,
    outfitSource?.stillBrief
      ? `Outfit so far (from an earlier still — keep it): ${outfitSource.stillBrief.trim()}`
      : '',
    'Keep the same outfit, hairstyle, location and lighting as the previous still unless this beat clearly changes them (a new place, a wardrobe change, a time jump, or undressing) — then change only what the beat changes. Continuity is the look, not the action: write this beat’s own action and pose, never the previous one again.',
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * The still writer, shown the previous still for continuity, sometimes hands it back word for word
 * (live 2026-12-17: 2 of 9 scenes in one story copied the scene before them; with the real
 * writer 5/8 replies on those beats). True when the reply's scene shares at least
 * STORY_STILL_COPY_OVERLAP of its words with the previous still — the copies there shared
 * 0.97–1.00. On made-up test stories (3 stories × 2 writes, 24 neighbour pairs, 2026-12-18):
 * 19 pairs under 0.70, 3 partial restatements at 0.75–0.77, and 2 copies at 0.84–0.85.
 */
export const STORY_STILL_COPY_OVERLAP = 0.8;

/**
 * Ratings whose copied still is written again. The rewrite drops the previous still's text, and
 * with it the outfit that text named. On clean and PG-13 the queue dresses her whatever the text
 * says (the outfit picture as Image 1, else withStoryEverydayWardrobe), so the rewrite is limited
 * to those. Other ratings keep the reply, and the page asks the player to rewrite the scene.
 */
export function storyStillCopyRetries(content: RoleplayContentId | null | undefined): boolean {
  return content === 'clean' || content === 'pg13';
}

export function storyStillCopiesPrevious(
  prompt: string,
  story: RoleplayStoryBeat[] | undefined,
  current?: { id?: string; title?: string } | null
): boolean {
  const previous = [...(story ?? [])]
    .reverse()
    .find(
      beat =>
        beat.stillBrief?.trim() &&
        !(current?.id && beat.id === current.id) &&
        !(current?.title && beat.title === current.title)
    );
  if (!previous?.stillBrief) return false;
  // Brief against brief: the stored one has no lock, two-figure or place line, so neither may this.
  const words = roleplaySceneContentTokens(roleplayStillBrief(prompt));
  const before = roleplaySceneContentTokens(previous.stillBrief);
  if (words.size < 8 || before.size < 8) return false;
  return roleplaySceneTokenOverlap(words, before) >= STORY_STILL_COPY_OVERLAP;
}

export const MAX_ROLEPLAY_STILL_TAKES = 8;
export const MAX_ROLEPLAY_CLIP_TAKES = 8;

export const ROLEPLAY_TONES: Array<{ id: RoleplayTone; label: string; hint: string }> = [
  { id: 'silly', label: 'Silly', hint: 'Jokes, bits, and cartoon physics' },
  { id: 'cinematic', label: 'Cinematic', hint: 'Movie stills, dramatic light' },
  { id: 'cozy', label: 'Cozy', hint: 'Warm, low-stakes, soft lighting' },
  { id: 'chaotic', label: 'Chaotic', hint: 'Too many plots, all of them now' },
  { id: 'noir', label: 'Noir', hint: 'Hard shadows, wet streets, mystery' },
  { id: 'romantic', label: 'Romantic', hint: 'Lingering looks, tender heat' },
  { id: 'horror', label: 'Horror', hint: 'Dread, uncanny, isolated quiet' },
  { id: 'deadpan', label: 'Deadpan', hint: 'Dry, understated, no wink' },
  { id: 'epic', label: 'Epic', hint: 'Mythic scale, heroic framing' },
  { id: 'dreamy', label: 'Dreamy', hint: 'Soft surreal, liminal glow' },
  { id: 'gritty', label: 'Gritty', hint: 'Lived-in, handheld, documentary' },
  { id: 'melancholy', label: 'Melancholy', hint: 'Quiet, bittersweet, overcast' },
];

const ROLEPLAY_TONE_IDS = new Set<string>(ROLEPLAY_TONES.map(entry => entry.id));

const ROLEPLAY_TONE_LINES: Record<RoleplayTone, string> = {
  silly: 'Tone: silly — jokes, cartoon physics, committed nonsense.',
  cinematic: 'Tone: cinematic still — dramatic light, movie framing.',
  cozy: 'Tone: cozy and low-stakes — warm light, soft humor.',
  chaotic: 'Tone: chaotic bit — too many plots, physical comedy, still readable as one image.',
  noir: 'Tone: noir — hard shadows, wet streets, mystery, rain-and-cigarette mood.',
  romantic: 'Tone: romantic — lingering looks, tender heat, dusk or candlelight.',
  horror: 'Tone: horror — dread, uncanny staging, isolated subject, wrong quiet.',
  deadpan: 'Tone: deadpan — dry, understated, no winking at the camera.',
  epic: 'Tone: epic — mythic scale, heroic framing, weather as drama.',
  dreamy: 'Tone: dreamy — soft surreal, liminal glow, slightly unmoored from physics.',
  gritty: 'Tone: gritty — lived-in, handheld, documentary dirt and wear.',
  melancholy: 'Tone: melancholy — quiet, bittersweet, overcast, held breath.',
};

export function roleplayToneLine(tone: RoleplayTone): string {
  return ROLEPLAY_TONE_LINES[tone] ?? ROLEPLAY_TONE_LINES.silly;
}

export function roleplayToneTemperature(tone: RoleplayTone): number {
  if (tone === 'cozy' || tone === 'melancholy' || tone === 'deadpan' || tone === 'noir') {
    return 0.7;
  }
  return 0.95;
}

export const ROLEPLAY_CONTENT: Array<{
  id: RoleplayContentId;
  label: string;
  hint: string;
  group: RoleplayContentGroup;
}> = [
  { id: 'clean', label: 'Clean', hint: 'All-ages, no innuendo', group: 'sfw' },
  { id: 'pg13', label: 'PG-13', hint: 'Weird and fun, keep it mild', group: 'sfw' },
  { id: 'suggestive', label: 'Suggestive', hint: 'Heat and innuendo, fade to black', group: 'sfw' },
  {
    id: 'sultry',
    label: 'Sultry',
    hint: 'Erotic: skin, undress, sexual heat as the point of the still',
    group: 'adult',
  },
  {
    id: 'explicit',
    label: 'Explicit',
    hint: 'Full NSFW: nudity, sex, anatomy named in the still',
    group: 'adult',
  },
  {
    id: 'raunchy',
    label: 'Raunchy',
    hint: 'Crude sexual comedy — vulgar and graphic, not fade-to-black',
    group: 'adult',
  },
];

export const ROLEPLAY_PLAY_AS: Array<{ id: RoleplayPlayAs; label: string; hint: string }> = [
  { id: 'text', label: 'From bio', hint: 'Invent the look from the bio' },
  {
    id: 'photo',
    label: 'From photo',
    hint: 'Play as yourself or a generated still — img2img from this reference',
  },
];

export const ROLEPLAY_SETTING_PRESETS: Array<{ id: string; label: string; setting: string }> = [
  {
    id: 'neon-alley',
    label: 'Neon alley',
    setting: 'rain-slick cyberpunk alley with neon reflections',
  },
  {
    id: 'tavern',
    label: 'Tavern',
    setting: 'candlelit tavern with sticky wood tables and a roaring hearth',
  },
  {
    id: 'kitchen',
    label: 'Kitchen',
    setting: 'sunlit suburban kitchen with breakfast clutter on the counters',
  },
  {
    id: 'forest',
    label: 'Forest',
    setting: 'misty pine forest path after rainfall',
  },
  {
    id: 'rooftop',
    label: 'Rooftop',
    setting: 'rooftop garden overlooking a sprawling city at golden hour',
  },
  {
    id: 'station',
    label: 'Station',
    setting: 'marble train station concourse at midnight',
  },
  {
    id: 'beach',
    label: 'Beach',
    setting: 'volcanic black sand beach with driftwood at dusk',
  },
  {
    id: 'orbit',
    label: 'Orbit',
    setting: 'orbital station observation deck above Earth',
  },
  {
    id: 'cafe',
    label: 'Café',
    setting: 'busy sidewalk café terrace with chalkboard menus and passing traffic',
  },
  {
    id: 'library',
    label: 'Library',
    setting: 'quiet public library reading room with tall windows and oak tables',
  },
  {
    id: 'market',
    label: 'Market',
    setting: 'open-air farmers market with produce stalls and striped awnings',
  },
  {
    id: 'park',
    label: 'Park',
    setting: 'leafy city park path with benches and distant playground noise',
  },
  {
    id: 'bookstore',
    label: 'Bookstore',
    setting: 'independent bookstore aisle with warm lamps and crowded shelves',
  },
  {
    id: 'diner',
    label: 'Diner',
    setting: 'chrome late-night diner booth with neon sign glow through the window',
  },
  {
    id: 'gym',
    label: 'Gym',
    setting: 'bright neighborhood gym floor with mirrors and free weights',
  },
  {
    id: 'subway',
    label: 'Subway',
    setting: 'underground subway platform with tiled walls and approaching train lights',
  },
  {
    id: 'balcony',
    label: 'Balcony',
    setting: 'small apartment balcony overlooking quiet residential streets',
  },
  {
    id: 'office',
    label: 'Office',
    setting: 'open-plan office corner desk with monitors and afternoon window light',
  },
  {
    id: 'bathroom',
    label: 'Bathroom',
    setting: 'steamy bathroom after a shower with fogged mirror and towel rail',
  },
  {
    id: 'bedroom',
    label: 'Bedroom',
    setting: 'sunlit bedroom with rumpled sheets and morning light through sheer curtains',
  },
  {
    id: 'living-room',
    label: 'Living room',
    setting: 'cozy living-room couch edge with warm lamp light and a low coffee table',
  },
  {
    id: 'hallway',
    label: 'Hallway',
    setting: 'quiet apartment hallway with a single warm wall sconce',
  },
  {
    id: 'laundry',
    label: 'Laundry',
    setting: 'basement laundry room with humming machines and folding table clutter',
  },
  {
    id: 'garage',
    label: 'Garage',
    setting: 'residential garage with a half-open door and oil-stained concrete',
  },
  {
    id: 'museum',
    label: 'Museum',
    setting: 'sunlit museum lobby with a large colorful mural, ticket desk, and skylight shadows',
  },
  {
    id: 'gallery',
    label: 'Art gallery',
    setting: 'white-wall art gallery with spotlit canvases and polished concrete floors',
  },
  {
    id: 'theater',
    label: 'Theater lobby',
    setting: 'velvet-curtained theater lobby with brass fixtures and soft house lights',
  },
  {
    id: 'cinema',
    label: 'Cinema',
    setting: 'empty cinema aisle with glowing exit signs and silver screen glow',
  },
  {
    id: 'hotel-lobby',
    label: 'Hotel lobby',
    setting: 'hotel lobby lounge with low music and polished marble floors',
  },
  {
    id: 'hotel-room',
    label: 'Hotel room',
    setting: 'high-floor hotel room with city view windows and crisp white bedding',
  },
  {
    id: 'wine-bar',
    label: 'Wine bar',
    setting: 'neighborhood wine bar booth with candlelight and low chatter',
  },
  {
    id: 'cocktail-bar',
    label: 'Cocktail bar',
    setting: 'dim cocktail bar with mirrored back bar and amber bottle glow',
  },
  {
    id: 'restaurant',
    label: 'Restaurant',
    setting: 'rain-damp sidewalk outside a lit restaurant window at dinner hour',
  },
  {
    id: 'bakery',
    label: 'Bakery',
    setting: 'corner bakery with glass pastry cases and warm bread smell in the air',
  },
  {
    id: 'grocery',
    label: 'Grocery',
    setting: 'grocery store produce aisle under cool fluorescent light',
  },
  {
    id: 'convenience',
    label: 'Convenience store',
    setting: 'corner convenience store exterior under harsh sodium light',
  },
  {
    id: 'pharmacy',
    label: 'Pharmacy',
    setting: 'bright pharmacy aisle with fluorescent lights and glass-front coolers',
  },
  {
    id: 'salon',
    label: 'Salon',
    setting: 'hair salon chair facing a mirror wall with soft vanity bulbs',
  },
  {
    id: 'yoga',
    label: 'Yoga studio',
    setting: 'yoga studio with mats rolled and east-facing windows',
  },
  {
    id: 'pool',
    label: 'Pool',
    setting: 'outdoor hotel pool deck with loungers and shimmering blue water',
  },
  {
    id: 'spa',
    label: 'Spa',
    setting: 'quiet spa lounge with stone floors, towels, and soft steam haze',
  },
  {
    id: 'pier',
    label: 'Pier',
    setting: 'sunset pier railing with long shadows and cool wind off the water',
  },
  {
    id: 'boardwalk',
    label: 'Boardwalk',
    setting: 'riverside boardwalk with bikes and midday glare on the water',
  },
  {
    id: 'bridge',
    label: 'Bridge',
    setting: 'rain-slick bridge walkway with car headlights streaking past',
  },
  {
    id: 'marina',
    label: 'Marina',
    setting: 'quiet marina dock with bobbing sailboats and gulls overhead',
  },
  {
    id: 'lake',
    label: 'Lakeside',
    setting: 'still lakeside dock at blue hour with pine silhouettes across the water',
  },
  {
    id: 'mountain',
    label: 'Mountain trail',
    setting: 'rocky mountain trail overlook with wind and distant ridgelines',
  },
  {
    id: 'desert',
    label: 'Desert',
    setting: 'sun-bleached desert highway pull-off with heat shimmer and sparse scrub',
  },
  {
    id: 'greenhouse',
    label: 'Greenhouse',
    setting: 'glass greenhouse aisle with humid air and hanging ferns',
  },
  {
    id: 'garden',
    label: 'Garden',
    setting: 'walled courtyard garden with climbing vines and a stone bench',
  },
  {
    id: 'campus',
    label: 'Campus',
    setting: 'college campus quad with brick buildings and autumn trees',
  },
  {
    id: 'classroom',
    label: 'Classroom',
    setting: 'empty classroom with afternoon light across desks and a chalkboard',
  },
  {
    id: 'studio-loft',
    label: 'Studio loft',
    setting: 'industrial loft studio with tall windows, exposed brick, and a worktable',
  },
  {
    id: 'recording',
    label: 'Recording booth',
    setting: 'padded recording booth with a mic stand and soft LED meter glow',
  },
  {
    id: 'photo-studio',
    label: 'Photo studio',
    setting: 'photo studio seamless backdrop with softbox light and cable clutter',
  },
  {
    id: 'warehouse',
    label: 'Warehouse',
    setting: 'abandoned warehouse interior with dusty shafts of light through broken glass',
  },
  {
    id: 'parking',
    label: 'Parking garage',
    setting: 'concrete parking garage level with fluorescent strips and painted columns',
  },
  {
    id: 'elevator',
    label: 'Elevator',
    setting: 'mirrored elevator interior with brushed steel panels and soft overhead light',
  },
  {
    id: 'airport',
    label: 'Airport',
    setting: 'airport departure lounge with floor-to-ceiling windows and taxiing planes',
  },
  {
    id: 'bus-stop',
    label: 'Bus stop',
    setting: 'rainy bus stop shelter with a glowing timetable and wet pavement',
  },
  {
    id: 'tram',
    label: 'Tram',
    setting: 'vintage tram car interior with wooden seats and city blur through windows',
  },
  {
    id: 'ferry',
    label: 'Ferry deck',
    setting: 'open ferry deck railing with harbor wind and distant skyline',
  },
  {
    id: 'arcade',
    label: 'Arcade',
    setting: 'neon arcade floor with blinking cabinets and carpet patterns',
  },
  {
    id: 'bowling',
    label: 'Bowling alley',
    setting: 'bowling alley lane approach with glowing pins and scored overhead screens',
  },
  {
    id: 'carnival',
    label: 'Carnival',
    setting: 'night carnival midway with string lights, rides, and popcorn carts',
  },
  {
    id: 'stadium',
    label: 'Stadium',
    setting: 'empty stadium concourse with team colors and distant field lights',
  },
  {
    id: 'church',
    label: 'Chapel',
    setting: 'quiet stone chapel aisle with stained glass light and wooden pews',
  },
  {
    id: 'cemetery',
    label: 'Cemetery',
    setting: 'foggy cemetery path with iron gates and weathered headstones',
  },
  {
    id: 'fire-escape',
    label: 'Fire escape',
    setting: 'metal fire escape landing overlooking a narrow brick alley',
  },
  {
    id: 'penthouse',
    label: 'Penthouse',
    setting: 'glass-walled penthouse living room overlooking a glittering night skyline',
  },
  {
    id: 'cabin',
    label: 'Cabin',
    setting: 'wood cabin interior with a stone fireplace and snow visible through the panes',
  },
  {
    id: 'motel',
    label: 'Motel',
    setting: 'roadside motel room with patterned curtains and a buzzing neon vacancy sign outside',
  },
];

export function resolveRoleplaySetting(
  setting?: string | null,
  lockedLocation?: string | null
): string {
  return setting?.trim() || lockedLocation?.trim() || '';
}

export function rollRoleplaySetting(exclude?: string | null): string {
  const skip = exclude?.trim() ?? '';
  const pool = ROLEPLAY_SETTING_PRESETS.filter(entry => entry.setting !== skip);
  const pickFrom = pool.length > 0 ? pool : ROLEPLAY_SETTING_PRESETS;
  const index = Math.floor(Math.random() * pickFrom.length);
  return pickFrom[index]?.setting ?? ROLEPLAY_SETTING_PRESETS[0]!.setting;
}

export function formatRoleplaySettingCue(input: {
  setting?: string | null;
  hasReferenceImage?: boolean;
  isolatedSubject?: boolean;
  phase: 'bio' | 'scenes' | 'prompt';
  continuing?: boolean;
}): string {
  const setting = input.setting?.trim() ?? '';
  const photo = Boolean(input.hasReferenceImage);
  const isolated = photo && Boolean(input.isolatedSubject);

  if (input.phase === 'bio') {
    if (setting && photo) {
      return `Seeded setting: ${setting}. Look describes the person and costume only — not the photo's background. They may be placed in this setting.`;
    }
    if (setting) {
      return `Seeded setting: ${setting}. The look can mention this place.`;
    }
    if (photo) {
      return `Look describes the person and costume only. Do not copy the reference photo's background, furniture, or lighting.`;
    }
    return '';
  }

  if (input.phase === 'scenes') {
    if (setting && input.continuing) {
      return `Seeded setting: ${setting}. Stay in this place or its immediate surroundings, but vary the room, weather, crowd, or hour so the four stills do not look identical.`;
    }
    if (setting) {
      return `Seeded setting: ${setting}. All four opening options happen in or around this place, in different rooms, hours, or weather.`;
    }
    if (photo) {
      return `Do not reuse the reference photo's location. Invent a fitting place for this character.`;
    }
    return '';
  }

  if (isolated && setting) {
    return `The reference is the subject isolated on a blank white backdrop. Replace the white with ${setting}. Keep the person's face, hair, and body identity. Replace the photo's clothing with this beat's outfit. Do not keep a studio void.`;
  }
  if (isolated) {
    return `The reference is the subject isolated on a blank white backdrop. Invent a full environment around them. Keep face, hair, and body identity only. Replace the photo's clothing. Do not keep the white background.`;
  }
  if (setting && photo) {
    return `Replace the scene with ${setting}. Keep the person's face, hair, and body identity from the reference. Discard the photo's clothing, background, furniture, and lighting.`;
  }
  if (setting) {
    return `This still is set in: ${setting}.`;
  }
  if (photo) {
    return `Discard the reference photo's background and clothing. Place them in the beat's setting in the beat's outfit. Keep face, hair, and body identity only.`;
  }
  return '';
}

/** From photo: scene/part wardrobe replaces the reference outfit. */
export function formatRoleplayWardrobeCue(input: {
  hasReferenceImage?: boolean;
  phase: 'bio' | 'scenes' | 'prompt';
  wardrobeLabel?: string;
  garmentDescription?: string;
  hasGarmentReference?: boolean;
}): string {
  if (!input.hasReferenceImage) {
    return '';
  }
  const kit = input.wardrobeLabel?.trim();
  const garment = input.garmentDescription?.trim();
  const hasPackshot = input.hasGarmentReference === true;
  if (input.phase === 'bio') {
    return `Clothes in look come from the part and setting, not the photo. Keep face, hair, and body from the reference; wardrobe is the role (coat, armor, gown, kit) — do not copy the photo's shirt, jacket, jeans, shoes, or uniform.`;
  }
  if (input.phase === 'scenes') {
    if (hasPackshot || kit || garment) {
      // A locked outfit is worn in every scene: a blurb naming the bible's clothes fought it
      // ("her outfit hiked up to reveal cargo pants" over a mini dress — 2026-11-05).
      return [
        kit ? `Locked kit: ${kit}.` : null,
        garment ? `Clothing packshot shows: ${garment}.` : null,
        'She wears that outfit in every scene: do not name, add, swap, hike up or remove clothes in a blurb — describe the action, the place and the props.',
      ]
        .filter(Boolean)
        .join(' ');
    }
    return `When a beat's outfit matters, name the garments in the blurb so the still can replace the photo's clothes.`;
  }
  if (hasPackshot) {
    return [
      'Image 2 is a clothing-only packshot — apply that exact outfit (silhouette, color, fabric, accessories) to the subject.',
      'Keep face, hair, and body identity from Image 1 only.',
      garment ? `Visible garments: ${garment}.` : null,
      kit ? `Kit label: ${kit}.` : null,
      "Ignore Image 2 layout; do not keep the photo's street clothes unless this beat explicitly keeps them.",
    ]
      .filter(Boolean)
      .join(' ');
  }
  return [
    `Replace the reference photo's clothing with the outfit in this beat (and the character look if the beat does not name clothes).`,
    kit ? `Prefer this locked kit when the beat is vague: ${kit}.` : null,
    garment ? `Garment cue: ${garment}.` : null,
    `Keep face, hair, and body identity only. Do not keep the photo's street clothes, uniform, or shoes unless this beat explicitly keeps them. If the beat names different clothes than the look, the beat's clothes win.`,
  ]
    .filter(Boolean)
    .join(' ');
}

/** Image 3 stick-figure line — same wording Day uses for pose unlock. */
export const ROLEPLAY_POSE_GUIDE_PROMPT_LINE = POSE_GUIDE_EDIT_PROMPT_LINE;

/** From photo: crude Image 3 pose guide (Day parity). */
export function formatRoleplayPoseGuideCue(input: {
  hasReferenceImage?: boolean;
  phase: 'bio' | 'scenes' | 'prompt';
  hasPoseGuide?: boolean;
  realismMode?: RenderRealismMode;
  poseGuideStyle?: PoseGuideStylePreference;
}): string {
  if (!input.hasReferenceImage || input.hasPoseGuide === false) {
    return '';
  }
  if (input.phase === 'prompt') {
    const mode = normalizeRenderRealismMode(input.realismMode ?? DEFAULT_RENDER_REALISM_MODE);
    return `${poseGuidePromptBlock(mode, { style: input.poseGuideStyle })} Describe the beat's action (and any second person) so the still can match that stance.`;
  }
  if (input.phase === 'scenes') {
    return 'Vary pose and stance between options — stills get a pose guide on Image 3 (two figures when the beat is a duo).';
  }
  return '';
}

/** Append Image 3 pose cue + realism lock when queueing a photo still (idempotent). */
export function withRoleplayPoseGuidePrompt(
  prompt: string,
  enabled: boolean,
  realismMode: RenderRealismMode = DEFAULT_RENDER_REALISM_MODE,
  model?: string | null,
  guide?: {
    /** Image 3 art that was drawn (OpenPose by default). */
    style?: PoseGuideStylePreference;
    /** Figures in the drawn guide — OpenPose names the exact headcount. */
    headcount?: number;
    /** OpenPose multi-figure: lead skeleton position phrase. */
    leadPosition?: string | null;
    /** OpenPose: camera angle the flat guide implies. */
    camera?: 'overhead' | 'side' | 'low' | null;
    /**
     * Clean and PG-13 only (storyCompanionRating): a scene naming a group gets the
     * different-faces line. Left out: no such line.
     */
    groupFaces?: boolean;
  },
  /** Story rating is adult (Sultry / Explicit / Raunchy). Off: no sex rewrites or locks. */
  adult = true
): string {
  const reinforced = adult ? reinforceIntimateStillPrompt(prompt) : prompt.trim();
  const withPose = withPoseGuideEditPrompt(reinforced, enabled, realismMode, {
    model,
    style: guide?.style,
    headcount: guide?.headcount,
    leadPosition: guide?.leadPosition,
    camera: guide?.camera,
    groupFaces: guide?.groupFaces === true,
  });
  if (!enabled || !withPose || !adult) {
    return withPose;
  }
  // Prefer literary/compact beat text — lock boilerplate must not retarget layout.
  const layout =
    parseIntimateLayout(
      /^(Behind|Doggy|Chair bent|Piano oral|Cabinet drawer|Drawer afterglow):|Rear wall press|Chaise lower:/i.test(
        reinforced
      )
        ? reinforced
        : prompt
    ) ?? parseIntimateLayout(reinforced);
  // Lead with action lock so instruction-edit models don't preserve Image 1 standing pose.
  let next = withPose;
  if (layout && !withPose.startsWith(POSE_GUIDE_ACTION_LOCK.slice(0, 24))) {
    next = `${POSE_GUIDE_ACTION_LOCK}\n${withPose}`;
  }
  if (
    layout === 'wall' &&
    !/STANDING upright with feet flat|STANDING upright sex against the wall|Wall duo: exactly two|Rear wall press/i.test(
      next
    )
  ) {
    next = `${POSE_GUIDE_WALL_STANDING_LOCK}\n${next}`;
  }
  if (
    layout === 'wall' &&
    /\b(throat|collarbone|vagina|core|nape)\b/i.test(reinforced) &&
    !/Same facing, partner strictly behind|Partner behind only:|Both standing upright, feet on the floor|Partner stands behind the lead|Rear wall press|hand at her throat/i.test(
      next
    )
  ) {
    next = `${POSE_GUIDE_WALL_CONTACT_LOCK}\n${next}`;
  }
  if (
    (layout === 'oral' || /^Piano oral:/i.test(reinforced)) &&
    /\bpiano\b/i.test(reinforced) &&
    !/Piano oral:|kneels BESIDE|kneeling ON the piano bench/i.test(next)
  ) {
    next = `${POSE_GUIDE_PIANO_ORAL_LOCK}\n${next}`;
  }
  if (
    (layout === 'afterglow' || /^Drawer afterglow:/i.test(reinforced)) &&
    /\bdrawer\b/i.test(reinforced) &&
    !/Drawer afterglow: exactly TWO nude adults/i.test(next)
  ) {
    next = `${POSE_GUIDE_DRAWER_AFTERGLOW_LOCK}\n${next}`;
  } else if (
    layout === 'bent' &&
    (intimateTextImpliesCabinetDrawer(reinforced) || /^Cabinet drawer:/i.test(reinforced)) &&
    !/Cabinet drawer: exactly TWO nude adults/i.test(next)
  ) {
    next = `${POSE_GUIDE_CABINET_DRAWER_LOCK}\n${next}`;
  } else if (
    layout === 'bent' &&
    /Chair bent:/i.test(reinforced) &&
    !/Chair bent: two adults standing|folded over chair/i.test(next)
  ) {
    next = `${POSE_GUIDE_CHAIR_BENT_LOCK}\n${next}`;
  } else if (
    layout === 'bent' &&
    intimateTextImpliesSurfaceBent(reinforced) &&
    (/\bthroat\b/i.test(reinforced) || /\bledger|archive\b/i.test(reinforced)) &&
    !/Archive bent:/i.test(next)
  ) {
    next = `${POSE_GUIDE_ARCHIVE_BENT_LOCK}\n${next}`;
  } else if (
    layout === 'bent' &&
    !intimateTextImpliesCabinetDrawer(reinforced) &&
    !/^Cabinet drawer:/i.test(reinforced) &&
    !/Behind duo:|Archive bent:|Cabinet drawer:|Doggy duo:|gripping her hips only|Chair bent:|^Behind:|^Doggy:/im.test(
      next
    )
  ) {
    next = `${POSE_GUIDE_DOGGY_LOCK}\n${next}`;
  }
  return next;
}

/** Clarify euphemisms then optionally attach Image 3 pose cues (Story stills). */
export function prepareRoleplayStillPrompt(
  prompt: string,
  options?: { poseGuide?: boolean; realismMode?: RenderRealismMode }
): string {
  const reinforced = reinforceIntimateStillPrompt(prompt);
  if (options?.poseGuide) {
    return withRoleplayPoseGuidePrompt(
      reinforced,
      true,
      options.realismMode ?? DEFAULT_RENDER_REALISM_MODE
    );
  }
  return reinforced;
}

const KEEP_GARMENT_INTIMATE_LAYOUTS: ReadonlySet<IntimateLayout> = new Set(['undress']);

/**
 * Drop Image 2 when an intimate beat implies nude (no wardrobe words).
 * Lingerie / half-dressed / kit packshots still attach when the beat names clothes.
 */
export function storyBeatOmitsGarmentPackshot(
  beat: { title?: string; blurb?: string; prompt?: string } | null | undefined,
  adult = true
): boolean {
  if (!adult) {
    return false;
  }
  const haystack = [beat?.title, beat?.blurb, beat?.prompt].filter(Boolean).join(' · ');
  const layout = parseIntimateLayout(haystack);
  if (layout && KEEP_GARMENT_INTIMATE_LAYOUTS.has(layout)) {
    return false;
  }
  if (intimateTextDefaultsToNude(haystack) && !sceneNamesUnknownGarment(haystack)) {
    return true;
  }
  // Adult beats that explicitly say nude/naked without wardrobe words (e.g. solo shower/window,
  // threesome, morning-after) drop the garment packshot too — otherwise Image 2 dresses them.
  return (
    /\b(?:nude|naked)\b/i.test(haystack) &&
    !intimateTextMentionsWardrobe(haystack) &&
    !sceneNamesUnknownGarment(haystack)
  );
}

/** Cap IP-Adapter when Image 3 intimate layouts need body freedom (face stays). */
export const STORY_INTIMATE_POSE_IDENTITY_LOCK_CAP = 0.45;

/**
 * Soften face lock further on nude/sex beats that drop the garment packshot —
 * high IP + lingerie-tinted reference invents beige bras over FULLY NUDE.
 */
export const STORY_ADULT_NUDE_IDENTITY_LOCK_CAP = 0.12;

/**
 * Cap SNOFS / NSFW sex-LoRA strength on intimate + Image 3 stills so pose-guide
 * layouts can vary. Bare high SNOFS + "sex" collapses every beat to one pose.
 */
export const STORY_INTIMATE_SNOFS_STRENGTH_CAP = 0.45;

const SNOFS_LORA_ID_RE = /snofs|sex.?nudes|other.?fun.?stuff/i;

/** True when a LoRA library id/label/filename looks like Qwen_SNOFS (or cousins). */
export function loraEntryLooksLikeSnofs(entry: {
  id?: string;
  label?: string;
  tokenValue?: string;
  filename?: string;
}): boolean {
  return SNOFS_LORA_ID_RE.test(
    [entry.id, entry.label, entry.tokenValue, entry.filename].filter(Boolean).join(' ')
  );
}

/**
 * Dip SNOFS-like LoRAs on intimate Image 3 stills so pose-guide layouts can vary
 * instead of every beat collapsing to the LoRA's default sex pose.
 */
export function storyIntimateSnofsStrengthOverrides(options: {
  beat?: { title?: string; blurb?: string; prompt?: string } | null;
  hasPoseGuide?: boolean;
  sessionActiveLoraIds?: string[] | null;
  library?: Array<{ id: string; label?: string; tokenValue?: string }> | null;
  /** Story rating is adult; a clean-rated beat is never an intimate still. */
  adult?: boolean;
}): SessionLoraStrengthOverrides | undefined {
  if (!options.hasPoseGuide || !options.beat || options.adult === false) {
    return undefined;
  }
  const haystack = [options.beat.title, options.beat.blurb, options.beat.prompt]
    .filter(Boolean)
    .join(' · ');
  if (!parseIntimateLayout(haystack) && !intimateTextImpliesAct(haystack)) {
    return undefined;
  }
  const ids = (options.sessionActiveLoraIds ?? []).map(id => id.trim()).filter(Boolean);
  if (!ids.length) {
    return undefined;
  }
  const library: Array<{ id: string; label?: string; tokenValue?: string }> =
    options.library ??
    (loadComfyUiSettings().loraLibrary ?? []).map(entry => ({
      id: entry.id,
      label: entry.label,
      tokenValue: entry.tokenValue,
    }));
  const overrides: SessionLoraStrengthOverrides = {};
  for (const id of ids) {
    const entry = library.find(item => item.id === id);
    if ((entry && loraEntryLooksLikeSnofs(entry)) || SNOFS_LORA_ID_RE.test(id)) {
      overrides[id] = {
        strengthModel: STORY_INTIMATE_SNOFS_STRENGTH_CAP,
        strengthClip: STORY_INTIMATE_SNOFS_STRENGTH_CAP,
      };
    }
  }
  return Object.keys(overrides).length ? overrides : undefined;
}

/**
 * Soften face-lock strength on intimate stills so stance can change without
 * losing Cast likeness. Nude beats (omit garment) get a harder soft-cap even
 * without Image 3 — lingerie-tinted refs otherwise win over FULLY NUDE.
 */
export function storyIdentityLockStrengthForBeat(
  base: number | null | undefined,
  options: {
    beat?: { title?: string; blurb?: string; prompt?: string } | null;
    hasPoseGuide?: boolean;
    omitGarment?: boolean;
    /** Story rating is adult; a clean-rated beat is never an intimate still. */
    adult?: boolean;
  }
): number | undefined {
  const strength =
    typeof base === 'number' && Number.isFinite(base) ? Math.max(0, Math.min(1, base)) : undefined;
  const effective = strength ?? 0.75;
  const adult = options.adult !== false;
  const omitGarment =
    options.omitGarment === true ||
    (options.beat ? storyBeatOmitsGarmentPackshot(options.beat, adult) : false);
  if (omitGarment) {
    return Math.min(effective, STORY_ADULT_NUDE_IDENTITY_LOCK_CAP);
  }
  if (!options.hasPoseGuide || !options.beat || !adult) {
    return strength;
  }
  const haystack = [options.beat.title, options.beat.blurb, options.beat.prompt]
    .filter(Boolean)
    .join(' · ');
  if (!parseIntimateLayout(haystack) && !intimateTextImpliesAct(haystack)) {
    return strength;
  }
  return Math.min(effective, STORY_INTIMATE_POSE_IDENTITY_LOCK_CAP);
}

/**
 * Still retry: new seed + slight denoise jitter so merges/soft takes don't repeat.
 * Keeps denoise in the strong-edit band (≥0.94) so Image 3 pose still wins.
 */
export function storyStillRetryQueueParamsBase(): {
  seed: string;
  denoise: number;
} {
  return {
    seed: String(Math.floor(Math.random() * 2 ** 32)),
    denoise: Number((0.94 + Math.random() * 0.06).toFixed(3)),
  };
}

/**
 * Prefer the beat's intimate action over a soft LLM standing tableau.
 * Puts reinforced blurb first so Qwen Edit changes pose instead of decorating the Cast plate.
 */
/** Pose-guide layouts whose bodies match a rear-entry recipe (all fours, standing, wall, prone). */
const REAR_RECIPE_GUIDE_LAYOUTS: ReadonlySet<string> = new Set([
  'bent',
  'prone',
  'standing',
  'wall',
  'kneeling',
  'generic',
]);

export function storyStillPromptSource(input: {
  llmPrompt: string;
  blurb?: string | null;
  title?: string | null;
  /** Story rating is adult. Off: the writer's prompt as-is — "leans against a wall" is no wall-sex. */
  adult?: boolean;
  /**
   * Layout the Image 3 pose guide drew (`spoon`, `bent`…). The prompt follows the drawing: a
   * non-rear guide never gets the canned all-fours rear-entry recipe.
   */
  guideLayout?: string | null;
}): string {
  if (input.adult === false) {
    return input.llmPrompt.trim();
  }
  const skipRearRecipe = Boolean(
    input.guideLayout && !REAR_RECIPE_GUIDE_LAYOUTS.has(input.guideLayout)
  );
  const reinforce = (text: string) => reinforceIntimateStillPrompt(text, { skipRearRecipe });
  // A stored prompt (reroll) can carry a canned rear-entry recipe from an older rewrite — e.g. the
  // all-fours block on a beat at a railing. Drop it; the final rewrite below re-derives one only
  // if the beat still calls for it.
  const llm = modernizeStoredIntimateWording(input.llmPrompt)
    .replace(/Behind: (?:standing )?rear-entry sex\.[\s\S]*?readable anatomy\./g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const blurb = input.blurb?.trim() || '';
  const haystack = [input.title, blurb, llm].filter(Boolean).join(' · ');
  const intimate = Boolean(parseIntimateLayout(haystack)) || intimateTextImpliesAct(haystack);
  if (intimate && blurb) {
    const action = reinforce(blurb);
    // Compact wall/chaise/chair/doggy recipes already encode the full beat — appending the LLM
    // standing tableau reintroduces literary bait and prompt bloat.
    if (
      (/Rear wall press/i.test(action) ||
        /Chaise lower:/i.test(action) ||
        /^Chair bent:/i.test(action) ||
        /^Behind:/i.test(action) ||
        /^Doggy:/i.test(action)) &&
      /Exactly two adults/i.test(action)
    ) {
      return action;
    }
    // Avoid duplicating if LLM already echoed the blurb.
    if (llm.toLowerCase().includes(blurb.slice(0, 40).toLowerCase())) {
      return reinforce(`${action}\n${llm}`);
    }
    return reinforce(
      `${action}\nKeep face identity from the reference. Change pose and wardrobe to match this beat — not a standing fashion portrait.\n${llm}`
    );
  }
  if (isLegacyAdultMetaBlurb(blurb)) {
    return `${llm}\n${blurb}`;
  }
  return llm;
}

// "blazer", "waistcoat" and "dress" were missing: a still that named them still got "a top, a
// jacket, jeans or a skirt" added, and Rapid mixed the two outfits (live 2026-10-05).
const EVERYDAY_WARDROBE_CUE =
  /\b(gown|nightgown|dress|sweater|jumper|hoodie|sweatshirt|jacket|blazer|coat|raincoat|trench|parka|cardigan|waistcoat|vest|shirt|t-shirt|tee|blouse|tank\s+top|crop\s+top|camisole|apron|overalls|coveralls|scrubs|uniform|suit|tuxedo|tracksuit|sundress|jumpsuit|romper|robe|kimono|leggings|sweatpants|jeans|trousers|slacks|chinos|shorts|skirt|dressed)\b/i;

const STORY_INTIMATE_WARDROBE_CUE =
  /\b(corset|bodice|garter|stockings|thigh[- ]?highs?|chemise|lingerie|bra|panties|thong|bodysuit|teddy|lace[- ]?trimmed)\b/i;

/** Clothes for the top half only. */
const STORY_TOP_ONLY_RE =
  /\b(?:sweater|jumper|hoodie|sweatshirt|jacket|blazer|cardigan|waistcoat|vest|shirt|t-shirt|tee|blouse|tank\s+top|crop\s+top|camisole|top)\b/i;
/** Clothes that cover the lower half, or the whole body. */
const STORY_LOWER_OR_WHOLE_RE =
  /\b(?:jeans|trousers|pants|slacks|chinos|shorts|skirt|leggings|sweatpants|joggers|dress|gown|nightgown|sundress|jumpsuit|romper|overalls|coveralls|scrubs|uniform|suit|tuxedo|tracksuit|robe|kimono|coat|raincoat|trench|parka|wetsuit|swimsuit|bikini|towel|sheet|pyjamas|pajamas|onesie|costume)\b/i;

/** Whether a still prompt says what the lead wears. */
export function storyPromptNamesClothes(prompt: string): boolean {
  return EVERYDAY_WARDROBE_CUE.test(prompt) || intimateTextMentionsWardrobe(prompt);
}

/**
 * The clothes the latest still described, as its own words ("warm wool cardigan over a faded
 * floral dress"): the clauses of the newest still brief that name clothing. Empty when no still
 * named any.
 */
export function storyLastOutfitPhrase(
  story: RoleplayStoryBeat[] | undefined,
  options?: { includeIntimate?: boolean }
): string {
  const matchesWardrobe = (text: string) =>
    EVERYDAY_WARDROBE_CUE.test(text) ||
    Boolean(options?.includeIntimate && STORY_INTIMATE_WARDROBE_CUE.test(text));
  for (const beat of [...(story ?? [])].reverse()) {
    const brief = beat.stillBrief?.trim();
    if (!brief || !matchesWardrobe(brief)) continue;
    const clauses = brief
      .split(/\s*(?:[,;.]|—|–|\bas\b|\bwhile\b)\s*/)
      .map(clause => clause.trim())
      .filter(clause => clause && matchesWardrobe(clause));
    const phrase = clauses.join(', ').slice(0, 160).trim();
    if (phrase) return phrase;
  }
  return '';
}

/**
 * Clean / PG-13 / Suggestive still with no outfit image: when the writer named no clothes,
 * Rapid keeps Image 1's outfit — the Cast plate is underwear, so a hug beat rendered two people
 * in underwear. Say what they wear, positively (CFG 1: naming the underwear would summon it).
 */
export function withStoryEverydayWardrobe(prompt: string, headcount = 1): string {
  const trimmed = prompt.trim();
  if (!trimmed || intimateTextMentionsWardrobe(trimmed)) {
    return trimmed;
  }
  if (EVERYDAY_WARDROBE_CUE.test(trimmed)) {
    // A top alone ("her faded tank top stretched taut") left her lower half to Image 1 — the
    // undressed Cast plate's underwear, on PG-13 laundromat / subway stills (2026-10-15).
    if (
      headcount === 1 &&
      STORY_TOP_ONLY_RE.test(trimmed) &&
      !STORY_LOWER_OR_WHOLE_RE.test(trimmed)
    ) {
      return `${trimmed}\nWardrobe: with it she wears jeans, trousers or a skirt that suit the scene.`;
    }
    return trimmed;
  }
  const line =
    headcount > 1
      ? 'Wardrobe: everyone wears casual everyday clothes that suit the scene — tops, jackets, jeans or skirts.'
      : 'Wardrobe: she wears casual everyday clothes that suit the scene — a top, a jacket, jeans or a skirt.';
  return `${trimmed}\n${line}`;
}

const OUTFIT_IMAGE_GARMENT =
  '(?:tank\\s+top|crop\\s+top|t-shirt|tee|shirt|blouse|top|hoodie|sweater|jumper|cardigan|jacket|blazer|coat|vest|jeans|trousers|pants|shorts|skirt|leggings|dress|sundress|gown|outfit)';
const OUTFIT_IMAGE_GARMENT_PHRASE = new RegExp(
  String.raw`\b(?:her|a|an|the|that|same)\s+(?:[\w’'-]+\s+){0,3}?${OUTFIT_IMAGE_GARMENT}(?:\s+and\s+(?:[\w’'-]+\s+){0,3}?${OUTFIT_IMAGE_GARMENT})?\b(?!\s+(?:of|rack|racks|hanger|hangers|pocket|pockets|button|buttons|sleeve|sleeves|collar|hem|code|shop|store|floor|shelf|step|steps|deck|bunk|drawer))`,
  'gi'
);

/**
 * A still with an outfit picture (the dressed plate as Image 1): the scene's own clothing words
 * become "her outfit". Text written before the outfit was picked ("her faded tank top stretched
 * taut") beat the picture — tank top and underwear, the dress gone (2/2); rewritten, she wore
 * the picked dress 2/2 (2026-10-15). The OUTFIT / FOOTWEAR / Wardrobe lines are left alone.
 */
export function withStoryOutfitImageClothes(prompt: string): string {
  return prompt
    .split('\n')
    .map(line =>
      /^(?:\s*(?:Edit Image 1:\s*)?(?:OUTFIT|FOOTWEAR)\b|Wardrobe:)/i.test(line)
        ? line
        : line.replace(OUTFIT_IMAGE_GARMENT_PHRASE, 'her outfit')
    )
    .join('\n');
}

/**
 * Suggestive still written as implied nudity (a sheet or towel, an arm across her chest, a bare
 * back): the coverage line instead of everyday clothes — no nipples, genitals or bare bottom
 * (clothed-coverage.ts; the adult check's "bare" question still applies).
 */
export function withStoryImpliedNudityCoverage(prompt: string, headcount = 1): string | null {
  const trimmed = prompt.trim();
  if (!trimmed || !suggestiveBeatIsImpliedNudity(trimmed)) return null;
  const line = headcount > 1 ? IMPLIED_NUDITY_DUO_COVERAGE_LINE : IMPLIED_NUDITY_COVERAGE_LINE;
  return trimmed.includes(line) ? trimmed : `${trimmed}\n${line}`;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The still writer sometimes runs on with alternate takes of the beat ("Lana stands at the gate…
 * Lana leans into a shoulder bump… Lana spins her friend…") until it hits the token limit, and the
 * sentence trim then stitched take 1 to take 2. Keep the first take: stop at a blank line, or at a
 * later sentence that restarts on the character's name ("Lana stands", not "Lana's hair").
 */
export function keepFirstStoryTake(prompt: string, name?: string | null): string {
  let text = prompt.trim();
  const paragraphs = text.split(/\n\s*\n/);
  if (paragraphs.length > 1 && paragraphs[0]!.trim().length >= 120) {
    text = paragraphs[0]!.trim();
  }
  const names = [name?.trim(), name?.trim().split(/\s+/)[0]].filter(
    (entry, index, all): entry is string =>
      Boolean(entry && entry.length > 1) && all.indexOf(entry) === index
  );
  if (names.length === 0) {
    return text;
  }
  const restart = new RegExp(
    `[.!?]["”’)]?\\s+(?:${names.map(escapeRegExp).join('|')})(?:,|\\s+[a-z])`,
    'u'
  );
  const match = restart.exec(text);
  if (!match || match.index < 60) {
    return text;
  }
  return text.slice(0, match.index + 1).trim();
}

const HAIR_LENGTH = String.raw`(?:shoulder[- ]length|chin[- ]length|waist[- ]length|long|short|cropped|bobbed|pixie[- ]cut)`;
const HAIR_STYLE = String.raw`(?:wavy|curly|straight|tousled|messy|sleek|silky|braided|loose)`;
const HAIR_COLOR = String.raw`(?:auburn|blonde?|platinum|golden|honey|strawberry[- ]blonde?|brunette|chestnut|brown|dark|black|jet[- ]black|raven|red|ginger|copper|fiery|silver|gr[ae]y|white|pink|blue|purple)`;

/**
 * With a reference image, the image carries her face and hair — but the Story writer still
 * restates them, and wrongly ("shoulder-length auburn hair … freckled forearms" for a long-haired
 * blonde Cast). Rapid follows the text, so strip hair colour / length, eye colour and freckles.
 */
export function stripRestatedStoryLook(prompt: string): string {
  return (
    prompt
      .replace(
        new RegExp(
          String.raw`\b(?:(?:${HAIR_LENGTH}|${HAIR_STYLE})[,\s]+){0,3}${HAIR_COLOR}(?:[- ](?:${HAIR_STYLE}|${HAIR_LENGTH}))?\s+(hair|locks|curls|waves|ponytail|braid|bob)\b`,
          'gi'
        ),
        '$1'
      )
      .replace(
        new RegExp(
          String.raw`\b(?:${HAIR_LENGTH})[,\s]+(?:(?:${HAIR_STYLE})\s+)?(hair|locks)\b`,
          'gi'
        ),
        '$1'
      )
      .replace(
        /\b(?:bright |piercing |deep )?(?:blue|green|hazel|grey|gray|brown|amber)[- ]eyed\s+/gi,
        ''
      )
      .replace(
        /\b(?:bright |piercing |deep )?(?:blue|green|hazel|grey|gray|brown|amber) (eyes)\b/gi,
        '$1'
      )
      .replace(
        /\s*(?:,|\band\b|\bwith\b)?\s*(?:a )?(?:dusting|smattering|sprinkle) of freckles\b/gi,
        ''
      )
      .replace(/\bfreckle[ds]?\s+/gi, '')
      // A length-only mention left bare ("with short hair" → "with hair") says nothing.
      .replace(/\s*(?:,\s*)?\bwith (?:her )?hair\b(?=\s*(?:and\b|[,.;]|$))/gi, '')
      .replace(
        /\b(a|the) (?:brunette|blonde|redhead|platinum blonde)\b/gi,
        (_match, article: string) =>
          article[0] === article[0]!.toUpperCase() ? 'A woman' : 'a woman'
      )
      .replace(/\s+and\s*([.;])/g, '$1')
      .replace(/\s{2,}/g, ' ')
      .replace(/\s+([,.;])/g, '$1')
      .trim()
  );
}

export function normalizeRoleplayIsolateSubject(value: unknown): boolean {
  return value !== false && value !== 'false' && value !== 0;
}

const ROLEPLAY_CONTENT_ALIASES: Record<string, RoleplayContentId> = {
  clean: 'clean',
  'all-ages': 'clean',
  allages: 'clean',
  wholesome: 'clean',
  sfw: 'clean',
  pg13: 'pg13',
  'pg-13': 'pg13',
  pg: 'pg13',
  mild: 'pg13',
  suggestive: 'suggestive',
  teasing: 'suggestive',
  spicy: 'suggestive',
  sultry: 'sultry',
  adult: 'sultry',
  sexy: 'sultry',
  sensual: 'sultry',
  explicit: 'explicit',
  nsfw: 'explicit',
  xxx: 'explicit',
  raunchy: 'raunchy',
  crude: 'raunchy',
  dirty: 'raunchy',
};

const LEGACY_ADULT_TONES = new Set(['sultry', 'adult', 'sexy', 'nsfw']);

export const CUSTOM_ROLEPLAY_PERSONA_ID = 'custom';

// Built-in persona archetypes live in roleplay-archetypes.ts; re-exported
// here unchanged so existing external imports from '@/lib/story/roleplay' keep working.
export {
  ROLEPLAY_ARCHETYPES,
  ROLEPLAY_ARCHETYPE_FEATURED_IDS,
  type RoleplayArchetype,
} from './roleplay-archetypes';

export function normalizeRoleplayTone(value: string | null | undefined): RoleplayTone {
  const trimmed = String(value ?? '')
    .trim()
    .toLowerCase();
  if (ROLEPLAY_TONE_IDS.has(trimmed)) {
    return trimmed as RoleplayTone;
  }
  return 'silly';
}

export function normalizeRoleplayContent(value: string | null | undefined): RoleplayContentId {
  const trimmed = String(value ?? '')
    .trim()
    .toLowerCase();
  return ROLEPLAY_CONTENT_ALIASES[trimmed] ?? 'pg13';
}

export function isRoleplayAdultContent(content: RoleplayContentId): boolean {
  return content === 'sultry' || content === 'explicit' || content === 'raunchy';
}

/** When the NSFW env lockout is off, adult ratings fall back to PG-13. */
export function clampRoleplayContentForAdultGate(
  content: RoleplayContentId,
  adultEnabled: boolean
): RoleplayContentId {
  if (!adultEnabled && isRoleplayAdultContent(content)) {
    return 'pg13';
  }
  return content;
}

export function normalizeRoleplayPlayAs(value: string | null | undefined): RoleplayPlayAs {
  const trimmed = String(value ?? '')
    .trim()
    .toLowerCase();
  if (
    trimmed === 'photo' ||
    trimmed === 'image' ||
    trimmed === 'img2img' ||
    trimmed === 'i2i' ||
    trimmed === 'reference'
  ) {
    return 'photo';
  }
  return 'text';
}

export function lastRoleplayStillImage(
  story: RoleplayStoryBeat[] | null | undefined,
  /**
   * Is this still held (waiting for its picture check, withheld, or made from one that is)? Such a
   * still is never offered as the Cast's photo ("Use last still"): its upload would carry no hold.
   */
  isHeld?: (url: string) => boolean
): { url: string; title: string } | null {
  for (let index = (story ?? []).length - 1; index >= 0; index -= 1) {
    const beat = story?.[index];
    if (!beat) {
      continue;
    }
    const url = lastCompletedRoleplayStillUrl(beat) || beat.imageUrl?.trim();
    if (!url) {
      continue;
    }
    // The last still is held: none is offered (an older one is not the "last still").
    if (isHeld?.(url)) return null;
    return { url, title: beat.title.trim() || 'Still' };
  }
  return null;
}

export function resolveRoleplayToneAndContent(
  tone?: string | null,
  content?: string | null,
  options?: { adultEnabled?: boolean }
): { tone: RoleplayTone; content: RoleplayContentId } {
  const rawTone = String(tone ?? '')
    .trim()
    .toLowerCase();
  const hasContent = String(content ?? '').trim().length > 0;
  const resolved =
    !hasContent && LEGACY_ADULT_TONES.has(rawTone)
      ? {
          tone: 'silly' as const,
          content: normalizeRoleplayContent(rawTone === 'nsfw' ? 'explicit' : 'sultry'),
        }
      : {
          tone: normalizeRoleplayTone(rawTone),
          content: normalizeRoleplayContent(content),
        };
  if (options?.adultEnabled === false) {
    return {
      tone: resolved.tone,
      content: clampRoleplayContentForAdultGate(resolved.content, false),
    };
  }
  return resolved;
}

export function parseRoleplayAllowGore(value: unknown): boolean {
  return value === true || value === 'true' || value === 1;
}

export function getRoleplayArchetype(id: string | null | undefined): RoleplayArchetype | undefined {
  const key = String(id ?? '').trim();
  return ROLEPLAY_ARCHETYPES.find(entry => entry.id === key);
}

export function resolveRoleplayPersonaPrompt(
  personaId: string | null | undefined,
  customPersona?: string
): string {
  if (personaId === CUSTOM_ROLEPLAY_PERSONA_ID) {
    return customPersona?.trim() || 'an unexpected character with a secret inner life';
  }
  // No Part: an original character — not the first archetype. (That fallback turned every
  // Cast lead without a Part into a raccoon pirate in bios and template scenes.)
  return (
    getRoleplayArchetype(personaId)?.prompt ??
    (customPersona?.trim() ||
      'an original character — build them from their name, look, and notes, not an archetype')
  );
}

export function isRoleplayBioComplete(bio: Partial<RoleplayBio> | null | undefined): boolean {
  return Boolean(bio?.name?.trim() && bio.look?.trim() && bio.personality?.trim());
}

type BibleField = 'name' | 'look' | 'personality' | 'catchphrase';

const BIBLE_LABELS: Record<string, BibleField> = {
  name: 'name',
  character: 'name',
  look: 'look',
  appearance: 'look',
  personality: 'personality',
  bio: 'personality',
  catchphrase: 'catchphrase',
  phrase: 'catchphrase',
};

/** "Look: …" at the start of a line: plain, in bold or italics, in a heading, or in a list. */
const BIBLE_LABEL_LINE =
  /^\s*(?:(?:[-+*•–]|\d{1,2}[.)])\s+)?(?:#{1,6}\s*)?([*_]{0,3})[ \t]*(name|character|look|appearance|personality|bio|catchphrase|phrase)[ \t]*([*_]{0,3})[ \t]*:(.*)$/i;

/** A label line's field name and what follows it, without the marks around them. */
function bibleLabelLine(line: string): { label: string; text: string } | null {
  const match = BIBLE_LABEL_LINE.exec(line);
  if (!match) return null;
  const [, opened, label, closed, after] = match;
  let text = after;
  // Opened and not closed before the colon: closed right after it, or at the line's end.
  if (opened && !closed) {
    if (text.startsWith(opened)) text = text.slice(opened.length);
    else if (text.trimEnd().endsWith(opened)) text = text.trimEnd().slice(0, -opened.length);
  }
  return { label: label.toLowerCase(), text: text.replace(/^[ \t]+/, '') };
}

/** A writer's opening words, not the character: "Here is the bible:", "# Mara", "Sure!". */
const isBibleLeadIn = (line: string) =>
  /^\s*#/.test(line) ||
  /:[\s*_]*$/.test(line) ||
  /^\s*(?:(?:sure|certainly|of course|okay)[!,.]|here(?:['’]s| is)\b)/i.test(line);

/**
 * A pasted bible, the user's or a model's: labelled fields, each with every line up to the next
 * label, or plain paragraphs (name, look, then personality). "Appearance:" beside "Look:" (and
 * "Bio:", "Phrase:") adds to that field, in the order written. The same label a second time is
 * part of the text it stands in.
 *
 * Lines with no field of their own (before the first label, or under the name) go at the end of
 * the personality. `leftOut` is what found no place: a writer's opening words, and the whole
 * name when it was too long to keep (#650).
 */
export function readPastedRoleplayBio(
  text: string,
  fallbackName?: string | null
): { bio: RoleplayBio; leftOut: string[] } | null {
  const trimmed = text.replace(/\r\n?/g, '\n').trim();
  if (!trimmed) {
    return null;
  }
  const found: Record<BibleField, string> = {
    name: '',
    look: '',
    personality: '',
    catchphrase: '',
  };
  const loose: string[] = [];
  const opening: string[] = [];
  let field: BibleField | null = null;
  const seen = new Set<string>();
  for (const line of trimmed.split('\n')) {
    const match = bibleLabelLine(line);
    const label = match?.label ?? '';
    const labelled = match && !seen.has(label) ? BIBLE_LABELS[label] : null;
    const named = found.name.trim();
    if (match && labelled === 'name' && (!named || (label === 'name' && field === 'name'))) {
      // One line, and "Name:" outranks a "Character:" above it, which is kept as a note.
      if (named && named !== match.text.trim()) loose.push(`Character: ${named}`);
      found.name = match.text;
      field = 'name';
    } else if (match && labelled && labelled !== 'name') {
      const before = found[labelled].trim();
      // A second name for the field keeps its label ("Appearance: …" after "Look: …").
      found[labelled] = before
        ? `${before}\n${label === labelled ? match.text : line}`
        : match.text;
      field = labelled;
    } else if (!field) {
      opening.push(line);
    } else if (field === 'name' && named) {
      // After the name's own line.
      loose.push(line);
    } else {
      found[field] += `\n${line}`;
    }
    if (labelled) seen.add(label);
  }
  let name = found.name.trim();
  let look = found.look.trim();
  let personality = found.personality.trim();
  const catchphrase = found.catchphrase.trim();
  const splitAt = (value: string, gap: RegExp): [string, string] => {
    const cut = gap.exec(value);
    return cut
      ? [value.slice(0, cut.index).trim(), value.slice(cut.index + cut[0].length).trim()]
      : [value, ''];
  };
  const blankLine = /\n\s*\n/;
  // Before "Name:", a writer's opening words. Without that label the first line is the name.
  const leadIn = name ? opening.filter(isBibleLeadIn) : [];
  const kept = opening.filter(line => !leadIn.includes(line));
  let rest = `\n${[...(kept.some(line => line.trim()) ? kept : []), ...loose].join('\n')}`;
  if (!name) {
    [name] = splitAt(rest.trim(), /\n/);
    rest = rest.trim().slice(name.length);
  }
  // A blank line under the name: written in paragraphs, so each keeps its lines. Else by line.
  const paragraphs = /^[ \t]*\n[ \t]*\n/.test(rest) && blankLine.test(rest.trim());
  rest = rest.trim();
  if (!look) {
    [look, rest] = personality ? [rest, ''] : splitAt(rest, paragraphs ? blankLine : /\n/);
  }
  if (!personality) {
    // No label for it: what is left, or what follows the look's first line.
    if (!rest) [look, rest] = splitAt(look, /\n/);
    personality = rest;
  }
  const written = name.replace(/\s+/g, ' ');
  name = normalizeRoleplayCharacterName(name || fallbackName);
  if (!name || !look || !personality) {
    return null;
  }
  const hasWords = (line: string) => /[\p{L}\p{N}]/u.test(line);
  if (rest !== personality && hasWords(rest)) {
    // Rules between the parts ("---") say nothing.
    const lines = rest.split('\n').filter(line => !line.trim() || hasWords(line));
    personality += `\n${lines.join('\n').trim()}`;
  }
  const leftOut = [...leadIn, written.length > name.length ? written : '']
    .map(line => line.trim())
    .filter(hasWords);
  return {
    bio: { name, look, personality, ...(catchphrase ? { catchphrase } : {}) },
    leftOut,
  };
}

export function parseRoleplayBioFromText(
  text: string,
  fallbackName?: string | null
): RoleplayBio | null {
  return readPastedRoleplayBio(text, fallbackName)?.bio ?? null;
}

/**
 * The bible the editor's four fields hold. A field still as it was stored is handed back exactly
 * as stored; an edited one keeps every line. Null until it has a name, look and personality.
 */
export function roleplayBioFromFields(
  fields: Required<RoleplayBio>,
  stored?: RoleplayBio | null,
  fallbackName?: string | null
): RoleplayBio | null {
  const text = (value: string, before: string | undefined) =>
    value === before ? value : value.trim();
  const catchphrase = text(fields.catchphrase, stored?.catchphrase);
  const bio: RoleplayBio = {
    name:
      fields.name.trim() && fields.name === stored?.name
        ? fields.name
        : normalizeRoleplayCharacterName(fields.name.trim() || fallbackName),
    look: text(fields.look, stored?.look),
    personality: text(fields.personality, stored?.personality),
    ...(catchphrase ? { catchphrase } : {}),
  };
  return isRoleplayBioComplete(bio) ? bio : null;
}

export function formatRoleplayBio(bio: RoleplayBio): string {
  const catchphrase = bio.catchphrase?.trim();
  return [
    bio.name.trim(),
    bio.look.trim(),
    bio.personality.trim(),
    catchphrase ? `Catchphrase: ${catchphrase}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

export function slugRoleplayExportPart(value: string, fallback = 'beat'): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);
  return slug || fallback;
}

export function roleplayStillBasename(title: string, index: number): string {
  const n = String(index + 1).padStart(2, '0');
  return `${n}-${slugRoleplayExportPart(title)}`;
}

export function formatRoleplayStoryMarkdown(input: {
  bio?: RoleplayBio | null;
  story: RoleplayStoryBeat[];
  tone?: string;
  content?: string;
  personaLabel?: string;
  stillFilenames?: Array<string | null | undefined>;
  clipFilenames?: Array<string | null | undefined>;
  filmFilename?: string | null;
}): string {
  const name = input.bio?.name.trim() || 'Untitled story';
  const tone = input.tone?.trim();
  const content = input.content?.trim();
  const persona = input.personaLabel?.trim();
  const lines: string[] = [`# ${name}`, ''];
  if (persona) {
    lines.push(`Part: ${persona}`, '');
  }
  if (tone) {
    lines.push(`Tone: ${tone}`, '');
  }
  if (content) {
    lines.push(`Content: ${content}`, '');
  }
  if (input.bio) {
    lines.push('## Character', '', formatRoleplayBio(input.bio), '');
  }
  if (input.story.length === 0) {
    lines.push('_No scenes yet._', '');
    return lines.join('\n').trim() + '\n';
  }
  lines.push('## Story', '');
  input.story.forEach((beat, index) => {
    lines.push(`### ${index + 1}. ${beat.title.trim() || 'Scene'}`, '');
    if (beat.blurb.trim()) {
      lines.push(beat.blurb.trim(), '');
    }
    const stillName = input.stillFilenames?.[index]?.trim();
    if (stillName) {
      lines.push(`Still: \`stills/${stillName}\``, '');
    } else if (beat.stillStatus && beat.stillStatus !== 'completed') {
      lines.push(`Still: _${beat.stillStatus}_`, '');
    } else {
      lines.push('Still: _not captured_', '');
    }
    const clipName = input.clipFilenames?.[index]?.trim();
    if (clipName) {
      lines.push(`Clip: \`clips/${clipName}\``, '');
    } else if (beat.clipStatus && beat.clipStatus !== 'completed') {
      lines.push(`Clip: _${beat.clipStatus}_`, '');
    }
    if (beat.prompt?.trim()) {
      lines.push('Prompt:', '', '```', beat.prompt.trim(), '```', '');
    }
  });
  const filmName = input.filmFilename?.trim();
  if (filmName) {
    lines.push('## Film', '', `Assembled: \`${filmName}\``, '');
  }
  return lines.join('\n').trim() + '\n';
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function slugId(title: string, index: number): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 32);
  return `${slug || 'scene'}-${index + 1}`;
}

export function extractJsonValue(text: string): unknown {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const raw = (fenced?.[1] ?? trimmed).trim();
  const objectStart = raw.search(/[{[]/);
  if (objectStart < 0) {
    return null;
  }
  const opener = raw[objectStart];
  const closer = opener === '[' ? ']' : '}';
  const end = raw.lastIndexOf(closer);
  if (end <= objectStart) {
    return null;
  }
  try {
    return JSON.parse(raw.slice(objectStart, end + 1));
  } catch {
    return null;
  }
}

/**
 * The complete objects in a JSON array that was cut off — `{"scenes":[{…},{…},{"title":"…` gives
 * the first two. A local model with a small context (LM Studio loaded at 2,048 tokens) ran out of
 * room mid-answer once a Story had seven scenes, and nothing parsed (2026-10-15).
 */
export function salvageJsonArrayObjects(text: string, key = 'scenes'): unknown[] {
  const keyAt = text.indexOf(`"${key}"`);
  const start = text.indexOf('[', keyAt >= 0 ? keyAt : 0);
  if (start < 0) return [];
  const found: unknown[] = [];
  let depth = 0;
  let inString = false;
  let escaped = false;
  let objectStart = -1;
  for (let i = start + 1; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') {
      if (depth === 0) objectStart = i;
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0 && objectStart >= 0) {
        try {
          found.push(JSON.parse(text.slice(objectStart, i + 1)));
        } catch {
          // a broken object is skipped; the next one may be whole
        }
        objectStart = -1;
      }
    } else if (ch === ']' && depth === 0) break;
  }
  return found;
}

export const MAX_ROLEPLAY_CHARACTER_NAME = 40;

export function normalizeRoleplayCharacterName(value: string | null | undefined): string {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_ROLEPLAY_CHARACTER_NAME);
}

/** Only the Character name field locks a name. An existing bible must not. */
export function resolveRoleplayLockedCharacterName(
  characterName?: string | null
): string | undefined {
  return normalizeRoleplayCharacterName(characterName) || undefined;
}

const FRESH_ROLEPLAY_NAMES = [
  'Ivy Finch',
  'Rook Vale',
  'Sable Quinn',
  'Juniper Moss',
  'Theo Lark',
  'Nico Bramble',
  'Wren Hollow',
  'Pax Meridian',
  'Lumen Crowe',
  'Harlow Vetch',
];

export function normalizeAvoidedRoleplayNames(values: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const value of values) {
    const name = normalizeRoleplayCharacterName(value);
    const key = name.toLowerCase();
    if (!name || seen.has(key)) {
      continue;
    }
    seen.add(key);
    names.push(name);
  }
  return names;
}

export function pickFreshRoleplayName(
  avoid: Array<string | null | undefined> = [],
  pick: (max: number) => number = max => Math.floor(Math.random() * max)
): string {
  const blocked = new Set(normalizeAvoidedRoleplayNames(avoid).map(name => name.toLowerCase()));
  const pool = FRESH_ROLEPLAY_NAMES.filter(name => !blocked.has(name.toLowerCase()));
  const choices = pool.length > 0 ? pool : FRESH_ROLEPLAY_NAMES;
  return (
    choices[Math.max(0, Math.min(choices.length - 1, pick(choices.length)))] ?? 'The Unexpected'
  );
}

export function applyRoleplayCharacterName(
  bio: RoleplayBio,
  characterName?: string | null
): RoleplayBio {
  const name = normalizeRoleplayCharacterName(characterName);
  if (!name || bio.name === name) {
    return bio;
  }
  return { ...bio, name };
}

/**
 * Whether a writer's bio answer holds every field parseRoleplayBio needs — else it hands back
 * its fallback (the built-in bible), which must not pass for the writer's own.
 */
export function roleplayBioAnswerComplete(payload: unknown): boolean {
  const record =
    payload && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : null;
  return Boolean(
    readString(record?.name) &&
    (readString(record?.look) || readString(record?.appearance)) &&
    (readString(record?.personality) || readString(record?.bio))
  );
}

export function parseRoleplayBio(
  payload: unknown,
  fallback?: RoleplayBio,
  characterName?: string | null
): RoleplayBio {
  const record =
    payload && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : null;
  const name = readString(record?.name);
  const look = readString(record?.look) || readString(record?.appearance);
  const personality = readString(record?.personality) || readString(record?.bio);
  const catchphrase = readString(record?.catchphrase) || undefined;
  if (name && look && personality) {
    return applyRoleplayCharacterName(
      { name, look, personality, ...(catchphrase ? { catchphrase } : {}) },
      characterName
    );
  }
  if (fallback) {
    return applyRoleplayCharacterName(fallback, characterName);
  }
  return applyRoleplayCharacterName(ROLEPLAY_ARCHETYPES[0].templateBio, characterName);
}

/**
 * Pose identity of a Story option/beat for variety checks: the structured sex act when the
 * scene writer gave one, else the layout the pose guide reads from the text, else the body.
 * Null when nothing identifies the pose (those never count as repeats).
 */
export function roleplayScenePoseKey(
  scene: Pick<RoleplayScene, 'title' | 'blurb' | 'pose'>
): string | null {
  const act = scene.pose?.act;
  if (act && act !== 'none') {
    return act;
  }
  const text = `${scene.title} — ${scene.blurb}`;
  const layout = parseIntimateLayout(text);
  if (layout && layout !== 'generic') {
    return layout;
  }
  // Everyday / sport layouts: two "cooking" beats in a row are the same pose even when the
  // writer's body field says stand both times.
  const social = scene.pose?.layout ?? parseSocialLayout(text);
  if (social) {
    return social;
  }
  return scene.pose?.body ?? null;
}

/** Pose keys of the last `count` beats (newest last), for the scene writer to steer away from. */
export function recentRoleplayPoseKeys(
  story: Array<Pick<RoleplayScene, 'title' | 'blurb' | 'pose'>> | undefined,
  count = 3
): string[] {
  return (story ?? [])
    .slice(-count)
    .map(roleplayScenePoseKey)
    .filter((key): key is string => Boolean(key));
}

/**
 * Repeated poses in a set of options: each key used by more than one option, plus options that
 * repeat the most recent beat's pose. Empty when every option is distinct and fresh.
 */
export function roleplayScenePoseRepeats(
  scenes: Array<Pick<RoleplayScene, 'title' | 'blurb' | 'pose'>>,
  recent: string[] = []
): string[] {
  const counts = new Map<string, number>();
  for (const scene of scenes) {
    const key = roleplayScenePoseKey(scene);
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const repeats = [...counts.entries()].filter(([, n]) => n > 1).map(([key]) => key);
  const last = recent[recent.length - 1];
  if (last && counts.has(last) && !repeats.includes(last)) {
    repeats.push(last);
  }
  return repeats;
}

/** Scene-writer line naming recently used poses (empty when there are none). */
export function formatRoleplayPoseVarietyCue(recent: string[]): string {
  const unique = [...new Set(recent)];
  if (unique.length === 0) {
    return '- Give each of the four options a different pose (different pose.body or pose.act).';
  }
  return `- Give each of the four options a different pose (different pose.body or pose.act). Recent beats already used: ${unique
    .map(key => key.replace(/_/g, ' '))
    .join(', ')} — pick others unless the player notes ask for one.`;
}
export function parseRoleplayScenes(payload: unknown): RoleplayScene[] {
  const rows = Array.isArray(payload)
    ? payload
    : payload && typeof payload === 'object'
      ? Array.isArray((payload as { scenes?: unknown }).scenes)
        ? (payload as { scenes: unknown[] }).scenes
        : []
      : [];
  const scenes: RoleplayScene[] = [];
  for (const [index, row] of rows.entries()) {
    if (typeof row === 'string' && row.trim()) {
      scenes.push({ id: slugId(row, index), title: row.trim(), blurb: row.trim() });
      continue;
    }
    if (!row || typeof row !== 'object') {
      continue;
    }
    const record = row as Record<string, unknown>;
    const title = readString(record.title) || readString(record.name);
    const blurb = readString(record.blurb) || readString(record.summary) || title;
    if (!title) {
      continue;
    }
    const pose = normalizeScenePoseSpec(record.pose);
    const suggestedLine = parseSpokenLine(readString(record.line));
    const direction = parseRoleplaySceneDirection(record.direction);
    scenes.push({
      id: slugId(title, index),
      title,
      blurb,
      ...(suggestedLine ? { suggestedLine } : {}),
      ...(record.kind === 'ending' || record.kind === 'plot' ? { kind: record.kind } : {}),
      ...(pose ? { pose } : {}),
      ...(direction ? { direction } : {}),
    });
  }
  return scenes.slice(0, 6);
}

export function templateRoleplayBio(
  personaId: string | null | undefined,
  customPersona?: string,
  characterName?: string | null,
  options?: { fresh?: boolean; avoidNames?: Array<string | null | undefined> }
): RoleplayBio {
  const archetype = getRoleplayArchetype(personaId);
  const base = archetype
    ? archetype.templateBio
    : {
        name: 'The Unexpected',
        look: resolveRoleplayPersonaPrompt(personaId, customPersona),
        personality: 'Here for a good time and a slightly confusing plot.',
        catchphrase: 'Okay but what if we made it weirder.',
      };
  const locked = resolveRoleplayLockedCharacterName(characterName);
  if (locked) {
    return applyRoleplayCharacterName(base, locked);
  }
  if (options?.fresh) {
    return {
      ...base,
      name: pickFreshRoleplayName([base.name, ...(options.avoidNames ?? [])]),
    };
  }
  return base;
}

export const ROLEPLAY_INTRO_SCENE_ID = 'intro-first-look';

function clipRoleplayWords(value: string, maxWords: number): string {
  return value.trim().split(/\s+/).filter(Boolean).slice(0, Math.max(1, maxWords)).join(' ');
}

export function clipRoleplayTitle(value: string, maxWords = 6): string {
  return clipRoleplayWords(value.replace(/[:—–|/]+/g, ' '), maxWords) || 'Next scene';
}

export function roleplaySceneTitleKey(title: string): string {
  return title.trim().toLowerCase();
}

const ROLEPLAY_SCENE_STOPWORDS = new Set([
  'the',
  'a',
  'an',
  'and',
  'or',
  'to',
  'of',
  'in',
  'on',
  'at',
  'for',
  'with',
  'from',
  'into',
  'after',
  'during',
  'still',
  'you',
  'your',
  'they',
  'their',
  'this',
  'that',
  'than',
  'just',
  'what',
  'them',
  'then',
  'when',
  'who',
  'are',
  'was',
  'were',
  'has',
  'had',
  'have',
  'but',
  'not',
  'out',
  'off',
  'over',
  'under',
  'again',
  'next',
  'now',
  'too',
  'only',
  'same',
  'place',
  'moment',
  'beat',
  'scene',
]);

const ROLEPLAY_TITLE_DECOR = [
  'right after',
  'fallout from',
  'worse than',
  'double down on',
  'caught during',
  'bargain after',
  'escape from',
  'reveal during',
  'next room',
  'hours later',
  'uninvited guest',
  'wardrobe change',
  'night shift',
  'opposite play',
  'in public',
  'setpiece stunt',
];

export function roleplaySceneContentTokens(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s]+/g, ' ')
      .split(/\s+/)
      .filter(word => word.length >= 3 && !ROLEPLAY_SCENE_STOPWORDS.has(word))
  );
}

export function roleplaySceneTokenOverlap(left: Set<string>, right: Set<string>): number {
  if (left.size === 0 || right.size === 0) {
    return 0;
  }
  let shared = 0;
  for (const token of left) {
    if (right.has(token)) {
      shared += 1;
    }
  }
  return shared / Math.min(left.size, right.size);
}

export function roleplaySceneCoreTitle(title: string): string {
  let next = title
    .trim()
    .toLowerCase()
    .replace(/[:—–|/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  for (const prefix of ROLEPLAY_TITLE_DECOR) {
    if (next === prefix || next.startsWith(`${prefix} `)) {
      next = next.slice(prefix.length).trim();
      break;
    }
  }
  return next;
}

export function roleplayScenesTooSimilar(
  left: { title: string; blurb?: string },
  right: { title: string; blurb?: string }
): boolean {
  const leftBlurb = left.blurb?.trim().toLowerCase() ?? '';
  const rightBlurb = right.blurb?.trim().toLowerCase() ?? '';
  if (leftBlurb && leftBlurb === rightBlurb) {
    return true;
  }
  const leftCore = roleplaySceneCoreTitle(left.title);
  const rightCore = roleplaySceneCoreTitle(right.title);
  if (leftCore && leftCore === rightCore) {
    return true;
  }
  const leftTitle = roleplaySceneContentTokens(leftCore || left.title);
  const rightTitle = roleplaySceneContentTokens(rightCore || right.title);
  if (
    leftTitle.size >= 2 &&
    rightTitle.size >= 2 &&
    roleplaySceneTokenOverlap(leftTitle, rightTitle) >= 0.67
  ) {
    return true;
  }
  const leftAll = roleplaySceneContentTokens(`${left.title} ${left.blurb ?? ''}`);
  const rightAll = roleplaySceneContentTokens(`${right.title} ${right.blurb ?? ''}`);
  return (
    leftAll.size >= 5 && rightAll.size >= 5 && roleplaySceneTokenOverlap(leftAll, rightAll) >= 0.78
  );
}

export function usedRoleplaySceneTitles(story: Array<{ title: string }> | undefined): Set<string> {
  return new Set(
    (story ?? [])
      .flatMap(beat => [roleplaySceneTitleKey(beat.title), roleplaySceneCoreTitle(beat.title)])
      .filter(Boolean)
  );
}

export function lastRoleplayPlotBeat(
  story: RoleplayStoryBeat[] | undefined
): RoleplayStoryBeat | undefined {
  return (story ?? [])
    .filter(beat => beat.id !== ROLEPLAY_INTRO_SCENE_ID && beat.kind !== 'ending')
    .at(-1);
}

export const MAX_ROLEPLAY_REJECTED_SCENES = 24;

/** Keep unpicked cards across rolls so later forks do not resurface. */
export function mergeRoleplayRejectedScenes(
  prior: RoleplayScene[] | undefined,
  offered: RoleplayScene[] | undefined,
  chosen?: Pick<RoleplayScene, 'title'> | null
): RoleplayScene[] {
  const chosenKey = chosen ? roleplaySceneTitleKey(chosen.title) : '';
  const chosenCore = chosen ? roleplaySceneCoreTitle(chosen.title) : '';
  const next: RoleplayScene[] = [];
  const seen = new Set<string>();
  for (const scene of [...(prior ?? []), ...(offered ?? [])]) {
    const title = scene.title.trim();
    if (!title) {
      continue;
    }
    const key = roleplaySceneTitleKey(title);
    const core = roleplaySceneCoreTitle(title);
    if (!key || key === chosenKey || (chosenCore && core === chosenCore) || seen.has(key)) {
      continue;
    }
    seen.add(key);
    if (core) {
      seen.add(core);
    }
    next.push({
      id: scene.id?.trim() || key,
      title,
      blurb: scene.blurb?.trim() || title,
    });
  }
  return next.slice(-MAX_ROLEPLAY_REJECTED_SCENES);
}

export function formatRoleplayAvoidedScenes(
  scenes: Array<{ title: string; blurb?: string }> | undefined
): string {
  const lines = (scenes ?? [])
    .map(scene => {
      const title = scene.title.trim();
      if (!title) {
        return '';
      }
      const blurb = scene.blurb?.trim();
      return blurb ? `- ${title} — ${blurb}` : `- ${title}`;
    })
    .filter(Boolean);
  if (lines.length === 0) {
    return '';
  }
  return `Already offered or played (do not repeat or paraphrase):\n${lines.join('\n')}`;
}

export function formatRoleplayStoryDigest(
  story: RoleplayStoryBeat[] | undefined,
  /**
   * The scene writer sees every scene (at most MAX_ROLEPLAY_STORY_BEATS), so its cards keep to the
   * story's facts (owner, Story item 5); the still writer keeps the last 8.
   */
  options?: { whole?: boolean }
): string {
  const recent = options?.whole ? (story ?? []) : (story ?? []).slice(-8);
  const variety =
    'Four options must look like four different photographs: change the action, the place or time of day, and the pose. Do not offer the same tableau with a new verb.';
  const phase = roleplayStoryPhase(story);
  if (recent.length === 0) {
    return [
      'Story so far: nothing yet — this is the opening beat. Write four opening options.',
      variety,
    ].join('\n');
  }
  const lines = recent.map((beat, index) => `${index + 1}. ${beat.title} — ${beat.blurb}`);
  const lastPlot = lastRoleplayPlotBeat(story);
  const played = formatRoleplayAvoidedScenes(
    (story ?? []).filter(beat => beat.id !== ROLEPLAY_INTRO_SCENE_ID)
  );
  if (phase === 'complete') {
    return [
      `Story so far:\n${lines.join('\n')}`,
      'This episode already ended. Do not write more scenes.',
    ].join('\n');
  }
  if (!lastPlot) {
    return [
      `Story so far:\n${lines.join('\n')}`,
      'Write four opening plot options — first things that can happen to this character.',
      variety,
    ]
      .filter(Boolean)
      .join('\n');
  }
  if (phase === 'finale') {
    return [
      `Story so far:\n${lines.join('\n')}`,
      `Last chosen beat (end from here): ${lastPlot.title} — ${lastPlot.blurb}`,
      played,
      'Write four mutually exclusive ENDINGS — last stills, not new plot forks. Resolution, twist, fade-out, or aftermath. The story stops after the player picks one.',
      variety,
    ]
      .filter(Boolean)
      .join('\n');
  }
  return [
    `Story so far:\n${lines.join('\n')}`,
    `Last chosen beat (continue from here): ${lastPlot.title} — ${lastPlot.blurb}`,
    played,
    options?.whole
      ? 'Follow from that pick. The four options are four different things that could happen next, not four angles on the same still.'
      : 'Follow from that pick, but move the story: new room, later hour, new arrival, wardrobe change, or opposite tactic. Not four angles on the same still.',
    options?.whole ? '' : variety,
  ]
    .filter(Boolean)
    .join('\n');
}

type RoleplayContinuationFork = {
  titlePrefix: string;
  blurb: (name: string, last: RoleplayStoryBeat) => string;
};

const ROLEPLAY_CONTINUATION_FORKS: RoleplayContinuationFork[] = [
  {
    titlePrefix: 'Next room',
    blurb: (name, last) =>
      `${name} leaves "${last.title}" for an adjoining space, still carrying the problem: ${clipRoleplayWords(last.blurb, 14)}`,
  },
  // Story moves, not a new hour or outfit (owner, Story item 5: "Hours later" and "Wardrobe
  // change" broke the cards' no-time, no-clothes rule by design).
  {
    titlePrefix: 'Something goes wrong',
    blurb: (name, last) =>
      `Something goes wrong for ${name} because of ${last.title.toLowerCase()}, and it has to be dealt with now.`,
  },
  {
    titlePrefix: 'Uninvited guest',
    blurb: (name, last) =>
      `A new person walks in on ${name} after ${last.title.toLowerCase()} and changes the power dynamic.`,
  },
  {
    titlePrefix: 'A moment alone',
    blurb: (name, last) =>
      `${name} gets a moment alone after ${last.title.toLowerCase()} and decides what to do about it.`,
  },
  {
    titlePrefix: 'Night shift',
    blurb: (name, last) =>
      `Light and weather flip. ${name} is still living with ${last.title.toLowerCase()}, but the still looks like a different movie.`,
  },
  {
    titlePrefix: 'Opposite play',
    blurb: (name, last) =>
      `${name} tries the opposite tactic of ${last.title.toLowerCase()} and it immediately complicates.`,
  },
  {
    titlePrefix: 'In public',
    blurb: (name, last) =>
      `The private mess of ${last.title.toLowerCase()} spills into a crowded or exposed place.`,
  },
  {
    titlePrefix: 'Setpiece stunt',
    blurb: (name, last) =>
      `${name} attempts a big physical bit that only makes sense because of ${last.title.toLowerCase()}.`,
  },
];

/** Adult template forks — used when rating is sultry/explicit/raunchy so fallbacks stay sexual. */
const ROLEPLAY_ADULT_CONTINUATION_FORKS: RoleplayContinuationFork[] = [
  {
    titlePrefix: 'Clothes off',
    blurb: (name, _last) =>
      `${name} peeling clothes off with a distinct adult partner — bare skin, hands on zippers, lingerie half on.`,
  },
  {
    titlePrefix: 'Against the wall',
    blurb: (name, _last) =>
      `${name} pinned to a wall by a distinct adult partner — standing sex, one leg hooked, clothes shoved aside.`,
  },
  {
    titlePrefix: 'On the bed',
    blurb: (name, _last) =>
      `${name} and a distinct adult partner naked on a bed — missionary sex, sheets kicked down, two different faces clear.`,
  },
  {
    titlePrefix: 'Oral interruption',
    blurb: (name, _last) =>
      `A distinct adult partner kneeling for oral sex on ${name} on the edge of the bed — head between thighs, nude bodies, close framing.`,
  },
  {
    titlePrefix: 'From behind',
    blurb: (name, _last) =>
      `${name} on hands and knees with a distinct adult partner behind her in rear-entry sex — gripping hips, nude, mid-thrust, camera behind them.`,
  },
  {
    titlePrefix: 'Straddle',
    blurb: (name, _last) =>
      `${name} straddling a distinct adult partner cowgirl-style — nude, riding, hands on chest, face toward camera.`,
  },
  {
    titlePrefix: 'Caught mid-sex',
    blurb: (name, _last) =>
      `${name} mid-fuck with a distinct adult partner when a door opens — bodies still joined, startled faces, sheets tangled.`,
  },
  {
    titlePrefix: 'Threesome offer',
    blurb: (name, _last) =>
      `${name} with two distinct adult partners — three nude bodies on a bed, hands and mouths, three different faces.`,
  },
  {
    titlePrefix: 'Morning after heat',
    blurb: (name, _last) =>
      `Morning window light on ${name} naked in bed with a distinct adult partner — another round starting, soft sheets.`,
  },
  {
    titlePrefix: 'Public risk',
    blurb: (name, _last) =>
      `${name} having quick standing sex with a distinct adult partner against a wall in a half-hidden public spot — clothes open, risk of being seen.`,
  },
  {
    titlePrefix: 'Slow spooning',
    blurb: (name, _last) =>
      `${name} spooning on her side in bed with a distinct adult partner curled close behind her — nude, hips moving slow under soft lamp light.`,
  },
  {
    titlePrefix: 'Face down',
    blurb: (name, _last) =>
      `${name} lying face-down flat on her stomach on the bed with a distinct adult partner over her back — prone bone, nude, cheeks flushed on the pillow.`,
  },
  {
    titlePrefix: 'Pinned deep',
    blurb: (name, _last) =>
      `${name} in a mating press on the bed with a distinct adult partner — nude, legs folded back toward her shoulders, close framing.`,
  },
  {
    titlePrefix: 'Reverse ride',
    blurb: (name, _last) =>
      `${name} in reverse cowgirl straddling a distinct adult partner — nude, facing away while riding, hands on thighs, warm bedroom light.`,
  },
  {
    titlePrefix: 'On his lap',
    blurb: (name, _last) =>
      `${name} sitting on a distinct adult partner's lap on the couch — nude, facing him chest to chest, arms resting around his shoulders.`,
  },
  {
    titlePrefix: 'Held aloft',
    blurb: (name, _last) =>
      `${name} lifted up by a distinct adult partner mid-sex — nude, legs wrapped around his waist, chest to chest.`,
  },
  {
    titlePrefix: 'Both kneeling',
    blurb: (name, _last) =>
      `${name} kneeling upright on the bed face to face with a distinct adult partner — nude, hips close, slow grinding rhythm.`,
  },
  {
    titlePrefix: 'Interlocked',
    blurb: (name, _last) =>
      `${name} scissoring on the bed with a distinct adult partner — nude, seated facing each other with legs interlocked, soft evening light.`,
  },
  {
    titlePrefix: 'Both at once',
    blurb: (name, _last) =>
      `${name} and a distinct adult partner in sixty-nine on the bed — nude, tangled sheets, close warm light.`,
  },
  {
    titlePrefix: 'Take control',
    blurb: (name, _last) =>
      `${name} face-sitting a distinct adult partner on the bed — nude, sitting above his face with knees planted on either side.`,
  },
  // One person. With People set to Solo these are the whole pool: the template set had no solo
  // scene to continue with, and a Solo story was offered partner sex.
  {
    titlePrefix: 'Slow undress',
    blurb: (name, _last) =>
      `${name} alone in front of a mirror, peeling off the last of the clothes — bare skin, lingerie half on, nobody else in the room.`,
  },
  {
    titlePrefix: 'Hands wander',
    blurb: (name, _last) =>
      `${name} alone and nude on the bed — one hand between the thighs, the other on the chest, eyes closed, back arching, solo.`,
  },
  {
    titlePrefix: 'Shower heat',
    blurb: (name, _last) =>
      `${name} alone under a hot shower — nude, water running down bare skin, one hand braced on the tiles, head tipped back.`,
  },
  {
    titlePrefix: 'From the drawer',
    blurb: (name, _last) =>
      `${name} alone on the bed with a toy — nude, knees apart, flushed and lost in it, nobody else in frame.`,
  },
  {
    titlePrefix: 'On the edge',
    blurb: (name, _last) =>
      `${name} alone, kneeling naked on the bed, hips rocking, one hand gripping the headboard — close to climax, solo.`,
  },
  {
    titlePrefix: 'Window light',
    blurb: (name, _last) =>
      `${name} alone and nude at a sunlit window — stretching, bare back and hips, curtains half drawn, unhurried.`,
  },
  {
    titlePrefix: 'On her side',
    blurb: (name, _last) =>
      `${name} alone, lying on her side nude in rumpled sheets — top knee drawn forward, one hand between her thighs, solo.`,
  },
  {
    titlePrefix: 'All fours solo',
    blurb: (name, _last) =>
      `${name} alone on all fours naked on the bed — hips raised, looking back over her shoulder, one hand reaching back between her thighs, solo.`,
  },
  // Six additional duo pose variants with distinct Rapid-friendly geometry.
  {
    titlePrefix: 'Across the bed edge',
    blurb: (name, _last) =>
      `${name} lying on her back on the bed with her hips at the edge, knees bent open; a distinct adult partner standing on the floor between her knees holding her hips — nude, side view.`,
  },
  {
    titlePrefix: 'Side by side, facing',
    blurb: (name, _last) =>
      `${name} and a distinct adult partner lying on their sides facing each other chest to chest in bed — one leg hooked over his hip, both faces close and visible, nude.`,
  },
  {
    titlePrefix: 'On the counter',
    blurb: (name, _last) =>
      `${name} sitting upright on the kitchen counter edge with her legs wrapped around the waist of a distinct adult partner standing between her knees — hands on her hips, nude.`,
  },
  {
    titlePrefix: 'Lap, facing away',
    blurb: (name, _last) =>
      `${name} sitting on the lap of a distinct adult partner in a chair, facing away from him — knees apart, his hands gripping her waist as she rides him, nude.`,
  },
  {
    titlePrefix: 'Between her thighs',
    blurb: (name, _last) =>
      `${name} lying flat on her back on the bed, knees bent open; a distinct adult partner lying flat on his stomach between her legs, licking her vulva — oral sex, nude.`,
  },
  {
    titlePrefix: 'Low on elbows',
    blurb: (name, _last) =>
      `${name} kneeling low on her elbows and knees with hips raised high on the bed; a distinct adult partner kneeling close behind her, holding her hips — nude, rear-entry.`,
  },
  // Two additional solo pose variants.
  {
    titlePrefix: 'Mirror kneel',
    blurb: (name, _last) =>
      `${name} alone, kneeling naked facing a mirror with her back arched, looking back over her shoulder at her reflection, one hand between her thighs — solo.`,
  },
  {
    titlePrefix: 'One foot propped',
    blurb: (name, _last) =>
      `${name} alone, seated naked on the edge of the bed with one foot propped up on the edge, leaning back on one hand, the other hand between her thighs — solo.`,
  },
  // Batch 2: six additional duo pose variants and two solo pose variants.
  {
    titlePrefix: 'Leaning back on top',
    blurb: (name, _last) =>
      `${name} straddling a distinct adult partner on the bed facing him, leaning back on both hands braced behind her with chest arched and head tipped back — reclined straddle, nude.`,
  },
  {
    titlePrefix: 'Over the chair back',
    blurb: (name, _last) =>
      `${name} standing bent forward gripping the backrest of a wooden chair; a distinct adult partner standing upright behind her holding her hips — chair bent, nude.`,
  },
  {
    titlePrefix: 'Against the couch cushions',
    blurb: (name, _last) =>
      `${name} kneeling on a couch seat facing the backrest with both hands braced on the top cushions, hips pushed back; a distinct adult partner kneeling behind her on the seat — couch kneel, nude.`,
  },
  {
    titlePrefix: 'Top leg lifted',
    blurb: (name, _last) =>
      `${name} lying partially on her side on the bed angled toward him; a distinct adult partner kneeling beside her hips holding her top leg raised over his hip — side lifted, nude.`,
  },
  {
    titlePrefix: 'Under the shower',
    blurb: (name, _last) =>
      `${name} and a distinct adult partner standing wet against tiled shower walls under running water, chest to chest with one of her knees lifted around his hip — shower wall, nude.`,
  },
  {
    titlePrefix: 'Reverse lean forward',
    blurb: (name, _last) =>
      `${name} straddling a distinct adult partner on the bed facing away, hands braced forward on his knees with her back arched toward the camera — reverse lean, nude.`,
  },
  {
    titlePrefix: 'Knees wide on her back',
    blurb: (name, _last) =>
      `${name} alone, lying flat on her back on the bed with knees bent wide open, one hand resting on her chest and the other between her thighs — back spread, solo.`,
  },
  {
    titlePrefix: 'Hands high on the wall',
    blurb: (name, _last) =>
      `${name} alone, standing naked facing a wall with both palms braced high on it, back arched and hips pushed back, looking back over her shoulder — wall arch, solo.`,
  },
  // Batch 3: comprehensive classic positions (12 duo + 4 solo).
  {
    titlePrefix: 'Legs on shoulders',
    blurb: (name, _last) =>
      `${name} lying on her back in bed with both legs extended high over the shoulders of a distinct adult partner kneeling between her hips — legs on shoulders, nude.`,
  },
  {
    titlePrefix: 'Close missionary',
    blurb: (name, _last) =>
      `${name} lying flat on her back in bed with her ankles hooked low behind the thighs of a distinct adult partner pressed chest to chest on top — close missionary, nude.`,
  },
  {
    titlePrefix: 'Across the desk',
    blurb: (name, _last) =>
      `${name} lying on her back across a wooden desk with her hips at the edge; a distinct adult partner standing upright between her knees holding her hips — desk back, nude.`,
  },
  {
    titlePrefix: 'Hands on the wall behind',
    blurb: (name, _last) =>
      `${name} standing facing a wall with both palms braced flat against it, hips pushed back; a distinct adult partner standing close behind her holding her waist — reverse wall, nude.`,
  },
  {
    titlePrefix: 'Standing, knee lifted',
    blurb: (name, _last) =>
      `${name} standing chest to chest with a distinct adult partner, one of her knees lifted high in his forearm — standing leg up, nude.`,
  },
  {
    titlePrefix: 'Kneeling before him',
    blurb: (name, _last) =>
      `${name} kneeling on the floor between the open knees of a distinct adult partner seated upright on the bed edge, mouth on his penis — kneel bj, nude.`,
  },
  {
    titlePrefix: 'On her knees standing',
    blurb: (name, _last) =>
      `${name} kneeling on the floor in front of a distinct adult partner standing upright facing her, mouth on his penis — stand bj, nude.`,
  },
  {
    titlePrefix: 'Chest down on top',
    blurb: (name, _last) =>
      `${name} straddling a distinct adult partner in bed with her chest pressed flat against his chest, arms around his neck and knees beside his hips — cowgirl chest down, nude.`,
  },
  {
    titlePrefix: 'Prone weight on her',
    blurb: (name, _last) =>
      `${name} lying flat on her stomach in bed; a distinct adult partner lying flat along her back propped on his forearms — prone spoon, nude.`,
  },
  {
    titlePrefix: 'Straddling the chair',
    blurb: (name, _last) =>
      `${name} sitting upright straddling a distinct adult partner's lap in an armless chair, leaning forward chest to chest with knees hooked tightly around his hips — chair straddle, nude.`,
  },
  {
    titlePrefix: 'Over the couch arm',
    blurb: (name, _last) =>
      `${name} kneeling on a couch seat with chest down on the cushion and hips lifted; a distinct adult partner standing on the floor behind her holding her hips — couch edge rear, nude.`,
  },
  {
    titlePrefix: 'Lotus embrace',
    blurb: (name, _last) =>
      `${name} sitting upright cross-legged facing a distinct adult partner in bed, his arms wrapped tight around her back and her thighs wrapped over his hips — lotus, nude.`,
  },
  {
    titlePrefix: 'Low squat',
    blurb: (name, _last) =>
      `${name} alone in a low squat naked on the rug facing the camera, knees wide apart, one hand braced on the floor and the other between her thighs — solo squat, solo.`,
  },
  {
    titlePrefix: 'Chest down solo',
    blurb: (name, _last) =>
      `${name} alone kneeling low on the bed with chest and forearms flat on the mattress, hips raised high, looking back over her shoulder — solo puppy, solo.`,
  },
  {
    titlePrefix: 'Over the armchair',
    blurb: (name, _last) =>
      `${name} alone seated deep in an armchair leaning back, one leg draped over the armrest and thighs open facing the camera — solo chair recline, solo.`,
  },
  {
    titlePrefix: 'By the bath edge',
    blurb: (name, _last) =>
      `${name} alone seated nude on the tiled edge of a bathtub, leaning back on one hand with thighs open and warm steam rising from the water — solo bath edge, solo.`,
  },
];

const ROLEPLAY_ENDING_FORKS: RoleplayContinuationFork[] = [
  {
    titlePrefix: 'Last light',
    blurb: (name, last) =>
      `${name} at dusk after ${last.title.toLowerCase()} — the trouble is over, the face is readable, the place is emptying.`,
  },
  {
    titlePrefix: 'Walk away',
    blurb: (name, last) =>
      `${name} leaves ${last.title.toLowerCase()} for good, one look back, no one following.`,
  },
  {
    titlePrefix: 'Aftermath',
    blurb: (name, last) =>
      `Morning after ${last.title.toLowerCase()}: ${name} in the wreckage or the quiet, clothes and light telling the ending.`,
  },
  {
    titlePrefix: 'Credits pose',
    blurb: (name, last) =>
      `${name} holds still for a last portrait that resolves ${last.title.toLowerCase()} — no new plot, just the landing.`,
  },
  {
    titlePrefix: 'Door closes',
    blurb: (name, last) =>
      `The door on ${last.title.toLowerCase()} shuts with ${name} on the other side. Story over.`,
  },
  {
    titlePrefix: 'One last look',
    blurb: (name, last) =>
      `${name} looks at what ${last.title.toLowerCase()} cost, then the frame holds and fades.`,
  },
];

const ROLEPLAY_ADULT_ENDING_FORKS: RoleplayContinuationFork[] = [
  {
    titlePrefix: 'Spent together',
    blurb: (name, _last) =>
      `${name} and a distinct adult partner sweaty and naked in bed — soft afterglow, limbs tangled, quiet light.`,
  },
  {
    titlePrefix: 'One more round',
    blurb: (name, _last) =>
      `${name} starting one last round of sex with a distinct adult partner — climax pose, nude, close and intense.`,
  },
  {
    titlePrefix: 'Walk of shame glow',
    blurb: (name, _last) =>
      `${name} leaving after sex — mussed hair, flushed skin, clothes half on, satisfied expression.`,
  },
  {
    titlePrefix: 'Tangled sheets',
    blurb: (name, _last) =>
      `Tangled sheets and ${name}'s bare body — empty room, morning light, no new plot.`,
  },
  {
    titlePrefix: 'Kiss goodbye',
    blurb: (name, _last) =>
      `${name} in a deep nude kiss with a distinct adult partner — bodies pressed close, then fade.`,
  },
  {
    titlePrefix: 'Alone and glowing',
    blurb: (name, _last) =>
      `${name} alone and nude after sex — flushed, quiet bedroom, soft erotic portrait.`,
  },
  {
    titlePrefix: 'Spent and smiling',
    blurb: (name, _last) =>
      `${name} alone and spent on rumpled sheets — nude, flushed, one arm over the eyes, a slow satisfied smile.`,
  },
  {
    titlePrefix: 'Shower together',
    blurb: (name, _last) =>
      `${name} and a distinct adult partner under the shower afterwards — wet skin, arms around each other, laughing in the steam.`,
  },
  {
    titlePrefix: 'Robe and coffee',
    blurb: (name, _last) =>
      `${name} alone the morning after, a robe hanging open over bare skin — a mug in hand at the window, glowing.`,
  },
];

const ROLEPLAY_ADULT_OPENING_SCENES: Array<{ title: string; blurb: string }> = [
  {
    title: 'Heat at the door',
    blurb:
      'Two consenting adults in a doorway — charged eye contact, jackets coming off, skin showing, close enough to kiss.',
  },
  {
    title: 'Wrong bed, right night',
    blurb:
      'Two adults half-naked in a bed that is not theirs — sheets low, morning or night light, obvious sexual heat.',
  },
  {
    title: 'Strip the costume',
    blurb:
      'Clothes coming off mid-scene — lingerie, bare chest, hands on zippers, erotic undressing not a polite portrait.',
  },
  {
    title: 'Private demonstration',
    blurb:
      'A closed-door lesson turning sexual — nude posing, touching, or sex starting, two adults, readable bodies.',
  },
  // One person (see the solo forks above).
  {
    title: 'Mirror, door locked',
    blurb:
      'Alone in front of a bedroom mirror with the door locked — robe slipping off the shoulders, bare skin, eyes on the reflection.',
  },
  {
    title: 'Bath run hot',
    blurb:
      'Alone in a steaming bath — nude, wet skin, one knee above the water, head tipped back, unhurried.',
  },
  {
    title: 'Sheets to yourself',
    blurb:
      'Alone and naked on an unmade bed — one hand sliding down between the thighs, back arched, eyes closed.',
  },
  {
    title: 'Undressing for no one',
    blurb:
      'Alone at the end of the day, undressing slowly by lamplight — clothes dropped on the floor, lingerie last, solo.',
  },
  // A fourth partner opening, so Duo has four of its own ("Strip the costume" names nobody).
  {
    title: 'Back seat',
    blurb:
      'Two adults in the back seat of a parked car — mouths together, shirts pushed up, hands under clothes, windows fogging.',
  },
];

/** How many people an adult template scene shows, from its own words. */
export function adultTemplateScenePeople(blurb: string): 1 | 2 | 3 {
  if (/\btwo distinct adult partners\b|\bthree\b/i.test(blurb)) return 3;
  if (/\bpartner\b|\btwo (?:consenting )?adults\b|\btwo adults\b/i.test(blurb)) return 2;
  return 1;
}

/**
 * Adult template scenes for the People setting: Solo offers one-person scenes only, Duo only
 * scenes with a partner, Mixed everything. Without this only the language model was told the
 * mix, so with no model connected a Solo story was offered partner sex (and Duo a solo strip).
 */
function forPeopleMix<T>(
  rows: T[],
  blurbOf: (row: T) => string,
  mix: string | null | undefined
): T[] {
  const wanted = String(mix ?? '')
    .trim()
    .toLowerCase();
  if (wanted !== 'solo' && wanted !== 'duo') return rows;
  const kept = rows.filter(row => {
    const people = adultTemplateScenePeople(blurbOf(row));
    return wanted === 'solo' ? people === 1 : people >= 2;
  });
  // Never an empty hand of cards.
  return kept.length >= 4 ? kept : rows;
}

/** Mixed: partner and solo scenes alternate, so four cards show both kinds. */
function alternatePeople<T>(rows: T[], blurbOf: (row: T) => string): T[] {
  const duo = rows.filter(row => adultTemplateScenePeople(blurbOf(row)) >= 2);
  const solo = rows.filter(row => adultTemplateScenePeople(blurbOf(row)) === 1);
  const mixed: T[] = [];
  for (let index = 0; index < Math.max(duo.length, solo.length); index += 1) {
    if (duo[index]) mixed.push(duo[index]!);
    if (solo[index]) mixed.push(solo[index]!);
  }
  return mixed;
}

function roleplayForksForContent(
  content: RoleplayContentId | undefined,
  kind: 'continue' | 'ending',
  mix?: string | null
): RoleplayContinuationFork[] {
  if (content && isRoleplayAdultContent(content)) {
    return forPeopleMix(
      kind === 'ending' ? ROLEPLAY_ADULT_ENDING_FORKS : ROLEPLAY_ADULT_CONTINUATION_FORKS,
      fork => fork.blurb('Lead', { title: '' } as RoleplayStoryBeat),
      mix
    );
  }
  return kind === 'ending' ? ROLEPLAY_ENDING_FORKS : ROLEPLAY_CONTINUATION_FORKS;
}
function uniqueRoleplayTitle(title: string, used: Set<string>): string {
  const base = clipRoleplayTitle(title);
  if (!used.has(roleplaySceneTitleKey(base))) {
    return base;
  }
  const stem = clipRoleplayWords(base, 5);
  for (const suffix of ['next', 'again', 'now', 'too']) {
    const candidate = clipRoleplayTitle(`${stem} ${suffix}`);
    if (!used.has(roleplaySceneTitleKey(candidate))) {
      return candidate;
    }
  }
  return stem;
}

/** A beat played from one of the built-in fork cards ("Hours later", "Opposite play next"). */
function isBuiltInForkBeat(beat: RoleplayStoryBeat): boolean {
  const title = beat.title.trim().toLowerCase();
  return [
    ...[...ROLEPLAY_CONTINUATION_FORKS, ...ROLEPLAY_ENDING_FORKS].map(fork => fork.titlePrefix),
    ...RETIRED_ROLEPLAY_FORK_TITLES,
  ].some(titlePrefix => {
    const prefix = titlePrefix.toLowerCase();
    return title === prefix || title.startsWith(`${prefix} `);
  });
}

/** Built-in cards no longer offered, still in saved stories (Story item 5, 2026-12-11). */
const RETIRED_ROLEPLAY_FORK_TITLES = ['Hours later', 'Wardrobe change'];

/**
 * The beat a built-in card refers back to: the last one with a story of its own. A card built on
 * another built-in card read "the opposite tactic of hours later" (live, 2026-10-05: three fallback
 * rolls in a row stacked on each other).
 */
function roleplayForkAnchor(
  last: RoleplayStoryBeat,
  story?: RoleplayStoryBeat[]
): RoleplayStoryBeat {
  if (!isBuiltInForkBeat(last)) return last;
  const own = [...(story ?? [])]
    .reverse()
    .find(beat => beat.title?.trim() && !isBuiltInForkBeat(beat));
  return own ?? last;
}

export function continueRoleplayScenes(
  lastPicked: RoleplayStoryBeat,
  story?: RoleplayStoryBeat[],
  characterName?: string,
  avoid?: Array<{ title: string; blurb?: string }>,
  content?: RoleplayContentId,
  /** People setting (solo / duo / mixed) — adult ratings only. */
  mix?: string | null
): RoleplayScene[] {
  const last = roleplayForkAnchor(lastPicked, story);
  const name = characterName?.trim() || 'You';
  const used = usedRoleplaySceneTitles([...(story ?? []), ...(avoid ?? [])]);
  const forks = roleplayForksForContent(content, 'continue', mix);
  const start = ((story?.length ?? 0) + (avoid?.length ?? 0)) % forks.length;
  const rotated = [...forks.slice(start), ...forks.slice(0, start)];
  const scenes: RoleplayScene[] = [];
  for (const fork of rotated) {
    if (scenes.length >= 4) {
      break;
    }
    const title = uniqueRoleplayTitle(fork.titlePrefix, used);
    const scene = {
      id: slugId(title, scenes.length),
      title,
      blurb: fork.blurb(name, last),
    };
    if (
      [...(story ?? []), ...(avoid ?? []), ...scenes].some(prior =>
        roleplayScenesTooSimilar(scene, prior)
      )
    ) {
      continue;
    }
    used.add(roleplaySceneTitleKey(title));
    used.add(roleplaySceneCoreTitle(title));
    scenes.push(scene);
  }
  return scenes;
}

export function continueRoleplayEndings(
  last: RoleplayStoryBeat,
  story?: RoleplayStoryBeat[],
  characterName?: string,
  avoid?: Array<{ title: string; blurb?: string }>,
  content?: RoleplayContentId,
  mix?: string | null
): RoleplayScene[] {
  const name = characterName?.trim() || 'You';
  const used = usedRoleplaySceneTitles([...(story ?? []), ...(avoid ?? [])]);
  const forks = roleplayForksForContent(content, 'ending', mix);
  const start = ((story?.length ?? 0) + (avoid?.length ?? 0)) % forks.length;
  const rotated = [...forks.slice(start), ...forks.slice(0, start)];
  const scenes: RoleplayScene[] = [];
  for (const fork of rotated) {
    if (scenes.length >= 4) {
      break;
    }
    const title = uniqueRoleplayTitle(fork.titlePrefix, used);
    const scene: RoleplayScene = {
      id: slugId(title, scenes.length),
      title,
      blurb: fork.blurb(name, last),
      kind: 'ending',
    };
    if (
      [...(story ?? []), ...(avoid ?? []), ...scenes].some(prior =>
        roleplayScenesTooSimilar(scene, prior)
      )
    ) {
      continue;
    }
    used.add(roleplaySceneTitleKey(title));
    used.add(roleplaySceneCoreTitle(title));
    scenes.push(scene);
  }
  return scenes;
}

export function filterFreshRoleplayScenes(
  scenes: RoleplayScene[],
  story?: RoleplayStoryBeat[],
  avoid?: Array<{ title: string; blurb?: string }>
): RoleplayScene[] {
  const priors = [...(story ?? []), ...(avoid ?? [])];
  const used = usedRoleplaySceneTitles(priors);
  const seen = new Set<string>();
  const fresh: RoleplayScene[] = [];
  for (const scene of scenes) {
    const key = roleplaySceneTitleKey(scene.title);
    const core = roleplaySceneCoreTitle(scene.title);
    if (!key || used.has(key) || used.has(core) || seen.has(key) || seen.has(core)) {
      continue;
    }
    if ([...priors, ...fresh].some(prior => roleplayScenesTooSimilar(scene, prior))) {
      continue;
    }
    seen.add(key);
    if (core) {
      seen.add(core);
    }
    fresh.push(scene);
  }
  return fresh;
}

export function mergeRoleplaySceneOptions(
  preferred: RoleplayScene[],
  fallback: RoleplayScene[],
  story?: RoleplayStoryBeat[],
  limit = 4,
  avoid?: Array<{ title: string; blurb?: string }>
): RoleplayScene[] {
  const freshPreferred = filterFreshRoleplayScenes(preferred, story, avoid);
  const used = new Set([
    ...usedRoleplaySceneTitles([...(story ?? []), ...(avoid ?? [])]),
    ...freshPreferred.map(scene => roleplaySceneTitleKey(scene.title)),
    ...freshPreferred.map(scene => roleplaySceneCoreTitle(scene.title)),
  ]);
  const merged = [...freshPreferred];
  for (const extra of fallback) {
    if (merged.length >= limit) {
      break;
    }
    const key = roleplaySceneTitleKey(extra.title);
    const core = roleplaySceneCoreTitle(extra.title);
    if (!key || used.has(key) || used.has(core)) {
      continue;
    }
    if (
      [...(story ?? []), ...(avoid ?? []), ...merged].some(prior =>
        roleplayScenesTooSimilar(extra, prior)
      )
    ) {
      continue;
    }
    used.add(key);
    if (core) {
      used.add(core);
    }
    merged.push(extra);
  }
  return merged.slice(0, limit);
}

export function templateRoleplayScenes(
  personaId: string | null | undefined,
  customPersona?: string,
  story?: RoleplayStoryBeat[],
  characterName?: string,
  avoid?: Array<{ title: string; blurb?: string }>,
  content?: RoleplayContentId,
  /** People setting (solo / duo / mixed) — adult ratings only. */
  mix?: string | null
): RoleplayScene[] {
  const phase = roleplayStoryPhase(story);
  if (phase === 'complete') {
    return [];
  }
  const lastPlot = lastRoleplayPlotBeat(story);
  if (phase === 'finale' && lastPlot) {
    return continueRoleplayEndings(lastPlot, story, characterName, avoid, content, mix);
  }
  if (lastPlot) {
    return continueRoleplayScenes(lastPlot, story, characterName, avoid, content, mix);
  }
  if (content && isRoleplayAdultContent(content)) {
    const wanted = String(mix ?? '')
      .trim()
      .toLowerCase();
    const pool =
      wanted === 'solo' || wanted === 'duo'
        ? forPeopleMix(ROLEPLAY_ADULT_OPENING_SCENES, row => row.blurb, mix)
        : wanted === 'mixed'
          ? alternatePeople(ROLEPLAY_ADULT_OPENING_SCENES, row => row.blurb)
          : // No People setting given: the partner openings, as before.
            ROLEPLAY_ADULT_OPENING_SCENES.slice(0, 4);
    return filterFreshRoleplayScenes(
      pool.map((row, index) => ({
        id: slugId(row.title, index),
        title: row.title,
        blurb: row.blurb,
      })),
      story,
      avoid
    ).slice(0, 4);
  }
  const archetype = getRoleplayArchetype(personaId);
  // The Cast's name; a custom Part names the lead only when there is no name (never an archetype
  // it didn't pick). Each card names the lead: "you" read as nobody in particular in the still,
  // and the Part's own words ("a lighthouse keeper training for his first marathon") made a long,
  // lower-case subject.
  const subject =
    characterName?.trim() ||
    (personaId === CUSTOM_ROLEPLAY_PERSONA_ID && customPersona?.trim()
      ? customPersona.trim()
      : 'Someone');
  const rows = archetype?.templateScenes ?? [
    {
      title: 'A door appears',
      blurb: `${subject} finds a door that was not there yesterday.`,
    },
    {
      title: 'Wrong weather',
      blurb: `The weather turns on ${subject} mid-errand, and she leans into it, coat flapping.`,
    },
    {
      title: 'Side quest, unsolicited',
      blurb: `A stranger hands ${subject} a hand-drawn map and also a sandwich.`,
    },
    {
      title: 'Quiet victory pose',
      blurb: `Nothing happened, so ${subject} throws both arms up in a victory pose anyway.`,
    },
  ];
  return filterFreshRoleplayScenes(
    rows.map((row, index) => ({
      id: slugId(row.title, index),
      title: row.title,
      blurb: row.blurb,
    })),
    story,
    avoid
  );
}

export function roleplayIntroScene(bio: RoleplayBio): RoleplayScene {
  const name = bio.name.trim() || 'the character';
  const look = bio.look.trim() || name;
  return {
    id: ROLEPLAY_INTRO_SCENE_ID,
    title: 'First look',
    blurb: `${name} in an establishing portrait: ${look}. Three-quarter or full figure, readable face or equivalent, one clear setting that matches the vibe, no extra plot yet.`,
  };
}

/** Plot scenes after first look, before the closing still. Intro + 10 + ending = 12 panels. */
export const MAX_ROLEPLAY_PLOT_BEATS = 10;
/** Intro + plot + one ending. Slack for older 12-beat sessions. */
export const MAX_ROLEPLAY_STORY_BEATS = 12;
/** How much story the scene/prompt LLM is allowed to see. */
export const MAX_ROLEPLAY_STORY_CONTEXT = 12;

export type RoleplayStoryPhase = 'open' | 'mid' | 'finale' | 'complete';

export function isRoleplayEndingBeat(
  beat: Pick<RoleplayStoryBeat, 'kind' | 'id'> | undefined
): boolean {
  return beat?.kind === 'ending';
}

export function roleplayPlotBeatCount(story: RoleplayStoryBeat[] | undefined): number {
  return (story ?? []).filter(beat => beat.id !== ROLEPLAY_INTRO_SCENE_ID && beat.kind !== 'ending')
    .length;
}

export function roleplayStoryPhase(story: RoleplayStoryBeat[] | undefined): RoleplayStoryPhase {
  if ((story ?? []).some(beat => beat.kind === 'ending')) {
    return 'complete';
  }
  if (roleplayPlotBeatCount(story) >= MAX_ROLEPLAY_PLOT_BEATS) {
    return 'finale';
  }
  if (roleplayPlotBeatCount(story) === 0) {
    return 'open';
  }
  return 'mid';
}

/**
 * The last two mid-story hands before the endings (Story brief item 5): their "turn" card heads
 * for the end, so the endings don't arrive out of nowhere.
 */
export function roleplayStoryNearEnd(story: RoleplayStoryBeat[] | undefined): boolean {
  return roleplayNearEndAt(roleplayStoryPhase(story), roleplayPlotBeatCount(story));
}

/** The same rule from a phase and plot-scene count (the Story page has those, not the story). */
export function roleplayNearEndAt(phase: RoleplayStoryPhase, plot: number): boolean {
  return phase === 'mid' && plot >= MAX_ROLEPLAY_PLOT_BEATS - 2;
}

/**
 * Where the story is, for the scene writer (Story brief item 5): it was never told the scene
 * number, the planned length or that the endings were coming.
 */
export function formatRoleplayStoryPosition(story: RoleplayStoryBeat[] | undefined): string {
  const phase = roleplayStoryPhase(story);
  const total = MAX_ROLEPLAY_PLOT_BEATS;
  if (phase === 'complete') return '';
  if (phase === 'finale') {
    return `Where the story is: all ${total} scenes are played. These are the endings.`;
  }
  const scene = roleplayPlotBeatCount(story) + 1;
  if (phase === 'open') {
    return `Where the story is: the opening — scene 1 of ${total}. After scene ${total}, four endings close the story.`;
  }
  const left = total - scene;
  return left > 0
    ? `Where the story is: scene ${scene} of ${total}. ${left} more after this one, then the endings.`
    : `Where the story is: scene ${total} of ${total}, the last one before the endings.`;
}

/**
 * The story's facts section (owner, Story item 5): who is who and whose, where things are, and
 * the story's main open question. Written once when a scene is picked and given to every roll
 * after it. `throughAt` is the `at` of the scene it was written through: after a take-back the
 * story no longer ends there, and the facts are not used (the next pick writes them again).
 */
export type RoleplayStoryFacts = { text: string; throughAt: number };

export const ROLEPLAY_STORY_FACTS_MAX = 700;

export function normalizeRoleplayStoryFacts(value: unknown): RoleplayStoryFacts | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  const text =
    typeof record.text === 'string' ? record.text.trim().slice(0, ROLEPLAY_STORY_FACTS_MAX) : '';
  const throughAt =
    typeof record.throughAt === 'number' && Number.isFinite(record.throughAt)
      ? record.throughAt
      : NaN;
  return text && Number.isFinite(throughAt) ? { text, throughAt } : undefined;
}

/** The facts text when it was written through the story's last scene; '' otherwise. */
export function roleplayStoryFactsFor(
  facts: RoleplayStoryFacts | undefined,
  story: RoleplayStoryBeat[] | undefined
): string {
  const last = (story ?? []).at(-1);
  return facts && last && facts.throughAt === last.at ? facts.text : '';
}

/** The facts writer's answer as the section's text ('' when it gave none). */
export function formatRoleplayStoryFactsAnswer(value: unknown): string {
  if (!value || typeof value !== 'object') return '';
  const record = value as Record<string, unknown>;
  const field = (key: string) =>
    typeof record[key] === 'string' ? (record[key] as string).replace(/\s+/g, ' ').trim() : '';
  const lines = [
    field('who') ? `Who: ${field('who')}` : '',
    field('where') ? `Where: ${field('where')}` : '',
    field('question') ? `Open question: ${field('question')}` : '',
  ].filter(Boolean);
  return lines.join('\n').slice(0, ROLEPLAY_STORY_FACTS_MAX);
}

/**
 * Cards keep to what the story already established (owner, Story item 5): cards had called the
 * client's brother "her brother".
 */
export const ROLEPLAY_STORY_FACTS_RULE =
  '- Keep to the facts of the story so far: who each person is, how people are related (whose brother, whose client) and where things are. Name people the way the story does ("the accountant\'s brother", not "her brother" when he is not hers).';

/** The writer's rule for a mid-story hand: one card for each direction (Story brief item 5). */
export function formatRoleplayDirectionRules(
  story: RoleplayStoryBeat[] | undefined,
  options?: { hasFacts?: boolean }
): string {
  if (roleplayStoryPhase(story) !== 'mid') return '';
  const nearEnd = roleplayStoryNearEnd(story);
  const question = options?.hasFacts
    ? 'the open question in the story facts'
    : "the story's main question";
  const turn = nearEnd
    ? `turn (head for the end: a move toward resolving ${question} — no new person, object or mystery)`
    : 'turn (a surprise that changes where the story is going)';
  return [
    '- The four options do four different jobs for the story. Give each a "direction", exactly one of each: ' +
      'escalate (raise the stakes of what is already happening), ' +
      'complicate (a new problem or person gets in the way), ' +
      'quiet (a breather: a small, human moment that shows who they are), ' +
      `${turn}.`,
    '- Each option is a different thing that could happen next: the player picks one of four alternatives. Never write later steps of one sequence (one card finds a key, another opens the door it unlocks), and no option may depend on another being picked first.',
    '- The options differ in what happens, not only in where or when. Do not mention clothes or the time of day in a title or blurb.',
    '- Never reuse a title from the story so far. Vary the surprise: no hidden doors, secret passages, hidden keys, safes or mysterious strangers unless the story already set them up.',
    ...(nearEnd
      ? [
          `- The ending is close. At least one option moves toward resolving ${question}, and no option starts a new thread that the ending could not close.`,
        ]
      : []),
  ].join('\n');
}

/**
 * Word checks for a mid-story card (owner, Story item 5): no time-of-day or clothes notes, and no
 * stock surprise the story didn't set up. A word the story itself uses ("the night train") is
 * fine. The writer gets one more try naming them; a card that still has one is kept, not dropped.
 */
const ROLEPLAY_CARD_WORD_RULES: Array<{ pattern: RegExp; what: string; fix: string }> = [
  {
    pattern:
      /\b(dawn|dusk|midnight|morning|evening|night|nightfall|noon|afternoon|sunrise|sunset|twilight|daybreak|o'clock|hours later|late[- ]night|overnight|tonight)\b/i,
    what: 'the time of day',
    fix: 'leave the time of day out',
  },
  {
    pattern:
      /\b(coat|raincoat|jacket|oilskin|dress|dressed|well-dressed|shirt|apron|boots?|hat|scarf|gloves?|sweater|jumper|cloak|outfit|uniform|trousers|skirt|heels|pyjamas|robe|slippers|wears?|wearing|changes? into)\b/i,
    what: 'clothes',
    fix: 'leave clothes out',
  },
  {
    pattern:
      /\b(hidden (?:door|passage|room|key|compartment|safe)|secret (?:door|passage|room|compartment)|trap ?door|(?:a|the|hidden|wall|old|locked) safe(?! (?:place|distance|spot|haven|bet|harbour))|mysterious (?:stranger|figure|woman|man|van|key|old woman|old man)|stranger|lone figure|shadowy figure)\b/i,
    what: 'a stock surprise',
    fix: 'use a surprise that grows out of this story',
  },
];

export function roleplaySceneWordIssues(
  scene: Pick<RoleplayScene, 'title' | 'blurb'>,
  story: RoleplayStoryBeat[] | undefined
): string[] {
  const told = (story ?? [])
    .map(beat => `${beat.title} ${beat.blurb}`)
    .join(' ')
    .toLowerCase();
  const text = `${scene.title}. ${scene.blurb}`;
  return ROLEPLAY_CARD_WORD_RULES.flatMap(rule => {
    const match = text.match(rule.pattern)?.[0];
    if (!match || told.includes(match.toLowerCase())) return [];
    return [`"${scene.title}" mentions ${rule.what} ("${match}"): ${rule.fix}.`];
  });
}

/** What is wrong with a mid-story hand's directions ('' when each card has its own). */
export function roleplayDirectionIssue(
  scenes: Array<Pick<RoleplayScene, 'direction'>>,
  story: RoleplayStoryBeat[] | undefined
): string {
  if (roleplayStoryPhase(story) !== 'mid' || scenes.length < 2) return '';
  const given = scenes.map(scene => scene.direction).filter(Boolean);
  const unique = new Set(given);
  if (given.length === scenes.length && unique.size === given.length) return '';
  return 'Each option needs its own direction: one escalate, one complicate, one quiet, one turn.';
}

export function formatRoleplayStoryProgress(story: RoleplayStoryBeat[] | undefined): {
  phase: RoleplayStoryPhase;
  heading: string;
  hint: string;
  rollLabel: string;
  rerollLabel: string;
  /** Plot scenes so far, of `plotTotal` (then the ending) — the progress bar. */
  plot: number;
  plotTotal: number;
} {
  const phase = roleplayStoryPhase(story);
  const plot = roleplayPlotBeatCount(story);
  const counts = {
    plot: Math.min(plot, MAX_ROLEPLAY_PLOT_BEATS),
    plotTotal: MAX_ROLEPLAY_PLOT_BEATS,
  };
  if (phase === 'complete') {
    return {
      ...counts,
      phase,
      heading: 'The end',
      hint: 'This episode is over. Download the story, cut a film, or start another with this cast.',
      rollLabel: 'The end',
      rerollLabel: 'The end',
    };
  }
  if (phase === 'finale') {
    return {
      ...counts,
      phase,
      heading: 'How does it end?',
      hint: 'Four closing stills. Pick one and the reel stops — earlier panels stay.',
      rollLabel: 'Roll four endings',
      rerollLabel: 'Reroll four endings',
    };
  }
  if (phase === 'open') {
    return {
      ...counts,
      phase,
      heading: 'What happens next?',
      hint: `Tap a scene to start the plot. ${MAX_ROLEPLAY_PLOT_BEATS} scenes, then an ending.`,
      rollLabel: 'Roll four scenes',
      rerollLabel: 'Reroll four scenes',
    };
  }
  return {
    ...counts,
    phase,
    heading: 'What happens next?',
    hint: `Plot ${plot} of ${MAX_ROLEPLAY_PLOT_BEATS}. After that, four endings close the episode.`,
    rollLabel: 'Roll four scenes',
    rerollLabel: 'Reroll four scenes',
  };
}

/** Short user-facing reason Story Roll / queue is blocked, or null when ready. */
export function roleplayQueueBlockReason(input: {
  hasCharacter: boolean;
  hasBio: boolean;
  playAsPhoto?: boolean;
  hasPlate?: boolean;
  isolateSubject?: boolean;
  isolatePending?: boolean;
}): string | null {
  if (!input.hasCharacter) {
    return 'Pick a Cast lead on Film first.';
  }
  if (!input.hasBio) {
    return 'Set a character bible on Cast before rolling scenes.';
  }
  if (input.playAsPhoto && !input.hasPlate) {
    return 'Add a plate on Cast (From photo) before queuing stills.';
  }
  if (input.playAsPhoto && input.isolateSubject && input.isolatePending) {
    return 'Waiting for the plate’s cut-out to finish.';
  }
  return null;
}

/** Short status line for Cast · plate · beats/clips chrome. */
export function storySessionStatusLine(input: {
  characterName?: string | null;
  hasCharacter: boolean;
  hasPlate: boolean;
  hasWardrobe?: boolean;
  completedStills?: number;
  completedClips?: number;
  beatTotal?: number;
}): string {
  const lead = input.hasCharacter ? input.characterName?.trim() || 'Cast lead' : 'No Cast lead';
  const plate = input.hasPlate ? 'plate ready' : 'no plate';
  // "outfit", not "kit": the clothes may be a photo.
  const wardrobe = input.hasWardrobe ? 'outfit' : null;
  const stills = Math.max(0, input.completedStills ?? 0);
  const clips = Math.max(0, input.completedClips ?? 0);
  const beats = Math.max(0, input.beatTotal ?? 0);
  const progress =
    beats > 0
      ? `${stills}/${beats} stills · ${clips} clip${clips === 1 ? '' : 's'}`
      : `${stills} stills · ${clips} clip${clips === 1 ? '' : 's'}`;
  return [lead, plate, wardrobe, progress].filter(Boolean).join(' · ');
}

export function countRoleplayCompletedStills(story: RoleplayStoryBeat[] | undefined): number {
  return (story ?? []).filter(
    beat => beat.stillStatus === 'completed' && Boolean(beat.imageUrl?.trim())
  ).length;
}

export function countRoleplayCompletedClips(story: RoleplayStoryBeat[] | undefined): number {
  return (story ?? []).filter(
    beat => beat.clipStatus === 'completed' && Boolean(beat.clipUrl?.trim())
  ).length;
}

/**
 * Lightbox slides for Story reel stills/clips with a preview URL (beat order).
 * `openBeatId` selects the starting slide when that beat has a preview.
 */
export function buildStoryProgressLightboxState(
  story: RoleplayStoryBeat[],
  openBeatId: string,
  previewUrlForBeat: (beat: RoleplayStoryBeat) => string | null | undefined
): {
  images: string[];
  titles: string[];
  beatIds: string[];
  prompts: Array<string | undefined>;
  index: number;
  title: string;
} | null {
  const slides = story
    .map(beat => {
      const url = previewUrlForBeat(beat)?.trim();
      if (!url) {
        return null;
      }
      return {
        beatId: beat.id,
        url,
        title: beat.title.trim() || beat.id,
        prompt: beat.prompt?.trim() || undefined,
      };
    })
    .filter(
      (
        slide
      ): slide is { beatId: string; url: string; title: string; prompt: string | undefined } =>
        slide != null
    );
  if (slides.length === 0) {
    return null;
  }
  const openId = openBeatId.trim();
  const index = Math.max(
    0,
    slides.findIndex(slide => slide.beatId === openId)
  );
  return {
    images: slides.map(slide => slide.url),
    titles: slides.map(slide => slide.title),
    beatIds: slides.map(slide => slide.beatId),
    prompts: slides.map(slide => slide.prompt),
    index,
    title: slides[index]?.title ?? 'Story still',
  };
}

/** LLM cue when adult content + Solo/Duo/Mixed mix is set (mirrors Day intimateMix). */
export function roleplayIntimateMixLine(
  content: RoleplayContentId,
  intimateMix: import('../day/planner').DayIntimateMix | string | null | undefined
): string {
  if (!isRoleplayAdultContent(content)) {
    return '';
  }
  const mix = typeof intimateMix === 'string' ? intimateMix.trim().toLowerCase() : '';
  if (mix === 'solo') {
    return 'Intimate mix: SOLO only — exactly one adult on camera (self-touch, undress, solo heat). Never invent a partner.';
  }
  if (mix === 'duo') {
    return 'Intimate mix: DUO only — partner scenes with a distinct second adult (different face from the Cast lead). Never solo-only options.';
  }
  return 'Intimate mix: MIXED — include both solo and duo options across the four cards.';
}

export function capRoleplayStoryBeats(story: RoleplayStoryBeat[] | undefined): RoleplayStoryBeat[] {
  const beats = story ?? [];
  if (beats.length <= MAX_ROLEPLAY_STORY_BEATS) {
    return beats;
  }
  const introIndex = beats.findIndex(beat => beat.id === ROLEPLAY_INTRO_SCENE_ID);
  if (introIndex < 0) {
    return beats.slice(-MAX_ROLEPLAY_STORY_BEATS);
  }
  const intro = beats[introIndex];
  const withoutIntro = beats.filter((_, index) => index !== introIndex);
  return [intro, ...withoutIntro.slice(-(MAX_ROLEPLAY_STORY_BEATS - 1))];
}

export function appendRoleplayStoryBeat(
  story: RoleplayStoryBeat[] | undefined,
  scene: RoleplayScene,
  extras?: Partial<
    Pick<
      RoleplayStoryBeat,
      'prompt' | 'promptId' | 'imageUrl' | 'stillStatus' | 'stillTakes' | 'stillTakeIndex' | 'kind'
    >
  >
): RoleplayStoryBeat[] {
  const current = story ?? [];
  if (roleplayStoryPhase(current) === 'complete') {
    return current;
  }
  const kind: RoleplaySceneKind | undefined =
    roleplayStoryPhase(current) === 'finale' || scene.kind === 'ending' || extras?.kind === 'ending'
      ? 'ending'
      : scene.kind === 'plot' || extras?.kind === 'plot'
        ? 'plot'
        : undefined;
  // A card's direction is not saved with the played scene yet: that is its own later release
  // (owner, Story item 5 Q4), so this one changes no saved data.
  const { direction: _direction, ...played } = scene;
  const next: RoleplayStoryBeat = {
    ...played,
    at: Date.now(),
    ...extras,
    ...(kind ? { kind } : {}),
  };
  return capRoleplayStoryBeats([...current, next]);
}

export function patchRoleplayStoryBeat(
  story: RoleplayStoryBeat[] | undefined,
  match: Pick<RoleplayStoryBeat, 'id' | 'at'>,
  patch: Partial<RoleplayStoryBeat>
): RoleplayStoryBeat[] {
  return (story ?? []).map(beat =>
    beat.id === match.id && beat.at === match.at ? { ...beat, ...patch } : beat
  );
}

/** Longest scene title / blurb a saved story keeps (see roleplay-library's beat normaliser). */
export const MAX_ROLEPLAY_SCENE_TITLE = 80;
export const MAX_ROLEPLAY_SCENE_BLURB = 400;

/**
 * A scene's title and blurb as typed by the player, tidied the way a saved story stores them.
 * Null when the blurb is too short to describe a scene.
 */
export function normalizeRoleplaySceneText(
  text: { title?: string | null; blurb?: string | null },
  fallbackTitle?: string
): { title: string; blurb: string } | null {
  const tidy = (value: string | null | undefined) =>
    String(value ?? '')
      .replace(/\s+/g, ' ')
      .trim();
  const blurb = tidy(text.blurb).slice(0, MAX_ROLEPLAY_SCENE_BLURB).trim();
  if (blurb.length < 4) {
    return null;
  }
  const title = (tidy(text.title) || tidy(fallbackTitle)).slice(0, MAX_ROLEPLAY_SCENE_TITLE).trim();
  return title ? { title, blurb } : null;
}

/**
 * The patch for a scene whose text the player rewrote in the reel; null when nothing changed or
 * the text is unusable.
 *
 * - The stored still prompt and continuity brief were written from the old text, so both go: the
 *   still is written again from the new text, and the next scene must not inherit a brief of
 *   something that no longer happens.
 * - The scene writer's structured pose goes with a changed blurb: it described the old words
 *   (its limbs, headcount and act are not re-checked against the text), so the pose is read from
 *   the new ones. A pose the player picked on the card stays — that was their choice.
 * - Stills and takes are untouched: the earlier still stays in the reel as a take.
 */
export function editRoleplayStoryBeatPatch(
  beat: Pick<RoleplayStoryBeat, 'title' | 'blurb'>,
  text: { title?: string | null; blurb?: string | null }
): Partial<RoleplayStoryBeat> | null {
  const next = normalizeRoleplaySceneText(text, beat.title);
  if (!next) {
    return null;
  }
  const blurbChanged = next.blurb !== beat.blurb;
  if (!blurbChanged && next.title === beat.title) {
    return null;
  }
  return {
    title: next.title,
    blurb: next.blurb,
    prompt: undefined,
    stillBrief: undefined,
    textEdited: true,
    ...(blurbChanged ? { pose: undefined } : {}),
  };
}

// Gallery take management (still/clip takes, retry/patch helpers, queue-result
// merging) lives in roleplay-gallery-takes.ts; re-exported here unchanged so
// existing importers are unaffected.
export type { RoleplayGalleryStill } from './roleplay-gallery-takes';
export {
  roleplayStillTakes,
  roleplayStillTakeIndex,
  shownRoleplayStillTake,
  lastCompletedRoleplayStillUrl,
  roleplayBeatPromptIds,
  roleplayStoryPromptIds,
  roleplayStillHasInFlightTake,
  canRetryRoleplayStill,
  selectRoleplayStillTakePatch,
  pinRoleplayStillTakePatch,
  autoPickRoleplayStillTakePatch,
  withRoleplayTakeChecks,
  beginRoleplayStillRetryPatch,
  roleplayClipTakes,
  roleplayClipTakeIndex,
  roleplayClipHasInFlightTake,
  canRetryRoleplayClip,
  selectRoleplayClipTakePatch,
  beginRoleplayClipRetryPatch,
  roleplayClipQueueResultPatch,
  roleplayStillQueueResultPatch,
  mergeRoleplayStoryStills,
} from './roleplay-gallery-takes';

/**
 * Restart wipes the whole reel in one click — ask first when there is anything to lose.
 * Stills and clips stay in the Gallery; only the story order and beat cards go.
 */
/** The question asked before taking the last scene back out of the reel (confirmAction). */
export function roleplayUndoSceneQuestion(title: string | undefined): {
  title: string;
  body: string;
  confirmLabel: string;
  tone: 'danger';
} {
  return {
    title: `Undo the last scene${title?.trim() ? ` (“${title.trim()}”)` : ''}?`,
    body: 'It leaves the reel so you can pick a different one. Its still and clip stay in the Gallery.',
    confirmLabel: 'Undo scene',
    tone: 'danger',
  };
}

/** What starting over loses and keeps — shown by the in-page start-over dialog. */
export function roleplayRestartNotice(beatCount: number): string {
  return `This clears ${beatCount} scene${beatCount === 1 ? '' : 's'} from the reel. Stills and clips stay in the Gallery.`;
}

/** "Silly · PG-13 · rooftop bar" — the Story settings line when the controls are folded. */
export function roleplayMoodSummary(
  tone: RoleplayTone,
  content: RoleplayContentId,
  setting: string | undefined,
  allowGore: boolean | undefined
): string {
  const toneLabel = ROLEPLAY_TONES.find(entry => entry.id === tone)?.label ?? tone;
  const contentLabel = ROLEPLAY_CONTENT.find(entry => entry.id === content)?.label ?? content;
  const place = setting?.trim();
  const parts = [toneLabel, contentLabel];
  if (allowGore) {
    parts.push('Gore');
  }
  parts.push(place ? (place.length > 36 ? `${place.slice(0, 36)}…` : place) : 'any setting');
  return parts.join(' · ');
}
