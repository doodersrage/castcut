import { resolveVisionModel } from '@/lib/vision/model-auto';
import {
  chatCompletion,
  allowTemplateFallback,
  isLlmEnabled,
  visionCompletion,
} from '../llm/client';
import { getComfyModelDefinition } from '../comfy-models/client';
import { isWanLightningModel } from '../workflow/model-sampling-patch';
import { isWanRapidAioModel } from '../model/denoise-defaults';
import {
  resolveRequestLlmEnabled,
  resolveRequestLlmEndpoint,
  type LlmRequestOptions,
} from '../llm/request-options';
import { stripPromptArtifacts } from '../prompt/cleanup';
import { stripStillPromptForClip } from '../clip/prompt-from-still';

export type VideoPromptRequest = {
  subject: string;
  motion?: string;
  camera?: string;
  durationSec?: number;
  style?: string;
  model?: string;
  /** Force template composition even when LLM is enabled. */
  preferTemplate?: boolean;
  /**
   * The clip starts on a still (image-to-video): write one continuous shot that moves on from
   * that frame, not a description of a new picture.
   */
  fromStill?: boolean;
};

function isWanCfg1DistilledModel(model?: string): boolean {
  return isWanLightningModel(model) || isWanRapidAioModel(model);
}

export function buildVideoPrompt(request: VideoPromptRequest): string {
  const subject = stripStillPromptForClip(request.subject);
  const motion = stripStillPromptForClip(request.motion);
  const camera = request.camera?.trim();
  const style = request.style?.trim();
  const duration =
    typeof request.durationSec === 'number' && request.durationSec > 0
      ? `${request.durationSec}s clip`
      : 'short clip';
  const distilled = isWanCfg1DistilledModel(request.model);
  const lightning = isWanLightningModel(request.model);

  const parts = [
    `${duration}.`,
    subject ? `Subject/action: ${subject}.` : '',
    motion ? `Motion: ${motion}.` : '',
    camera
      ? `Camera: ${camera}.`
      : distilled
        ? 'Camera: one gentle continuous move, stable framing.'
        : 'Camera: stable cinematic framing with gentle movement.',
    style ? `Look: ${style}.` : '',
    distilled
      ? lightning
        ? 'Single clear subject, one continuous action — keep the shot simple for 4-step Lightning.'
        : 'Single clear subject, one continuous action — keep the shot simple for Rapid AIO (CFG 1).'
      : '',
    'Maintain temporal continuity; avoid flicker, morphing faces, and abrupt scene cuts.',
    'Keep a stable limb count and coherent hands; do not invent extra arms, legs, people, or props mid-clip.',
  ];
  return parts.filter(Boolean).join(' ');
}

/**
 * Writer rules for a clip that starts on a still. Live 2026-12-17 (Story, MiniMax-H3): the
 * writer joined two poses with "then cuts to…" and H3 cut to a new picture mid-clip; and most of
 * each prompt described looks (freckles, clothes) plus "stands steady… anatomy consistent, props
 * steady", leaving one small action for 4 s, so arms and fingers stayed locked in the still's pose.
 */
export const FROM_STILL_WRITER_RULES = [
  'The clip starts on the given still as its first frame: same place, same people, same clothes. Write ONE continuous shot in that place.',
  'Never write a cut, a "then cuts to", a second setting, or a different starting pose — the first frame already shows how everyone stands.',
  'Spend most of the words on movement: what the arms, hands, head and body do across the clip, in order, with natural follow-through (a hand lifts, fingers close, she shifts her weight, looks over).',
  'Keep looks to a few words; do not describe freckles, skin or outfit details at length.',
  'Do not call the person still, steady, frozen or holding a pose; only the camera may be steady.',
  'Keep the framing of the first frame: never zoom, push in, or cut to a close-up of a face or hands.',
];

/**
 * Camera for a clip from a still. "Gentle movement" read as a push-in: Story's H3 clips zoomed
 * from the full figure to a face or hands mid-clip (live 2026-12-17), as Day's did before its
 * locked-off template (buildStillClipPrompt, A/B 2026-10-04).
 */
