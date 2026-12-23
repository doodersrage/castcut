import { LLM_FALLBACK_REASON_TEXT, llmFailureReason } from '../llm/fallback-tally';
import { LIMB_DIRECTIONS } from '../pose/limb-presets';
import { spokenLineHeat, type SpokenLineHeat } from '@/lib/audio/spoken-line';
import { chatCompletion } from '../llm/client';
import {
  resolveRequestLlmEnabled,
  resolveRequestLlmEndpoint,
  resolveRequestLlmModel,
  resolveRequestTemplateFallback,
} from '../llm/request-options';
import { stripPromptArtifacts } from '../prompt/cleanup';
import { storyLeadIsMan, storyScenesForManLead } from '../story/lead-gender';
import { repairStoryScene } from '../story/scene-check';
import {
  photographableStoryPrompt,
  STORY_PHOTOGRAPHABLE_RULE,
  storyPhotographableLine,
  storySetupIsFantastical,
  type StorySetup,
} from '../story/photographable';
import {
  clarifyIntimateImageLanguage,
  reinforceIntimateStillPrompt,
} from '../adult/intimate-prompt-clarify';
import {
  extractJsonValue,
  salvageJsonArrayObjects,
  applyRoleplayCharacterName,
  formatRoleplayAvoidedScenes,
  formatRoleplayBio,
  formatRoleplaySettingCue,
  formatRoleplayContinuityCue,
  storyStillCopiesPrevious,
  storyStillCopyRetries,
  storyLastOutfitPhrase,
  formatRoleplayStoryDigest,
  formatRoleplayStoryPosition,
  formatRoleplayStoryFactsAnswer,
  ROLEPLAY_INTRO_SCENE_ID,
  ROLEPLAY_STORY_FACTS_RULE,
  formatRoleplayDirectionRules,
  roleplayDirectionIssue,
  roleplaySceneWordIssues,
  filterFreshRoleplayScenes,
  formatRoleplayPoseVarietyCue,
  recentRoleplayPoseKeys,
  roleplayScenePoseRepeats,
  formatRoleplayPoseGuideCue,
  formatRoleplayWardrobeCue,
  isRoleplayAdultContent,
  keepFirstStoryTake,
  stripRestatedStoryLook,
  lastRoleplayPlotBeat,
  mergeRoleplaySceneOptions,
  normalizeAvoidedRoleplayNames,
  parseRoleplayBio,
  roleplayBioAnswerComplete,
  pickFreshRoleplayName,
  resolveRoleplayLockedCharacterName,
  parseRoleplayScenes,
  resolveRoleplayPersonaPrompt,
  resolveRoleplaySetting,
  resolveRoleplayToneAndContent,
  roleplayIntimateMixLine,
  roleplayStoryPhase,
  roleplayToneLine,
  roleplayToneTemperature,
  templateRoleplayBio,
  templateRoleplayScenes,
  type RoleplayBio,
  type RoleplayContentId,
  type RoleplayScene,
  type RoleplayStoryBeat,
  type RoleplayTone,
} from '../story/roleplay';
import { runSpecializedPrompt } from './runner';
import { getDetailLimits } from '../prompt/detail-level';
import { SCENE_POSE_ACT_IDS, SCENE_POSE_BODY_IDS, SCENE_POSE_LAYOUT_IDS } from '../day/pose-guide';
import type { SharedGenerationOptions, ToolGenerateResult } from './types';
import { requestGone } from '@/lib/server/request-abort';
import { normalizeCastCharacterDraft, type CastCharacterDraft } from '../cast/character-profile';

export type RoleplaySharedOptions = SharedGenerationOptions & {
  personaId?: string;
  customPersona?: string;
  characterName?: string;
  avoidCharacterNames?: string[];
  extraHints?: string;
  setting?: string;
  lockedLocation?: string;
  tone?: string;
  content?: string;
  allowGore?: boolean;
  bio?: RoleplayBio;
  story?: RoleplayStoryBeat[];
  rejectedScenes?: RoleplayScene[];
  situation?: RoleplayScene;
  hasReferenceImage?: boolean;
  isolatedSubject?: boolean;
  wardrobeLabel?: string;
  garmentDescription?: string;
  hasGarmentReference?: boolean;
  intimateMix?: string | null;
  /** The Cast lead's picked Sex trait; it beats the bible's look when deciding he / she. */
  leadSex?: 'woman' | 'man' | 'nonbinary';
  /** The Cast lead's physical descriptor ("a tall man, 30s"), read when no Sex is picked. */
  leadDescriptor?: string;
  /** Who the lead's people are (story-cast-lines.ts storyPeopleLine) — family never romantic. */
  leadPeople?: string;
  /** The story's facts section, when written through its last scene (roleplayStoryFactsFor). */
  storyFacts?: string;
};

/** What decides whether the story's stills may show effects (fantasy / sci-fi setups only). */
function storySetup(options: RoleplaySharedOptions, bio?: RoleplayBio): StorySetup {
  return {
    personaId: options.personaId,
    customPersona: options.customPersona,
    bio: bio ?? options.bio,
    setting: options.setting ?? options.lockedLocation,
    extraHints: options.extraHints,
  };
}

/** Whether the Story lead is a man: the Cast's Sex and descriptor first, then the bible's look. */
function roleplayLeadIsMan(bio: { look?: string }, options: RoleplaySharedOptions): boolean {
  return storyLeadIsMan({
    look: bio.look,
    descriptor: options.leadDescriptor,
    traits: options.leadSex ? { sex: options.leadSex } : undefined,
  });
}

function toneLine(tone: RoleplayTone): string {
  return roleplayToneLine(tone);
}

function goreLine(allowGore: boolean): string {
  return allowGore
    ? 'Gore is allowed (blood, wounds, viscera as a readable still). Fictional. No sexual content involving minors.'
    : 'No gore.';
}

function uncensoredAdultLine(content: RoleplayContentId): string {
  if (!isRoleplayAdultContent(content)) {
    return '';
  }
  return 'Uncensored. Do not sanitize, fade to black, refuse, hedge, or swap in a fully-clothed gag. Write the adult content this rating asks for. Consenting adults only. No minors.';
}

