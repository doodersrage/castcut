/**
 * Server: read a line — the voice engine in a kept voice when it's running, else LTX-2.5
 * audio-only (film-narration.ts) — and its view URL. A line said in a scene (Cut's read lines)
 * is acted and sounds like the scene (scene-line-sound.ts), and comes back with its length;
 * narration over a shot stays a voice-over.
 */

import { renderSeed } from '../comfyui/test-seed';
import { uploadComfyInputContent } from '../comfyui/comfy-input-upload-server';
import {
  checkComfyNode,
  comfyBaseUrl,
  comfyNodeAbsentReason,
  runComfyUtilityGraph,
  type ComfyImageRef,
} from '../comfyui/comfy-utility-graph-server';
import { sceneLineSound } from '../audio/scene-line-sound';
import {
  assertReadRecorded,
  LineNotRecordedError,
  madeFromSound,
} from '../audio/sound-source-server';
import {
  forgetVoiceEngineHealth,
  readLineWithVoiceEngine,
  voiceEngineReady,
} from '../audio/voice-engine-server';
import {
  freeComfyAndSettle,
  freeComfyWhenIdle,
  isGpuMemoryError,
} from '../server/heavy-graph-server';
import {
  buildNarrationGraph,
  NARRATION_REQUIRED_NODES,
  NARRATION_SAVE_NODE,
  lineSoundsCut,
  normalizeNarration,
} from './narration';

/**
 * Read in front of a scene line's delivery: an actor talking to someone, not a narrator — chosen
 * by ear over the delivery alone, which still sounded like an audiobook (2026-11-07).
 */
export const SCENE_LINE_FRAME =
  'An actor in a TV drama, speaking naturally to someone in the room, not narrating or reading aloud: ';

/** How a scene line is said, framed as acting (a delivery, or natural conversation). */
export function sceneLineInstruct(delivery: string | undefined): string {
  return `${SCENE_LINE_FRAME}${delivery?.trim() || 'natural and conversational'}`;
}

/**
 * Why an engine-only read gave nothing (#366): "not running" only when the engine wasn't up;
 * when it ran and failed, what it said — a user sent to start a running engine was misled.
 */
