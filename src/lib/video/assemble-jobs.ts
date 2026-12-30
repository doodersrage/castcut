/**
 * Film assemble jobs: held in memory while they run, the finished film written to `film-output/`.
 * Each is also recorded when it is queued, starts and ends (sqlite/server-jobs.ts), so after a
 * restart a finished one still serves its film (while the file is kept) and one that was
 * encoding reads as stopped by the restart.
 */

import type { SubtitleStyle } from './subtitle-style';
import { LONG_FORM_MIN_SHOTS, type FilmChapter, type FilmRange } from './film-finish';
import type { StoredLut } from './cut-lut';
import type { ContentCredentialsRequest, ContentCredentialsResult } from './content-credentials';
import type { CutSoundOptions } from '@/lib/video/cut-sound';
import { normalizeFilmTitleCard, type FilmTitleCard } from './polish';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { resolvePromptDataDir } from '../prompt/data-paths';
import { MAX_SERVER_GALLERY_FILM_BYTES, type FilmPlaylistShot } from '../media/kind';
import {
  adultCutShortFilmMessage,
  adultFilmRefsOf,
  adultRefsCutShort,
  normalizeAdultFilmRefs,
  type AdultFilmRefs,
} from '../gallery/adult-check';
import { titledShots } from '../adult/film-sounds';
import {
  filmAsAsked,
  filmContents,
  InlineSoundNotCheckedError,
  linkFilmToContents,
  soundContentHeld,
} from '../adult/inline-sounds-server';
import type { FilmOutputProbe } from './output-probe';
import { probeFilmOutput } from './output-probe-server';
import { filmKeptGalleryEntry, type FilmKeepRequest, type FilmKept } from './film-keep';
import {
  forgetJournaledServerJob,
  journalServerJob,
  readJournaledServerJob,
} from '../sqlite/server-jobs';
import { addServerNotice } from '../sqlite/server-notices';
import { filmLeftOutNote, type FilmLeftOut } from './cut-overlay';
import { jobVisibleTo, type JobViewer } from '../auth/job-owner-server';
import {
  encodeFilmLongFormServer,
  encodeFilmPlaylistServer,
  isServerFilmEncodeAvailable,
  resolveFfmpegBinary,
  normalizeFilmCrossfadeSec,
  normalizeFilmResolution,
  type FilmResolutionPreset,
  type FilmServerEncodeResult,
} from './server-encode';

export type FilmAssembleJobStatus = 'queued' | 'running' | 'completed' | 'error';

export type FilmAssembleJob = {
  id: string;
  status: FilmAssembleJobStatus;
  ratio: number;
  label: string;
  error?: string;
  createdAt: number;
  updatedAt: number;
  mimeType?: string;
  extension?: string;
  byteLength?: number;
  width?: number;
  height?: number;
  /** The finished file read back (M4 F6): length, size, frame rate, sound, loudness. */
  outputProbe?: FilmOutputProbe;
  /** Relative path under data dir when completed. */
  outputRelativePath?: string;
  /** The film's subtitles as an .srt (cut-subtitles.ts), when there were any. */
  subtitlesSrt?: string;
  /** The chapters written into the file (file seconds), when there were any. */
  chapters?: FilmChapter[];
  /** Whether the film was signed with Content Credentials (when asked). */
  contentCredentials?: ContentCredentialsResult;
  /** Its stems .zip can be downloaded (?download=stems). */
  hasStems?: boolean;
  /** Kept on its Cast by the server (keepAs): the page uses this entry instead of keeping again. */
  kept?: FilmKept;
  /** Why it couldn't be kept here (the page then tries, as before). */
  keepError?: string;
  /**
   * What the sound-only raise did (sound-line-raise.ts soundLineRaiseNote), for the cut's notes.
   * Live answer only: never journaled.
   */
  soundLineNote?: string;
  /** What the film was made without (cut-overlay.ts filmLeftOutNote). Live answer only, as above. */
  leftOutNote?: string;
};