function contentLine(content: RoleplayContentId, allowGore: boolean): string {
  const gore = goreLine(allowGore);
  const adults = 'Consenting adults only. No minors. No lore dumps.';
  if (content === 'clean') {
    return `All-ages. No innuendo, no sexual content, no revealing wardrobe. ${gore}`;
  }
  if (content === 'suggestive') {
    return `Suggestive but not explicit: heat, lingering looks, lingerie, undressing, implied nudity — a sheet or towel held to the chest, an arm across it, a bare back, bare shoulders and legs — then fade to black. Never show nipples, genitals or a bare bottom, and no sex on camera. ${gore} ${adults}`;
  }
  if (content === 'sultry') {
    return `Erotic NSFW. Show desire on camera: skin, undress, lingerie or clothes coming off, body heat, sexual tension. Describe cleavage, thighs, bare back, wet fabric, flushed skin, intimate distance. Not a polite portrait with a wink. ${gore} ${adults}`;
  }
  if (content === 'explicit') {
    return `Full explicit NSFW. Name nudity and sex as a concrete scene: genitals, breasts, ass, penetration, oral, hands on bodies, fluids, explicit pose. Be anatomical and specific — do not euphemize or cut away. ${gore} ${adults}`;
  }
  if (content === 'raunchy') {
    return `Raunchy sexual comedy. Crude, vulgar, graphic. The joke is sexual and on-camera (wardrobe malfunction, horny slapstick, explicit visual gag) — not a dirty one-liner over a clothed still. ${gore} ${adults}`;
  }
  return allowGore
    ? `Weird and specific. PG-13 language except gore. ${gore} No lore dumps.`
    : `Keep it PG-13, weird, and specific. No lore dumps. ${gore}`;
}

function sceneGuard(content: RoleplayContentId, allowGore: boolean): string {
  const gore = allowGore ? 'Gore/horror stills are allowed.' : 'No gore.';
  let rating = 'Keep it PG-13.';
  if (content === 'clean') {
    rating = 'Keep it all-ages. No innuendo.';
  } else if (content === 'suggestive') {
    rating =
      'Suggestive is ok, including lingerie and implied nudity (a sheet or towel held to the chest, an arm across it, a bare back); never nipples, genitals or a bare bottom, no sex shown.';
  } else if (content === 'sultry') {
    rating =
      'Every option should be erotic: undress, skin, making out, grinding, a fuck-me look in a readable pose. Do not offer a tame fully-clothed branch. Partners must be distinct adults — never twins or mirror doubles of the lead.';
  } else if (content === 'explicit') {
    rating =
      'Every option should be sexually explicit: sex in progress, oral, nude posing, hands on genitals — named in the blurb so the still can show it. Partners must be distinct adults with different faces — never twins, clones, or mirror doubles.';
  } else if (content === 'raunchy') {
    rating =
      'Every option should be a crude sexual visual gag, not a clean joke with a dirty title. Partners must be distinct adults — never twins or mirror doubles of the lead.';
  }
  return `Do not repeat earlier story titles or near-duplicate blurbs. ${rating} ${gore} No sexual content involving minors.`;
}

function promptStyleLine(content: RoleplayContentId, allowGore: boolean): string {
  if (allowGore && isRoleplayAdultContent(content)) {
    return 'Graphic adult and/or horrific, specific, visual. Gore may appear.';
  }
  if (allowGore) {
    return 'Specific, visual. Gore may appear as a readable horror tableau.';
  }
  if (content === 'explicit') {
    return 'Pornographic, anatomical, specific, visual. Show the sex. Use direct words models understand (pussy, cock, breasts, ass, penetration, fingering, oral) — never literary euphemisms like core, folds, manhood, pearl, member, or mounds.';
  }
  if (content === 'sultry') {
    return 'Erotic, skin-forward, specific, visual. Heat is the subject. Prefer direct body words over soft euphemisms.';
  }
  if (content === 'raunchy') {
    return 'Vulgar sexual comedy, graphic, specific, visual. Crude direct anatomy — no polite euphemisms.';
  }
  if (content === 'suggestive') {
    return 'Charged and risqué but not explicit — lingerie or implied nudity, never nipples or genitals — specific, visual.';
  }
  if (content === 'clean') {
    return 'All-ages, specific, visual.';
  }
  return 'Playful, specific, visual.';
}

function templatePromptFallback(
  lookLock: string,
  blurb: string,
  tone: RoleplayTone,
  content: RoleplayContentId,
  allowGore: boolean,
  setting?: string,
  hasReferenceImage?: boolean,
  /**
   * The clothes the latest still named ('' = none named), kept when the writer is unavailable;
   * undefined when an outfit was picked.
   */
  outfit?: string
): string {
  const gore = allowGore ? ', blood and viscera as readable detail' : '';
  const place = setting?.trim() ?? '';
  // There is no "beat outfit" without the writer: keep the last still's clothes (a fallback still
  // put her in a sequinned dress mid-story, live 2026-10-05), or say plain everyday clothes.
  // A picked outfit (kit, clothing photo, dressed plate) keeps the old phrase, which the
  // dressed-plate rewording turns into "keep the exact outfit" (day-dress-plate.ts).
  const clothes =
    outfit === undefined
      ? 'replace the reference clothing with the beat outfit'
      : outfit.trim()
        ? `she wears ${outfit.trim()}`
        : 'she wears everyday clothes that suit the scene';
  const lead =
    hasReferenceImage && place
      ? `Replace the scene with ${place}. ${clothes.charAt(0).toUpperCase()}${clothes.slice(1)}. `
      : place
        ? `in ${place}, `
        : hasReferenceImage
          ? `new environment not from the reference photo, ${clothes}, `
          : '';
  // The reference carries face and hair: a restated look overrides it on Rapid (as the writer's
  // own prompt drops it).
  const core = hasReferenceImage ? blurb : `${lookLock}, ${blurb}`;
  if (content === 'explicit') {
    return `${lead}${core}, explicit sex, nude bodies, anatomical detail, intimate lighting${gore}, readable scene`;
  }
  if (content === 'sultry') {
    return `${lead}${core}, erotic undress, bare skin, sultry low-key lighting, sexual pose${gore}, readable scene`;
  }
  if (content === 'raunchy') {
    return `${lead}${core}, crude sexual gag, explicit wardrobe fail, raunchy comedy lighting${gore}, readable scene`;
  }
  if (content === 'suggestive') {
    return `${lead}${core}, charged lighting, teasing pose${gore}, readable scene`;
  }
  if (content === 'clean') {
    return `${lead}${core}, soft natural light, fully clothed, expressive pose${gore}`;
  }
  return allowGore
    ? `${lead}${core}, ${tone} horror lighting, blood and viscera as readable detail, expressive pose`
    : `${lead}${core}, ${tone} natural light, expressive pose, readable scene`;
}