export function voiceEngineFailure(
  engineReached: boolean,
  error: unknown,
  /** Why it wasn't up (voice-engine-install.ts voiceEngineAbsentReason). */
  absent = 'The voice engine is not running.'
): string {
  if (!engineReached) return absent;
  const said = (error instanceof Error ? error.message : typeof error === 'string' ? error : '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.+$/, '');
  if (!said) return 'The voice engine failed to read the line.';
  // Already in the app's words (voice-engine-server.ts): passed on as said, not wrapped again.
  if (/^(The voice engine|That voice sample)\b/.test(said)) return `${said}.`;
  return `The voice engine failed: ${said}.`;
}

/** The run this line is read for was stopped while it waited: no clip is queued for it. */
export class ReadStoppedError extends Error {
  constructor() {
    super('The run was stopped.');
    this.name = 'ReadStoppedError';
  }
}

export async function renderNarration(input: {
  line: string;
  speaker?: 'woman' | 'man';
  voiceSample?: string;
  /** The sample is Cut's base voice: without the voice engine, read on the seed alone. */
  voiceBase?: boolean;
  /** How the line is said (line-delivery.ts). */
  delivery?: string;
  /** A line said in a scene (Cut's read lines): acted, with the scene's sound. */
  inScene?: boolean;
  /** One speaker's lines on one seed sound like one person (a new seed is a new voice). */
  seed?: number;
  /** Only the voice engine's read (a talking clip's voice anchor): no LTX fallback. */
  engineOnly?: boolean;
  /** Read as acting (sceneLineInstruct) without the scene's sound — a talking clip's anchor. */
  acted?: boolean;
  comfyUrl?: string;
  /** The request's signal: aborted, this run's prompt is taken off ComfyUI's queue. */
  signal?: AbortSignal;
  /**
   * A server run's read: was the run stopped? With it, a full card waits for ComfyUI's jobs before
   * the second try (freeComfyWhenIdle) and throws ReadStoppedError once it was. Unset (the page's
   * own route): no wait.
   */
  runStopped?: () => boolean;
}): Promise<{ url: string; seconds?: number; cutShort?: boolean }> {
  const line = normalizeNarration(input.line);
  if (!line) throw new Error('Write the narration line first.');
  const baseUrl = comfyBaseUrl(input.comfyUrl);
  const delivery =
    input.inScene || input.acted ? sceneLineInstruct(input.delivery) : input.delivery;
  // A kept voice: the voice engine reads in it when it's running (seconds a line, voice-engine-
  // server.ts) — else LTX, as below.
  // It exits when idle: a line that meets it going is tried once more after it's started again.
  // Whether the engine was up for a read, and what its last failed read said (#366): with
  // engineOnly, "not running" only when it wasn't — else what went wrong.
  let engineReached = false;
  let engineError: unknown;
  for (let attempt = 0; attempt < 2 && input.voiceSample && (await voiceEngineReady()); attempt++) {
    engineReached = true;
    try {
      const readOnce = (seed: number | undefined) =>
        readLineWithVoiceEngine({
          line,
          voiceSample: input.voiceSample!,
          ...(seed !== undefined ? { seed } : {}),
          ...(delivery ? { delivery } : {}),
          ...(input.inScene ? { shape: sceneLineSound } : {}),
          baseUrl,
        });
      let read = await readOnce(input.seed);
      // Too short for its words: read once more on another seed; the longer read is kept, and a
      // line still cut short is said so (Cut lists it to listen to).
      if (lineSoundsCut(line, read.lineSeconds)) {
        const again = await readOnce((input.seed ?? 0) + 7919).catch(() => null);
        if (again && (again.lineSeconds ?? 0) > (read.lineSeconds ?? 0)) read = again;
      }
      return {
        url: read.url,
        ...(read.lineSeconds ? { seconds: read.lineSeconds } : {}),
        ...(lineSoundsCut(line, read.lineSeconds) ? { cutShort: true } : {}),
      };
    } catch (error) {
      // Read, but not kept: another read would not be either.
      if (error instanceof LineNotRecordedError) throw error;
      engineError = error;
      forgetVoiceEngineHealth();
      console.warn('[narration] voice engine failed:', error);
      // No graphics memory left: ComfyUI can keep the last picture's model loaded, and a second try
      // straight away meets the same full card. Freed only while ComfyUI has no jobs
      // (free-server.ts); with one running, a server run waits for it, and a page's read is tried
      // again as before.
      const said = error instanceof Error ? error.message : String(error);
      if (attempt === 0 && isGpuMemoryError(said) && !input.signal?.aborted) {
        if (!input.runStopped) await freeComfyAndSettle(input.comfyUrl);
        else if ((await freeComfyWhenIdle(baseUrl, input.runStopped)) === 'stopped') {
          throw new ReadStoppedError();
        }
      }
    }
  }
  if (input.engineOnly) {
    const absent = engineReached
      ? undefined
      : (await import('../audio/voice-engine-install')).voiceEngineAbsentReason();
    throw new Error(voiceEngineFailure(engineReached, engineError, absent));
  }
  const voiceSample = input.voiceBase ? undefined : input.voiceSample;
  for (const node of NARRATION_REQUIRED_NODES) {
    const check = await checkComfyNode(baseUrl, [node]);
    if (check.state !== 'found') {
      throw new Error(
        comfyNodeAbsentReason(
          check,
          'the narration nodes',
          'Narration needs the ComfyUI-LTXVideo nodes (LTXV Audio Only) — update that node pack.'
        )
      );
    }
  }
  const run = await runComfyUtilityGraph<ComfyImageRef>({
    baseUrl,
    label: 'film-narration',
    timeoutMs: 180_000,
    signal: input.signal,
    prompt: buildNarrationGraph({
      line,
      speaker: input.speaker === 'man' ? 'man' : 'woman',
      seed: input.seed ?? renderSeed('narration'),
      ...(input.delivery ? { delivery: input.delivery } : {}),
      prefix: 'audio/Castcut-narration',
      ...(voiceSample ? { voiceSample } : {}),
    }),
    read: entry => {
      const out = (entry.outputs?.[NARRATION_SAVE_NODE] as { audio?: ComfyImageRef[] } | undefined)
        ?.audio?.[0];
      return out?.filename ? out : undefined;
    },
  });
  const track = run.result;
  if (!track) throw new Error('The narration finished without audio — check the ComfyUI log.');
  if (voiceSample) {
    await assertReadRecorded({ filename: voiceSample, subfolder: '', type: 'input' }, track);
  }
  const params = new URLSearchParams({
    filename: track.filename,
    subfolder: track.subfolder ?? '',
    type: track.type || 'output',
  });
  if (input.inScene) {
    // LTX's read, given the scene's sound too and kept beside the engine's lines.
    const response = await fetch(`${baseUrl}/view?${params.toString()}`);
    if (response.ok) {
      const said = new Uint8Array(await response.arrayBuffer());
      const shaped = await sceneLineSound(said);
      const uploaded = await uploadComfyInputContent({
        baseUrl,
        bytes: shaped.bytes,
        filename: 'castcut-line.wav',
        mimeType: 'audio/wav',
        madeFrom: await madeFromSound(track, said),
        keepCopy: true,
      });
      const view = new URLSearchParams({
        filename: uploaded.name,
        subfolder: uploaded.subfolder,
        type: uploaded.type || 'input',
      });
      return {
        url: `/api/comfyui/view?${view.toString()}`,
        ...(shaped.seconds ? { seconds: shaped.seconds } : {}),
      };
    }
  }
  return { url: `/api/comfyui/view?${params.toString()}` };
}
