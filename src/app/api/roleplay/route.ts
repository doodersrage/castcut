import {
  generateCastCharacter,
  generateRoleplayBio,
  generateRoleplayPrompt,
  generateRoleplayScenes,
  generateRoleplayStoryFacts,
} from '@/lib/specialized/roleplay-generator';
import { normalizeScenePoseSpec } from '@/lib/day/pose-guide';
import { resolveAvoidanceOptions } from '@/lib/prompt/avoidance-options';
import { normalizeSharedGenerationOptions } from '@/lib/specialized/normalize';
import { enrichGenerateResult } from '@/lib/queue/generation-diagnostics';
import {
  normalizeAvoidedRoleplayNames,
  parseRoleplayAllowGore,
  parseRoleplayBio,
  parseRoleplayScenes,
  resolveRoleplayLockedCharacterName,
  resolveRoleplayToneAndContent,
  MAX_ROLEPLAY_STORY_CONTEXT,
  ROLEPLAY_STORY_FACTS_MAX,
  type RoleplayBio,
  type RoleplayScene,
  type RoleplayStoryBeat,
} from '@/lib/story/roleplay';
import { apiError, apiJson, apiMethodNotAllowed, apiOptions } from '@/lib/api/response';
import { isNsfwGeneratorEnabledServer } from '@/lib/adult/nsfw-generator-env';
import { stopsWithPage } from '@/lib/server/request-abort-server';
import { castCharacterStoryBlock, normalizeCastCharacterDraft } from '@/lib/cast/character-profile';

export const runtime = 'nodejs';

type RoleplayAction = 'bio' | 'scenes' | 'prompt' | 'facts' | 'character';

type RoleplayRequestBody = {
  action?: RoleplayAction;
  model?: string;
  detail?: string;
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
  intimateMix?: string;
  hasReferenceImage?: boolean;
  isolatedSubject?: boolean;
  bio?: RoleplayBio;
  story?: RoleplayStoryBeat[];
  storyFacts?: unknown;
  rejectedScenes?: RoleplayScene[];
  situation?: RoleplayScene;
  avoidedTokens?: string[];
  avoidedTokensInstruction?: string;
  llmTemperature?: number;
  allowTemplateFallback?: boolean;
  llmModel?: string;
  llmVisionModel?: string;
  llmEnabled?: boolean;
  llmProvider?: string;
  llmApiKey?: string;
  wardrobeLabel?: string;
  garmentDescription?: string;
  hasGarmentReference?: boolean;
  leadSex?: unknown;
  leadDescriptor?: unknown;
  leadPeople?: unknown;
  /** Cast → Character, Suggest: what the Cast already has (capped by generateCastCharacter). */
  characterDraft?: unknown;
  /** The lead's Character, for the scenes writer only (Cast item 1). */
  leadCharacter?: unknown;
  /** false: the Cast has no bible, so Suggest asks for no personality. */
  askPersonality?: unknown;
};

/** The Cast lead's Sex trait, only one of the three Cast values. */
function parseLeadSex(value: unknown): 'woman' | 'man' | 'nonbinary' | undefined {
  return value === 'woman' || value === 'man' || value === 'nonbinary' ? value : undefined;
}

function parseAction(value: unknown): RoleplayAction {
  if (
    value === 'bio' ||
    value === 'scenes' ||
    value === 'prompt' ||
    value === 'facts' ||
    value === 'character'
  ) {
    return value;
  }
  return 'prompt';
}

function parseStory(raw: unknown): RoleplayStoryBeat[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw
    .map(entry => {
      if (!entry || typeof entry !== 'object') {
        return null;
      }
      const record = entry as Record<string, unknown>;
      const title = typeof record.title === 'string' ? record.title.trim() : '';
      const blurb = typeof record.blurb === 'string' ? record.blurb.trim() : title;
      const id = typeof record.id === 'string' ? record.id.trim() : title;
      const at =
        typeof record.at === 'number' && Number.isFinite(record.at) ? record.at : Date.now();
      if (!title) {
        return null;
      }
      const stillBrief =
        typeof record.stillBrief === 'string' ? record.stillBrief.trim().slice(0, 400) : '';
      const pose = normalizeScenePoseSpec(record.pose);
      return {
        id: id || title,
        title,
        blurb,
        at,
        ...(stillBrief ? { stillBrief } : {}),
        ...(pose ? { pose } : {}),
      };
    })
    .filter((entry): entry is RoleplayStoryBeat => Boolean(entry))
    .slice(-MAX_ROLEPLAY_STORY_CONTEXT);
}

