/**
 * A picture or clip a tool made from another (Relight, Upscale, Finish, Extend, Lip-sync…) is
 * linked to what it was made from (sqlite/adult-held.ts recordAdultHeldDerived), so it is held
 * exactly while its source is. Called once the file exists and before its address is handed out:
 * a link that can't be read or written throws, and the tool then fails instead of answering.
 */

import { sha256Hex } from '@/lib/comfyui/comfy-input-upload-server';
import { adultJobSources, recordAdultHeldDerived } from '@/lib/sqlite/adult-held';
import type { ReadFrom } from './read-from-server';

/** `readFrom`: as its reader gave it; null when `bytes` are the picture as stored. */
export type ToolOutputSource = {
  url?: string;
  entryId?: string;
  bytes: Uint8Array;
  readFrom: ReadFrom | null;
};
/** The same, its content hash taken already. */
export type HashedSource = Omit<ToolOutputSource, 'bytes'> & { sha256: string };

/** What to record for these sources: each as read, as stored, and what a face picture was saved from. */
export const sourceRefs = (
  sources: readonly HashedSource[]
): { url?: string; entryId?: string; sha256?: string }[] =>
  sources.flatMap(({ url, entryId, sha256, readFrom }) => {
    const named = { ...(url ? { url } : {}), ...(entryId ? { entryId } : {}) };
    const stored = readFrom?.storedSha256 ?? sha256;
    return [
      { ...named, sha256 },
      ...(stored === sha256 ? [] : [{ ...named, sha256: stored }]),
      ...(readFrom?.savedFrom ?? []).map(from => ({ url: from, sha256: stored })),
    ];
  });

export const hashedSource = ({ bytes, ...each }: ToolOutputSource): HashedSource => ({
  ...each,
  sha256: sha256Hex(bytes),
});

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
  linkToolOutputByHash(owner, sources.map(hashedSource), outputs);
}

/**
 * linkToolOutput for the result of a queued job: linked to everything the job loaded, as recorded
 * when it was queued, and to `source`, what the tool read itself. A file's link replaces the one
 * before it, so it names them all. `promptId`: the last one the job was sent with.
 */
export function linkToolJobOutput(
  owner: string | null | undefined,
  promptId: string,
  /** One the tool didn't read itself has an address alone: the job's own record has its content. */
  source: readonly (ToolOutputSource | { url: string; bytes?: undefined })[],
  outputs: readonly { filename?: string; subfolder?: string; type?: string }[]
): void {
  const sources = [
    ...adultJobSources(promptId),
    ...source.flatMap(each =>
      each.bytes ? sourceRefs([hashedSource(each)]) : [{ url: each.url }]
    ),
  ];
  const addresses = sources.flatMap(each => (each.url ? [each.url] : []));
  recordAdultHeldDerived(owner ?? null, sources, outputs, addresses);
}

/** linkToolOutput with the sources' content hashes already taken (a job's, recorded at queue). */
export function linkToolOutputByHash(
  owner: string | null | undefined,
  sources: readonly HashedSource[],
  outputs: readonly { filename?: string; subfolder?: string; type?: string }[]
): void {
  if (sources.length === 0) throw new Error('A tool result must name what it was made from.');
  const refs = sourceRefs(sources);
  recordAdultHeldDerived(
    owner ?? null,
    refs,
    outputs,
    refs.flatMap(each => (each.url ? [each.url] : []))
  );
}
