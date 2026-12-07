'use client';
/**
 * Base voices (Part 19): a Cast member with no voice is given one before their lines are read —
 * one introduction line (still-lines.ts baseVoiceLine) read on their own seed, kept on their Cast
 * record as their voice like an audition (cast/voice.ts takeCastVoiceFromClip, `base: true`) — or
 * every line is someone new. Cut gives them as it reads the lines; the episode autopilot gives them
 * before its run starts (useSceneScriptsState), so the server can read the lines ahead of the cut
 * (cut-ready-server.ts). One function for both: the same line, voice and seed, in the same order.
 */
import type { CharacterRecord } from '../character/os';
import { takeCastVoiceFromClip } from '../cast/voice';
import { renderNarrationLine } from './narration-client';
import { baseVoiceLine, speakerSeed } from './still-lines';

/** Give each of `members` a base voice, one after another; the names of those given one. */
export async function giveBaseVoices(
  members: readonly Pick<CharacterRecord, 'id' | 'name' | 'traits'>[],
  onStatus?: (member: Pick<CharacterRecord, 'id' | 'name'>) => void
): Promise<string[]> {
  const gave: string[] = [];
  for (const who of members) {
    onStatus?.(who);
    const sex: 'woman' | 'man' = who.traits?.sex === 'man' ? 'man' : 'woman';
    const url = await renderNarrationLine({
      line: baseVoiceLine(who.name),
      speaker: sex,
      seed: speakerSeed(who.id),
    }).catch(() => undefined);
    if (url && !(await takeCastVoiceFromClip({ castId: who.id, clipUrl: url, base: true }))) {
      gave.push(who.name);
    }
  }
  return gave;
}
