import {
  isComfyInputUrl,
  PLATE_FILE_GONE,
  PlateNotFound,
  plateUrl,
  refuseSharedPlate,
} from '../gallery/shared-plate';
import type { ComfyImageModel } from '../comfy-models/client';
import { uploadComfyInputImage } from '../comfyui/image-upload';
import { isPageMadeInputName } from '../adult/page-made-names';
import { sourcesOf } from '../media/file-source';
import { takePageRead } from '../media/page-read-source';

export type ResolveQueueInputImageOptions = {
  file?: File | null;
  filename?: string;
  imageUrl?: string;
  /** The address `file` was read from (uploadComfyInputImage's `sourceUrl`). */
  sourceUrl?: string;
  model?: ComfyImageModel | string;
  comfyUrl?: string;
  kind?: 'image' | 'mask';
  originalRef?: {
    name: string;
    subfolder?: string;
    type?: string;
  };
  /** The page tool it's for (uploadComfyInputImage's `tool`). */
  tool?: string;
};

export type ResolvedQueueInputImage = {
  filename: string;
  width?: number;
  height?: number;
  subfolder?: string;
  type?: string;
  comfyUrl?: string;
};

export async function resolveQueueInputImageFilename(
  options: ResolveQueueInputImageOptions
): Promise<string | undefined> {
  const resolved = await resolveQueueInputImage(options);
  return resolved?.filename;
}

/** Upload (or reuse filename) and return pixel size of what Comfy actually got. */
export async function resolveQueueInputImage(
  options: ResolveQueueInputImageOptions
): Promise<ResolvedQueueInputImage | undefined> {
  if (options.file) {
    // A picture the page cut or made from one it read (a Day crop or plate): named after that
    // read, so the server links it to it (page-read-source.ts).
    const read = isPageMadeInputName(options.filename || options.file.name)
      ? takePageRead()
      : undefined;
    // Else what the file itself is known to come from (file-source.ts; uploadComfyInputImage asks).
    const sourceUrl = options.sourceUrl || (sourcesOf(options.file).length ? undefined : read);
    const uploaded = await uploadComfyInputImage({
      file: options.file,
      // A picked file's preview (blob:) says nothing of where it is from.
      ...(sourceUrl && !/^(blob|data):/.test(sourceUrl) ? { sourceUrl } : {}),
      model: options.model,
      comfyUrl: options.comfyUrl,
      kind: options.kind,
      originalRef: options.originalRef,
      tool: options.tool,
    });
    return {
      filename: uploaded.name,
      width: uploaded.width,
      height: uploaded.height,
      subfolder: uploaded.subfolder,
      type: uploaded.type,
      comfyUrl: uploaded.comfyUrl,
    };
  }

  if (options.imageUrl?.trim()) {
    const imageUrl = plateUrl(options.imageUrl, options.filename);
    refuseSharedPlate(imageUrl);
    const response = await fetch(imageUrl);
    if (!response.ok) {
      if (isComfyInputUrl(imageUrl)) throw new PlateNotFound(PLATE_FILE_GONE);
      throw new Error(`Could not fetch image for ComfyUI upload (HTTP ${response.status}).`);
    }
    const blob = await response.blob();
    const filename = options.filename?.trim() || `prompt-studio-${Date.now()}.png`;
    const file = new File([blob], filename, { type: blob.type || 'image/png' });
    const uploaded = await uploadComfyInputImage({
      file,
      model: options.model,
      comfyUrl: options.comfyUrl,
      kind: options.kind,
      originalRef: options.originalRef,
      sourceUrl: imageUrl,
      tool: options.tool,
    });
    return {
      filename: uploaded.name,
      width: uploaded.width,
      height: uploaded.height,
      subfolder: uploaded.subfolder,
      type: uploaded.type,
      comfyUrl: uploaded.comfyUrl,
    };
  }

  const existing = options.filename?.trim();
  return existing ? { filename: existing } : undefined;
}
