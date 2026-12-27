/**
 * Assemble stills and clips into one video — on the server (ffmpeg, /api/film/assemble) when it
 * can, else in the browser (paint onto a canvas and record it) — and keep it in the Gallery.
 * Shared: Gallery's stitch, Video continue, and Play's film cuts (character-film-assemble.ts).
 */

import type { SubtitleStyle } from './subtitle-style';
import type { FilmChapter, FilmRange } from './film-finish';
import type { StoredLut } from './cut-lut';
import type { ContentCredentialsRequest, ContentCredentialsResult } from './content-credentials';
import type { FilmOutputProbe } from './output-probe';
import type { CutSoundOptions } from '@/lib/video/cut-sound';
import { downloadFilmBlob } from './blob-download';
import { addComfyGalleryEntry, loadComfyGallery } from '../gallery/comfyui-gallery';
import { markServerNoticeSaid } from '../app/server-notices-client';
import { filmKeptGalleryEntry, type FilmKeepRequest, type FilmKept } from './film-keep';
import { loadComfyUiSettings } from '../comfyui/settings';
import {
  canStampAssembledFilm,
  MAX_GALLERY_FILM_BYTES,
  DEFAULT_STILL_HOLD_SEC,
  filmDownloadFilename,
  type FilmPlaylistShot,
} from '../media/kind';
import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery-entry';
import {
  isGalleryEntryHidden,
  pictureCheckHold,
  type GalleryAdultCheck,
} from '../gallery/adult-check';
import { pictureCheckHoldWanted } from '../gallery/picture-check';
import {
  durableGalleryOriginalUrl,
  persistGalleryOriginal,
  persistGalleryOriginalFromFilmJob,
} from '../gallery/media-client';
import { galleryStitchShots, MIN_GALLERY_STITCH_CLIPS } from '../gallery/video-stitch';
import { clipTrimWindow } from '../clip/trim';
import { drawCaption, drawCover, drawTitleCard } from './cut-canvas-draw';
import type { CutRecipe } from './cut-recipe';
import {
  FILM_PRESET_SIZE,
  isFixedCanvasFilmResolution,
  normalizeFilmResolution,
  type FilmResolutionPreset,
} from './resolution';
import {
  captionOpacity,
  normalizeFilmTitleCard,
  filmShotCaption,
  stillMotionZoom,
  TITLE_CARD_SEC,
  type FilmTitleCard,
} from './polish';
import {
  isAnimatedImageShotUrl,
  readAnimatedImageLoopDurationMs,
  sniffAnimatedImageMime,
} from './animated-image-timeline';
import { FILM_FPS } from './film-fps';

const MAX_EDGE = 1280;
/** The browser fallback records at the film's one rate (film-fps.ts), as the server renders. */
const FRAME_RATE = FILM_FPS;
const VIDEO_BITS_PER_SECOND = 3_000_000;

/** How long status asks may keep failing before the encode is given up on. */
const STATUS_RETRY_MS = 2 * 60_000;
/** Tries at downloading the finished film. */
const DOWNLOAD_TRIES = 3;

export type AssembleFilmProgress = {
  ratio: number;
  label: string;
};

export type AssembleFilmOptions = {
  onProgress?: (progress: AssembleFilmProgress) => void;
  /** Prefer server ffmpeg when available (default true). */
  preferServer?: boolean;
  resolution?: FilmResolutionPreset;
  crossfadeSec?: number;
  audioBedUrl?: string;
  /** Slow push-in / pull-out on stills. */
  stillMotion?: boolean;
  /** Short caption per shot from its title. */
  captions?: boolean;
  /** Burn in what is said (and the narration) as subtitles — server encode only. */
  subtitles?: boolean;
  /** How the subtitles look (subtitle-style.ts). */
  subtitleStyle?: SubtitleStyle;
  /** Opening title card. */
  titleCard?: FilmTitleCard | null;
  /** Music bed / lines gain (server encode only; audio-mix-levels.ts). */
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
  /** Bring the film to this loudness (the export profile's target; film-finish.ts). */
  loudness?: { lufs: number; peakDbtp: number } | null;
  /** Also write the mix's stems — dialogue, music, ambience, effects — as WAVs in a .zip. */
  stems?: boolean;
  /** The subtitles as a track in the MP4 too (players turn it on and off). */
  subtitleTrack?: boolean;
  /** Sign the film with Content Credentials (C2PA), naming the engines that made its shots. */
  contentCredentials?: ContentCredentialsRequest;
  /** A master: ProRes 422 HQ and 24-bit PCM in a .mov (server encode only). */
  master?: boolean;
  /** "REVIEW" and the film's running timecode burned into the picture, top left. */
  reviewBurnIn?: boolean;
  /** Match every shot's colour to this one (its index in the shots) instead of the film's middle. */
  matchTo?: number | null;
  /** End credits, one line each, rolled after the last shot (polish.ts). */
  credits?: string[];
  /** The film's LUT as the cut keeps it (cut-lut.ts). */
  lut?: StoredLut | null;
  /** Keep it on its Cast from the server, page open or not (film-keep.ts; server encode only). */
  keepAs?: FilmKeepRequest | null;
};

