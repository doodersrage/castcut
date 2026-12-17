/**
 * Which addresses POST /api/film/clip-sound reads (clip-sound-server.ts, #477 security review).
 * Pure.
 */

const ENGINE_VIEW = /^\/api\/(fal|replicate|runway|luma|diffusers|grok|gemini|openai)\/view\/?$/;
const GALLERY_MEDIA = /^\/api\/gallery\/media\/([A-Za-z0-9._:-]{1,200})\/?$/;

/**
 * The addresses it reads: Castcut's own media routes only — a ComfyUI output through the app's
 * view, a kept Gallery copy, an engine's view — each read in-process by fetchFilmShotBytes with
 * the owner rule and the picture verdict the page's own route gives. A relative path on this
 * server (never `//host` or `/\host`), no `..` or `.` segment, no encoded character in a Gallery
 * id, no remote URL, no `data:`, no control character, and no query naming an address (any key
 * ending in "url": comfyUrl, engineUrl) — the configured ComfyUI and engines are the ones read.
 * Anything else: not read (unknown), and the preview keeps every frame at its joins, as before.
 */
export function clipSoundAddressOk(url: string): boolean {
  if (url.length > 2000 || !url.startsWith('/') || url[1] === '/' || url.includes('\\'))
    return false;
  if (/[\u0000-\u001f\u007f]/.test(url)) return false;
  let parsed: URL;
  try {
    parsed = new URL(url, 'http://castcut.invalid');
  } catch {
    return false;
  }
  if (parsed.origin !== 'http://castcut.invalid') return false;
  const rawPath = url.split(/[?#]/, 1)[0]!;
  // The path as written must be the path read: nothing the parser would fold (`..`, `%2e`).
  if (rawPath !== parsed.pathname) return false;
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return false;
  }
  if (decoded.split('/').some(segment => segment === '..' || segment === '.')) return false;
  for (const key of parsed.searchParams.keys()) {
    if (/url$/i.test(key)) return false;
  }
  return (
    parsed.pathname === '/api/comfyui/view' ||
    GALLERY_MEDIA.test(parsed.pathname) ||
    ENGINE_VIEW.test(parsed.pathname)
  );
}

/** A Gallery entry id as the store names them: no path in it. */
export function clipSoundEntryIdOk(entryId: string): boolean {
  return /^[A-Za-z0-9._:-]{1,200}$/.test(entryId) && !entryId.includes('..');
}
