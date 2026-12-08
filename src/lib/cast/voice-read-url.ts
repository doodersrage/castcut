/**
 * A read line's view URL as a ComfyUI input file. Pure, with no 'use client': the server's run
 * (run-animate-server.ts) calls it too. Imported from voice-read-client.ts on the server, Next
 * swaps it for a stub that throws ("Attempted to call comfyInputFileOfViewUrl() from the
 * server"), and every talking clip of a server run failed to queue (4–6 Dec 2026).
 */

/** The read line as a ComfyUI input file (`subfolder/name`), from its view URL; else null. */
export function comfyInputFileOfViewUrl(url: string | undefined): string | null {
  if (!url) return null;
  const query = url.includes('?') ? url.slice(url.indexOf('?') + 1) : '';
  const params = new URLSearchParams(query);
  const name = params.get('filename')?.trim();
  if (!name || params.get('type') !== 'input') return null;
  const subfolder = params.get('subfolder')?.trim();
  return subfolder ? `${subfolder}/${name}` : name;
}
