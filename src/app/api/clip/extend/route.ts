import { comfyOwnerOfRequest } from '@/lib/comfyui/file-owner-server';
import { apiError, apiJson } from '@/lib/api/response';
import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled } from '@/lib/auth/store';
import { jobViewerOf, jobVisibleTo } from '@/lib/auth/job-owner-server';
import {
  clipExtendJobOwner,
  getClipExtendJob,
  planClipExtend,
  startClipExtendJob,
  writeClipBeats,
  type ClipExtendInput,
} from '@/lib/clip/extend-server';
import { parseLlmRequestOptions } from '@/lib/llm/request-options';
import { llmForPictures } from '@/lib/adult/held-picture-llm-server';
import { normalizeSpokenLineTone } from '@/lib/video/ltx25-renderer';
import { VOICE_INPUT_REFUSED, voiceInputReadableBy } from '@/lib/cast/voice-input-access-server';
import { comfyReaderOf, refuseUnreadableComfyUrls } from '@/lib/comfyui/file-read-server';
import { detachedFromPage, stopsWithPage } from '@/lib/server/request-abort-server';

export const runtime = 'nodejs';

const text = (value: unknown, max: number) =>
  typeof value === 'string' ? value.trim().slice(0, max) : '';

/** GET ?jobId= → { job }: how far a "Make it 30 s" job is (the asker's own; an admin: any). */
export async function GET(request: Request) {
  const viewer = jobViewerOf(request);
  if (viewer instanceof Response) return viewer;
  const jobId = new URL(request.url).searchParams.get('jobId')?.trim();
  const owner = jobId ? clipExtendJobOwner(jobId) : undefined;
  const job =
    jobId && owner !== undefined && jobVisibleTo(owner, viewer) ? getClipExtendJob(jobId) : null;
  return job ? apiJson({ job }) : apiError('Extension job not found.', 404);
}

/**
 * POST { clipUrl, clipPromptId?, scene, setting?, heat?, targetSec? | extendBySec?, direction?, beats?, comfyUrl?,
 * …llm } → { job }; with `plan: true` → { plan: { total, beats, partSec } } and nothing rendered.
 * With `writeBeats: n` (M11 T2) → { beats }: n beats from the scene and direction, no clip needed
 * (the Animate sheet, before the first clip exists).
 */
