/**
 * The adult check on an engine's view route (Fal, Replicate, Runway, Luma, Grok, Gemini, OpenAI,
 * Diffusers): the same verdict /api/comfyui/view gives (adult-seal-server.ts adultFileVerdict). A
 * withheld file, by its name's mark or by content under any name, inherited marks too, goes to
 * nobody; a held one to its owner only. A marked file is never kept in a shared cache.
 */
import { apiError } from '@/lib/api/response';
import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled } from '@/lib/auth/store';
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
  bytes: Uint8Array
): EngineViewAdultCheck {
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