/** What a film was made of, for the adult check when it is downloaded (never in the job's answer). */
export type FilmAssembleAdultRefs = AdultFilmRefs;

type InternalJob = FilmAssembleJob & {
  /** Who started it (the signed-in user's id); absent with sign-in off. Never in the job's answer. */
  owner?: string;
  /** Its shots' media (adult-held-server.ts checks them again at each download). */
  adultRefs?: FilmAssembleAdultRefs;
  buffer?: Buffer;
  /** The stems .zip (in memory only, like a fresh film's buffer). */
  stemsZip?: Buffer;
  /**
   * The data folder as it was when the job started (#177): every write and read of this job's
   * film uses it, so a folder change mid-encode can't send the film elsewhere. Never in the job's
   * answer or its record; a recorded job read back after a restart uses the folder of the day.
   */
  dataDir?: string;
};

/** Where a job's film lives: the folder it started with, else the current one. */
function jobDataDir(job: Pick<InternalJob, 'dataDir'> | null | undefined): string {
  return job?.dataDir ?? resolvePromptDataDir();
}

// On globalThis like the clip jobs (clip-jobs-server.ts): a dev reload of this module, or a
// second copy of it, still finds the jobs started before.
const jobs = ((globalThis as { __castcutFilmJobs?: Map<string, InternalJob> }).__castcutFilmJobs ??=
  new Map<string, InternalJob>());
/** Why the finished film couldn't be saved, in words a person can act on. */
export function filmWriteFailure(error: unknown, dataDir: string): string {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === 'ENOSPC') {
    return 'The server’s disk is full, so the film couldn’t be saved. Free some space and cut again.';
  }
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
    return `The server can’t write to its data folder (${dataDir}), so the film couldn’t be saved. Check that folder’s permissions.`;
  }
  return `The film couldn’t be saved on the server: ${error instanceof Error ? error.message : String(error)}`;
}

const MAX_JOBS = 40;
/** Where a finished film is written, relative to the data folder (`film-output/<id>.<ext>`). */
const FILM_OUTPUT_PATH = /^film-output[\\/][A-Za-z0-9-]+\.(mp4|mov)$/;
const MAX_AGE_MS = 60 * 60 * 1000;

function outputDir(dataDir = resolvePromptDataDir()): string {
  return path.join(/* turbopackIgnore: true */ dataDir, 'film-output');
}

/** Films older than this are gone from `film-output/` (a job's own download lasts an hour). */
export const FILM_OUTPUT_KEEP_MS = 24 * 60 * 60 * 1000;

/**
 * Finished films left in `film-output/` by jobs this process no longer remembers (a restart
 * forgets them, and pruneJobs only removes the ones it knows — H4). Only that folder's `.mp4` / `.mov`
 * files past `keepMs`, never one a job still holds. Returns how many went.
 */
export async function sweepStaleFilmOutputs(input: {
  dir: string;
  keepMs?: number;
  now?: number;
  held?: ReadonlySet<string>;
}): Promise<number> {
  const keepMs = input.keepMs ?? FILM_OUTPUT_KEEP_MS;
  const now = input.now ?? Date.now();
  let names: string[];
  try {
    names = await fs.readdir(input.dir);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const name of names) {
    if (!/^[A-Za-z0-9-]+\.(mp4|mov)$/.test(name) || input.held?.has(name)) continue;
    const file = path.join(input.dir, name);
    try {
      const stat = await fs.stat(file);
      if (!stat.isFile() || now - stat.mtimeMs <= keepMs) continue;
      await fs.rm(file, { force: true });
      removed += 1;
    } catch {
      // gone already, or not ours to read: leave it
    }
  }
  return removed;
}

