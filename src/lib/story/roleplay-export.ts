import { buildZipBlob } from '../gallery/zip-core';
import {
  galleryEntryLightboxUrls,
  galleryEntryPrimaryViewUrl,
  loadComfyGallery,
} from '../gallery/comfyui-gallery';
import {
  formatRoleplayStoryMarkdown,
  lastCompletedRoleplayStillUrl,
  roleplayBeatPromptIds,
  roleplayStillBasename,
  slugRoleplayExportPart,
  type RoleplayBio,
  type RoleplayStoryBeat,
} from './roleplay';
import { adultHeldIndexFromEntries } from '../gallery/adult-check';
import { durableGalleryOriginalUrl } from '../gallery/media-client';
import type { ServerHeldAnswer } from '../gallery/page-export-held';

/** The server ask, loaded on demand so it is bundled once (#565); can't load: nothing is saved. */
const loadPageExportHeld = () => import('../gallery/page-export-held');
import { localDateStamp } from '../app/local-date';

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

function extFromResponse(contentType: string | null, url: string, fallback: string): string {
  const type = contentType?.toLowerCase() ?? '';
  if (type.includes('jpeg') || type.includes('jpg')) {
    return 'jpg';
  }
  if (type.includes('webp')) {
    return 'webp';
  }
  if (type.includes('gif')) {
    return 'gif';
  }
  if (type.startsWith('video/webm') || /\.webm(\?|#|$)/i.test(url)) {
    return 'webm';
  }
  if (type.startsWith('video/mp4') || type.includes('mp4') || /\.mp4(\?|#|$)/i.test(url)) {
    return 'mp4';
  }
  if (type.startsWith('video/quicktime') || /\.mov(\?|#|$)/i.test(url)) {
    return 'mov';
  }
  if (/\.jpe?g(\?|$)/i.test(url)) {
    return 'jpg';
  }
  if (/\.webp(\?|$)/i.test(url)) {
    return 'webp';
  }
  if (/\.gif(\?|$)/i.test(url)) {
    return 'gif';
  }
  return fallback;
}

function galleryUrlForPromptId(promptId: string | undefined): string | null {
  const id = promptId?.trim();
  if (!id) {
    return null;
  }
  const entry = loadComfyGallery().find(item => item.promptId === id);
  if (!entry) {
    return null;
  }
  return (
    galleryEntryLightboxUrls(entry)[0]?.trim() || galleryEntryPrimaryViewUrl(entry)?.trim() || null
  );
}

/** The kept copy's address of the take a beat's job made (its entry, as a ZIP asks), or null. */
function entryAddressForPromptId(promptId: string | undefined): string | null {
  const id = promptId?.trim();
  if (!id) return null;
  const entry = loadComfyGallery().find(item => item.promptId === id);
  return entry?.id ? durableGalleryOriginalUrl(entry.id) : null;
}

/** What the server is asked about for one still or clip: its address, and its take's. */
function askAddresses(url: string, promptId?: string): string[] {
  const entry = entryAddressForPromptId(promptId);
  return entry ? [url, entry] : [url];
}

function clipUrlForBeat(beat: RoleplayStoryBeat): string | null {
  if (beat.clipStatus === 'completed' && beat.clipUrl?.trim()) {
    return beat.clipUrl.trim();
  }
  return galleryUrlForPromptId(beat.clipPromptId);
}

function stillUrlForBeat(beat: RoleplayStoryBeat): string | null {
  const shown = galleryUrlForPromptId(beat.promptId);
  if (shown) {
    return shown;
  }
  if (beat.stillStatus === 'completed' && beat.imageUrl?.trim()) {
    return beat.imageUrl.trim();
  }
  for (const promptId of [...roleplayBeatPromptIds(beat)].reverse()) {
    const url = galleryUrlForPromptId(promptId);
    if (url) {
      return url;
    }
  }
  return lastCompletedRoleplayStillUrl(beat);
}

export async function downloadRoleplayUrl(
  url: string,
  filename: string,
  deps: { fetcher?: typeof fetch } = {}
): Promise<void> {
  const fetcher = deps.fetcher ?? fetch;
  // A take the adult check hasn't passed is never downloaded (adult-check.ts); nor one the
  // server's list holds or whose picture check hasn't cleared it (page-export-held.ts).
  const { askServerHeld, heldReasonOf, LeftOutTally } = await loadPageExportHeld();
  const tally = new LeftOutTally();
  if (adultHeldIndexFromEntries(loadComfyGallery()).held({ url })) {
    tally.add('withheld');
  } else {
    const answer = await askServerHeld([url], { fetcher, what: 'download' });
    tally.noteAnswer(answer);
    const reason = heldReasonOf(answer, [url]);
    if (reason) tally.add(reason);
  }
  if (tally.count > 0) {
    throw new Error(tally.message({ waitingNoun: 'picture' }));
  }
  const response = await fetcher(url);
  if (!response.ok) {
    throw new Error(`Download failed (HTTP ${response.status})`);
  }
  const blob = await response.blob();
  triggerDownload(blob, filename);
}

export async function downloadRoleplayStoryBundle(input: {
  bio?: RoleplayBio | null;
  story: RoleplayStoryBeat[];
  tone?: string;
  content?: string;
  personaLabel?: string;
  film?: { filename: string; data: Uint8Array } | null;
  /** Tests: the network. */
  fetcher?: typeof fetch;
}): Promise<{
  files: number;
  stills: number;
  clips: number;
  /** Stills, clips and a film left out (held, waiting for the picture check, or unaskable). */
  adultHeldLeftOut: number;
  /** How many were left out and why ('' for none); also in the ZIP's left-out.txt. */
  message: string;
}> {
  const fetcher = input.fetcher ?? fetch;
  // Stills and clips the adult check hasn't passed (or made from such a take) are left out, and
  // the ZIP says so (adult-check.ts) — the page's marks first, then the server's list and picture
  // check for each as the server ZIP asks (page-export-held.ts).
  const { askServerHeld, heldReasonOf, LeftOutTally } = await loadPageExportHeld();
  const held = adultHeldIndexFromEntries(loadComfyGallery());
  const tally = new LeftOutTally();
  const planned = input.story.map(beat => ({
    beat,
    still: stillUrlForBeat(beat),
    clip: clipUrlForBeat(beat),
  }));
  const answer: ServerHeldAnswer = await askServerHeld(
    planned.flatMap(({ beat, still, clip }) => [
      ...(still ? askAddresses(still, beat.promptId) : []),
      ...(clip ? askAddresses(clip, beat.clipPromptId) : []),
    ]),
    { fetcher }
  );
  tally.noteAnswer(answer);
  const isHeld = (url: string, promptId?: string) => {
    if (held.held({ url, promptId })) {
      tally.add('withheld');
      return true;
    }
    const reason = heldReasonOf(answer, askAddresses(url, promptId));
    if (reason) tally.add(reason);
    return Boolean(reason);
  };
  const stillFilenames: Array<string | null> = [];
  const clipFilenames: Array<string | null> = [];
  const files: Array<{ filename: string; data: Uint8Array }> = [];

  for (const [index, { beat, still: url, clip: clipUrl }] of planned.entries()) {
    if (!url || isHeld(url, beat.promptId)) {
      stillFilenames.push(null);
    } else {
      try {
        const response = await fetcher(url);
        if (!response.ok) {
          stillFilenames.push(null);
        } else {
          const ext = extFromResponse(response.headers.get('content-type'), url, 'png');
          const name = `${roleplayStillBasename(beat.title, index)}.${ext}`;
          files.push({
            filename: `stills/${name}`,
            data: new Uint8Array(await response.arrayBuffer()),
          });
          stillFilenames.push(name);
        }
      } catch {
        stillFilenames.push(null);
      }
    }

    if (!clipUrl || isHeld(clipUrl, beat.clipPromptId)) {
      clipFilenames.push(null);
      continue;
    }
    try {
      const response = await fetcher(clipUrl);
      if (!response.ok) {
        clipFilenames.push(null);
        continue;
      }
      const ext = extFromResponse(response.headers.get('content-type'), clipUrl, 'mp4');
      const name = `${roleplayStillBasename(beat.title, index)}.${ext}`;
      files.push({
        filename: `clips/${name}`,
        data: new Uint8Array(await response.arrayBuffer()),
      });
      clipFilenames.push(name);
    } catch {
      clipFilenames.push(null);
    }
  }

  // A film made in the page has no address the server could ask about: where its pictures came
  // from can't be cleared, so it is left out and said (as a print leaves such a picture out).
  if (input.film?.data.length) tally.add('unaskable');
  const filmFilename = null;

  const markdown = formatRoleplayStoryMarkdown({
    bio: input.bio,
    story: input.story,
    tone: input.tone,
    content: input.content,
    personaLabel: input.personaLabel,
    stillFilenames,
    clipFilenames,
    filmFilename,
  });
  files.unshift({
    filename: 'story.md',
    data: new TextEncoder().encode(markdown),
  });
  const message = tally.message();
  if (message) {
    files.push({
      filename: 'left-out.txt',
      data: new TextEncoder().encode(`${message}\n`),
    });
  }

  const blob = buildZipBlob(files);
  const who = slugRoleplayExportPart(input.bio?.name || 'story', 'story');
  const day = localDateStamp();
  triggerDownload(blob, `roleplay-${who}-${day}.zip`);
  return {
    files: files.length,
    stills: stillFilenames.filter(Boolean).length,
    clips: clipFilenames.filter(Boolean).length,
    adultHeldLeftOut: tally.count,
    message,
  };
}