export type AssembledFilmResult = {
  blob: Blob;
  mimeType: string;
  extension: string;
  encodePath: 'server' | 'browser';
  /** The film's subtitles as an .srt (server encodes with subtitles on). */
  subtitlesSrt?: string;
  /** The finished file read back on the server (M4 F6). */
  outputProbe?: FilmOutputProbe;
  /** What the server's sound-only raise did (sound-line-raise.ts), for the cut's notes. */
  soundLineNote?: string;
  /** The overlays or logo the server made the film without (cut-overlay.ts), for the cut's notes. */
  leftOutNote?: string;
  /** The server encode's job: the film is kept from the server's copy (M6 D16). */
  serverJobId?: string;
  /** Already kept on its Cast by the server (keepAs). */
  serverKept?: FilmKept;
  /** The chapters written into the file (file seconds). */
  chapters?: FilmChapter[];
  /** Whether the film was signed with Content Credentials (when asked). */
  contentCredentials?: ContentCredentialsResult;
  /** The stems .zip (dialogue, music, ambience, effects), when asked for. */
  stemsZip?: Blob;
};

function even(value: number): number {
  const rounded = Math.max(2, Math.round(value));
  return rounded % 2 === 0 ? rounded : rounded + 1;
}

function fitSize(width: number, height: number): { width: number; height: number } {
  const w = width > 0 ? width : 1024;
  const h = height > 0 ? height : 1024;
  const edge = Math.max(w, h);
  if (edge <= MAX_EDGE) {
    return { width: even(w), height: even(h) };
  }
  const scale = MAX_EDGE / edge;
  return { width: even(w * scale), height: even(h * scale) };
}

function pickRecorderMime(): { mimeType: string; extension: string } {
  const candidates = [
    { mimeType: 'video/webm;codecs=vp9', extension: 'webm' },
    { mimeType: 'video/webm;codecs=vp8', extension: 'webm' },
    { mimeType: 'video/webm', extension: 'webm' },
    { mimeType: 'video/mp4', extension: 'mp4' },
  ];
  for (const candidate of candidates) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(candidate.mimeType)) {
      return candidate;
    }
  }
  return { mimeType: '', extension: 'webm' };
}

/** A server encode with no new progress this long has stalled (a long episode keeps reporting). */
export const SERVER_ENCODE_STALL_MS = 10 * 60_000;
/** The longest any server encode is waited for. */
export const SERVER_ENCODE_MAX_MS = 4 * 60 * 60_000;

/**
 * Whether to stop waiting for a server encode: no change in its progress for
 * {@link SERVER_ENCODE_STALL_MS}, or {@link SERVER_ENCODE_MAX_MS} in all. A fixed count of polls
 * (about five minutes) gave up on a 30-minute episode that took 6.5 (2026-11-07).
 */
export function serverEncodeGivenUp(startedAt: number, lastChangeAt: number, now: number): boolean {
  return now - lastChangeAt > SERVER_ENCODE_STALL_MS || now - startedAt > SERVER_ENCODE_MAX_MS;
}

function wait(ms: number): Promise<void> {
  return new Promise(resolve => {
    window.setTimeout(resolve, ms);
  });
}

function isSameOriginUrl(url: string): boolean {
  if (typeof window === 'undefined') {
    return url.startsWith('/');
  }
  if (url.startsWith('/')) {
    return true;
  }
  try {
    return new URL(url, window.location.origin).origin === window.location.origin;
  } catch {
    return false;
  }
}

async function resolvePlayableUrl(url: string): Promise<{ src: string; revoke?: () => void }> {
  if (!isSameOriginUrl(url) && !url.startsWith('blob:') && !url.startsWith('data:')) {
    return { src: url };
  }
  if (url.startsWith('blob:') || url.startsWith('data:')) {
    return { src: url };
  }
  // Same-origin: fetch with cookies (crossOrigin=anonymous would omit them and break auth).
  const response = await fetch(url, {
    credentials: 'same-origin',
    headers: { Accept: 'image/*,video/*,*/*' },
  });
  if (!response.ok) {
    throw new Error(
      response.status === 401 || response.status === 403
        ? 'Could not load that clip (sign-in required).'
        : `Could not load that clip (HTTP ${response.status}).`
    );
  }
  const blob = await response.blob();
  if (blob.size === 0) {
    throw new Error('Could not load that clip (empty file).');
  }
  const objectUrl = URL.createObjectURL(blob);
  return {
    src: objectUrl,
    revoke: () => URL.revokeObjectURL(objectUrl),
  };
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    if (!isSameOriginUrl(url) && !url.startsWith('blob:') && !url.startsWith('data:')) {
      image.crossOrigin = 'anonymous';
    }
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Could not load that still.'));
    image.src = url;
  });
}

function loadVideo(url: string): Promise<HTMLVideoElement> {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    if (!isSameOriginUrl(url) && !url.startsWith('blob:') && !url.startsWith('data:')) {
      video.crossOrigin = 'anonymous';
    }
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.onloadeddata = () => resolve(video);
    video.onerror = () => reject(new Error('Could not load that clip.'));
    video.src = url;
  });
}

