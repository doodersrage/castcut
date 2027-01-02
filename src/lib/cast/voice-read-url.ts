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
/** Why not read: the read threw, and what it said isn't one of the reasons below. */
export const VOICE_READ_FAILED = 'the voice engine failed';

/** What a read threw (narration-server.ts, voice-engine-server.ts) → why, in plain words. */
const VOICE_READ_WHY: readonly (readonly [RegExp, string])[] = [
  [/out of memory|allocation on device/i, 'the graphics card was full'],
  [
    /install didn.t finish/i,
    'the voice engine’s install didn’t finish (install it again in Settings)',
  ],
  [/voice engine is not installed/i, 'the voice engine isn’t installed'],
  [/voice engine is not running/i, 'the voice engine isn’t running'],
  [/voice sample is gone/i, 'the voice sample is gone from ComfyUI'],
  [/couldn.t fetch voice model/i, 'the voice engine couldn’t get its model'],
  [/line wasn.t kept/i, 'what its voice was made from couldn’t be recorded'],
  [/timed? ?out/i, 'the voice engine took too long'],
  [/fetch failed|ECONNREFUSED|ECONNRESET|socket/i, 'the voice engine stopped answering'],
];

/** Never the error's own words: they can hold paths and addresses. */
function voiceReadWhy(error: unknown): string {
  const said = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  return VOICE_READ_WHY.find(([pattern]) => pattern.test(said))?.[1] ?? VOICE_READ_FAILED;
}

/** What came of a read (its URL, or what it threw): the ComfyUI input file, or why there is none. */
export function voiceReadOutcome(
  read: { url?: string } | { error: unknown }
): string | VoiceReadMiss {
  if ('error' in read) return { notRead: voiceReadWhy(read.error) };
  return comfyInputFileOfViewUrl(read.url) ?? { notRead: VOICE_READ_NOTHING };
}