function adultStillGuard(content: RoleplayContentId): string {
  if (!isRoleplayAdultContent(content)) {
    return '';
  }
  return `- Sex or undress beats: if a partner is implied, they must be a DISTINCT second adult (different face, hair, and body from the lead) — never a twin, clone, mirror reflection, or duplicate of the lead.
- Name the sex act and body positions literally (hands and knees, penetration, oral). "From behind" means doggy-style sex with the camera behind them — not mirrors showing someone's back, and not a standing twin portrait.
- Prior beat titles in the blurb are continuity labels only — do not turn them into curtains, props, signage, or room theme.`;
}

/**
 * Below the adult ratings the clothes are everyday ones unless the Part says otherwise. With a
 * vague Part the writer (an NSFW-tuned local model in testing) reached for lace bodices, corsets
 * and thigh-high boots at PG-13, 4 bibles in 4.
 */
function everydayLookHint(content: RoleplayContentId): string {
  if (isRoleplayAdultContent(content)) return '';
  return ' Clothes are everyday, real-world ones for this person unless the part calls for a costume — no corsets, bodices, lingerie or thigh-high boots.';
}

function adultLookHint(content: RoleplayContentId): string {
  if (content === 'explicit') {
    return ' For look: include body and sexual presentation (nude or mid-sex wardrobe), not just an outfit.';
  }
  if (content === 'sultry') {
    return ' For look: include skin, body, and how little they are wearing.';
  }
  if (content === 'raunchy') {
    return ' For look: include a sexually ridiculous wardrobe or body gag.';
  }
  return '';
}

function referenceLine(hasReferenceImage: boolean, isolatedSubject?: boolean): string {
  if (!hasReferenceImage) {
    return '';
  }
  if (isolatedSubject) {
    return 'A cut-out of THAT person/character on a white backdrop is provided. Keep THAT face, hair, and body identity. Replace the photo clothing with the part and beat outfit. Fill the white with a new scene — do not leave a blank studio.';
  }
  return "A reference photo is provided. Keep THAT person/character's face, hair, and body identity. Costume, species, and wardrobe from the part and this beat replace the photo's clothes — do not invent a different face, and do not keep the photo's outfit.";
}

function hasRoleplayPlot(story: RoleplayStoryBeat[] | undefined): boolean {
  return Boolean(lastRoleplayPlotBeat(story));
}

/**
 * The `pose` field drives the Image 3 guide directly, so the drawn body stops depending on
 * regex reads of the blurb. Only adult ratings get the sex-position vocabulary.
 */
function scenePoseFieldLine(content: RoleplayContentId): string {
  const bodies = SCENE_POSE_BODY_IDS.join(', ');
  const acts = isRoleplayAdultContent(content)
    ? `the sex position shown, one of ${SCENE_POSE_ACT_IDS.filter(id => id !== 'none').join(', ')}, or "none"`
    : '"none"';
  const layouts = SCENE_POSE_LAYOUT_IDS.join(', ');
  const directions = LIMB_DIRECTIONS.join(', ');
  // Limbs first, named layout only when exact: asked the other way round, a local 8B model never
  // described the limbs and named a layout for every scene — often a wrong one ("hands on hips"
  // for a lantern held overhead). The layout is also checked against the blurb afterwards
  // (reconcileWrittenPose).
  return `- pose describes the still's main body: body is one of ${bodies}; people is how many people are in frame (1–3); act is ${acts}. It must agree with the blurb.
- pose.limbs: for a scene with ONE person, say where each arm points in the picture as [upper arm, forearm], each one of ${directions}. "out" is away from the body, "in" is across the chest, "forward" is toward the camera; "down","down" is an arm hanging at the side. Keys right_arm and left_arm (their own right and left). Add right_leg / left_leg as [thigh, shin] only when a leg is lifted or the stance is wide. Examples: hand raised to hail a cab = "right_arm": ["up_out","up"]; hand shading the eyes = "right_arm": ["out","up_in"]; holding something high overhead = "right_arm": ["up","up"]; hand on the hip = "left_arm": ["down_out","in"]; standing on one leg = "right_leg": ["out","down_in"]. Leave limbs out when two or more people are in frame.
- pose.layout (optional): ONLY when the blurb is exactly one of these named actions, add it: ${layouts}. If unsure, leave layout out.`;
}

function stampFinaleScenes(scenes: RoleplayScene[], finale: boolean): RoleplayScene[] {
  if (!finale) {
    return scenes;
  }
  return scenes.map(scene => ({ ...scene, kind: 'ending' as const }));
}

/**
 * One person, one pronoun. Left to itself the local model writes "they lower their cup" for a
 * lead with an unusual name, and an image model reads "they" as more than one person (a
 * two-person scene came out with three).
 */
function leadPronounLine(bio: { name: string }, manLead: boolean): string {
  const [subject, possessive] = manLead ? ['he', 'his'] : ['she', 'her'];
  return `- ${bio.name} is ONE person: write "${subject}" and "${possessive}" for ${bio.name}, never "they" or "their".`;
}

/** Clarify intimate euphemisms/meta on option cards before the player picks a beat. */
function clarifyRoleplaySceneBlurbs(scenes: RoleplayScene[], adult: boolean): RoleplayScene[] {
  // Adult ratings only: on a clean story there is nothing to clarify, and a rule that misreads
  // an ordinary word would put sexual wording on the card (and into the still written from it).
  if (!adult) {
    return scenes;
  }
  return scenes.map(scene => ({
    ...scene,
    blurb: clarifyIntimateImageLanguage(scene.blurb),
  }));
}

/** How the scene writer's suggested line sounds at each rating (spoken-line.ts). */
const SCENE_LINE_TONE: Record<SpokenLineHeat, string> = {
  clean: 'Natural, in character, like something caught on camera.',
  flirty: 'Teasing and flirty; no explicit words.',
  sensual:
    'In an intimate scene: what they would really murmur to their lover — soft, sensual, never small talk.',
  explicit:
    'In a sex scene: the dirty talk they would really say in that moment — breathless and direct, explicit words are fine; never small talk.',
};

/** How long Story's writers wait for a busy LLM before using the built-in text. */
const ROLEPLAY_LLM_SLOT_WAIT_MS = 90_000;

/** Scenes from the writer's JSON — or the complete ones from an answer that was cut off. */
function parseScenesLoose(raw: string): RoleplayScene[] {
  const whole = parseRoleplayScenes(extractJsonValue(raw));
  return whole.length > 0 ? whole : parseRoleplayScenes(salvageJsonArrayObjects(raw));
}