export async function GET() {
  return apiMethodNotAllowed(['POST'], '/api/roleplay');
}

async function handlePost(request: Request) {
  try {
    const body = (await request.json()) as RoleplayRequestBody;
    const action = parseAction(body.action);
    const shared = normalizeSharedGenerationOptions(body);
    const avoidance = resolveAvoidanceOptions(body);
    const adultEnabled = isNsfwGeneratorEnabledServer();
    const { tone, content } = resolveRoleplayToneAndContent(body.tone, body.content, {
      adultEnabled,
    });
    const common = {
      ...shared,
      ...avoidance,
      personaId: body.personaId?.trim(),
      customPersona: body.customPersona?.trim(),
      characterName: resolveRoleplayLockedCharacterName(body.characterName),
      avoidCharacterNames: normalizeAvoidedRoleplayNames(body.avoidCharacterNames ?? []),
      extraHints: body.extraHints?.trim(),
      setting: body.setting?.trim() || body.lockedLocation?.trim(),
      lockedLocation: body.lockedLocation?.trim(),
      tone,
      content,
      allowGore: parseRoleplayAllowGore(body.allowGore),
      intimateMix: typeof body.intimateMix === 'string' ? body.intimateMix.trim() : undefined,
      hasReferenceImage: body.hasReferenceImage === true,
      isolatedSubject: body.hasReferenceImage === true && body.isolatedSubject === true,
      wardrobeLabel: body.wardrobeLabel?.trim(),
      garmentDescription: body.garmentDescription?.trim(),
      hasGarmentReference: body.hasGarmentReference === true,
      leadSex: parseLeadSex(body.leadSex),
      leadDescriptor:
        typeof body.leadDescriptor === 'string'
          ? body.leadDescriptor.trim().slice(0, 300) || undefined
          : undefined,
      leadPeople:
        typeof body.leadPeople === 'string'
          ? body.leadPeople.replace(/\s+/g, ' ').trim().slice(0, 600) || undefined
          : undefined,
      bio: body.bio ? parseRoleplayBio(body.bio) : undefined,
      story: parseStory(body.story),
      // The story's facts section (Story item 5), read only by the scene and facts writers.
      storyFacts:
        typeof body.storyFacts === 'string'
          ? body.storyFacts.trim().slice(0, ROLEPLAY_STORY_FACTS_MAX) || undefined
          : undefined,
      rejectedScenes: parseRoleplayScenes(body.rejectedScenes),
    };

    if (action === 'bio') {
      const result = await generateRoleplayBio(common);
      return apiJson(result);
    }

    if (action === 'character') {
      const result = await generateCastCharacter({
        ...common,
        characterDraft: normalizeCastCharacterDraft(body.characterDraft),
        askPersonality: body.askPersonality !== false,
      });
      return apiJson(result);
    }

    if (action === 'facts') {
      const facts = await generateRoleplayStoryFacts({
        ...common,
        previousFacts: common.storyFacts,
      });
      return apiJson({ facts });
    }

    if (action === 'scenes') {
      // The lead's Character goes to the scenes writer only: not the still prompt or the facts.
      const leadCharacter = castCharacterStoryBlock(body.leadCharacter);
      const result = await generateRoleplayScenes({
        ...common,
        ...(leadCharacter ? { leadCharacter } : {}),
      });
      return apiJson(result);
    }

    const situation = body.situation ? parseRoleplayScenes([body.situation])[0] : undefined;
    const result = await generateRoleplayPrompt({ ...common, situation });
    return apiJson(
      enrichGenerateResult(
        result,
        [common.extraHints, common.setting, situation?.title].filter(Boolean).join(' ')
      )
    );
  } catch (error) {
    return apiError(error instanceof Error ? error.message : 'Roleplay generation failed.', 500);
  }
}

export function OPTIONS() {
  return apiOptions();
}

/** The LLM call stops when the page goes away (issue #142). */
export const POST = stopsWithPage(handlePost);
