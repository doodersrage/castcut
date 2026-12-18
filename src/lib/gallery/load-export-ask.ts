/**
 * The server ask (page-export-held.ts) and a take's addresses (gallery-take-ask.ts) for the Gallery's
 * page-built saves (one picture, Download images, the ZIP). Loaded on demand, so each is bundled
 * once in its own chunk rather than copied into every chunk that can save pictures (#565). Call it
 * before anything is fetched: if they can't load, the save fails (closed). Client only.
 */
export async function loadGalleryExportAsk() {
  const [held, takeAsk] = await Promise.all([
    import('./page-export-held'),
    import('./gallery-take-ask'),
  ]);
  return { ...held, ...takeAsk };
}

/**
 * The server ask alone (page-export-held.ts), for the LoRA dataset and Story saves: the same
 * on-demand chunk. Call it before anything is fetched: if it can't load, the save fails (closed).
 */
export function loadPageExportHeld() {
  return import('./page-export-held');
}