async function paintFor(
  context: CanvasRenderingContext2D,
  draw: (elapsedSec: number) => void,
  durationSec: number
): Promise<void> {
  const start = performance.now();
  const until = start + durationSec * 1000;
  const tick = () =>
    new Promise<void>(resolve => {
      const step = () => {
        draw((performance.now() - start) / 1000);
        if (performance.now() >= until) {
          resolve();
          return;
        }
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
  await tick();
}

async function loadShotBytes(url: string): Promise<ArrayBuffer> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error('Could not load that clip.');
  }
  return response.arrayBuffer();
}

type ImageDecoderLike = {
  tracks: {
    ready: Promise<void>;
    selectedTrack: { frameCount: number } | null;
  };
  decode: (options: { frameIndex: number }) => Promise<{ image: VideoFrame }>;
  close: () => void;
};

function imageDecoderCtor():
  (new (init: { data: BufferSource; type: string }) => ImageDecoderLike) | undefined {
  return (
    globalThis as {
      ImageDecoder?: new (init: { data: BufferSource; type: string }) => ImageDecoderLike;
    }
  ).ImageDecoder;
}

async function paintAnimatedImage(
  context: CanvasRenderingContext2D,
  url: string,
  canvasWidth: number,
  canvasHeight: number,
  holdSec?: number
): Promise<void> {
  const fallbackHold = holdSec && holdSec > 0 ? holdSec : DEFAULT_STILL_HOLD_SEC;
  let buffer: ArrayBuffer | null = null;
  try {
    buffer = await loadShotBytes(url);
  } catch {
    buffer = null;
  }
  const bytes = buffer ? new Uint8Array(buffer) : null;

  const Decoder = imageDecoderCtor();
  const mime = bytes ? sniffAnimatedImageMime(bytes, url) : null;
  if (Decoder && buffer && mime) {
    try {
      const decoder = new Decoder({ data: buffer, type: mime });
      await decoder.tracks.ready;
      const frameCount = decoder.tracks.selectedTrack?.frameCount ?? 0;
      if (frameCount >= 1) {
        for (let index = 0; index < frameCount; index += 1) {
          const { image } = await decoder.decode({ frameIndex: index });
          const delaySec = Math.max(1 / FRAME_RATE, (image.duration ?? 40_000) / 1_000_000);
          await paintFor(
            context,
            () =>
              drawCover(
                context,
                image,
                image.displayWidth,
                image.displayHeight,
                canvasWidth,
                canvasHeight
              ),
            delaySec
          );
          image.close();
        }
        decoder.close();
        if (frameCount === 1) {
          await wait(Math.max(0, fallbackHold * 1000 - 1000 / FRAME_RATE));
        }
        return;
      }
      decoder.close();
    } catch {
      // Fall through to <img> playback.
    }
  }

  const image = await loadImage(url);
  const parsedMs = bytes ? readAnimatedImageLoopDurationMs(bytes, mime) : null;
  const durationSec = parsedMs && parsedMs > 0 ? parsedMs / 1000 : fallbackHold;
  await paintFor(
    context,
    () =>
      drawCover(context, image, image.naturalWidth, image.naturalHeight, canvasWidth, canvasHeight),
    durationSec
  );
}

/** Seek a loaded video and wait for the frame (no-op at 0 on a fresh load). */
function seekVideo(video: HTMLVideoElement, time: number): Promise<void> {
  if (!(time > 0)) {
    video.currentTime = 0;
    return Promise.resolve();
  }
  return new Promise(resolve => {
    const done = () => {
      video.removeEventListener('seeked', done);
      resolve();
    };
    video.addEventListener('seeked', done);
    video.currentTime = time;
    window.setTimeout(done, 3_000);
  });
}

async function probeSize(shots: FilmPlaylistShot[]): Promise<{ width: number; height: number }> {
  for (const shot of shots) {
    try {
      if (shot.kind === 'clip' && !isAnimatedImageShotUrl(shot.url)) {
        const video = await loadVideo(shot.url);
        const size = fitSize(video.videoWidth, video.videoHeight);
        video.removeAttribute('src');
        video.load();
        return size;
      }
      const image = await loadImage(shot.url);
      return fitSize(image.naturalWidth, image.naturalHeight);
    } catch {
      // Try the next shot for a usable frame size.
    }
  }
  return { width: 1024, height: 1024 };
}

/** The `/api/film/assemble` request for these shots and options (also a queued render's). */
export function filmAssembleRequestBody(
  shots: FilmPlaylistShot[],
  options?: AssembleFilmOptions
): Record<string, unknown> {
  return {
    shots,
    resolution: options?.resolution ?? '720p',
    crossfadeSec: options?.crossfadeSec ?? 0,
    audioBedUrl: options?.audioBedUrl,
    stillMotion: options?.stillMotion === true,
    captions: options?.captions === true,
    subtitles: options?.subtitles === true,
    titleCard: normalizeFilmTitleCard(options?.titleCard),
    musicLevel: options?.musicLevel,
    voiceLevel: options?.voiceLevel,
    look: options?.look,
    lookStrength: options?.lookStrength,
    matchShots: options?.matchShots === true,
    followFaces: options?.followFaces !== false,
    smoothMotion: options?.smoothMotion === true,
    sharpen: options?.sharpen === true,
    subtitleStyle: options?.subtitleStyle,
    logo: options?.logo ?? undefined,
    sound: options?.sound ?? undefined,
    ...(options?.range ? { range: options.range } : {}),
    ...(options?.chapters?.length ? { chapters: options.chapters } : {}),
    ...(options?.leadShots ? { leadShots: options.leadShots } : {}),
    ...(options?.loudness ? { loudness: options.loudness } : {}),
    ...(options?.stems ? { stems: true } : {}),
    ...(options?.subtitleTrack ? { subtitleTrack: true } : {}),
    ...(options?.contentCredentials ? { contentCredentials: options.contentCredentials } : {}),
    ...(options?.master ? { master: true } : {}),
    ...(options?.reviewBurnIn ? { reviewBurnIn: true } : {}),
    ...(options?.matchTo != null ? { matchTo: options.matchTo } : {}),
    ...(options?.credits?.length ? { credits: options.credits } : {}),
    ...(options?.lut ? { lut: options.lut } : {}),
    ...(options?.keepAs ? { keepAs: options.keepAs } : {}),
  };
}

async function assembleFilmBlobOnServer(
  shots: FilmPlaylistShot[],
  options?: AssembleFilmOptions
): Promise<AssembledFilmResult | null> {
  if (typeof window === 'undefined' || options?.preferServer === false) {
    return null;
  }
  // Once the server has the job, its failure is the answer: the browser recorder draws pictures
  // only (no narration, music or clip sound), so it is a fallback for no server, not for a slow one.
  let started = false;
  try {
    const availableRes = await fetch('/api/film/assemble', { method: 'GET' });
    if (!availableRes.ok) {
      return null;
    }
    const availableJson = (await availableRes.json()) as { available?: boolean };
    if (!availableJson.available) {
      return null;
    }

    options?.onProgress?.({ ratio: 0.04, label: 'Starting server encode…' });
    const startRes = await fetch('/api/film/assemble', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(filmAssembleRequestBody(shots, options)),
    });
    if (!startRes.ok) {
      const errBody = (await startRes.json().catch(() => null)) as { error?: string } | null;
      throw new Error(
        errBody?.error || `Server film encode unavailable (HTTP ${startRes.status}).`
      );
    }
    const startJson = (await startRes.json()) as { job?: { id?: string } };
    const jobId = startJson.job?.id?.trim();
    if (!jobId) {
      throw new Error('Server film encode did not return a job id.');
    }
    started = true;

    const startedAt = Date.now();
    let lastChangeAt = startedAt;
    let lastSeen = '';
    // A status ask that fails on the way (a blip, a busy server) is asked again: one failed
    // poll ended a 4.5-hour episode cut at 'Checking the film…', its film written (2026-11-08).
    let failingSince: number | null = null;
    while (!serverEncodeGivenUp(startedAt, lastChangeAt, Date.now())) {
      await wait(500);
      let statusRes: Response;
      try {
        statusRes = await fetch(`/api/film/assemble?jobId=${encodeURIComponent(jobId)}`, {
          credentials: 'same-origin',
        });
        failingSince = null;
      } catch (error) {
        failingSince ??= Date.now();
        if (Date.now() - failingSince > STATUS_RETRY_MS) throw error;
        await wait(2000);
        continue;
      }
      if (!statusRes.ok) {
        throw new Error(`Server film status failed (HTTP ${statusRes.status}).`);
      }
      const statusJson = (await statusRes.json()) as {
        job?: {
          status?: string;
          ratio?: number;
          label?: string;
          error?: string;
          subtitlesSrt?: string;
          outputProbe?: FilmOutputProbe;
          soundLineNote?: string;
          leftOutNote?: string;
          chapters?: FilmChapter[];
          hasStems?: boolean;
          contentCredentials?: ContentCredentialsResult;
          extension?: string;
          kept?: FilmKept;
        };
      };
      const job = statusJson.job;
      if (!job) {
        throw new Error('Server film job disappeared.');
      }
      const seen = `${job.status}|${job.ratio}|${job.label}`;
      if (seen !== lastSeen) {
        lastSeen = seen;
        lastChangeAt = Date.now();
      }
      options?.onProgress?.({
        ratio: typeof job.ratio === 'number' ? Math.min(0.98, Math.max(0.05, job.ratio)) : 0.2,
        label: job.label || 'Encoding on server…',
      });
      if (job.status === 'error') {
        markServerNoticeSaid(`film:${jobId}`);
        throw new Error(job.error || 'Server film encode failed.');
      }
      if (job.status === 'completed') {
        // Shown here: the server's "Your film is ready" isn't said again on this device.
        markServerNoticeSaid(`film:${jobId}`);
        // The film, fetched again if it fails on the way (it is kept on the server either way).
        let blob: Blob | null = null;
        for (let attempt = 1; !blob; attempt += 1) {
          try {
            const downloadRes = await fetch(
              `/api/film/assemble?jobId=${encodeURIComponent(jobId)}&download=1`,
              { credentials: 'same-origin' }
            );
            if (!downloadRes.ok) {
              throw new Error(`Server film download failed (HTTP ${downloadRes.status}).`);
            }
            blob = await downloadRes.blob();
          } catch (error) {
            if (attempt >= DOWNLOAD_TRIES) throw error;
            await wait(3000 * attempt);
          }
        }
        if (blob.size === 0) {
          throw new Error('Server film encode produced an empty file.');
        }
        // The stems .zip, when asked for (a second download from the same job).
        const stemsZip = job.hasStems
          ? await fetch(`/api/film/assemble?jobId=${encodeURIComponent(jobId)}&download=stems`, {
              credentials: 'same-origin',
            })
              .then(res => (res.ok ? res.blob() : null))
              .catch(() => null)
          : null;
        options?.onProgress?.({ ratio: 1, label: 'Server MP4 ready' });
        return {
          blob,
          mimeType: blob.type || 'video/mp4',
          extension: job.extension === 'mov' ? 'mov' : 'mp4',
          encodePath: 'server',
          serverJobId: jobId,
          ...(job.kept?.entryId && job.kept.originalPath ? { serverKept: job.kept } : {}),
          ...(job.subtitlesSrt ? { subtitlesSrt: job.subtitlesSrt } : {}),
          ...(job.outputProbe ? { outputProbe: job.outputProbe } : {}),
          ...(typeof job.soundLineNote === 'string' && job.soundLineNote.trim()
            ? { soundLineNote: job.soundLineNote.trim().slice(0, 300) }
            : {}),
          ...(typeof job.leftOutNote === 'string' && job.leftOutNote.trim()
            ? { leftOutNote: job.leftOutNote.trim().slice(0, 300) }
            : {}),
          ...(job.chapters?.length ? { chapters: job.chapters } : {}),
          ...(job.contentCredentials ? { contentCredentials: job.contentCredentials } : {}),
          ...(stemsZip ? { stemsZip } : {}),
        };
      }
    }
    throw new Error('The server film encode stopped making progress.');
  } catch (error) {
    // No server encode to be had: record in the browser. A server encode that started and
    // failed says so instead.
    if (!started && typeof document !== 'undefined' && typeof MediaRecorder !== 'undefined') {
      return null;
    }
    throw error instanceof Error ? error : new Error('Server film encode failed.');
  }
}

