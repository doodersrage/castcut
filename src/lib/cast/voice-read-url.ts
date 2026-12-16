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

/**
 * A talking clip's line that wasn't read in a kept voice, and why (issue #281): the clip goes
 * ahead on the sample, and the delivery written for the read goes unused — said, never silent.
 */
export type VoiceReadMiss = { notRead: string };

/** Why not read: the speaker has no kept voice. */
export const VOICE_READ_NO_VOICE = 'no voice kept';
/** Why not read: the run's owner may not have the kept voice's file (voice-input-access-server). */
export const VOICE_READ_SAMPLE_UNREADABLE = 'this account can’t use the voice sample';
/** Why not read: the read came back without a file ComfyUI can use. */
export const VOICE_READ_NOTHING = 'the voice engine gave back nothing';
/** Why not read: the read threw (the voice engine off, or failing). */
export const VOICE_READ_FAILED = 'the voice engine failed';

/** What came of a read (its URL, or what it threw): the ComfyUI input file, or why there is none. */
export function voiceReadOutcome(
  read: { url?: string } | { error: unknown }
): string | VoiceReadMiss {
  if ('error' in read) return { notRead: VOICE_READ_FAILED };
  return comfyInputFileOfViewUrl(read.url) ?? { notRead: VOICE_READ_NOTHING };
}
