/**
 * Whether each clip's file has a sound track, read as the film export reads it (server-encode.ts
 * clipAudioSec): the Cut preview lays out a hard cut between two clips with sound as the export
 * cuts it (join-crossfade.ts, #477). Null: unknown — not read, refused, or not answered in time.
 */
import 'server-only';

import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { resolvePromptDataDir } from '../prompt/data-paths';
import { holdWorkFolder } from '../storage/work-folders-server';
import { fetchFilmShotBytes } from '../video/shot-fetch';
import { clipAudioSec, extForShot, resolveFfmpegBinary } from '../video/server-encode';
import { stopIfPageGone } from '../server/page-child-server';

/** Reads at a time, across every request (one shared queue; the rest wait their turn). */
export const CLIP_SOUND_CONCURRENCY = 3;
/** One clip's probe is stopped after this long (its sound unknown then). */
export const CLIP_SOUND_PROBE_MS = 20_000;
/** A file larger than this isn't probed (its sound unknown): what the film fetch allows. */
const CLIP_SOUND_MAX_BYTES = 250 * 1024 * 1024;

export type ClipSoundQuery = { key: string; url: string; entryId?: string };

let running = 0;
const waiting: Array<() => void> = [];

/** One of the shared read slots (CLIP_SOUND_CONCURRENCY), released by the returned call. */
async function readSlot(): Promise<() => void> {
  if (running >= CLIP_SOUND_CONCURRENCY) {
    await new Promise<void>(resolve => waiting.push(resolve));
  } else {
    running += 1;
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const next = waiting.shift();
    // The slot passes straight to the next read waiting; else it is free.
    if (next) next();
    else running -= 1;
  };
}

export async function readClipSoundTracks(
  clips: ClipSoundQuery[],
  context: { requestOrigin?: string; userId?: string | null },
  /** Tests: a stand-in ffmpeg and a shorter probe limit. */
  testing?: { ffmpeg?: string; probeMs?: number }
): Promise<Record<string, boolean | null>> {
  const out: Record<string, boolean | null> = {};
  for (const clip of clips) out[clip.key] = null;
  const ffmpeg = testing?.ffmpeg ?? (await resolveFfmpegBinary());
  const probeMs = testing?.probeMs ?? CLIP_SOUND_PROBE_MS;
  if (!ffmpeg || clips.length === 0) return out;
  const workDir = path.join(
    /* turbopackIgnore: true */ resolvePromptDataDir(),
    'film-work',
    `clip-sound-${randomUUID()}`
  );
  // Held while it reads: the Storage page's clear-up never offers it.
  const releaseWork = holdWorkFolder(workDir);
  try {
    await fs.mkdir(/* turbopackIgnore: true */ workDir, { recursive: true });
    await Promise.all(
      clips.map(async (clip, index) => {
        const release = await readSlot();
        let file: string | null = null;
        try {
          stopIfPageGone();
          const fetched = await fetchFilmShotBytes({
            url: clip.url,
            entryId: clip.entryId,
            userId: context.userId,
            requestOrigin: context.requestOrigin,
          });
          if (!fetched.buffer.byteLength || fetched.buffer.byteLength > CLIP_SOUND_MAX_BYTES)
            return;
          const ext = extForShot('clip', fetched.contentType, fetched.filenameHint || clip.url);
          file = path.join(/* turbopackIgnore: true */ workDir, `clip-${index}.${ext}`);
          await fs.writeFile(/* turbopackIgnore: true */ file, fetched.buffer);
          // The export's own test: a sound track ffmpeg can read through (no track: no sound).
          // Killed with the page or past the limit: that says nothing (unknown), never "none".
          const started = Date.now();
          const sec = await clipAudioSec(ffmpeg, file, { timeoutMs: probeMs, withPage: true });
          stopIfPageGone();
          if (sec !== null) out[clip.key] = true;
          else if (Date.now() - started < probeMs - 50) out[clip.key] = false;
        } catch {
          // Unknown: refused (the owner rule, the picture verdict), not fetched, or the page went.
        } finally {
          if (file)
            await fs.rm(/* turbopackIgnore: true */ file, { force: true }).catch(() => undefined);
          release();
        }
      })
    );
  } catch {
    // The work folder couldn't be made: what was read stands.
  } finally {
    await fs
      .rm(/* turbopackIgnore: true */ workDir, { recursive: true, force: true })
      .catch(() => undefined);
    releaseWork();
  }
  return out;
}