async function refuseHeldFilmShots(shots: readonly FilmPlaylistShot[]): Promise<void> {
  const [{ loadComfyGallery }, adult] = await Promise.all([
    import('../gallery/comfyui-gallery'),
    import('../gallery/adult-check'),
  ]);
  let gallery: ReturnType<typeof loadComfyGallery> = [];
  try {
    gallery = loadComfyGallery();
  } catch {
    // No gallery store here (a test page): the server's own check still refuses held shots.
  }
  const held = adult.adultHeldShots(shots, adult.adultHeldIndexFromEntries(gallery));
  if (held.length > 0) {
    throw new Error(adult.adultHeldBlockedMessage(adult.adultHeldShotTitles(held)));
  }
}

/** Tests: the in-page recorder's ask (assembleFilmBlob). */
export async function refuseServerHeldFilmShots(shots: readonly FilmPlaylistShot[]): Promise<void> {
  const [held, { durableGalleryOriginalUrl }, adult, waiting] = await Promise.all([
    import('../gallery/page-export-held'),
    import('../gallery/media-client'),
    import('../gallery/adult-check'),
    import('../adult/untraced-waiting'),
  ]);
  const asked = shots.map(shot => [
    shot.url,
    ...(shot.entryId?.trim() ? [durableGalleryOriginalUrl(shot.entryId.trim())] : []),
  ]);
  const answer = await held.askServerHeld(asked.flat(), { what: 'film' });
  const reasons = asked.map(urls => held.heldReasonOf(answer, urls));
  const stays = reasons.flatMap((reason, position) => (reason ? [position] : []));
  if (stays.length === 0) return;
  const blocked = stays.filter(
    position =>
      !held.isWaitingReason(reasons[position]) &&
      reasons[position] !== 'unaskable' &&
      reasons[position] !== 'unread'
  );
  if (blocked.length === 0 && stays.some(position => reasons[position] === 'unaskable')) {
    // Made in the page or from outside the app: the server can't be asked, so not recorded.
    const n = stays.filter(position => reasons[position] === 'unaskable').length;
    throw new Error(
      `This film can't leave the app: ${n === 1 ? '1 shot was' : `${n} shots were`} made in the page or ${n === 1 ? 'comes' : 'come'} from outside the app, so the picture check can't clear ${n === 1 ? 'it' : 'them'}.`
    );
  }
  if (blocked.length === 0 && stays.some(position => reasons[position] === 'unread')) {
    // The server couldn't read it just now: never recorded unchecked.
    const n = stays.filter(position => reasons[position] === 'unread').length;
    throw new Error(
      `This film can't leave the app yet: ${n === 1 ? "1 shot couldn't" : `${n} shots couldn't`} be checked just now. Try again in a minute.`
    );
  }
  if (stays.every(position => held.isWaitingReason(reasons[position]))) {
    const said = waiting.untracedWaitingMessage(
      stays.length,
      'film',
      'shot',
      0,
      0,
      stays.filter(position => reasons[position] === 'waiting-server').length
    );
    throw new Error(
      [
        said,
        answer.takeWaits ? waiting.TAKE_WAITS_TOGETHER_NOTE : '',
        answer.sourceWaits ? waiting.SOURCE_WAITS_NOTE : '',
        answer.checkNotReady ? waiting.PICTURE_CHECK_NOT_READY_NOTE : '',
      ]
        .filter(Boolean)
        .join(' ')
    );
  }
  throw new Error(
    adult.adultHeldBlockedMessage(
      blocked.map(position => shots[position]?.title?.trim() || `Shot ${position + 1}`)
    )
  );
}