/** Once per server process, on the first encode: sweep what earlier processes left. */
function sweepOnce(): void {
  const flag = globalThis as { __castcutFilmOutputSwept?: boolean };
  if (flag.__castcutFilmOutputSwept) return;
  flag.__castcutFilmOutputSwept = true;
  const held = new Set(
    [...jobs.values()].flatMap(job =>
      job.outputRelativePath ? [path.basename(job.outputRelativePath)] : []
    )
  );
  void sweepStaleFilmOutputs({ dir: outputDir(), held }).catch(() => undefined);
}

function pruneJobs(): void {
  const now = Date.now();
  for (const [id, job] of jobs) {
    if (now - job.updatedAt > MAX_AGE_MS) {
      jobs.delete(id);
      forgetJournaledServerJob('film', id);
      if (job.outputRelativePath) {
        void fs
          .unlink(path.join(/* turbopackIgnore: true */ jobDataDir(job), job.outputRelativePath))
          .catch(() => undefined);
      }
    }
  }
  while (jobs.size > MAX_JOBS) {
    const oldest = [...jobs.entries()].sort((a, b) => a[1].createdAt - b[1].createdAt)[0];
    if (!oldest) break;
    jobs.delete(oldest[0]);
  }
}

function publicJob(job: InternalJob): FilmAssembleJob {
  const {
    buffer: _buffer,
    stemsZip,
    owner: _owner,
    adultRefs: _adultRefs,
    dataDir: _dataDir,
    ...rest
  } = job;
  return { ...rest, ...(stemsZip ? { hasStems: true } : {}) };
}

/** Record a job as it is now, with whose it is; its stems stay in memory, so a recorded one has none. */
function record(job: InternalJob): void {
  const {
    hasStems: _hasStems,
    soundLineNote: _soundLineNote,
    leftOutNote: _leftOutNote,
    ...rest
  } = publicJob(job);
  journalServerJob('film', {
    ...rest,
    ...(job.owner ? { owner: job.owner } : {}),
    ...(job.adultRefs ? { adultRefs: job.adultRefs } : {}),
  });
}

/** A job, from memory while this process holds it, else as recorded (sqlite/server-jobs.ts). */
export function getFilmAssembleJob(id: string): FilmAssembleJob | null {
  const job = jobs.get(id.trim());
  if (!job) {
    const recorded = readJournaledServerJob<InternalJob>('film', id);
    return recorded ? publicJob(recorded) : null;
  }
  return publicJob(job);
}

/**
 * The jobs this process holds, as getFilmAssembleJob gives each, with whose each is (the jobs
 * status, api/jobs).
 */
export function listFilmAssembleJobs(): Array<FilmAssembleJob & { owner: string | null }> {
  return [...jobs.values()].map(job => ({ ...publicJob(job), owner: job.owner || null }));
}

/**
 * What a job's film was made of, as recorded when it started; null when there is no such job or
 * it was recorded without them (by an earlier version) — then nothing says whether it may leave.
 */
export function filmAssembleJobAdultRefs(id: string): FilmAssembleAdultRefs | null {
  const job = jobs.get(id.trim()) ?? readJournaledServerJob<InternalJob>('film', id);
  return normalizeAdultFilmRefs(job?.adultRefs);
}

/** Whose a job is: its owner's id, null when none was recorded; undefined: no such job. */
export function filmAssembleJobOwner(id: string): string | null | undefined {
  const job = jobs.get(id.trim()) ?? readJournaledServerJob<InternalJob>('film', id);
  return job ? job.owner || null : undefined;
}

/** Whether an encode is queued or running (Cut's render queue waits for it to finish). */
export function filmAssembleBusy(): boolean {
  return [...jobs.values()].some(job => job.status === 'queued' || job.status === 'running');
}

/**
 * Forget a finished job whose film has been moved elsewhere (Cut's render queue keeps its own):
 * its bytes leave memory, and the file it pointed at is not touched.
 */
export function forgetFilmAssembleJob(id: string): void {
  jobs.delete(id.trim());
  forgetJournaledServerJob('film', id);
}