async function llmJson(options: {
  system: string;
  user: string;
  llm?: SharedGenerationOptions['llm'];
  maxTokens: number;
  temperature: number;
  /** Why it gave no answer (no silent fallbacks): the error, or 'off'. */
  onFail?: (why: unknown) => void;
}): Promise<string | null> {
  if (!resolveRequestLlmEnabled(options.llm)) {
    options.onFail?.('off');
    return null;
  }
  try {
    const content = await chatCompletion({
      messages: [
        { role: 'system', content: options.system },
        { role: 'user', content: options.user },
      ],
      maxTokens: options.maxTokens,
      temperature: options.temperature,
      model: resolveRequestLlmModel(options.llm),
      endpoint: resolveRequestLlmEndpoint(options.llm),
      // A busy slot (the last still's checks, the still writer) is not a reason for the
      // built-in cards: wait for it.
      waitForSlotMs: ROLEPLAY_LLM_SLOT_WAIT_MS,
    });
    return stripPromptArtifacts(content).trim() || content.trim();
  } catch (error) {
    if (!resolveRequestTemplateFallback(options.llm)) {
      throw error;
    }
    if (!requestGone())
      console.warn(
        '[roleplay] LLM failed, using the built-in text:',
        error instanceof Error ? error.message : error
      );
    options.onFail?.(error);
    return null;
  }
}

export async function generateRoleplayBio(
  options: RoleplaySharedOptions
): Promise<{ bio: RoleplayBio; provider: 'llm' | 'template' }> {
  const { tone, content } = resolveRoleplayToneAndContent(options.tone, options.content);
  const allowGore = Boolean(options.allowGore);
  const hasReferenceImage = Boolean(options.hasReferenceImage);
  const isolatedSubject = hasReferenceImage && Boolean(options.isolatedSubject);
  const setting = resolveRoleplaySetting(options.setting, options.lockedLocation);
  const persona = resolveRoleplayPersonaPrompt(options.personaId, options.customPersona);
  const characterName = resolveRoleplayLockedCharacterName(options.characterName);
  const avoidNames = characterName
    ? []
    : normalizeAvoidedRoleplayNames([...(options.avoidCharacterNames ?? []), options.bio?.name]);
  const fallback = templateRoleplayBio(options.personaId, options.customPersona, characterName, {
    fresh: !characterName,
    avoidNames,
  });
  const settingCue = formatRoleplaySettingCue({
    setting,
    hasReferenceImage,
    isolatedSubject,
    phase: 'bio',
  });
  const wardrobeCue = formatRoleplayWardrobeCue({
    hasReferenceImage,
    phase: 'bio',
    wardrobeLabel: options.wardrobeLabel,
    garmentDescription: options.garmentDescription,
    hasGarmentReference: options.hasGarmentReference,
  });
  const raw = await llmJson({
    llm: options.llm,
    maxTokens: 420,
    temperature: options.llm?.temperature ?? roleplayToneTemperature(tone),
    system: `You invent a fun roleplay character for an image-generation game.
${toneLine(tone)}
${uncensoredAdultLine(content)}
${referenceLine(hasReferenceImage, isolatedSubject)}
${settingCue}
${wardrobeCue}
Return ONLY JSON: {"name":"","look":"","personality":"","catchphrase":""}
- name: ${
      characterName
        ? `use this exact name: "${characterName}". Do not invent a nickname or rename them.`
        : `invent a short memorable name that is not ${
            avoidNames.length > 0
              ? avoidNames.map(name => `"${name}"`).join(' or ')
              : 'a reused name'
          }.`
    }
- look: ${
      hasReferenceImage
        ? // The writer cannot see the photo: a face, hair or body it invented ("heavyset, hair
          // tied back") fought the photo in every still. It describes what the photo does not.
          'one visual sentence of clothes, colors and distinctive props only — never face, hair, skin, age or body; those come from the reference photo. Clothes from the part — not the photo location or the photo outfit.'
        : 'one visual sentence (species/body, clothes, colors, distinctive props).'
    }${adultLookHint(content)}${everydayLookHint(content)}
- personality: who they are, in two or three short sentences of close third person — temperament, what they care about, habits and quirks, how they talk and treat people (e.g. "Dry-witted and fiercely loyal. Hates being rushed, apologises to furniture. Talks to strangers like old friends."). A character sketch, not a scene: no setting, no weather, nothing they are doing right now, no "she walks…" or "when the rain…".
- ${contentLine(content, allowGore)}
${storyPhotographableLine(storySetup(options))}`,
    user: [
      `Play as: ${persona}`,
      characterName ? `Character name (required): ${characterName}` : '',
      !characterName && avoidNames.length > 0
        ? `Do not reuse these names: ${avoidNames.join(', ')}.`
        : '',
      options.extraHints?.trim() ? `Extra notes: ${options.extraHints.trim()}` : '',
      setting ? `Setting: ${setting}` : '',
      options.avoidedTokensInstruction ?? '',
      'Write the bio JSON now.',
    ]
      .filter(Boolean)
      .join('\n'),
  });
  if (!raw) {
    return { bio: fallback, provider: 'template' };
  }
  const answer = extractJsonValue(raw);
  if (!roleplayBioAnswerComplete(answer)) {
    // A field missing: parseRoleplayBio would hand back the built-in bible. Said as that, so the
    // Cast page doesn't save the same template bible on every rewrite as if it were new.
    if (!requestGone()) console.warn('[roleplay] The bible answer was incomplete; built-in text.');
    return { bio: fallback, provider: 'template' };
  }
  let bio = parseRoleplayBio(answer, fallback, characterName);
  if (
    !characterName &&
    avoidNames.some(name => name.toLowerCase() === bio.name.trim().toLowerCase())
  ) {
    bio = { ...bio, name: pickFreshRoleplayName([...avoidNames, bio.name]) };
  }
  return {
    bio,
    provider: 'llm',
  };
}

/**
 * Suggest on Cast → Bible → Who they are (Cast item 1): who this person is, for the writers. One
 * call; the page fills only the parts still empty when it answers (play/cast.ts
 * fillCastCharacterFromSuggestion). The manner is read as context, never asked for or returned:
 * it is How they talk's own field (review, 2026-12-15).
 * No LLM answer: nothing is suggested (`provider: 'none'`), never a made-up template.
 */