export async function assembleFilmBlob(
  shots: FilmPlaylistShot[],
  options?: AssembleFilmOptions
): Promise<AssembledFilmResult> {
  if (shots.length === 0) {
    throw new Error('Include at least one shot in the cut.');
  }
  // A shot the adult check hasn't passed never goes into a film — here as on the server (which
  // refuses it too), and for the browser recorder, which the server never sees (adult-check.ts).
  await refuseHeldFilmShots(shots);

  const server = await assembleFilmBlobOnServer(shots, options);
  if (server) {
    return server;
  }

  if (typeof document === 'undefined' || typeof MediaRecorder === 'undefined') {
    throw new Error('Assemble needs a browser that can record canvas video (or server ffmpeg).');
  }

  options?.onProgress?.({ ratio: 0.02, label: 'Checking shots…' });
  // Recorded here, the server never sees this film: it is asked about every shot first, and
  // refuses as its own film route does — every held shot only waiting for its picture check: said
  // as waiting; otherwise the held shots named. No answer: refused (page-export-held.ts).
  await refuseServerHeldFilmShots(shots);
  const resolvedShots: Array<{ shot: FilmPlaylistShot; src: string; revoke?: () => void }> = [];
  try {
    for (const shot of shots) {
      try {
        const resolved = await resolvePlayableUrl(shot.url);
        if (shot.kind === 'clip' && !isAnimatedImageShotUrl(shot.url)) {
          const video = await loadVideo(resolved.src);
          video.removeAttribute('src');
          video.load();
        } else {
          await loadImage(resolved.src);
        }
        resolvedShots.push({ shot, ...resolved });
      } catch (error) {
        for (const entry of resolvedShots) {
          entry.revoke?.();
        }
        throw new Error(
          error instanceof Error && /sign-in|HTTP|empty file/i.test(error.message)
            ? error.message
            : shot.kind === 'clip'
              ? 'Could not load that clip (CORS or a missing file). Same-origin / proxied URLs work; remote hosts must allow canvas.'
              : 'Could not load that still (CORS or a missing file).'
        );
      }
    }

    // Vertical / square presets use a fixed canvas (drawCover fills it); landscape follows the shots.
    const fixedPreset = options?.resolution ? normalizeFilmResolution(options.resolution) : null;
    const { width, height } =
      fixedPreset && isFixedCanvasFilmResolution(fixedPreset)
        ? FILM_PRESET_SIZE[fixedPreset]
        : await probeSize(resolvedShots.map(entry => ({ ...entry.shot, url: entry.src })));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.setAttribute('aria-hidden', 'true');
    canvas.style.position = 'fixed';
    canvas.style.left = '-9999px';
    canvas.style.top = '0';
    document.body.appendChild(canvas);

    const context = canvas.getContext('2d', { alpha: false });
    if (!context) {
      canvas.remove();
      throw new Error('Could not open a drawing surface.');
    }
    context.fillStyle = '#000';
    context.fillRect(0, 0, width, height);

    const stream = canvas.captureStream(FRAME_RATE);
    const picked = pickRecorderMime();
    const recorder = picked.mimeType
      ? new MediaRecorder(stream, {
          mimeType: picked.mimeType,
          videoBitsPerSecond: VIDEO_BITS_PER_SECOND,
        })
      : new MediaRecorder(stream, { videoBitsPerSecond: VIDEO_BITS_PER_SECOND });
    const chunks: BlobPart[] = [];
    recorder.ondataavailable = event => {
      if (event.data.size > 0) {
        chunks.push(event.data);
      }
    };

    const stopped = new Promise<void>((resolve, reject) => {
      recorder.onstop = () => resolve();
      recorder.onerror = () => reject(new Error('The browser stopped recording the film.'));
    });

    recorder.start(250);
    await wait(80);

    const titleCard = normalizeFilmTitleCard(options?.titleCard);
    const captionFor = (shot: FilmPlaylistShot) => (options?.captions ? filmShotCaption(shot) : '');

    try {
      // The title card opens the film, or follows a "Previously on" recap (afterShots).
      const titleAt = titleCard ? Math.min(resolvedShots.length, titleCard.afterShots ?? 0) : -1;
      const paintTitle = async () => {
        if (!titleCard) return;
        await paintFor(
          context,
          elapsed => drawTitleCard(context, titleCard, elapsed, width, height),
          TITLE_CARD_SEC
        );
      };
      for (const [index, entry] of resolvedShots.entries()) {
        if (index === titleAt) await paintTitle();
        const shot = entry.shot;
        const src = entry.src;
        const caption = captionFor(shot);
        options?.onProgress?.({
          ratio: index / resolvedShots.length,
          label: `Recording ${index + 1} of ${resolvedShots.length} · ${shot.title}`,
        });
        if (shot.kind === 'still') {
          const image = await loadImage(src);
          const hold = shot.holdSec && shot.holdSec > 0 ? shot.holdSec : DEFAULT_STILL_HOLD_SEC;
          await paintFor(
            context,
            elapsed => {
              drawCover(
                context,
                image,
                image.naturalWidth,
                image.naturalHeight,
                width,
                height,
                options?.stillMotion ? stillMotionZoom(index, elapsed / hold) : 1
              );
              drawCaption(context, caption, captionOpacity(elapsed, hold), width, height);
            },
            hold
          );
          continue;
        }
        if (isAnimatedImageShotUrl(shot.url) || isAnimatedImageShotUrl(src)) {
          await paintAnimatedImage(context, src, width, height, shot.holdSec);
          continue;
        }
        const video = await loadVideo(src);
        // A trimmed clip (Cut shot list) plays only its in → out piece.
        const trim = clipTrimWindow(shot, Number.isFinite(video.duration) ? video.duration : null);
        const clipEnd =
          trim.end ?? (Number.isFinite(video.duration) ? video.duration : Number.POSITIVE_INFINITY);
        await seekVideo(video, trim.start);
        const played = await video.play().then(
          () => true,
          () => false
        );
        if (played) {
          await new Promise<void>((resolve, reject) => {
            const draw = () => {
              drawCover(context, video, video.videoWidth, video.videoHeight, width, height);
              drawCaption(
                context,
                caption,
                captionOpacity(
                  video.currentTime - trim.start,
                  (Number.isFinite(clipEnd) ? clipEnd : 4 + trim.start) - trim.start
                ),
                width,
                height
              );
              if (video.ended || video.currentTime >= clipEnd) {
                resolve();
                return;
              }
              requestAnimationFrame(draw);
            };
            video.onended = () => resolve();
            video.onerror = () => reject(new Error(`Could not play ${shot.title}.`));
            requestAnimationFrame(draw);
          });
        } else {
          const duration = Number.isFinite(clipEnd)
            ? clipEnd
            : Number.isFinite(video.duration)
              ? video.duration
              : 0;
          const step = 1 / FRAME_RATE;
          for (let time = trim.start; time <= duration; time += step) {
            await new Promise<void>((resolve, reject) => {
              video.onseeked = () => {
                drawCover(context, video, video.videoWidth, video.videoHeight, width, height);
                resolve();
              };
              video.onerror = () => reject(new Error(`Could not play ${shot.title}.`));
              video.currentTime = Math.min(time, duration);
            });
          }
        }
        video.pause();
        video.removeAttribute('src');
        video.load();
      }
      if (titleAt === resolvedShots.length) await paintTitle();
    } finally {
      if (recorder.state !== 'inactive') {
        recorder.stop();
      }
      for (const track of stream.getTracks()) {
        track.stop();
      }
      canvas.remove();
    }

    await stopped;
    options?.onProgress?.({ ratio: 1, label: 'Packing film' });
    const mimeType = recorder.mimeType || picked.mimeType || 'video/webm';
    const blob = new Blob(chunks, { type: mimeType });
    if (blob.size === 0) {
      throw new Error('The assembled film was empty.');
    }
    const extension = mimeType.includes('mp4') ? 'mp4' : picked.extension;
    return { blob, mimeType, extension, encodePath: 'browser' };
  } finally {
    for (const entry of resolvedShots) {
      entry.revoke?.();
    }
  }
}