export const FROM_STILL_CAMERA =
  'Camera: locked-off tripod shot, framing stays as the first frame — no zoom, push-in, orbit or close-up';

/**
 * The picker's labels carry a note for the player ("(fast)", "(best motion, sound)") that reads as
 * a direction to the writer: these engines are named without it.
 */
const WRITER_MODEL_NAMES: Readonly<Record<string, string>> = {
  'ltx-video-2.5': 'LTX-2.5',
  'minimax-h3': 'MiniMax-H3',
};

export function buildVideoLlmSystemPrompt(model?: string, fromStill = false): string {
  const def = model ? getComfyModelDefinition(model) : null;
  const label = (def && WRITER_MODEL_NAMES[def.id]) ?? def?.label ?? 'video diffusion';
  const distilled = isWanCfg1DistilledModel(model);
  const lightning = isWanLightningModel(model);
  return [
    `You write concise prompts for ${label} text-to-video / image-to-video.`,
    distilled
      ? lightning
        ? 'Optimize for 4-step CFG-1 Lightning: one subject, one continuous motion, simple camera language, minimal competing details.'
        : 'Optimize for Phr00t Rapid AIO (CFG-1, short steps): one subject, one continuous motion, simple camera language, minimal competing details.'
      : 'Emphasize subject action, camera language, motion continuity, and lighting.',
    'Avoid flicker, morphing faces, identity drift, and abrupt cuts.',
    fromStill
      ? 'Consistent limb count and coherent hands/fingers, no duplicate subjects, no suddenly appearing or disappearing props.'
      : 'Keep anatomy stable across frames: consistent limb count, coherent hands/fingers, no duplicate subjects, no suddenly appearing or disappearing props.',
    distilled
      ? 'Do not write multi-subject or highly intricate choreography — CFG-1 drafts collapse under clutter.'
      : '',
    ...(fromStill ? FROM_STILL_WRITER_RULES : []),
    'Return only the prompt text — no markdown, titles, or commentary.',
    distilled
      ? 'Keep the prompt under ~55 words.'
      : 'Keep the prompt under ~80 words unless the subject description needs more.',
  ]
    .filter(Boolean)
    .join(' ');
}

function buildVideoLlmUserPrompt(request: VideoPromptRequest): string {
  const motion = stripStillPromptForClip(request.motion);
  const lines = [
    `Subject/action: ${stripStillPromptForClip(request.subject)}`,
    motion ? `Motion: ${motion}` : '',
    request.camera?.trim()
      ? `Camera: ${request.camera.trim()}`
      : request.fromStill
        ? FROM_STILL_CAMERA
        : 'Camera: stable cinematic framing with gentle movement',
    request.style?.trim() ? `Look/style: ${request.style.trim()}` : '',
    typeof request.durationSec === 'number' && request.durationSec > 0
      ? `Duration target: ${request.durationSec}s`
      : '',
  ];
  return lines.filter(Boolean).join('\n');
}

/**
 * LLM-backed video prompt with template fallback when LLM is disabled or fails
 * (and template fallback is allowed).
 */
export async function generateVideoPrompt(request: VideoPromptRequest): Promise<{
  prompt: string;
  method: 'llm' | 'template';
}> {
  const template = buildVideoPrompt(request);
  if (request.preferTemplate || !isLlmEnabled()) {
    return { prompt: template, method: 'template' };
  }

  try {
    const content = await chatCompletion({
      messages: [
        {
          role: 'system',
          content: buildVideoLlmSystemPrompt(request.model, request.fromStill === true),
        },
        { role: 'user', content: buildVideoLlmUserPrompt(request) },
      ],
      maxTokens: 320,
      temperature: 0.7,
      usageContext: { route: 'video-prompt' },
    });
    const trimmed = content.trim();
    if (!trimmed) {
      throw new Error('Empty LLM response.');
    }
    return { prompt: trimmed, method: 'llm' };
  } catch (error) {
    if (allowTemplateFallback()) {
      return { prompt: template, method: 'template' };
    }
    throw error;
  }
}

export type VideoInitScan = {
  subject: string;
  motion: string;
};

const VIDEO_SCAN_SUBJECT_MAX = 600;
const VIDEO_SCAN_MOTION_MAX = 400;

