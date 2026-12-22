import { buildPromptSidecar } from '../prompt/sidecar';
import {
  galleryEntriesThatMayLeave,
  galleryEntryDownloadUrls,
  galleryEntryMayLeave,
  type ComfyGalleryEntry,
} from './comfyui-gallery';
import { buildComfyViewPath } from '../comfyui/outputs';
import { getGalleryEntryById } from './db-store';
import { stripGalleryWorkflowJsonForExport } from './workflow-hygiene';
import type { ServerHeldAnswer } from './page-export-held';
import { loadGalleryExportAsk } from './load-export-ask';

export { readSidecarOutputImage, sidecarOutputViewUrl } from '../prompt/sidecar';

export function buildGallerySidecar(
  entry: ComfyGalleryEntry,
  options?: { includeWorkflowJson?: boolean }
) {
  const full = getGalleryEntryById(entry.id) ?? entry;
  const exportEntry =
    options?.includeWorkflowJson === true ? full : stripGalleryWorkflowJsonForExport(full);
  const outputImage = exportEntry.images[0];
  return buildPromptSidecar({
    positive: exportEntry.prompt,
    negative: exportEntry.negativePrompt,
    model: exportEntry.model ?? 'unknown',
    tool: exportEntry.tool,
    hints: exportEntry.prompt.slice(0, 200),
    metadata: {
      promptId: exportEntry.promptId,
      galleryEntryId: exportEntry.id,
      comfyUrl: exportEntry.comfyUrl,
      status: exportEntry.status,
      queuedAt: exportEntry.queuedAt,
      completedAt: exportEntry.completedAt,
      outputImage,
      images: exportEntry.images,
      queueParams: exportEntry.queueParams,
      sourceImageUrl:
        exportEntry.sourceImageUrl ??
        (outputImage ? buildComfyViewPath(exportEntry.comfyUrl, outputImage) : undefined),
      maskImageUrl: exportEntry.maskImageUrl,
      controlImageUrls: exportEntry.controlImageUrls,
      queueQualityProfile: exportEntry.queueQualityProfile,
      parentGalleryEntryId: exportEntry.parentGalleryEntryId,
      characterId: exportEntry.characterId,
      lookId: exportEntry.lookId,
      ...(exportEntry.queueNotes?.length ? { queueNotes: exportEntry.queueNotes } : {}),
      derivedKind: exportEntry.derivedKind,
      hasStoredWorkflow: exportEntry.hasStoredWorkflow,
      workflowJsonOmitted: exportEntry.workflowJsonOmitted,
      ...(options?.includeWorkflowJson && full.workflowJson
        ? { workflowJson: full.workflowJson }
        : {}),
    },
  });
}