/** What the film's Gallery entry will say, sent with the encode so the server can keep it. */
export function filmKeepRequestFor(input: {
  entryId: string;
  filename: string;
  characterId?: string;
  characterName?: string;
  lookId?: string;
  prompt?: string;
  tool?: string;
  parentGalleryEntryId?: string;
  projectId?: string;
  userTags?: string[];
  cutRecipe?: CutRecipe;
}): FilmKeepRequest {
  const characterName = input.characterName?.trim() || 'character';
  return {
    entryId: input.entryId,
    filename: input.filename,
    prompt: input.prompt?.trim() || `Assembled film · ${characterName}`,
    tool: input.tool?.trim() || 'roleplay',
    characterId: input.characterId,
    lookId: input.lookId,
    parentGalleryEntryId: input.parentGalleryEntryId,
    projectId: input.projectId,
    userTags: input.userTags ?? ['film'],
    cutRecipe: input.cutRecipe,
    comfyUrl: loadComfyUiSettings().apiUrl?.trim() || 'http://127.0.0.1:8188',
  };
}

export async function stampAssembledFilm(input: {
  blob: Blob;
  filename: string;
  characterId?: string;
  characterName?: string;
  lookId?: string;
  mimeType?: string;
  prompt?: string;
  tool?: string;
  parentGalleryEntryId?: string;
  projectId?: string;
  userTags?: string[];
  serverEncoded?: boolean;
  /** The server encode's job, to keep the film from the server's own copy (M6 D16). */
  serverJobId?: string;
  /** The entry's id, when chosen before the encode (keepAs); else a new one. */
  entryId?: string;
  /** The server kept it already (keepAs): its entry is used, nothing is kept twice. */
  serverKept?: FilmKept;
  /** How it was cut (kept on the entry for "what's in this film" and Re-cut). */
  cutRecipe?: CutRecipe;
  /** A mark of its own (a stitch held for its own picture read — stitchedFilmKeep). */
  adultCheck?: GalleryAdultCheck;
  onProgress?: (progress: AssembleFilmProgress) => void;
}): Promise<{ persisted: boolean; entryId?: string; reason?: 'too-large' | 'storage' }> {
  if (!canStampAssembledFilm(input.blob.size, { serverEncoded: input.serverEncoded })) {
    return { persisted: false, reason: 'too-large' };
  }
  const id = input.entryId?.trim() || crypto.randomUUID();
  const mimeType = input.mimeType || input.blob.type || 'video/webm';
  const file = new File([input.blob], input.filename, { type: mimeType });
  input.onProgress?.({ ratio: 1, label: 'Saving film to gallery' });
  // Kept by the server already (its entry, this id); else from the server's copy; an upload only
  // when the server lost it.
  const keptHere = input.serverKept?.entryId === id ? input.serverKept : null;
  let persisted = keptHere
    ? {
        originalPath: keptHere.originalPath,
        originalUrl: durableGalleryOriginalUrl(id),
        thumbPath: undefined,
        skipped: false,
      }
    : input.serverJobId
      ? await persistGalleryOriginalFromFilmJob(id, input.serverJobId)
      : null;
  if (persisted?.skipped) return { persisted: false, reason: 'storage' };
  if (!persisted) {
    if (file.size > MAX_GALLERY_FILM_BYTES) return { persisted: false, reason: 'too-large' };
    // Held: its copy is marked held on the server before it is written.
    persisted = await persistGalleryOriginal(id, file, {
      adultHold: Boolean(
        input.adultCheck && isGalleryEntryHidden({ adultCheck: input.adultCheck })
      ),
    });
  }
  if (!persisted || persisted.skipped || !persisted.originalPath || !persisted.originalUrl) {
    return { persisted: false, reason: 'storage' };
  }

  // Pulled from the server already (the server kept it): nothing to add.
  if (keptHere && loadComfyGallery().some(entry => entry.id === id)) {
    return { persisted: true, entryId: id };
  }
  const { queuedAt: _queuedAt, ...entry } = filmKeptGalleryEntry(
    filmKeepRequestFor({ ...input, entryId: id }),
    {
      originalPath: persisted.originalPath,
      thumbPath: persisted.thumbPath,
      mimeType,
      completedAt: Date.now(),
    }
  );
  addComfyGalleryEntry({
    ...entry,
    sourceImageUrl: persisted.originalUrl,
    ...(input.adultCheck ? { adultCheck: input.adultCheck } : {}),
  });

  return { persisted: true, entryId: id };
}