function clipScanField(value: string, max: number): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, max);
}

function extractJsonObject(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const raw = (fenced?.[1] ?? trimmed).trim();
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1)) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Parse a vision reply into Video subject + motion fields. */
export function parseVideoInitScan(raw: string): VideoInitScan {
  const cleaned = stripPromptArtifacts(raw).trim();
  const json = extractJsonObject(cleaned);
  const fromJsonSubject =
    typeof json?.subject === 'string'
      ? json.subject
      : typeof json?.action === 'string'
        ? json.action
        : '';
  const fromJsonMotion =
    typeof json?.motion === 'string'
      ? json.motion
      : typeof json?.camera === 'string'
        ? json.camera
        : '';
  if (fromJsonSubject.trim()) {
    return {
      subject: clipScanField(fromJsonSubject, VIDEO_SCAN_SUBJECT_MAX),
      motion:
        clipScanField(fromJsonMotion, VIDEO_SCAN_MOTION_MAX) ||
        'Gentle continuous motion that continues this freeze-frame, stable camera.',
    };
  }
  const prose = cleaned.replace(/^```(?:json)?\s*|\s*```$/g, '').trim();
  const sentenceSplit = prose.match(/^(.+?[.!?])\s+([\s\S]+)$/);
  if (sentenceSplit?.[1] && sentenceSplit[2]) {
    return {
      subject: clipScanField(sentenceSplit[1], VIDEO_SCAN_SUBJECT_MAX),
      motion: clipScanField(sentenceSplit[2], VIDEO_SCAN_MOTION_MAX),
    };
  }
  return {
    subject: clipScanField(prose, VIDEO_SCAN_SUBJECT_MAX) || 'the subject in the first frame',
    motion: 'Gentle continuous motion that continues this freeze-frame, stable camera.',
  };
}

export async function scanVideoInitFrame(options: {
  imageDataUrl: string;
  camera?: string;
  style?: string;
  extraHints?: string;
  llm?: LlmRequestOptions;
}): Promise<VideoInitScan> {
  const hosted = Boolean(options.llm?.llmProvider && options.llm.llmProvider !== 'server');
  if (!resolveRequestLlmEnabled(options.llm)) {
    throw new Error(
      hosted
        ? 'Vision scan needs a hosted vision model. Pick one under Settings → LLM and paste your API key.'
        : 'Vision scan needs a vision-capable LLM. Set LLM_ENABLED=true and configure LLM_VISION_MODEL.'
    );
  }
  const visionModel = await resolveVisionModel(options.llm);
  if (!visionModel) {
    throw new Error(
      hosted
        ? 'Pick a session vision model under Settings → LLM to scan this still.'
        : 'No vision model found on the LLM server. Pull one (e.g. qwen2.5vl or gemma3) or set LLM_VISION_MODEL in .env.local and restart.'
    );
  }

  const content = await visionCompletion({
    systemPrompt: `You read a still that will be the first frame of an image-to-video clip.
Return ONLY JSON: {"subject":"","motion":""}
- subject: one or two sentences of who/what is visible — pose, clothes, setting. Do not invent unseen people or places.
- motion: one sentence of plausible continuing action and a simple camera move that could start from this freeze-frame. Not a new scene.
- No markdown, no commentary.`,
    textPrompt: [
      'This still is the I2V first frame. Fill subject and motion for a video prompt.',
      options.camera?.trim() ? `Camera preference: ${options.camera.trim()}` : '',
      options.style?.trim() ? `Look/style: ${options.style.trim()}` : '',
      options.extraHints?.trim() ? `Player notes: ${options.extraHints.trim()}` : '',
    ]
      .filter(Boolean)
      .join('\n'),
    imageDataUrl: options.imageDataUrl,
    maxTokens: 280,
    temperature: 0.35,
    model: visionModel,
    endpoint: resolveRequestLlmEndpoint(options.llm),
    usageContext: { route: 'video-prompt-scan' },
  });

  const scanned = parseVideoInitScan(content);
  if (!scanned.subject.trim()) {
    throw new Error('Vision scan returned an empty subject. Try a clearer still.');
  }
  return scanned;
}