export async function generateCastCharacter(
  options: RoleplaySharedOptions & {
    characterDraft?: CastCharacterDraft;
    /** False for a Cast with no bible: a personality has nowhere to go, so none is asked for. */
    askPersonality?: boolean;
  }
): Promise<{ character: CastCharacterDraft; provider: 'llm' | 'none' }> {
  const { tone, content } = resolveRoleplayToneAndContent(options.tone, options.content);
  const name = resolveRoleplayLockedCharacterName(options.characterName) || 'this person';
  const persona = options.personaId?.trim()
    ? resolveRoleplayPersonaPrompt(options.personaId, options.customPersona)
    : '';
  const askPersonality = options.askPersonality !== false;
  const draft = normalizeCastCharacterDraft(options.characterDraft);
  const known = [
    draft.personality ? `Personality: ${draft.personality}` : '',
    draft.manner ? `How they talk: ${draft.manner}` : '',
    draft.sampleLines?.length ? `Sample lines: ${draft.sampleLines.join(' / ')}` : '',
    draft.history ? `History: ${draft.history}` : '',
    draft.wants ? `Wants: ${draft.wants}` : '',
    draft.never ? `Would never: ${draft.never}` : '',
  ].filter(Boolean);
  const raw = await llmJson({
    llm: options.llm,
    maxTokens: 520,
    temperature: options.llm?.temperature ?? roleplayToneTemperature(tone),
    system: `You write a character sheet for a film's script writer: who this person is, not how they look.
${toneLine(tone)}
${uncensoredAdultLine(content)}
Return ONLY JSON: {${askPersonality ? '"personality":"",' : ''}"sampleLines":["",""],"history":"","wants":"","never":""}
${askPersonality ? '- personality: two or three short sentences — temperament, what they care about, habits, how they treat people.\n' : ''}- sampleLines: two short things they might say, each under 15 words, in their own voice.
- history: two or three sentences of their past that shape them now.
- wants: what they want, in one sentence.
- never: what they would never do or say, in one sentence.
- Agree with what is already known about them; never contradict it. Nothing about their face, body or clothes.`,
    user: [
      `Name: ${name}`,
      persona ? `Part: ${persona}` : '',
      options.extraHints?.trim() ? `Notes: ${options.extraHints.trim()}` : '',
      options.leadPeople ? `People in their life: ${options.leadPeople}` : '',
      known.length ? `Already known (keep to it):\n${known.join('\n')}` : '',
      'Write the character sheet JSON now.',
    ]
      .filter(Boolean)
      .join('\n'),
  });
  if (!raw) return { character: {}, provider: 'none' };
  const { manner: _manner, ...character } = normalizeCastCharacterDraft(extractJsonValue(raw));
  void _manner;
  if (!askPersonality) delete character.personality;
  return Object.keys(character).length
    ? { character, provider: 'llm' }
    : { character: {}, provider: 'none' };
}

/**
 * The story's facts section, written once when a scene is picked (owner, Story item 5): who is who
 * and whose, where things are, and the story's main open question. '' when the writer gives none;
 * the caller then rolls without facts rather than with stale ones.
 */
export async function generateRoleplayStoryFacts(
  options: RoleplaySharedOptions & { previousFacts?: string }
): Promise<string> {
  const story = (options.story ?? []).filter(beat => beat.id !== ROLEPLAY_INTRO_SCENE_ID);
  if (story.length === 0) return '';
  const bio = applyRoleplayCharacterName(
    options.bio ?? templateRoleplayBio(options.personaId, options.customPersona),
    options.characterName
  );
  const raw = await llmJson({
    llm: options.llm,
    maxTokens: 260,
    temperature: 0.3,
    system: `You keep the facts sheet for a choose-your-own-adventure story.
Return ONLY JSON: {"who":"","where":"","question":""}
- who: each person in the story and who they are to whom, by the names or roles the scenes use (e.g. "Mara: the investigator, the lead. The accountant: Mara's client. His brother: the accountant's missing brother").
- where: the places in the story and where important things are.
- question: the story's main open question, in one sentence.
- Only what the scenes say. No guesses, no new people or places. Under 90 words in all.`,
    user: [
      formatRoleplayBio(bio),
      options.previousFacts?.trim() ? `Facts sheet so far:\n${options.previousFacts.trim()}` : '',
      `Story so far:\n${story.map((beat, index) => `${index + 1}. ${beat.title} — ${beat.blurb}`).join('\n')}`,
      'Write the facts sheet as it stands after the last scene.',
    ]
      .filter(Boolean)
      .join('\n\n'),
  });
  return raw ? formatRoleplayStoryFactsAnswer(extractJsonValue(raw)) : '';
}

/** Built-in cards in a roll's hand where the LLM's should be (no silent fallbacks). */
export type RoleplayRollFallback = { cards: number; of: number; reason: string };

