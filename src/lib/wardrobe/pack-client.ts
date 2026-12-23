'use client';

import { assertSavedWorkKnown } from '../storage/unread-work';
import { comfyInputViewUrl } from '@/lib/face/match-client';
import { loadSavedFittingGarments, saveFittingGarment } from '@/lib/fitting/saved-garments';
import { loadSavedFootwear, saveFootwear } from '@/lib/wardrobe/footwear-saved';
import { loadImageBlobFromUrls } from '@/lib/edit/isolate-subject';
import { resolveQueueInputImage } from '@/lib/queue/input-image';
import {
  buildWardrobePackZip,
  parseWardrobePack,
  wardrobePackDuplicate,
  type WardrobePackItemInput,
} from '@/lib/wardrobe/pack';
import { localDateStamp } from '@/lib/app/local-date';

export type WardrobePackKind = 'clothing' | 'shoes';

async function imageBytes(filename: string, imageUrl?: string): Promise<Uint8Array> {
  const urls = [comfyInputViewUrl(filename), imageUrl].filter((url): url is string => Boolean(url));
  const blob = await loadImageBlobFromUrls(urls);
  return new Uint8Array(await blob.arrayBuffer());
}

function download(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 5_000);
}

/**
 * Download the saved clothing photos or saved shoes as a wardrobe pack. Photos whose file is gone
 * from ComfyUI are left out and counted.
 */
export async function exportWardrobePack(
  kind: WardrobePackKind,
  deps: {
    fetcher?: typeof fetch;
    /** Tests: the saved items (else read from this browser). */
    saved?: Array<{ label: string; text: string; imageFilename: string; imageUrl?: string }>;
  } = {}
): Promise<{ exported: number; missing: number; leftOut: number; message: string }> {
  const saved =
    deps.saved ??
    (kind === 'clothing'
      ? loadSavedFittingGarments().map(entry => ({ ...entry, text: entry.description }))
      : loadSavedFootwear().map(entry => ({ ...entry, text: entry.words })));
  // Each picture is asked about before it is read (page-export-held.ts): one the server holds, or
  // that waits for its picture check, stays out and is counted; no answer, nothing is built.
  const { askServerHeld, heldReasonOf, LeftOutTally } =
    await import('@/lib/gallery/page-export-held');
  const addresses = (entry: { imageFilename: string; imageUrl?: string }) =>
    [comfyInputViewUrl(entry.imageFilename), entry.imageUrl].filter((url): url is string =>
      Boolean(url?.trim())
    );
  const answer = await askServerHeld(saved.flatMap(addresses), {
    ...(deps.fetcher ? { fetcher: deps.fetcher } : {}),
    what: 'pack',
  });
  const tally = new LeftOutTally();
  tally.noteAnswer(answer);
  const items: WardrobePackItemInput[] = [];
  let missing = 0;
  for (const entry of saved) {
    const reason = heldReasonOf(answer, addresses(entry));
    if (reason) {
      tally.add(reason);
      continue;
    }
    try {
      items.push({
        label: entry.label,
        text: entry.text,
        image: await imageBytes(entry.imageFilename, entry.imageUrl),
      });
    } catch {
      missing += 1;
    }
  }
  const message = tally.message({ waitingNoun: 'picture' });
  if (items.length === 0) {
    throw new Error(
      saved.length === 0
        ? `No saved ${kind} to export.`
        : tally.count > 0
          ? message
          : 'The saved pictures could not be read from ComfyUI.'
    );
  }
  const blob = buildWardrobePackZip({
    clothing: kind === 'clothing' ? items : [],
    shoes: kind === 'shoes' ? items : [],
  });
  download(blob, `castcut-${kind}-pack-${localDateStamp()}.zip`);
  return { exported: items.length, missing, leftOut: tally.count, message };
}

export type WardrobePackImportResult = {
  clothing: number;
  shoes: number;
  skipped: number;
  failed: number;
  /** More than the saved lists keep: the oldest saved ones dropped off. */
};

/** Add a pack's clothing and shoes to the saved lists (pictures uploaded to ComfyUI). */
export async function importWardrobePack(file: File): Promise<WardrobePackImportResult> {
  assertSavedWorkKnown();
  const pack = await parseWardrobePack(await file.arrayBuffer());
  const result: WardrobePackImportResult = {
    clothing: 0,
    shoes: 0,
    skipped: 0,
    failed: 0,
  };
  const upload = async (name: string, data: Uint8Array) => {
    const base = `wardrobe-pack-${Date.now()}-${name.replace(/[^\w.-]+/g, '-')}`;
    const type = /\.jpe?g$/i.test(name)
      ? 'image/jpeg'
      : /\.webp$/i.test(name)
        ? 'image/webp'
        : 'image/png';
    const copy = new Uint8Array(data.byteLength);
    copy.set(data);
    const uploaded = await resolveQueueInputImage({
      file: new File([copy], base, { type, lastModified: Date.now() }),
      filename: base,
    });
    const filename = uploaded?.filename?.trim();
    if (!filename) throw new Error('upload returned no filename');
    return filename;
  };
  for (const item of pack.clothing) {
    const saved = loadSavedFittingGarments().map(entry => ({
      label: entry.label,
      text: entry.description,
    }));
    if (wardrobePackDuplicate(item.description, item.label, saved)) {
      result.skipped += 1;
      continue;
    }
    try {
      const imageFilename = await upload(item.name, item.image);
      saveFittingGarment({ imageFilename, description: item.description, label: item.label });
      result.clothing += 1;
    } catch {
      result.failed += 1;
    }
  }
  for (const item of pack.shoes) {
    const saved = loadSavedFootwear().map(entry => ({ label: entry.label, text: entry.words }));
    if (wardrobePackDuplicate(item.words, item.label, saved)) {
      result.skipped += 1;
      continue;
    }
    try {
      const imageFilename = await upload(item.name, item.image);
      saveFootwear({ imageFilename, words: item.words ?? item.label });
      result.shoes += 1;
    } catch {
      result.failed += 1;
    }
  }
  return result;
}

export function wardrobePackImportMessage(result: WardrobePackImportResult): string {
  const added = [
    result.clothing ? `${result.clothing} clothing photo${result.clothing === 1 ? '' : 's'}` : '',
    result.shoes ? `${result.shoes} pair${result.shoes === 1 ? '' : 's'} of shoes` : '',
  ].filter(Boolean);
  return [
    added.length ? `Added ${added.join(' and ')}.` : 'Nothing new to add.',
    result.skipped ? `${result.skipped} already saved.` : '',
    result.failed ? `${result.failed} could not be uploaded to ComfyUI.` : '',
  ]
    .filter(Boolean)
    .join(' ');
}