/**
 * What a stitched film's Gallery entry says about where it came from. Its cut recipe lists every
 * clip (entry id and address): the film then carries the strictest adult mark across all of them,
 * and follows any of them held later, on the page (adult-check.ts, its sources) and on the server
 * (adultFilmLink) — not only its first clip's, the parent it names.
 */
export function stitchedFilmKeep(
  entries: readonly ComfyGalleryEntry[],
  shots: FilmPlaylistShot[],
  title?: string
): {
  characterId?: string;
  characterName: string;
  lookId?: string;
  prompt: string;
  tool: string;
  parentGalleryEntryId?: string;
  projectId?: string;
  userTags: string[];
  cutRecipe: CutRecipe;
  adultCheck?: GalleryAdultCheck;
} {
  const firstId = shots[0]?.entryId;
  const first = entries.find(entry => entry.id === firstId);
  const characterIds = new Set(
    entries
      .filter(entry => shots.some(shot => shot.entryId === entry.id))
      .map(entry => entry.characterId?.trim())
      .filter((id): id is string => Boolean(id))
  );
  return {
    characterId: characterIds.size === 1 ? [...characterIds][0] : undefined,
    characterName: 'gallery',
    lookId: first?.lookId,
    prompt: title
      ? `Stitched film · ${title} · ${shots.length} clips`
      : `Stitched film · ${shots.length} clips`,
    tool: 'gallery',
    parentGalleryEntryId: first?.id,
    projectId: first?.projectId,
    userTags: ['film', 'stitch'],
    cutRecipe: { version: 1, shots },
    // A clip in it with no mark of its own (made before every take was read, or read clean): the
    // film is read on its own frames too before it shows — a stitch only; a Cut film keeps its
    // shots' marks alone (pictureCheckHoldWanted).
    ...(shots.some(shot => {
      const clip = entries.find(entry => entry.id === shot.entryId);
      return !clip?.adultCheck;
    }) && pictureCheckHoldWanted({})
      ? { adultCheck: pictureCheckHold() }
      : {}),
  };
}

