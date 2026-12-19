/**
 * The still's words a run's clip reads (settings-parity A6b). The page reads them from its
 * Gallery by the still's prompt id (useDayEndPose.ts resolveDayClipEngine, the animate run's
 * `galleryEntry`); a run has its own record of the takes it queued (`takePrompts`), and for a
 * kept take it didn't make — one made by hand on the Shot page — reads the server's copy of the
 * Gallery the same way (sqlite/gallery.ts readGalleryPromptByPromptId).
 *
 * Never a silent fallback: when the words can't be found the clip goes ahead without them, as
 * before, and the run says why once for the Shot (`missed`).
 */
import type { GalleryPromptRead } from '@/lib/sqlite/gallery';

/** What it did, for a clip whose engine and words were chosen without the still's words. */
export function stillWordsMissedNote(why: string): string {
  return `its clip engine and words were chosen without the still’s words (${why})`;
}

/** Why a Gallery read found no words, in What it did's words. */
function missedWhy(read: Exclude<GalleryPromptRead, { prompt: string }>): string {
  if (read.why === 'held') return 'its Gallery entry is held by the adult check';
  if (read.why === 'unreadable') return 'one of its Gallery entries couldn’t be read';
  return 'its Gallery entry isn’t on the server yet';
}

/**
 * The prompt lookup for one clip: the run's own record first, then the server's Gallery
 * (owner plus shared, as the page's). `missed()` is why the first lookup that found nothing
 * didn't, or undefined.
 */
export function serverStillWords(input: {
  owner: string;
  takePrompts?: Record<string, string>;
  /** Server storage on: the Gallery is kept on the server (isServerStorageEnabled). */
  storageEnabled: () => boolean;
  read: (owner: string, promptId: string) => GalleryPromptRead;
}): { prompt: (promptId: string) => string | undefined; missed: () => string | undefined } {
  const found = new Map<string, string | undefined>();
  let missed: string | undefined;
  const prompt = (promptId: string) => {
    if (found.has(promptId)) return found.get(promptId);
    const own = input.takePrompts?.[promptId];
    let words: string | undefined = own || undefined;
    let why: string | undefined;
    if (!words) {
      if (!input.storageEnabled()) {
        why = 'server storage is off, so the Gallery is only in the browser';
      } else {
        try {
          const read = input.read(input.owner, promptId);
          if ('prompt' in read) words = read.prompt;
          else why = missedWhy(read);
        } catch (error) {
          why = `the Gallery couldn’t be read: ${error instanceof Error ? error.message : String(error)}`;
        }
      }
    }
    if (!words && why && !missed) missed = why;
    found.set(promptId, words);
    return words;
  };
  return { prompt, missed: () => missed };
}