/** A finished job's stems .zip, while it is held (null: none, or gone). */
export function readFilmAssembleStems(id: string): Buffer | null {
  const job = jobs.get(id.trim());
  return job?.status === 'completed' ? (job.stemsZip ?? null) : null;
}

export async function readFilmAssembleOutput(id: string): Promise<Buffer | null> {
  const job: Pick<InternalJob, 'status' | 'buffer' | 'outputRelativePath' | 'dataDir'> | null =
    jobs.get(id.trim()) ?? getFilmAssembleJob(id);
  if (!job || job.status !== 'completed') {
    return null;
  }
  if (job.buffer) {
    return job.buffer;
  }
  // Only a film this server wrote (a recorded job's path is read back from the database).
  if (!job.outputRelativePath || !FILM_OUTPUT_PATH.test(job.outputRelativePath)) {
    return null;
  }
  try {
    return await fs.readFile(
      path.join(/* turbopackIgnore: true */ jobDataDir(job), job.outputRelativePath)
    );
  } catch {
    return null;
  }
}

export type StartFilmAssembleInput = {
  shots: FilmPlaylistShot[];
  resolution?: FilmResolutionPreset | string;
  crossfadeSec?: number;
  audioBedUrl?: string;
  stillMotion?: boolean;
  captions?: boolean;
  subtitles?: boolean;
  titleCard?: FilmTitleCard | null;
  musicLevel?: number;
  voiceLevel?: number;
  /** The film's colour look, its strength (0–1) and the automatic shot match (cut-look.ts). */
  look?: string;
  lookStrength?: number;
  matchShots?: boolean;
  /** Vertical / square cuts: the crop follows the face (cut-reframe.ts) — default on. */
  followFaces?: boolean;
  /** Clips under 25 fps get RIFE in-between frames; a light sharpen over the picture. */
  smoothMotion?: boolean;
  sharpen?: boolean;
  /** How the subtitles look (subtitle-style.ts). */
  subtitleStyle?: SubtitleStyle;
  /** A logo / watermark over the whole film (cut-overlay.ts). */
  logo?: { url: string; corner?: 'tl' | 'tr' | 'bl' | 'br' } | null;
  /** Music start / fades and the ambience track (cut-sound.ts). */
  sound?: CutSoundOptions | null;
  /** Just this part of the film, in the Cut monitor's seconds (film-finish.ts). */
  range?: FilmRange | null;
  /** Chapter marks from Cut's markers, in the monitor's seconds: written into the MP4. */
  chapters?: FilmChapter[];
  /** Shots before the ones the monitor shows (a "Previously on" recap). */
  leadShots?: number;
  /** Also write the mix's stems — dialogue, music, ambience, effects — as WAVs in a .zip. */
  stems?: boolean;
  /** The subtitles as a track in the MP4 too (players turn it on and off). */
  subtitleTrack?: boolean;
  /** Sign the film with Content Credentials (C2PA). */
  contentCredentials?: ContentCredentialsRequest | null;
  /** A master: ProRes 422 HQ and 24-bit PCM in a .mov (film-finish.ts filmCodec). */
  master?: boolean;
  /** "REVIEW" and the film's running timecode burned into the picture, top left. */
  reviewBurnIn?: boolean;
  /** Match every shot's colour to this one (its index in the shots) instead of the film's middle. */
  matchTo?: number | null;
  /** End credits, one line each, rolled after the last shot (polish.ts). */
  credits?: string[];
  /**
   * Keep the finished film on its Cast here, page open or not (film-keep.ts): the film as a
   * Gallery original and its entry in the server's Gallery. Not for a part or a master.
   */
  keepAs?: FilmKeepRequest | null;
  /** The film's LUT as the cut keeps it (cut-lut.ts). */
  lut?: StoredLut | null;
  /** Bring the film to this loudness (the export profile's target; film-finish.ts). */
  loudness?: { lufs: number; peakDbtp: number } | null;
  requestOrigin?: string;
  userId?: string | null;
};

