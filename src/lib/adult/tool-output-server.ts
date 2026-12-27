/**
 * A picture or clip a tool made from another (Relight, Upscale, Finish, Extend, Lip-sync…) is
 * linked to what it was made from (sqlite/adult-held.ts recordAdultHeldDerived), so it is held
 * exactly while its source is. Called once the file exists and before its address is handed out:
 * a link that can't be read or written throws, and the tool then fails instead of answering.
 */

import { sha256Hex } from '@/lib/comfyui/comfy-input-upload-server';
import { adultJobSources, recordAdultHeldDerived } from '@/lib/sqlite/adult-held';

export type ToolOutputSource = { url?: string; entryId?: string; bytes: Uint8Array };

export function linkToolOutput(
  owner: string | null | undefined,
  /**
   * What it was made from: its address, its Gallery entry when known, and the bytes read. Several
   * (a still and the face picture it was fixed with): held while any one is.
   */
  source: ToolOutputSource | readonly ToolOutputSource[],
  outputs: readonly { filename?: string; subfolder?: string; type?: string }[]
): void {
  const sources: readonly ToolOutputSource[] = Array.isArray(source)
    ? source
    : [source as ToolOutputSource];
  if (sources.length === 0) throw new Error('A tool result must name what it was made from.');
  linkToolOutputByHash(
    owner,
    sources.map(each => ({
      ...(each.url ? { url: each.url } : {}),
      ...(each.entryId ? { entryId: each.entryId } : {}),
      sha256: sha256Hex(each.bytes),
    })),
    outputs
  );
}

/**
 * linkToolOutput for the result of a queued job: linked to everything the job loaded, as recorded
 * when it was queued, and to `source`, what the tool read itself. A file's link replaces the one
 * before it, so it names them all. `promptId`: the last one the job was sent with.
 */
export function linkToolJobOutput(
  owner: string | null | undefined,
  promptId: string,
  source: readonly (Omit<ToolOutputSource, 'bytes'> & { bytes?: Uint8Array })[],
  outputs: readonly { filename?: string; subfolder?: string; type?: string }[]
): void {
  const sources = [
    ...adultJobSources(promptId),
    ...source.map(({ bytes, ...each }) => ({
      ...each,
      ...(bytes ? { sha256: sha256Hex(bytes) } : {}),
    })),
  ];
  const addresses = sources.flatMap(each => (each.url ? [each.url] : []));
  recordAdultHeldDerived(owner ?? null, sources, outputs, addresses);
}

/** linkToolOutput with the sources' content hashes already taken (a job's, recorded at queue). */
export function linkToolOutputByHash(
  owner: string | null | undefined,
  sources: readonly { url?: string; entryId?: string; sha256: string }[],
  outputs: readonly { filename?: string; subfolder?: string; type?: string }[]
): void {
  if (sources.length === 0) throw new Error('A tool result must name what it was made from.');
  recordAdultHeldDerived(
    owner ?? null,
    sources,
    outputs,
    sources.flatMap(each => (each.url ? [each.url] : []))
  );
}