async function handlePost(request: Request) {
  const user = isAuthEnabled() ? resolveRequestUser(request) : null;
  if (isAuthEnabled() && !user?.enabled) return apiError('Authentication required.', 401);
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return apiError('Invalid JSON body.', 400);
  }
  const beatCount = Number(body.writeBeats);
  if (Number.isInteger(beatCount) && beatCount > 0) {
    try {
      return apiJson({
        beats: await writeClipBeats({
          scene: text(body.scene, 600) || 'The shot carries on.',
          setting: text(body.setting, 200) || undefined,
          count: Math.min(8, beatCount),
          heat: ['flirty', 'sensual', 'explicit'].includes(String(body.heat))
            ? (body.heat as 'flirty' | 'sensual' | 'explicit')
            : 'clean',
          direction: text(body.direction, 300) || undefined,
          whole: text(body.whole, 600) || undefined,
          llm: parseLlmRequestOptions(body as Parameters<typeof parseLlmRequestOptions>[0]),
        }),
      });
    } catch (error) {
      return apiError(error instanceof Error ? error.message : 'Could not write the beats.', 502);
    }
  }
  const clipUrl = text(body.clipUrl, 2000);
  if (!clipUrl) return apiError('clipUrl is required.', 400);
  const target = Number(body.targetSec);
  const input: ClipExtendInput = {
    clipUrl,
    clipPromptId: text(body.clipPromptId, 80) || undefined,
    scene: text(body.scene, 600) || 'The shot carries on.',
    setting: text(body.setting, 200) || undefined,
    heat: ['flirty', 'sensual', 'explicit'].includes(String(body.heat))
      ? (body.heat as 'flirty' | 'sensual' | 'explicit')
      : 'clean',
    targetSec: Number.isFinite(target) && target >= 10 && target <= 60 ? target : undefined,
    extendBySec:
      Number.isFinite(Number(body.extendBySec)) &&
      Number(body.extendBySec) >= 2 &&
      Number(body.extendBySec) <= 30
        ? Number(body.extendBySec)
        : undefined,
    comfyUrl: text(body.comfyUrl, 300) || undefined,
    requestOrigin: new URL(request.url).origin,
    userId: user?.id ?? null,
    direction: text(body.direction, 300) || undefined,
    // In place: '' is a part to write (M11).
    beats: Array.isArray(body.beats)
      ? body.beats
          .slice(0, 8)
          .map(beat => (typeof beat === 'string' ? beat.trim().slice(0, 240) : ''))
      : undefined,
    // Each part's length in seconds (0 = the engine's own); a shorter part is trimmed (M11 T2).
    partSeconds: Array.isArray(body.partSeconds)
      ? body.partSeconds
          .slice(0, 8)
          .map(sec => (typeof sec === 'number' && sec >= 1 && sec <= 30 ? sec : 0))
      : undefined,
    // The Cast's pictures for H3's reference model (M11): app or ComfyUI URLs, at most four.
    references: Array.isArray(body.references)
      ? body.references.slice(0, 4).flatMap(entry =>
          entry && typeof entry === 'object' && text((entry as { url?: unknown }).url, 2000)
            ? [
                {
                  url: text((entry as { url?: unknown }).url, 2000),
                  shows: text((entry as { shows?: unknown }).shows, 120) || 'her',
                },
              ]
            : []
        )
      : undefined,
    look: text(body.look, 600) || undefined,
    // A ComfyUI input filename (the Cast's voice clip): no path, no URL.
    voiceClip: /^[\w.-]{1,200}$/.test(text(body.voiceClip, 200))
      ? text(body.voiceClip, 200)
      : undefined,
    // What that voice clip says (kept with the voice): H3 is told never to say it.
    voiceClipWords: text(body.voiceClipWords, 300) || undefined,
    voiceSample: /^[\w.-]{1,200}$/.test(text(body.voiceSample, 200))
      ? text(body.voiceSample, 200)
      : undefined,
    lines: Array.isArray(body.lines)
      ? body.lines
          .slice(0, 8)
          .map(line => (typeof line === 'string' ? line.trim().slice(0, 120) : ''))
      : undefined,
    tones: Array.isArray(body.tones)
      ? body.tones.slice(0, 8).map(tone => normalizeSpokenLineTone(tone) ?? '')
      : undefined,
    lead: body.lead === 'man' ? 'man' : 'woman',
    speakers: Array.isArray(body.speakers)
      ? body.speakers
          .slice(0, 8)
          .map(who =>
            who === 'partner' ? ('partner' as const) : who === 'lead' ? ('lead' as const) : ''
          )
      : undefined,
    partner: body.partner === 'man' || body.partner === 'woman' ? body.partner : undefined,
    partnerVoiceClip: /^[\w.-]{1,200}$/.test(text(body.partnerVoiceClip, 200))
      ? text(body.partnerVoiceClip, 200)
      : undefined,
    partnerVoiceClipWords: text(body.partnerVoiceClipWords, 300) || undefined,
    llm: parseLlmRequestOptions(body as Parameters<typeof parseLlmRequestOptions>[0]),
  };
  // A clip held for the adult check: its frames go to the server's own LLM only
  // (held-picture-llm-server.ts).
  input.llm = llmForPictures(
    input.llm,
    [
      clipUrl,
      input.clipPromptId ? { promptId: input.clipPromptId } : null,
      ...(input.references ?? []).map(reference => reference.url),
    ],
    user?.id ?? null
  );
  // A clip or reference this account may not have is not there (file-read-server.ts): refused
  // before any work.
  const unreadable = await refuseUnreadableComfyUrls(comfyReaderOf(request), [
    clipUrl,
    ...(input.references ?? []).map(reference => reference.url),
  ]);
  if (unreadable) return unreadable;
  // So is a voice named by its ComfyUI input name.
  for (const name of [input.voiceClip, input.voiceSample, input.partnerVoiceClip]) {
    if (name && !(await voiceInputReadableBy(comfyReaderOf(request), name, input.comfyUrl))) {
      return apiError(VOICE_INPUT_REFUSED, 404);
    }
  }
  if (body.plan === true) {
    try {
      return apiJson({ plan: await planClipExtend(input) });
    } catch (error) {
      return apiError(
        error instanceof Error ? error.message : 'Could not plan the extension.',
        502
      );
    }
  }
  // The render job outlives this reply: it is not stopped when the page goes (it has its own cancel).
  const comfyOwner = comfyOwnerOfRequest(request);
  return apiJson({ job: detachedFromPage(() => startClipExtendJob(input, comfyOwner)) });
}

/** The LLM call stops when the page goes away (issue #142). */
export const POST = stopsWithPage(handlePost);