/** The film's shots and sounds as they are asked about (inline-sounds-server.ts). */
type AskedFilm = Awaited<ReturnType<typeof filmAsAsked>>;

/**
 * What is asked about as the film is downloaded. `left`: what the encode really left out isn't in
 * the film and doesn't hold it (a picture that is in it at another place is still listed there).
 */
async function filmRefsOf(
  asked: AskedFilm,
  logoUrl: string | null | undefined,
  left?: FilmLeftOut
): Promise<AdultFilmRefs> {
  const gone = new Set(left?.overlays);
  const shots = asked.shots.map((shot, at) =>
    gone.has(at) ? { ...shot, pipUrl: undefined } : shot
  );
  const logo = left?.logo ? undefined : logoUrl;
  const contents = await filmContents({ shots, logo: { url: logo } }, asked);
  return adultFilmRefsOf(titledShots(shots), logo, asked.sounds, contents);
}

export async function startFilmAssembleJob(
  input: StartFilmAssembleInput
): Promise<FilmAssembleJob> {
  pruneJobs();
  sweepOnce();
  if (!Array.isArray(input.shots) || input.shots.length === 0) {
    throw new Error('Include at least one shot in the cut.');
  }
  // Checked again as it starts: a queued render's shot may have been withheld since it was lined
  // up (adult-held-server.ts).
  const { adultHeldIndexForShots, adultHeldShots } = await import('../gallery/adult-held-server');
  const asked = await filmAsAsked(input, input.userId).catch((error: unknown) => {
    if (!(error instanceof InlineSoundNotCheckedError)) throw error;
    throw new Error(`This film can't be made: ${error.message}`, { cause: error });
  });
  const over = [...asked.sounds, { url: input.logo?.url ?? undefined }];
  const heldIndex = await adultHeldIndexForShots(input.userId, asked.shots, over);
  if (heldIndex.unreadable) {
    const { adultRegisterUnreadableMessage } = await import('../gallery/adult-check');
    throw new Error(adultRegisterUnreadableMessage());
  }
  if (heldIndex.unread) {
    const { adultUnreadShotMessage } = await import('../gallery/adult-check');
    throw new Error(adultUnreadShotMessage());
  }
  const held = adultHeldShots(asked.shots, heldIndex);
  const soundsHeld = over.filter(ref => heldIndex.held(ref));
  const heldSounds = soundsHeld.length + ((await soundContentHeld(input.userId, asked)) ? 1 : 0);
  if (held.length > 0 || heldSounds > 0) {
    const { adultHeldBlockedMessage, adultHeldShotTitles, adultLegacyFilmNote } =
      await import('../gallery/adult-check');
    // Why, when the server worked it out (a film it can't check, an unreadable record).
    const note = adultLegacyFilmNote(
      heldIndex,
      held.map(({ shot }) => ({ url: shot.url, entryId: shot.entryId }))
    );
    const titles = [
      ...adultHeldShotTitles(held),
      ...Array.from({ length: heldSounds }, () => 'its sound or overlay'),
    ];
    throw new Error(`${adultHeldBlockedMessage(titles)}${note ? ` ${note}` : ''}`);
  }
  if (!(await isServerFilmEncodeAvailable())) {
    throw new Error('ffmpeg is not available. Install ffmpeg or use browser Cut.');
  }

  const adultRefs = await filmRefsOf(asked, input.logo?.url);
  const id = randomUUID();
  const now = Date.now();
  const job: InternalJob = {
    id,
    status: 'queued',
    ratio: 0,
    label: 'Queued',
    createdAt: now,
    updatedAt: now,
    ...(input.userId?.trim() ? { owner: input.userId.trim() } : {}),
    adultRefs,
    dataDir: resolvePromptDataDir(),
  };
  jobs.set(id, job);
  record(job);

  void runJob(id, input, asked);
  return getFilmAssembleJob(id)!;
}