export async function generateRoleplayScenes(
  options: RoleplaySharedOptions & {
    /**
     * The lead's Character (character-profile.ts castCharacterStoryBlock, Cast item 1): who they
     * are beside the bio. This call only — never the still prompt or the facts sheet.
     */
    leadCharacter?: string;
  }
): Promise<{
  scenes: RoleplayScene[];
  provider: 'llm' | 'template';
  /** Built-in cards in the hand where the LLM's should be: how many, and why. */
  fallback?: RoleplayRollFallback;
}> {
  const { tone, content } = resolveRoleplayToneAndContent(options.tone, options.content);
  const allowGore = Boolean(options.allowGore);
  const hasReferenceImage = Boolean(options.hasReferenceImage);
  const isolatedSubject = hasReferenceImage && Boolean(options.isolatedSubject);
  const setting = resolveRoleplaySetting(options.setting, options.lockedLocation);
  const bio = applyRoleplayCharacterName(
    options.bio ?? templateRoleplayBio(options.personaId, options.customPersona),
    options.characterName
  );
  const continuing = hasRoleplayPlot(options.story);
  const phase = roleplayStoryPhase(options.story);
  const rejectedScenes = options.rejectedScenes ?? [];
  if (phase === 'complete') {
    return { scenes: [], provider: 'template' };
  }
  const finale = phase === 'finale';
  const builtIn = templateRoleplayScenes(
    options.personaId,
    options.customPersona,
    options.story,
    bio.name,
    rejectedScenes,
    content,
    options.intimateMix
  );
  // The built-in scenes are written for a woman.
  // What they quote (the earlier beats, the custom Part) is already right and stays as it is.
  const fallback = roleplayLeadIsMan(bio, options)
    ? storyScenesForManLead(builtIn, [
        ...(options.story ?? []).flatMap(beat => [beat.blurb, beat.title]),
        options.customPersona,
      ])
    : builtIn;
  const settingCue = formatRoleplaySettingCue({
    setting,
    hasReferenceImage,
    isolatedSubject,
    phase: 'scenes',
    continuing,
  });
  const wardrobeCue = formatRoleplayWardrobeCue({
    hasReferenceImage,
    phase: 'scenes',
    wardrobeLabel: options.wardrobeLabel,
    garmentDescription: options.garmentDescription,
    hasGarmentReference: options.hasGarmentReference,
  });
  const poseGuideCue = formatRoleplayPoseGuideCue({
    hasReferenceImage,
    phase: 'scenes',
  });
  const intimateMixCue = roleplayIntimateMixLine(content, options.intimateMix);
  const recentPoses = recentRoleplayPoseKeys(options.story);
  // Story brief item 5: a mid-story hand's four cards each do their own job for the story.
  const storyFacts = options.storyFacts?.trim() ?? '';
  const directionRules = formatRoleplayDirectionRules(options.story, {
    hasFacts: Boolean(storyFacts),
  });
  let failedWhy: unknown = null;
  const writeScenes = (extraRule = '') =>
    llmJson({
      onFail: why => {
        failedWhy = why;
      },
      llm: options.llm,
      // Four scenes with a pose each (limbs included) and a direction need the room.
      maxTokens: 1000,
      temperature: continuing ? 0.98 : 1.08,
      system: `You write choose-your-own-adventure forks for an image roleplay.
${toneLine(tone)}
${uncensoredAdultLine(content)}
${options.leadPeople ?? ''}
${settingCue}
${wardrobeCue}
${poseGuideCue}
${intimateMixCue}
Return ONLY JSON: {"scenes":[{"title":"","blurb":"","line":"",${directionRules ? '"direction":"",' : ''}"pose":{"body":"","people":1,"act":"","limbs":{"right_arm":["",""],"left_arm":["",""]}}${finale ? ',"kind":"ending"' : ''}}]}
- Exactly 4 scenes. Titles 2–6 words. Blurbs one sentence, visual, actionable.
- line: what the lead says out loud in that scene, in their own voice — 2 to 12 words, no quotation marks, no stage directions; about something concrete in that scene (not a description of what they are doing, no metaphors). ${SCENE_LINE_TONE[spokenLineHeat(content)]}
${scenePoseFieldLine(content)}
${formatRoleplayPoseVarietyCue(recentPoses)}${extraRule ? `\n${extraRule}` : ''}
${
  finale
    ? '- These are ENDINGS: last stills that close the story. Resolution, twist, fade-out, or aftermath. Do not tease a sequel still.'
    : "- Each option is a different way THIS character's story continues from the last chosen beat."
}${directionRules ? `\n${directionRules}` : ''}
${
  directionRules
    ? '- The four stills must not look alike: vary the action, who else is in frame, the place when the story moves, and the pose.'
    : '- The four stills must not look alike: vary action, place or time of day, wardrobe or who else is in frame, and pose.\n- At least two options must change location, time of day, or wardrobe. Do not offer four angles on the same room and pose.'
}${continuing ? `\n${ROLEPLAY_STORY_FACTS_RULE}` : ''}
- Do not start every title with the last beat's words. Do not paraphrase an earlier blurb.
${
  setting
    ? '- Name the seeded setting, but vary the room, weather, crowd, or hour so the stills do not look identical.'
    : '- Keep the character and plot continuous. Continuity is not the same room and pose.'
}
- Each beat should make a distinct still image of THIS character.
${leadPronounLine(bio, roleplayLeadIsMan(bio, options))}
${storyPhotographableLine(storySetup(options, bio))}
- ${sceneGuard(content, allowGore)}`,
      user: [
        formatRoleplayBio(bio),
        options.leadCharacter?.trim() ?? '',
        formatRoleplayStoryDigest(options.story, { whole: true }),
        storyFacts ? `Story facts (keep to these):\n${storyFacts}` : '',
        formatRoleplayStoryPosition(options.story),
        formatRoleplayAvoidedScenes(rejectedScenes),
        finale
          ? 'The plot is complete. Write four mutually exclusive endings that follow from the last chosen beat — four last photographs, not four captions for the same one.'
          : continuing
            ? 'The player just picked the last beat. Write four mutually exclusive next moments that follow from it — four different photographs, not four captions for the same one.'
            : 'No plot yet. Write four opening options for this character that would look like four different photographs.',
        options.extraHints?.trim() ? `Player notes: ${options.extraHints.trim()}` : '',
        setting ? `Setting: ${setting}` : '',
        options.avoidedTokensInstruction ?? '',
        finale ? 'Four endings.' : continuing ? 'Four continuing scenes.' : 'Four opening scenes.',
      ]
        .filter(Boolean)
        .join('\n\n'),
    });
  const raw = await writeScenes();
  if (!raw) {
    const cards = stampFinaleScenes(fallback, finale);
    return {
      scenes: clarifyRoleplaySceneBlurbs(cards, isRoleplayAdultContent(content)),
      provider: 'template',
      // No silent fallbacks: these are the built-in cards, and why.
      ...(cards.length
        ? {
            fallback: {
              cards: cards.length,
              of: cards.length,
              reason:
                LLM_FALLBACK_REASON_TEXT[
                  failedWhy === 'off' ? 'off' : failedWhy ? llmFailureReason(failedWhy) : 'empty'
                ],
            },
          }
        : {}),
    };
  }
  let parsed = parseScenesLoose(raw);
  const unreadable = parsed.length === 0;
  // Options that repeat a pose (each other, or the last beat) look like four takes of one
  // photo — ask once more naming the clash, and keep whichever set varies more.
  const repeats = roleplayScenePoseRepeats(parsed, recentPoses);
  if (parsed.length > 1 && repeats.length > 0) {
    const retryRaw = await writeScenes(
      `- Your last options repeated these poses: ${repeats
        .map(key => key.replace(/_/g, ' '))
        .join(
          ', '
        )}. Every option must use a different pose from the others and from the last beat.`
    );
    const retry = retryRaw ? parseScenesLoose(retryRaw) : [];
    if (
      retry.length >= parsed.length &&
      roleplayScenePoseRepeats(retry, recentPoses).length < repeats.length
    ) {
      parsed = retry;
    }
  }
  // The cards are checked before the player picks: "they" for the lead is rewritten; a partner
  // in a Solo story or sexual words on a clean one sends the writer back once, naming them, and
  // a card still wrong after that is dropped (built-in scenes fill its place).
  const checkContext = {
    adult: isRoleplayAdultContent(content),
    solo: options.intimateMix === 'solo',
    manLead: roleplayLeadIsMan(bio, options),
  };
  const checkScenes = (list: RoleplayScene[]) =>
    list.map(scene => repairStoryScene(scene, checkContext));
  let checked = checkScenes(parsed);
  // Mid-story cards also get word checks (time of day, clothes, stock surprises): named in the
  // same one retry, and a card that still has one is kept, not dropped (owner, Story item 5).
  const wordIssues = (list: typeof checked) =>
    directionRules
      ? list.flatMap(entry => roleplaySceneWordIssues(entry.scene, options.story))
      : [];
  // A short hand (fewer than four usable cards: too few written, or dropped as too close to the
  // story) gets the same retry before any built-in card fills it.
  const missing = (list: typeof checked) =>
    Math.max(
      0,
      4 -
        filterFreshRoleplayScenes(
          list.filter(entry => entry.remaining.length === 0).map(entry => entry.scene),
          options.story,
          rejectedScenes
        ).length
    );
  const wrong = checked.flatMap(entry => entry.remaining.map(issue => issue.message));
  // Two cards with one job (or none) join the same one retry: a roll stays at three calls at most.
  const directionIssue = roleplayDirectionIssue(
    checked.map(entry => entry.scene),
    options.story
  );
  const firstWords = wordIssues(checked);
  const firstMissing = missing(checked);
  if (wrong.length > 0 || directionIssue || firstWords.length > 0 || firstMissing > 0) {
    const named = [
      ...new Set([...wrong, ...(directionIssue ? [directionIssue] : []), ...firstWords]),
    ];
    const shortNote =
      firstMissing > 0
        ? `Only ${4 - firstMissing} of your options were usable (too few, or too close to earlier scenes). Write four new ones.`
        : '';
    const retryRaw = await writeScenes(
      `- Your last options broke these rules: ${[...named, shortNote].filter(Boolean).join(' ')} Write four that do not.`
    );
    const retry = retryRaw ? checkScenes(parseScenesLoose(retryRaw)) : [];
    // A short hand counts most, then cards that break the story's rules, then word notes; a hand
    // whose directions are sorted out wins a tie.
    const score = (list: typeof checked) =>
      missing(list) * 100 +
      list.filter(entry => entry.remaining.length > 0).length * 10 +
      wordIssues(list).length * 2 +
      (roleplayDirectionIssue(
        list.map(entry => entry.scene),
        options.story
      )
        ? 1
        : 0);
    if (retry.length > 0 && score(retry) < score(checked)) {
      checked = retry;
    }
  }
  const brokeRules = checked.some(entry => entry.remaining.length > 0);
  parsed = checked.filter(entry => entry.remaining.length === 0).map(entry => entry.scene);
  const scenes = mergeRoleplaySceneOptions(parsed, fallback, options.story, 4, rejectedScenes);
  // Never an empty hand while the story goes on: the built-in scenes run out after a few cards
  // (every one played or turned down), so offer turned-down ones again before giving up.
  const looseFallback =
    scenes.length > 0 || fallback.length > 0
      ? fallback
      : templateRoleplayScenes(
          options.personaId,
          options.customPersona,
          options.story,
          bio.name,
          [],
          content,
          options.intimateMix
        );
  const next = stampFinaleScenes(scenes.length > 0 ? scenes : looseFallback, finale);
  if (next.length === 0) {
    throw new Error(
      raw
        ? 'The story writer’s answer came back cut off, and the built-in scenes for this story are used up. If the model runs in LM Studio, reload it with a larger context length (8192 or more), then roll again.'
        : 'No more built-in scenes for this story — turn the LLM on (Settings → LLM) to keep it going.'
    );
  }
  // Built-in cards filling places the LLM's didn't (no silent fallbacks): how many, and why.
  // Counted from the hand itself: the writer's cards the merge kept. Counted from what it wrote,
  // 4 written with 2 dropped as too close to earlier scenes (and 2 built-in in their place) read
  // as 0 built-in, and a writer's 6 hid a gap of up to 2.
  const written = new Set(parsed);
  const writerCards = scenes.filter(scene => written.has(scene)).length;
  const builtInCards = Math.max(0, next.length - writerCards);
  const repeated = writerCards < Math.min(parsed.length, next.length);
  return {
    scenes: clarifyRoleplaySceneBlurbs(next, isRoleplayAdultContent(content)),
    provider: writerCards > 0 ? 'llm' : 'template',
    ...(builtInCards
      ? {
          fallback: {
            cards: builtInCards,
            of: next.length,
            reason: unreadable
              ? LLM_FALLBACK_REASON_TEXT.unreadable
              : brokeRules
                ? 'cards it wrote broke the story’s rules and were dropped'
                : repeated
                  ? 'cards it wrote were too close to earlier or turned-down scenes and were dropped'
                  : 'it wrote fewer than four cards',
          },
        }
      : {}),
  };
}

