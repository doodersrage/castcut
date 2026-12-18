/**
 * A picture or clip a tool made from another (Relight, Upscale, Finish, Extend, Lip-sync…) is
 * linked to what it was made from (sqlite/adult-held.ts recordAdultHeldDerived), so it is held
 * exactly while its source is. Called once the file exists and before its address is handed out:
 * a link that can't be read or written throws, and the tool then fails instead of answering.
 */

import { sha256Hex } from '@/lib/comfyui/comfy-input-upload-server';
import { recordAdultHeldDerived } from '@/lib/sqlite/adult-held';

export function linkToolOutput(
  owner: string | null | undefined,
  /** What it was made from: its address, its Gallery entry when known, and the bytes read. */
  source: { url?: string; entryId?: string; bytes: Uint8Array },
  outputs: readonly { filename?: string; subfolder?: string; type?: string }[]
): void {
  recordAdultHeldDerived(
    owner ?? null,
    {
      ...(source.url ? { url: source.url } : {}),
      ...(source.entryId ? { entryId: source.entryId } : {}),
      sha256: sha256Hex(source.bytes),
    },
    outputs,
    source.url && !source.url.startsWith('data:') ? source.url : undefined
  );
}