async function runJob(id: string, input: StartFilmAssembleInput, asked: AskedFilm): Promise<void> {
  const job = jobs.get(id);
  if (!job) return;
  const dataDir = jobDataDir(job);
  job.status = 'running';
  job.label = 'Starting encode…';
  job.updatedAt = Date.now();
  record(job);

  try {
    // CASTCUT_DEBUG_CUT=1: the shots and options as received, beside the films (a sync or order
    // problem is read off what the encode was given, not guessed from the film).
    if (process.env.CASTCUT_DEBUG_CUT === '1') {
      const { writeFile } = await import('node:fs/promises');
      const { join } = await import('node:path');
      await writeFile(
        join(/* turbopackIgnore: true */ dataDir, `cut-debug-${id}.json`),
        JSON.stringify(input, null, 1)
      ).catch(() => undefined);
    }
    // A long film (a half-hour episode) is rendered in pieces and joined (server-encode.ts).
    const encode =
      input.shots.length > LONG_FORM_MIN_SHOTS
        ? encodeFilmLongFormServer
        : encodeFilmPlaylistServer;
    const result: FilmServerEncodeResult = await encode(
      input.shots,
      {
        resolution: normalizeFilmResolution(input.resolution),
        crossfadeSec: normalizeFilmCrossfadeSec(input.crossfadeSec),
        audioBedUrl: input.audioBedUrl,
        stillMotion: input.stillMotion === true,
        captions: input.captions === true,
        subtitles: input.subtitles === true,
        titleCard: normalizeFilmTitleCard(input.titleCard),
        musicLevel: input.musicLevel,
        voiceLevel: input.voiceLevel,
        look: input.look,
        lookStrength: input.lookStrength,
        matchShots: input.matchShots,
        followFaces: input.followFaces,
        smoothMotion: input.smoothMotion,
        sharpen: input.sharpen,
        subtitleStyle: input.subtitleStyle,
        logo: input.logo,
        sound: input.sound,
        range: input.range ?? null,
        chapters: input.chapters ?? [],
        leadShots: input.leadShots ?? 0,
        loudness: input.loudness ?? null,
        stems: input.stems === true,
        subtitleTrack: input.subtitleTrack === true,
        contentCredentials: input.contentCredentials ?? null,
        master: input.master === true,
        reviewBurnIn: input.reviewBurnIn === true,
        matchTo: input.matchTo ?? null,
        credits: input.credits ?? [],
        lut: input.lut ?? null,
        userId: input.userId,
        onProgress: (ratio, label) => {
          const current = jobs.get(id);
          if (!current) return;
          current.ratio = ratio;
          current.label = label;
          current.updatedAt = Date.now();
        },
      },
      input.requestOrigin
    );

    // Listed by what is in it: an overlay or logo the encode left out can't hold the film.
    const leftOutNote = filmLeftOutNote(result.leftOut);
    const encoded = jobs.get(id);
    if (encoded?.adultRefs && result.leftOut) {
      encoded.adultRefs = await filmRefsOf(asked, input.logo?.url, result.leftOut);
    }

    const relative = path.join('film-output', `${id}.${result.extension}`);
    const written = path.join(/* turbopackIgnore: true */ dataDir, relative);
    try {
      await fs.mkdir(/* turbopackIgnore: true */ outputDir(dataDir), { recursive: true });
      await fs.writeFile(written, result.buffer);
    } catch (error) {
      // No half film left behind, and a reason a person can act on (H1, ROADMAP §10).
      await fs.rm(written, { force: true }).catch(() => undefined);
      throw new Error(filmWriteFailure(error, dataDir));
    }
    // What the file turned out to be, checked against the cut's profile in Cut (M4 F6).
    const progress = jobs.get(id);
    if (progress) {
      progress.ratio = 0.99;
      progress.label = 'Checking the film…';
      progress.updatedAt = Date.now();
    }
    // Never fails the encode: the film is written; without a probe it just isn't checked.
    const outputProbe = await resolveFfmpegBinary()
      .then(ffmpeg => (ffmpeg ? probeFilmOutput(ffmpeg, written) : null))
      .catch(() => null);

    // On its Cast before it reads finished, so a page still waiting finds it kept.
    const keeping = jobs.get(id);
    const kept =
      input.keepAs && !input.range && !input.master && keeping
        ? await keepOnCast(keeping, input.keepAs, result, input.userId ?? null)
        : null;

    const current = jobs.get(id);
    if (!current) return;
    if (kept && 'entryId' in kept) current.kept = kept;
    else if (kept) current.keepError = kept.error;
    if (kept && 'entryId' in kept) {
      addServerNotice({
        key: `film:${id}`,
        owner: input.userId,
        title: 'Your film is ready',
        body: `It is on the Cast and in the Gallery.${leftOutNote ? ` The film ${leftOutNote}.` : ''}`,
        href: `/gallery?focus=${encodeURIComponent(kept.entryId)}`,
        tone: 'success',
      });
    }
    current.status = 'completed';
    current.ratio = 1;
    current.label = 'Encode complete';
    current.mimeType = result.mimeType;
    current.extension = result.extension;
    current.byteLength = result.buffer.byteLength;
    current.width = result.width;
    current.height = result.height;
    current.outputRelativePath = relative;
    if (result.subtitlesSrt) current.subtitlesSrt = result.subtitlesSrt;
    if (result.chapters?.length) current.chapters = result.chapters;
    if (result.soundLineNote) current.soundLineNote = result.soundLineNote;
    if (leftOutNote) current.leftOutNote = leftOutNote;
    if (outputProbe) current.outputProbe = outputProbe;
    current.buffer = result.buffer;
    if (result.stemsZip) current.stemsZip = result.stemsZip;
    if (result.contentCredentials) current.contentCredentials = result.contentCredentials;
    current.updatedAt = Date.now();
    record(current);
  } catch (error) {
    const current = jobs.get(id);
    if (!current) return;
    current.status = 'error';
    current.error = error instanceof Error ? error.message : 'Film encode failed.';
    current.label = 'Encode failed';
    current.updatedAt = Date.now();
    record(current);
    // A film meant for the Cast: said, as the page that cut it may be closed.
    if (input.keepAs) {
      addServerNotice({
        key: `film:${id}`,
        owner: input.userId,
        title: 'The film didn’t finish',
        body: current.error,
        href: '/cut',
        tone: 'danger',
      });
    }
  }
}