export async function generateRoleplayPrompt(
  options: RoleplaySharedOptions
): Promise<ToolGenerateResult> {
  const { tone, content } = resolveRoleplayToneAndContent(options.tone, options.content);
  const allowGore = Boolean(options.allowGore);
  const bio = applyRoleplayCharacterName(
    options.bio ?? templateRoleplayBio(options.personaId, options.customPersona),
    options.characterName
  );
  const situation = options.situation;
  if (!situation?.title?.trim()) {
    throw new Error('Pick a scene before generating a still.');
  }
  const persona = resolveRoleplayPersonaPrompt(options.personaId, options.customPersona);
  const lookLock = bio.look.trim();
  const styleLine = promptStyleLine(content, allowGore);
  const hasReferenceImage = Boolean(options.hasReferenceImage);
  const isolatedSubject = hasReferenceImage && Boolean(options.isolatedSubject);
  const setting = resolveRoleplaySetting(options.setting, options.lockedLocation);
  const settingCue = formatRoleplaySettingCue({
    setting,
    hasReferenceImage,
    isolatedSubject,
    phase: 'prompt',
  });
  const wardrobeCue = formatRoleplayWardrobeCue({
    hasReferenceImage,
    phase: 'prompt',
    wardrobeLabel: options.wardrobeLabel,
    garmentDescription: options.garmentDescription,
    hasGarmentReference: options.hasGarmentReference,
  });
  const poseGuideCue = formatRoleplayPoseGuideCue({
    hasReferenceImage,
    phase: 'prompt',
  });

  // Sex rewrites/locks are for adult ratings only — a Clean "leans against a brick wall" beat
  // must not pick up a wall-sex recipe.
  const adult = isRoleplayAdultContent(content);
  const clarifiedBlurb = adult ? clarifyIntimateImageLanguage(situation.blurb) : situation.blurb;
  const adultStill = (prompt: string) => (adult ? reinforceIntimateStillPrompt(prompt) : prompt);
  // Rapid Edit keeps ~420 chars: a restated look and a rambling second take pushed the beat's pose
  // out of the trimmed prompt (live 2026-09-27: "leans against a brick wall" was the dropped line).
  const { maxChars } = getDetailLimits(options.detail, options.model);
  // Effects only where the story's own setup is fantasy or sci-fi (story-photographable.ts).
  const setup = storySetup(options, bio);
  const photographable = !storySetupIsFantastical(setup);
  const identityLine = hasReferenceImage
    ? `- Face, hair and body come from the reference image — do not describe them again. Use the name ${bio.name} once.`
    : `- The SAME character must appear (face, hair, body): ${lookLock}`;
  const write = (withContinuity: boolean) =>
    runSpecializedPrompt({
      model: options.model,
      detail: options.detail,
      toolInstructions: `You write a single image prompt for a roleplay still.
${toneLine(tone)}
${uncensoredAdultLine(content)}
${options.leadPeople ?? ''}
${contentLine(content, allowGore)}
${referenceLine(hasReferenceImage, isolatedSubject)}
${settingCue}
${wardrobeCue}
${poseGuideCue}
${adultStillGuard(content)}
${identityLine}
- Name (${bio.name}) can appear once; do not invent a new cast unless the beat requires one extra figure.
- Write ONE take of this beat — never a second version, alternates, or a list. At most ${maxChars} characters, 2–3 sentences.
${leadPronounLine(bio, roleplayLeadIsMan(bio, options))}
- Open with what ${bio.name} is doing and where (this beat's pose and place), then the clothes and the props; light last, briefly.${
        hasReferenceImage
          ? isolatedSubject
            ? "\n- This still is img2img from a subject cut-out on white: keep face/hair/body identity, replace clothing with this beat's outfit, fill the white with the beat's environment — do not leave a studio backdrop or the photo's clothes."
            : "\n- This still is img2img from the reference photo: keep face/hair/body identity only. Replace wardrobe with this beat's clothes. Change pose and especially the environment — do not keep the photo's background or outfit."
          : ''
      }
- If this is a first-look / establishing beat, make a character portrait in a fitting environment${
        isRoleplayAdultContent(content)
          ? ' that already matches the rating (skin, wardrobe state, sexual heat) — not a fully clothed yearbook photo'
          : ' — not a crowded plot'
      }.
${
  situation.kind === 'ending'
    ? '- This is the LAST still of the story. Resolve or fade out. Do not stage a cliffhanger that needs another frame.\n'
    : ''
}${photographable ? `${STORY_PHOTOGRAPHABLE_RULE}\n` : ''}- ${styleLine} No camera brand names, no quality-tag soup, no comic-book lettering.`,
      userMessage: [
        formatRoleplayBio(bio),
        formatRoleplayStoryDigest(options.story),
        formatRoleplayContinuityCue(options.story, situation, {
          withoutPreviousText: !withContinuity,
        }),
        `This beat: ${situation.title} — ${clarifiedBlurb}`,
        setting
          ? `Seeded setting: ${setting}. Put this still there.`
          : 'Keep continuity with the last chosen beats: same character, and the same setting/props unless this beat clearly moves.',
        options.extraHints?.trim() ? `Player notes: ${options.extraHints.trim()}` : '',
        options.avoidedTokensInstruction ?? '',
        'Write only the image prompt.',
      ]
        .filter(Boolean)
        .join('\n\n'),
      sanitizeInput: [persona, situation.title, options.extraHints, setting]
        .filter(Boolean)
        .join(' '),
      temperature: options.llm?.temperature ?? roleplayToneTemperature(tone),
      allowTemplateFallback: options.llm?.allowTemplateFallback,
      llmModel: options.llm?.llmModel,
      llmEnabled: options.llm?.llmEnabled,
      llmProvider: options.llm?.llmProvider,
      llmApiKey: options.llm?.llmApiKey,
      waitForSlotMs: ROLEPLAY_LLM_SLOT_WAIT_MS,
      templateFallback: () =>
        adultStill(
          templatePromptFallback(
            lookLock,
            clarifiedBlurb,
            tone,
            content,
            allowGore,
            setting,
            hasReferenceImage,
            options.wardrobeLabel || options.garmentDescription || options.hasGarmentReference
              ? undefined
              : storyLastOutfitPhrase(options.story)
          )
        ),
      preProcessPrompt: prompt => {
        const first = keepFirstStoryTake(prompt, bio.name);
        // Floating cups and glowing roots render as CGI on Rapid; drop what no camera could take.
        const take = photographable ? photographableStoryPrompt(first) : first;
        // The reference carries face and hair; a restated (often wrong) look overrides it on Rapid.
        return hasReferenceImage ? stripRestatedStoryLook(take) : take;
      },
      postProcessPrompt: adultStill,
      metadata: {
        tool: 'roleplay',
        personaId: options.personaId ?? null,
        tone,
        content,
        allowGore,
        hasReferenceImage,
        isolatedSubject,
        setting: setting || null,
        bioName: bio.name,
        sceneTitle: situation.title,
        sceneBlurb: situation.blurb,
      },
    });
  const first = await write(true);
  if (!storyStillCopiesPrevious(first.prompt, options.story, situation)) return first;
  // The rewrite quotes no earlier still, so its outfit rests on the queue's own clothing: clean and
  // PG-13 only (storyStillCopyRetries). Other ratings keep the reply; the page asks for a rewrite.
  if (!storyStillCopyRetries(content)) {
    console.info(
      `Story still writer: "${situation.title}" repeated the previous still; kept, not written again.`
    );
    return { ...first, metadata: { ...first.metadata, previousStillCopied: 'kept' } };
  }
  // A reply that hands back the previous still: write again without its text (0/8 copies, live
  // 2026-12-17). The page says so (previousStillCopied), and again if the second one copies too.
  const again = await write(false);
  const stillCopied = storyStillCopiesPrevious(again.prompt, options.story, situation);
  console.info(
    `Story still writer: "${situation.title}" repeated the previous still; written again${stillCopied ? ' — still close to it' : ''}.`
  );
  return {
    ...again,
    metadata: { ...again.metadata, previousStillCopied: stillCopied ? 'again' : 'rewritten' },
  };
}
