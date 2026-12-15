/**
 * The adult check on an engine's view route (Fal, Replicate, Runway, Luma, Grok, Gemini, OpenAI,
 * Diffusers): the same verdict /api/comfyui/view gives (adult-seal-server.ts adultFileVerdict). A
 * withheld file, by its name's mark or by content under any name, inherited marks too, goes to
 * nobody; a held one to its owner only. A marked file is never kept in a shared cache.
 */
import { apiError } from '@/lib/api/response';
import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled } from '@/lib/auth/store';
import { untracedFileState } from '@/lib/comfyui/file-read-server';
import { adultFileChecksActive, adultFileVerdict, sha256Hex } from './adult-seal-server';

function viewUserId(request: Request): string | null {
  if (!isAuthEnabled()) return null;
  const user = resolveRequestUser(request);
  return user?.enabled ? user.id : null;
}

export type EngineViewAdultCheck = {
  /** A 404 to send instead of the file, or null to serve it. */
  refused: Response | null;
  /** The Cache-Control to send: private, no-store for a marked file. */
  cacheControl: (unmarked: string) => string;
};

export function engineViewAdultCheck(
  request: Request,
  file: { filename: string; subfolder: string; type?: string },
  bytes: Uint8Array,
  /**
   * No one could be traced to it (engine-file-owner-server.ts engineFileUntraced): held for its
   * picture check from this open, as /api/comfyui/view holds an untraced ComfyUI file — the
   * reader the owner rule let in (the administrator; with sign-in off, the local user) still sees
   * it; nothing sends it out until the check lets it go.
   */
  untraced?: {
    engine: string;
    contentType?: string | null;
    load: () => Promise<Uint8Array>;
  } | null
): EngineViewAdultCheck {
  if (untraced) {
    const state = untracedFileState({
      file: { filename: file.filename, subfolder: file.subfolder, type: file.type || 'output' },
      sha256: sha256Hex(bytes),
      contentType: untraced.contentType ?? null,
      bytes,
      load: untraced.load,
      engine: untraced.engine,
    });
    if (state === 'unheld') {
      return {
        refused: apiError(
          "This file can't be shown right now: its adult check could not be started or recorded. Try again later; the server log says why.",
          503
        ),
        cacheControl: () => 'private, no-store',
      };
    }
  }
  if (!adultFileChecksActive()) {
    return { refused: null, cacheControl: unmarked => unmarked };
  }
  const { verdict, marked } = adultFileVerdict(viewUserId(request), {
    file: { filename: file.filename, subfolder: file.subfolder, type: file.type || 'output' },
    sha256: sha256Hex(bytes),
  });
  return {
    refused: verdict === 'refuse' ? apiError('Not found.', 404) : null,
    cacheControl: unmarked => (marked ? 'private, no-store' : unmarked),
  };
}