/**
 * Keep a finished film on its Cast from the server: its file as the Gallery original, then its
 * entry in the server's Gallery (the page's Gallery takes it on its next sync). Never fails the
 * encode: what went wrong is returned, and the page tries as before.
 */
async function keepOnCast(
  job: InternalJob,
  keep: FilmKeepRequest,
  result: FilmServerEncodeResult,
  userId: string | null
): Promise<FilmKept | { error: string }> {
  try {
    const { isServerStorageEnabled } = await import('../storage/server-storage');
    if (!isServerStorageEnabled()) return { error: 'No server storage.' };
    if (result.buffer.byteLength > MAX_SERVER_GALLERY_FILM_BYTES) {
      return { error: 'The film is too large to keep (max 220MB).' };
    }
    // Linked to its shots before its copy is written, as keepFinishedFilm does.
    const refs = normalizeAdultFilmRefs(job.adultRefs);
    if (!refs) return { error: 'The film can’t be checked before it is kept.' };
    if (adultRefsCutShort(refs)) return { error: adultCutShortFilmMessage('kept') };
    const { recordAdultKeptFilm } = await import('../sqlite/adult-held');
    recordAdultKeptFilm([job.owner, userId, ''], keep.entryId, refs);
    await linkFilmToContents([job.owner, userId, ''], keep.entryId, refs.contents ?? []);
    job.ratio = 0.995;
    job.label = 'Keeping the film on the Cast…';
    job.updatedAt = Date.now();
    const { persistGalleryOriginalFile } = await import('../gallery/media-store');
    const original = persistGalleryOriginalFile({
      userId,
      entryId: keep.entryId,
      buffer: result.buffer,
      contentType: result.mimeType || 'video/mp4',
      filename: `${keep.entryId}.${result.extension || 'mp4'}`,
    });
    const entry = filmKeptGalleryEntry(keep, {
      originalPath: original.relativePath,
      mimeType: result.mimeType || 'video/mp4',
      completedAt: Date.now(),
      userId,
    });
    const { writeNamespaceStorage } = await import('../sqlite/namespace-storage');
    writeNamespaceStorage('comfy-gallery', [entry], userId);
    return { entryId: keep.entryId, originalPath: original.relativePath };
  } catch (error) {
    console.warn('Could not keep a finished film on its Cast:', error);
    return { error: error instanceof Error ? error.message : 'Could not keep the film.' };
  }
}

