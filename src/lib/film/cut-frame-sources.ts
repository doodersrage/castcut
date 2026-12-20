/**
 * What a Cut preview shot shows came from, as the server knows it — asked about before a frame of
 * it is saved (useCutPreview exportFrame, page-export-held.ts). Framing crops a still in the page
 * (a `blob:` or `data:` address the server can't know), so its address from before is asked; a clip
 * that wouldn't load shows its still. Client-safe, pure.
 */
type ShotAddress = { url?: string | null; thumbUrl?: string | null };

export function cutFrameSources(
  prepared: readonly ShotAddress[],
  played: readonly ShotAddress[]
): string[][] {
  return played.map((shot, index) =>
    [prepared[index]?.url, shot.url, shot.thumbUrl].flatMap(url => {
      const trimmed = url?.trim() ?? '';
      return trimmed && !/^(blob|data):/i.test(trimmed) ? [trimmed] : [];
    })
  );
}

/**
 * Before a Cut frame is saved: refused, with the count and the reason, when this page's Gallery or
 * the server holds what it shows, it waits for its picture check, or it couldn't be checked; a
 * frame with nothing to ask about isn't saved (fail closed). `sources`: cutFrameSources' list for
 * the shot; `entryId`: its take.
 */
export async function refuseHeldCutFrame(
  sources: readonly string[],
  entryId: string | null | undefined,
  options: { fetcher?: typeof fetch; pageHeld?: (url: string) => boolean } = {}
): Promise<void> {
  if (sources.length === 0) throw new Error('This frame can’t be saved: its shot isn’t known.');
  const [{ refuseHeldPageSave }, { durableGalleryOriginalUrl }] = await Promise.all([
    import('../gallery/page-export-held'),
    import('../gallery/media-client'),
  ]);
  await refuseHeldPageSave(
    [...sources, entryId?.trim() ? durableGalleryOriginalUrl(entryId.trim()) : null],
    { what: 'frame', noun: 'picture', ...options }
  );
}
