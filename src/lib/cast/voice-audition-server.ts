/**
 * Server: render one voice audition — the Cast's picture, introducing themselves in a given kind
 * of voice, on LTX-2.5 with sound (cast-voice.ts CAST_VOICE_AUDITIONS). Returns the MP4's ComfyUI
 * view URL; "Use this voice" then keeps a sample of it.
 */

import { castVoiceAuditionPrompt } from './voice';
import { uploadComfyInputContent, type UploadedFile } from '../comfyui/comfy-input-upload-server';
import {
  comfyBaseUrl,
  runComfyUtilityGraph,
  type ComfyImageRef,
} from '../comfyui/comfy-utility-graph-server';
import { linkToolOutput, type ToolOutputSource } from '../adult/tool-output-server';
import { buildLtx25TalkingClipGraph, LTX25_SPEECH_SAVE_NODE } from '../video/ltx25-renderer';

/** The plate as an input ComfyUI loads, and what it is: the address and the bytes read. */
async function stagePlate(input: {
  baseUrl: string;
  plateUrl: string;
  requestOrigin?: string;
  userId?: string | null;
}): Promise<{ image: string; plate: ToolOutputSource }> {
  const { fetchFilmShotBytes } = await import('../video/shot-fetch');
  const fetched = await fetchFilmShotBytes({
    url: input.plateUrl,
    requestOrigin: input.requestOrigin,
    userId: input.userId,
  });
  const { readFrom } = fetched;
  const plate = { url: input.plateUrl, bytes: new Uint8Array(fetched.buffer), readFrom };
  const uploaded = await uploadComfyInputContent({
    baseUrl: input.baseUrl,
    bytes: plate.bytes,
    filename: 'castcut-voice-audition.png',
    mimeType: fetched.contentType || 'image/png',
    // Before it is sent: one that can't be recorded never reaches ComfyUI.
    madeFrom: { link: (file: UploadedFile) => linkAudition(input.userId, plate, file) },
  });
  return {
    image: uploaded.subfolder ? `${uploaded.subfolder}/${uploaded.name}` : uploaded.name,
    plate,
  };
}

/** Held while the picture is (adult/tool-output-server.ts); not recorded: no audition. */
function linkAudition(
  userId: string | null | undefined,
  plate: ToolOutputSource,
  file: { filename: string; subfolder?: string; type?: string }
): void {
  try {
    linkToolOutput(userId, plate, [file]);
  } catch (error) {
    console.error('[cast-voice] an audition was not linked to its picture:', error);
    throw new Error(
      'The audition wasn’t kept: it couldn’t be recorded as made from its picture. Try again.',
      { cause: error }
    );
  }
}

export async function renderVoiceAudition(input: {
  plateUrl: string;
  name: string;
  lead: 'woman' | 'man';
  index: number;
  /** One of CAST_ACCENTS (cast/speech.ts); anything else is left out. */
  accent?: string;
  comfyUrl?: string;
  requestOrigin?: string;
  userId?: string | null;
  /** The request's signal: aborted, this run's prompt is taken off ComfyUI's queue. */
  signal?: AbortSignal;
}): Promise<string> {
  const baseUrl = comfyBaseUrl(input.comfyUrl);
  const { image, plate } = await stagePlate({ ...input, baseUrl });
  const graph = buildLtx25TalkingClipGraph({
    image,
    prompt: castVoiceAuditionPrompt(input),
    // A different voice per audition: the seed moves it as much as the words do.
    seed: 7100 + input.index * 977,
    prefix: 'Castcut-voice-audition',
  });
  const run = await runComfyUtilityGraph<ComfyImageRef>({
    baseUrl,
    label: 'voice-audition',
    timeoutMs: 240_000,
    signal: input.signal,
    prompt: graph,
    read: entry => {
      const out = (
        entry.outputs?.[LTX25_SPEECH_SAVE_NODE] as { images?: ComfyImageRef[] } | undefined
      )?.images?.[0];
      return out?.filename ? out : undefined;
    },
  });
  const clip = run.result;
  if (!clip) throw new Error('The audition finished without a clip — check the ComfyUI log.');
  linkAudition(input.userId, plate, clip);
  const params = new URLSearchParams({
    filename: clip.filename,
    subfolder: clip.subfolder ?? '',
    type: clip.type || 'output',
  });
  return `/api/comfyui/view?${params.toString()}`;
}
