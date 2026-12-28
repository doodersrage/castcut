/**
 * The addresses all Casts' plates of one tool had until 2026-12-27: whichever plate was saved last
 * is what they give. A Shot, Story or Outfit saved before then still names one, with the ComfyUI
 * file of its own plate beside it. That file is what it means: read here, as it is used; what is
 * saved isn't changed.
 */
import { loadComfyUiSettings } from '../comfyui/settings';

export const PLATE_FILE_GONE =
  'This picture’s file couldn’t be read from ComfyUI: it may no longer be there. Pick the picture again.';
export const PLATE_OWNER_UNKNOWN =
  'This picture was saved without its file name, so the app can’t tell whose it is. Pick the picture again.';

/** The plate a render was to start from can't be had: it stops, and says so. */
export class PlateNotFound extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlateNotFound';
  }
}

export function isSharedPlateUrl(url: string | null | undefined): boolean {
  const path = url?.trim().split(/[?#]/)[0] ?? '';
  return /\/api\/gallery\/media\/session-plate-(?:fitting|day|story)\/?$/.test(path);
}

/** A plate's own address: ComfyUI's file for a shared one, else as it is. */
export function plateUrl(
  url: string | null | undefined,
  filename: string | null | undefined,
  comfyUrl = loadComfyUiSettings().apiUrl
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
  const host = comfyUrl?.trim().replace(/\/+$/, '');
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

/** Nothing is made from a picture that could be another Cast's. */
export function refuseSharedPlate(url: string): void {
  if (isSharedPlateUrl(url)) throw new PlateNotFound(PLATE_OWNER_UNKNOWN);
}
