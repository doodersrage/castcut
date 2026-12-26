import 'server-only';

/**
 * Fetch engine output bytes in-process (ComfyUI / Diffusers / cloud).
 * Shared by gallery media persist and archive jobs.
 */

import { getComfyUiBaseUrl } from '../comfyui/client';
import { stripEmptyComfyUiRuntime } from '../comfyui/config';
import {
  assertEngineFileServable,
  readComfyFileFor,
  type ComfyReader,
} from '../comfyui/file-read-server';
import { askComfy } from '../comfyui/source-reads-server';
import { lastModifiedMs } from '../gallery/adult-seal-server';
import { engineFileType } from './engine-view-type';
import {
  assertEngineFileOwned,
  engineFileUntraced,
  engineJobIdOfFilename,
  engineJobIdOfPromptId,
  isOwnedEngineId,
} from './engine-file-owner-server';

export type FetchedEngineBuffer = { buffer: Buffer; contentType: string };

export async function fetchEngineOutputBuffer(asked: {
  engineId?: string;
  engineUrl?: string;
  promptId?: string;
  filename: string;
  subfolder: string;
  type: 'output' | 'input' | 'temp';
  /**
   * Who reads: on a ComfyUI file the owner rule and the adult verdict apply to them; on another
   * engine's output, its owner rule (engine-file-owner-server.ts) and the adult verdict
   * (assertEngineFileServable)
   * (file-read-server.ts; a refusal throws ComfyFileRefused). Null with sign-in on: refused.
   */
  reader: ComfyReader;
  /** Read to leave the app: a file no one could be traced to goes only once its check let it go. */
  leaving?: boolean;
}): Promise<FetchedEngineBuffer | null> {
  const engineId = asked.engineId?.trim() || 'comfyui';
  const input = { ...asked, type: engineFileType(engineId, asked.type) };
  // Another engine's file: the owner rule its view route gives (engine-file-owner-server.ts),
  // before anything is read or a provider asked. A refusal throws ComfyFileRefused. The file names
  // its job; the prompt id here comes from a Gallery entry, not from the file, so it is judged by
  // the file alone and passed on only when it names the file's own job.
  let promptId = input.promptId;
  if (isOwnedEngineId(engineId)) {
    assertEngineFileOwned(input.reader, engineId, {
      filename: input.filename,
      subfolder: input.subfolder,
      type: input.type,
    });
    if (engineJobIdOfPromptId(promptId) !== engineJobIdOfFilename(input.filename)) {
      promptId = undefined;
    }
  }
  // No owner record: an unknown source, held for its picture check on this read
  // (file-read-server.ts untracedFileState) — a Gallery copy of it is checked before it is kept.
  const untraced = (contentType: string | null, load: () => Promise<Uint8Array>) =>
    isOwnedEngineId(engineId) &&
    engineFileUntraced(engineId, {
      filename: input.filename,
      subfolder: input.subfolder,
      type: input.type,
    })
      ? { engine: engineId, contentType, load }
      : null;

  if (engineId === 'fal' || engineId === 'replicate') {
    const readCloud = async () =>
      engineId === 'fal'
        ? await (
            await import('@/lib/cloud/fal-client')
          ).ensureFalOutput({
            promptId,
            filename: input.filename,
            subfolder: input.subfolder,
          })
        : await (
            await import('@/lib/cloud/replicate-client')
          ).ensureReplicateOutput({
            promptId,
            filename: input.filename,
            subfolder: input.subfolder,
          });
    const file = await readCloud();
    if (!file) {
      return null;
    }
    assertEngineFileServable(
      input.reader,
      input,
      file.bytes,
      untraced(file.mimeType, async () => {
        const again = await readCloud();
        if (!again) throw new Error('the file is gone');
        return again.bytes;
      }),
      input.leaving === true
    );
    return { buffer: Buffer.from(file.bytes), contentType: file.mimeType };
  }

  if (engineId === 'openai' || engineId === 'gemini' || engineId === 'grok') {
    const { ensureLlmImageOutput } = await import('@/lib/llm/image-client');
    const readLlm = () =>
      ensureLlmImageOutput({
        engineId,
        filename: input.filename,
        subfolder: input.subfolder,
      });
    const file = await readLlm();
    if (!file) {
      return null;
    }
    assertEngineFileServable(
      input.reader,
      input,
      file.bytes,
      untraced(file.mimeType, async () => {
        const again = await readLlm();
        if (!again) throw new Error('the file is gone');
        return again.bytes;
      }),
      input.leaving === true
    );
    return { buffer: Buffer.from(file.bytes), contentType: file.mimeType };
  }

  if (engineId === 'diffusers') {
    const { getDiffusersBaseUrl } = await import('@/lib/engine/diffusers-client');
    const engineUrl = getDiffusersBaseUrl(input.engineUrl);
    const upstream = new URL(`${engineUrl}/v1/view`);
    upstream.searchParams.set('filename', input.filename);
    upstream.searchParams.set('subfolder', input.subfolder);
    upstream.searchParams.set('type', input.type);
    const response = await fetch(upstream.toString(), { signal: AbortSignal.timeout(30_000) });
    if (!response.ok) {
      throw new Error(`Diffusers view returned HTTP ${response.status}`);
    }
    const buffer = Buffer.from(await response.arrayBuffer());
    const contentType = response.headers.get('content-type');
    assertEngineFileServable(
      input.reader,
      input,
      buffer,
      untraced(contentType, async () => {
        const again = await fetch(upstream.toString(), { signal: AbortSignal.timeout(30_000) });
        if (!again.ok) throw new Error(`Diffusers view returned HTTP ${again.status}`);
        return new Uint8Array(await again.arrayBuffer());
      }),
      input.leaving === true
    );
    return {
      buffer,
      contentType: contentType ?? 'application/octet-stream',
    };
  }

  const runtime = stripEmptyComfyUiRuntime({ apiUrl: input.engineUrl });
  const comfyUrl = getComfyUiBaseUrl(runtime);
  const viewUrl = new URL(`${comfyUrl}/view`);
  viewUrl.searchParams.set('filename', input.filename);
  viewUrl.searchParams.set('subfolder', input.subfolder);
  viewUrl.searchParams.set('type', input.type);
  const read = await readComfyFileFor(
    input.reader,
    { filename: input.filename, subfolder: input.subfolder, type: input.type },
    { comfyUrl, leaving: input.leaving === true },
    () =>
      askComfy(comfyUrl, async () => {
        const response = await fetch(viewUrl.toString(), {
          signal: AbortSignal.timeout(15_000),
          redirect: 'manual',
        });
        if (!response.ok) {
          throw new Error(`ComfyUI view returned HTTP ${response.status}`);
        }
        return {
          bytes: Buffer.from(await response.arrayBuffer()),
          contentType: response.headers.get('content-type'),
          modifiedMs: lastModifiedMs(response.headers.get('last-modified')),
        };
      })
  );
  if (!read) return null;
  return {
    buffer: read.bytes,
    contentType: read.contentType ?? 'application/octet-stream',
  };
}
