'use client';

/**
 * Whether each clip's file has a sound track (POST /api/film/clip-sound, read as the export reads
 * it), kept per address: the Cut preview's join plan (cut-preview.ts, #477). True and false are
 * kept for the session; unknown (null: not read, refused, too slow, too large) is kept too, so a
 * clip like that isn't read again on every rebuild — asked again after UNKNOWN_KEEP_MS or a reload.
 */
const UNKNOWN_KEEP_MS = 10 * 60_000;
const known = new Map<string, { sound: boolean | null; at: number }>();

export async function clipSoundTracks(
  clips: ReadonlyArray<{ url: string; entryId?: string }>
): Promise<Map<string, boolean | null>> {
  const out = new Map<string, boolean | null>();
  const ask: Array<{ key: string; url: string; entryId?: string }> = [];
  for (const clip of clips) {
    if (!clip.url || out.has(clip.url)) continue;
    const hit = known.get(clip.url);
    if (hit && (hit.sound !== null || Date.now() - hit.at < UNKNOWN_KEEP_MS))
      out.set(clip.url, hit.sound);
    else {
      out.set(clip.url, null);
      ask.push({
        key: String(ask.length),
        url: clip.url,
        ...(clip.entryId ? { entryId: clip.entryId } : {}),
      });
    }
  }
  if (!ask.length) return out;
  const response = await fetch('/api/film/clip-sound', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({ clips: ask }),
  }).catch(() => null);
  if (!response?.ok) return out;
  const json = (await response.json().catch(() => null)) as {
    sound?: Record<string, boolean | null>;
  } | null;
  // Only a server answer is kept (a failed request is asked again next build).
  if (!json?.sound) return out;
  for (const clip of ask) {
    const value = json.sound[clip.key];
    const sound = typeof value === 'boolean' ? value : null;
    known.set(clip.url, { sound, at: Date.now() });
    out.set(clip.url, sound);
  }
  return out;
}