/**
 * A finished server encode kept as a Gallery original, from the server's own copy (M6 D16). The
 * browser used to download the film and upload it back, and the upload's 80 MB cap refused any
 * film past it (a 10-minute 720p cut is), so long films were never kept on the Cast.
 */
export async function keepFinishedFilm(input: {
  jobId: string;
  entryId: string;
  userId: string | null;
  /** Who asks: only a job they may see is kept (the same rule as reading it, job-owner-server.ts). */
  viewer: JobViewer;
}): Promise<
  | { ok: true; originalPath: string }
  | { ok: false; status: 404 | 409 | 413 | 503; error: string; adultRegisterUnreadable?: true }
> {
  // Someone else's job reads as gone, like a job that isn't here: nothing is read or written.
  const owner = filmAssembleJobOwner(input.jobId);
  if (owner === undefined || !jobVisibleTo(owner, input.viewer)) {
    return { ok: false, status: 404, error: 'That encode is not here any more.' };
  }
  const job = getFilmAssembleJob(input.jobId);
  const buffer = job?.status === 'completed' ? await readFilmAssembleOutput(input.jobId) : null;
  if (!buffer) return { ok: false, status: 404, error: 'That encode is not here any more.' };
  if (buffer.byteLength > MAX_SERVER_GALLERY_FILM_BYTES) {
    return { ok: false, status: 413, error: 'The film is too large to keep (max 220MB).' };
  }
  // The kept copy follows the film's shots (adult check): linked before it is written, so it is
  // never served while one of them is held, now or later — as its download is
  // (refuseHeldFilmDownload). A film with no shot list can't be checked: not kept, as it isn't
  // downloaded.
  const refs = filmAssembleJobAdultRefs(input.jobId);
  if (!refs) {
    return {
      ok: false,
      status: 409,
      error:
        'This film can’t be checked before it is kept (it was made by an earlier version). Cut it again to keep it.',
    };
  }
  if (adultRefsCutShort(refs)) {
    return { ok: false, status: 409, error: adultCutShortFilmMessage('kept') };
  }
  const { recordAdultKeptFilm, isAdultRegisterUnreadable } = await import('../sqlite/adult-held');
  try {
    recordAdultKeptFilm([owner, input.userId, ''], input.entryId, refs);
    await linkFilmToContents([owner, input.userId, ''], input.entryId, refs.contents ?? []);
  } catch (error) {
    if (!isAdultRegisterUnreadable(error)) throw error;
    const { adultRegisterUnreadableSaveMessage } = await import('../gallery/adult-check');
    return {
      ok: false,
      status: 503,
      error: adultRegisterUnreadableSaveMessage('film', false),
      adultRegisterUnreadable: true,
    };
  }
  const { persistGalleryOriginalFile } = await import('../gallery/media-store');
  const original = persistGalleryOriginalFile({
    userId: input.userId,
    entryId: input.entryId,
    buffer,
    contentType: job?.mimeType || 'video/mp4',
    filename: `${input.entryId}.${job?.extension || 'mp4'}`,
  });
  return { ok: true, originalPath: original.relativePath };
}