export function downloadGallerySidecar(entry: ComfyGalleryEntry): void {
  const sidecar = buildGallerySidecar(entry);
  const payload = JSON.stringify(sidecar, null, 2);
  const blob = new Blob([payload], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `gallery-${entry.promptId.slice(0, 8)}-${Date.now()}.json`;
  anchor.click();
  URL.revokeObjectURL(url);
}

/**
 * The picture's bytes, through the server (and the gallery service worker, which serves its own
 * copy only when the server says the copy is shared: public/sw-gallery.js). Never read from Cache
 * Storage here: a copy kept there for one account must not reach the next one on the browser.
 */
async function resolveGalleryImageBlob(
  viewUrl: string,
  fetcher: typeof fetch = fetch
): Promise<Blob> {
  const response = await fetcher(viewUrl);
  if (response.ok) {
    return response.blob();
  }
  // ComfyUI offline: a thumbnail the server (or the shared copy) still has, at a common width.
  const url = new URL(
    viewUrl,
    typeof window !== 'undefined' ? window.location.origin : 'http://local'
  );
  if (url.pathname === '/api/comfyui/view' && !url.searchParams.has('w')) {
    for (const width of ['1024', '512', '256']) {
      url.searchParams.set('w', width);
      try {
        const thumb = await fetcher(url.toString());
        if (thumb.ok) {
          return thumb.blob();
        }
      } catch {
        // the next width
      }
    }
  }
  throw new Error(`Download failed (HTTP ${response.status})`);
}

/** Tests: the network; and the server's answer when a batch already asked (Download images). */
export type GalleryDownloadDeps = { fetcher?: typeof fetch; answer?: ServerHeldAnswer };

/**
 * Save one picture or clip of a take. Refused — with the count and the reason, as the server ZIP
 * says it — when the adult check hasn't passed the take here (its marks, or a source's), or the
 * server holds it or it waits for its picture check (page-export-held.ts). Never fetched then.
 */
export async function downloadGalleryImage(
  entry: ComfyGalleryEntry,
  imageIndex = 0,
  deps: GalleryDownloadDeps = {}
): Promise<void> {
  const image = entry.images[imageIndex];
  if (!image) {
    return;
  }
  const { LeftOutTally, askServerHeld, heldReasonOf, galleryTakeAsk } =
    await loadGalleryExportAsk();
  const tally = new LeftOutTally();
  // Held, withheld or unchecked by the adult-appearance gate (or made from such a take): never
  // exported (adult-check.ts).
  if (!galleryEntryMayLeave(entry)) {
    tally.add('withheld');
  } else {
    const ask = galleryTakeAsk(entry, [imageIndex]);
    const answer =
      deps.answer ??
      (await askServerHeld(ask.addresses, {
        ...(deps.fetcher ? { fetcher: deps.fetcher } : {}),
        what: 'download',
      }));
    tally.noteAnswer(answer);
    const reason = heldReasonOf(answer, ask.addresses, { marksOnly: ask.marksOnly });
    if (reason) tally.add(reason);
  }
  if (tally.count > 0) {
    throw new Error(tally.message({ waitingNoun: 'picture' }));
  }

  const downloads = galleryEntryDownloadUrls(entry);
  const viewUrl = downloads.url[imageIndex] ?? buildComfyViewPath(entry.comfyUrl, image);
  const blob = await resolveGalleryImageBlob(viewUrl, deps.fetcher);
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download =
    downloads.filename[imageIndex] || image.filename || `comfyui-${entry.promptId.slice(0, 8)}.bin`;
  anchor.click();
  URL.revokeObjectURL(url);
}

export function downloadGallerySidecarBundle(allEntries: ComfyGalleryEntry[]): void {
  const entries = galleryEntriesThatMayLeave(allEntries);
  if (entries.length === 0) {
    return;
  }

  const payload = JSON.stringify(
    {
      version: 1,
      exportedAt: new Date().toISOString(),
      count: entries.length,
      entries: entries.map(entry => buildGallerySidecar(entry)),
    },
    null,
    2
  );
  const blob = new Blob([payload], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `gallery-sidecars-${Date.now()}.json`;
  anchor.click();
  URL.revokeObjectURL(url);
}

export type GalleryImagesDownloadResult = {
  downloaded: number;
  /** Takes left out (held here or by the server, or waiting for the picture check). */
  leftOut: number;
  /** How many were left out and why ('' for none), as the server ZIP says it. */
  message: string;
};

/**
 * Save each take's first picture, one after another. The server is asked about all of them first
 * (one batch, as the Gallery ZIP asks); a take it holds, or that waits for its picture check, is
 * left out and counted, never fetched. No answer: nothing is saved (it throws).
 */
export async function downloadGalleryImagesSequential(
  entries: ComfyGalleryEntry[],
  deps: {
    fetcher?: typeof fetch;
    pauseMs?: number;
    /** What the page shows while it waits: the ask, then the downloads. */
    onProgress?: (label: string) => void;
  } = {}
): Promise<GalleryImagesDownloadResult> {
  const { LeftOutTally, askServerHeld, heldReasonOf, checkingPicturesLabel, galleryTakeAsk } =
    await loadGalleryExportAsk();
  const tally = new LeftOutTally();
  const wanted = entries.filter(entry => entry.status === 'completed' && entry.images.length > 0);
  const mayLeave = galleryEntriesThatMayLeave(wanted);
  tally.add('withheld', wanted.length - mayLeave.length);
  if (mayLeave.length > 0) deps.onProgress?.(checkingPicturesLabel(mayLeave.length));
  const answer = await askServerHeld(
    mayLeave.flatMap(entry => galleryTakeAsk(entry, [0]).addresses),
    { ...(deps.fetcher ? { fetcher: deps.fetcher } : {}), what: 'download' }
  );
  tally.noteAnswer(answer);
  deps.onProgress?.('Downloading selected images…');
  let downloaded = 0;

  for (const entry of mayLeave) {
    const ask = galleryTakeAsk(entry, [0]);
    const reason = heldReasonOf(answer, ask.addresses, { marksOnly: ask.marksOnly });
    if (reason) {
      tally.add(reason);
      continue;
    }
    try {
      await downloadGalleryImage(entry, 0, { ...deps, answer });
      downloaded += 1;
      await new Promise(resolve => setTimeout(resolve, deps.pauseMs ?? 350));
    } catch {
      // continue with remaining entries
    }
  }

  return { downloaded, leftOut: tally.count, message: tally.message({ waitingNoun: 'take' }) };
}