export async function stitchSelectedGalleryVideos(input: {
  entries: ComfyGalleryEntry[];
  /** Names the file and gallery entry (e.g. a Play season title); defaults to a generic stitch. */
  title?: string;
  onProgress?: (progress: AssembleFilmProgress) => void;
}): Promise<{
  filename: string;
  blob: Blob;
  persisted: boolean;
  entryId?: string;
  clipCount: number;
  encodePath: 'server' | 'browser';
}> {
  const shots = galleryStitchShots(input.entries);
  if (shots.length < MIN_GALLERY_STITCH_CLIPS) {
    throw new Error('Select at least two completed clips to stitch.');
  }

  const assembled = await assembleFilmBlob(shots, { onProgress: input.onProgress });
  const title = input.title?.trim();
  const filename = filmDownloadFilename(title || 'gallery-stitch', assembled.extension);

  const stamped = await stampAssembledFilm({
    blob: assembled.blob,
    filename,
    mimeType: assembled.mimeType,
    ...stitchedFilmKeep(input.entries, shots, title),
    serverEncoded: assembled.encodePath === 'server',
    ...(assembled.serverJobId ? { serverJobId: assembled.serverJobId } : {}),
    onProgress: input.onProgress,
  });

  downloadFilmBlob(assembled.blob, filename);
  return {
    filename,
    blob: assembled.blob,
    persisted: stamped.persisted,
    entryId: stamped.entryId,
    clipCount: shots.length,
    encodePath: assembled.encodePath,
  };
}

export { downloadFilmBlob, shareFilmBlob } from './blob-download';
