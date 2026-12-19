import { buildGallerySidecar } from './comfyui-gallery-export';
import {
  galleryEntriesThatMayLeave,
  galleryEntryDownloadUrls,
  type ComfyGalleryEntry,
} from './comfyui-gallery';
import { mapWithConcurrency } from '../queue/concurrency';
import { buildZipBlob, type ZipFileEntry } from './zip-core';
import { loadGalleryExportAsk } from './load-export-ask';

export type { ZipFileEntry } from './zip-core';
export { buildZipBlob } from './zip-core';

/** Local ComfyUI host tolerates a handful of concurrent /view fetches (see comfyui-gallery-client.ts). */
const IMAGE_FETCH_CONCURRENCY = 6;

export type GalleryZipResult = {
  entryCount: number;
  imageCount: number;
  /** Takes left out (the adult check hasn't passed them, or they wait for the picture check). */
  leftOut: number;
  /** How many were left out and why ('' for none), as the server ZIP says it. */
  message: string;
};

export async function downloadGalleryZipBundle(
  entries: ComfyGalleryEntry[],
  options?: {
    filename?: string;
    fetcher?: typeof fetch;
    /** What the page shows while it waits: the ask, then the packing. */
    onProgress?: (label: string) => void;
  }
): Promise<GalleryZipResult> {
  // Held, withheld or unchecked by the adult-appearance gate, or made from such a take: never
  // exported (adult-check.ts). Then the server's list and picture check, for each take as the
  // server ZIP asks (archive/route.ts): a whole take stays out when any of its pictures does.
  const { LeftOutTally, askServerHeld, heldReasonOf, checkingPicturesLabel, galleryTakeAsk } =
    await loadGalleryExportAsk();
  const tally = new LeftOutTally();
  const mayLeave = galleryEntriesThatMayLeave(entries);
  tally.add('withheld', entries.length - mayLeave.length);
  if (mayLeave.length > 0) options?.onProgress?.(checkingPicturesLabel(mayLeave.length));
  const answer = await askServerHeld(
    mayLeave.flatMap(entry => galleryTakeAsk(entry).addresses),
    {
      ...(options?.fetcher ? { fetcher: options.fetcher } : {}),
    }
  );
  tally.noteAnswer(answer);
  options?.onProgress?.('Building ZIP export…');
  entries = mayLeave.filter(entry => {
    const ask = galleryTakeAsk(entry);
    const reason = heldReasonOf(answer, ask.addresses, { marksOnly: ask.marksOnly });
    if (reason) tally.add(reason);
    return !reason;
  });
  const message = tally.message({ waitingNoun: 'take' });
  // Per-entry sidecar.json is synchronous; only the /view image fetch is
  // async, so mapWithConcurrency parallelizes just that instead of
  // serializing every entry's fetch behind the last one (was a plain
  // sequential for-loop — noticeable on a multi-entry bulk export).
  const perEntryFiles = await mapWithConcurrency(
    entries,
    IMAGE_FETCH_CONCURRENCY,
    async (entry, index) => {
      const prefix = `entry-${index + 1}-${entry.promptId.slice(0, 8)}`;
      const entryFiles: ZipFileEntry[] = [
        {
          filename: `${prefix}/sidecar.json`,
          data: new TextEncoder().encode(JSON.stringify(buildGallerySidecar(entry), null, 2)),
        },
      ];

      const downloads = galleryEntryDownloadUrls(entry);
      for (let imageIndex = 0; imageIndex < entry.images.length; imageIndex += 1) {
        const image = entry.images[imageIndex];
        const viewUrl = downloads.url[imageIndex];
        if (entry.status !== 'completed' || !image || !viewUrl) {
          continue;
        }
        try {
          const response = await (options?.fetcher ?? fetch)(viewUrl);
          if (response.ok) {
            entryFiles.push({
              filename: `${prefix}/${image.filename || `output-${imageIndex + 1}`}`,
              data: new Uint8Array(await response.arrayBuffer()),
            });
          }
        } catch {
          // sidecar still exported
        }
      }

      return entryFiles;
    }
  );
  const files: ZipFileEntry[] = perEntryFiles.flat();

  if (files.length === 0) {
    return { entryCount: 0, imageCount: 0, leftOut: tally.count, message };
  }
  if (message) {
    files.push({ filename: 'left-out.txt', data: new TextEncoder().encode(`${message}\n`) });
  }

  const imageCount = files.filter(
    file => !file.filename.endsWith('/sidecar.json') && file.filename !== 'left-out.txt'
  ).length;

  const blob = buildZipBlob(files);
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = options?.filename?.trim() || `gallery-export-${Date.now()}.zip`;
  // Keep the object URL alive long enough for the browser to start the download.
  // Revoking immediately after click() cancels many large ZIP saves.
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return { entryCount: entries.length, imageCount, leftOut: tally.count, message };
}
