/**
 * The addresses all Casts' plates of one tool had until 2026-12-27: whichever plate was saved last
 * is what they give. A Shot, Story or Outfit saved before then still names one, with the ComfyUI
 * file of its own plate beside it. That file is what it means: read here, as it is used; what is
 * saved isn't changed.
 */
import { loadComfyUiSettings } from '../comfyui/settings';
import { isSharedPlateUrl } from './shared-plate-url';

export { isSharedPlateUrl };

export const PLATE_FILE_GONE =
  'This picture’s file couldn’t be read. Check that ComfyUI is running and try again. If it still fails, pick the picture again.';
export const PLATE_NOT_LET_THROUGH =
  'The adult check doesn’t let this picture be used. Pick another picture.';
export const PLATE_OWNER_UNKNOWN =
  'This picture was saved without its file name, so the app can’t tell whose it is. Pick the picture again.';

/** The plate a render was to start from can't be had: it stops, and says so. */
export class PlateNotFound extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlateNotFound';
  }
}

/**
 * Why a picture's ComfyUI file wasn't read: the app's own words when its check couldn't start (503).
 * One the adult check withheld answers "Not found" (404), as another account's does, so the page
 * can't tell it from a file that is gone.
 */
export async function pictureNotRead(response: Response): Promise<PlateNotFound> {
  const said =
    response.status === 503
      ? ((await response.json().catch(() => null)) as { error?: unknown } | null)?.error
      : null;
  return new PlateNotFound(typeof said === 'string' && said ? said : PLATE_FILE_GONE);
}

/** A plate's own address: ComfyUI's file for a shared one, else as it is. */
export function plateUrl(
  url: string | null | undefined,
  filename: string | null | undefined,
  comfyUrl?: string
): string {
  const saved = url?.trim() ?? '';
  const file = filename?.trim() ?? '';
  // With no file name it stays, and whatever would load it refuses (refuseSharedPlate).
  if (!file || !isSharedPlateUrl(saved)) return saved;
  const slash = file.lastIndexOf('/');
  const params = new URLSearchParams({
    ...{ filename: file.slice(slash + 1), subfolder: file.slice(0, Math.max(slash, 0)) },
    type: 'input',
  });
  // (On the server none: the run's own ComfyUI is asked.)
  const host = (comfyUrl ?? loadComfyUiSettings().apiUrl)?.trim().replace(/\/+$/, '');
  if (host) params.set('comfyUrl', host);
  return `/api/comfyui/view?${params.toString()}`;
}

/** A file in ComfyUI's input folder, by the app's address for it: what a plate is read from. */
export function isComfyInputUrl(url: string): boolean {
  const [path, query] = url.trim().split('?');
  return path === '/api/comfyui/view' && new URLSearchParams(query).get('type') === 'input';
}

/** The address to show it from: none for one that could be another Cast's. */
export const shownPlateUrl = (url: string): string => (isSharedPlateUrl(url) ? '' : url);

type Pictures = {
  reference?: {
    isolatedUrl?: string;
    isolatedFilename?: string;
    originalUrl?: string;
    originalFilename?: string;
  };
  ipAdapter?: { imageUrl?: string; imageFilename?: string };
};
/** A look's or a Cast's pictures as they are shown and copied: '' for one it can't tell. */
export function shownPictures(of: Pictures | null | undefined): { plate: string; face: string } {
  const own = (url?: string, filename?: string) => shownPlateUrl(plateUrl(url, filename));
  const { reference, ipAdapter } = of ?? {};
  return {
    plate:
      own(reference?.isolatedUrl, reference?.isolatedFilename) ||
      own(reference?.originalUrl, reference?.originalFilename),
    face: own(ipAdapter?.imageUrl, ipAdapter?.imageFilename),
  };
}

/** Nothing is made from a picture that could be another Cast's. */
export function refuseSharedPlate(url: string): void {
  if (isSharedPlateUrl(url)) throw new PlateNotFound(PLATE_OWNER_UNKNOWN);
}
